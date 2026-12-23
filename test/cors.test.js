'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { call, installFetch, freshDb, FUNCTIONS_DIR } = require('./helpers');

// stripe-webhook on Stripen palvelin–palvelin-kutsu (ei selainta, ei CORS:ia); sen suojaus on allekirjoitus (webhook.test.js).
const FUNCS = fs.readdirSync(FUNCTIONS_DIR).filter((f) => f.endsWith('.js') && f !== 'stripe-webhook.js');

test('kaikki funktiot: vieras origin ei saa Access-Control-Allow-Origin-otsikkoa', async () => {
  installFetch(freshDb());
  assert.ok(FUNCS.length >= 12, 'funktioita pitäisi olla 12, löytyi ' + FUNCS.length);
  for (const f of FUNCS) {
    const r = await require(path.join(FUNCTIONS_DIR, f)).handler({ httpMethod: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    assert.notStrictEqual(r.headers['Access-Control-Allow-Origin'], '*', f + ' palauttaa *');
    assert.strictEqual(r.headers['Access-Control-Allow-Origin'], undefined, f + ' sallii vieraan originin');
  }
});

test('kaikki funktiot: getjust.fi ja justapp.fi sallitaan, preflight toimii', async () => {
  installFetch(freshDb());
  for (const f of FUNCS) {
    for (const origin of ['https://getjust.fi', 'https://justapp.fi']) {
      const r = await require(path.join(FUNCTIONS_DIR, f)).handler({ httpMethod: 'OPTIONS', headers: { origin } });
      assert.strictEqual(r.statusCode, 200, f);
      assert.strictEqual(r.headers['Access-Control-Allow-Origin'], origin, f + ' ' + origin);
    }
  }
});

test('setup-partner-stripe sallii Authorization-otsikon preflightissa (rekisteröinti getjust.fi -> justapp.fi)', async () => {
  const r = await call('setup-partner-stripe', { method: 'OPTIONS', headers: { origin: 'https://getjust.fi' } });
  assert.match(r.headers['Access-Control-Allow-Headers'], /Authorization/);
});
