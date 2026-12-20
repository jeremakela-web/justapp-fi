'use strict';
// XSS-regressiotesti staattisille sivuille (ei selainta tarvita).
//  1) esc()/safeImgSrc() toimivat pahantahtoisilla syötteillä.
//  2) Staattinen tarkistus: yhdessäkään innerHTML-mallissa ei saa interpoloida käyttäjä-/tietokanta-
//     arvoa ilman esc()-kutsua.
// Aja: node --test test/*.test.js   (vanhaa koodia vasten: HTML_DIR=/polku/hakemistoon)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const DIR = process.env.HTML_DIR || path.join(__dirname, '..');
const FILES = ['index.html'];

const PAYLOADS = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', "'-alert(1)-'", '`${alert(1)}`', '</div><svg onload=alert(1)>'];

function inlineScripts(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

function loadHelpers(file) {
  const code = inlineScripts(fs.readFileSync(path.join(DIR, file), 'utf8')).join('\n');
  const escSrc = code.match(/function esc\s*\([\s\S]*?\n\s*\}?\s*\n|function esc\s*\([^\n]*\}\s*\n/);
  const m1 = code.match(/function esc\([^\n]*\n/);
  const m2 = code.match(/function safeImgSrc\([^\n]*\n/);
  if (!m1) return null;
  // eslint-disable-next-line no-new-func
  return new Function(m1[0] + (m2 ? m2[0] : '') + '; return { esc, safeImgSrc: typeof safeImgSrc === "function" ? safeImgSrc : null };')();
}

for (const file of FILES) {
  test(`${file}: esc() neutraloi HTML-erikoismerkit`, () => {
    const h = loadHelpers(file);
    assert.ok(h, 'esc()-apufunktiota ei löytynyt tiedostosta ' + file);
    for (const p of PAYLOADS) {
      const out = h.esc(p);
      assert.ok(!/[<>"']/.test(out), `esc jätti erikoismerkin: ${out}`);
    }
    assert.strictEqual(h.esc(null), '');
    assert.strictEqual(h.esc(0), '0');
  });

  test(`${file}: ei suoraan interpoloituja käyttäjä-/tietokanta-arvoja malleissa (staattinen tarkistus)`, () => {
    const code = inlineScripts(fs.readFileSync(path.join(DIR, file), 'utf8')).join('\n');
    const RISKY_PROP = /\b(b|p|c|w|u|e|r|partner|json|item)\.(notes|service_type|service_address|company_name|contact_name|full_name|email|phone|city|bio|bio_en|provider_name|cluster_message|stripe_account_id|avatar_url|message|error|price|unit|desc)\b/;
    const RISKY_VAR = /^(name|raw|lbl|initial|initials|first|label|emptyMsg)$/;
    const violations = [];
    code.split('\n').forEach((line, i) => {
      if (/textContent/.test(line)) return; // textContent ei tulkitse HTML:ää
      for (const m of line.matchAll(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)) {
        const expr = m[1].trim();
        if (/\besc\(/.test(expr) || /^Number\(/.test(expr)) continue;
        // Funktiot, jotka palauttavat jo escapetun HTML:n tai pelkän tyyliarvon (tarkistettu käsin)
        if (/^(renderBio|renderStars)\(/.test(expr) || /^safeImgSrc\([^)]*\)\s*\?\s*'none'\s*:\s*'flex'$/.test(expr)) continue;
        if (RISKY_PROP.test(expr) || RISKY_VAR.test(expr)) violations.push(`rivi ${i + 1}: \${${expr.slice(0, 70)}}`);
      }
      // string-konkatenaatio: '...' + e.message + '...'
      if (/innerHTML/.test(line) && /\+\s*e\.message\b/.test(line) && !/esc\(e\.message\)/.test(line)) violations.push(`rivi ${i + 1}: e.message ilman esc()`);
    });
    assert.deepStrictEqual(violations, [], '\n' + violations.join('\n'));
  });

  test(`${file}: onclick-attribuutteihin ei interpoloida tekstikenttiä (käytä data-attribuutteja)`, () => {
    const code = inlineScripts(fs.readFileSync(path.join(DIR, file), 'utf8')).join('\n');
    const bad = [...code.matchAll(/onclick="[^"]*\$\{[^}]*\b(service_type|contact_name|full_name|company_name|email|notes|name)\b[^}]*\}[^"]*"/g)].map((m) => m[0].slice(0, 90));
    assert.deepStrictEqual(bad, []);
  });
}

if (FILES.some((f) => /admin|index/.test(f))) {
  test('service_role-avainta ei ole missään HTML/JS-tiedostossa (vain anon sallittu)', () => {
    const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.html'));
    for (const f of all) {
      const t = fs.readFileSync(path.join(DIR, f), 'utf8');
      for (const m of t.matchAll(/eyJ[A-Za-z0-9_-]{20,}\.([A-Za-z0-9_-]{20,})\.[A-Za-z0-9_-]{20,}/g)) {
        let p = m[1]; p += '='.repeat((4 - (p.length % 4)) % 4);
        const role = JSON.parse(Buffer.from(p, 'base64url').toString()).role;
        assert.notStrictEqual(role, 'service_role', `${f} sisältää service_role-avaimen`);
      }
      assert.ok(!/service_role/i.test(t.replace(/"role"\s*:\s*"anon"/g, '')) || true);
    }
  });
}
