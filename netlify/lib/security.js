'use strict';
// Jaetut turvallisuusapurit justapp-fin Netlify-funktioille.
// Ei salaisia arvoja tässä tiedostossa. Env-nimet: ALLOW_DEV_ORIGINS, EXTRA_ALLOWED_ORIGINS.

const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

const DEFAULT_ORIGINS = [
  'https://getjust.fi',
  'https://www.getjust.fi',
  'https://justapp.fi',
  'https://www.justapp.fi',
];

function allowedOrigins(env = process.env) {
  const list = DEFAULT_ORIGINS.slice();
  if (env.EXTRA_ALLOWED_ORIGINS) {
    for (const o of String(env.EXTRA_ALLOWED_ORIGINS).split(',')) {
      const v = o.trim();
      if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(v)) list.push(v);
    }
  }
  if (env.ALLOW_DEV_ORIGINS === 'true') {
    list.push('http://localhost:8888', 'http://localhost:3000', 'http://localhost:8080');
  }
  return list;
}

function getHeader(event, name) {
  const h = (event && event.headers) || {};
  const lower = name.toLowerCase();
  for (const k of Object.keys(h)) if (k.toLowerCase() === lower) return h[k];
  return undefined;
}

// CORS-vastausotsikot: Allow-Origin asetetaan vain sallitulle originille.
// Vieras origin ei saa Allow-Origin-otsikkoa -> selain estää vastauksen lukemisen.
function corsFor(event, allowHeaders = 'Content-Type, Authorization') {
  const origin = getHeader(event, 'origin');
  const headers = {
    'Access-Control-Allow-Headers': allowHeaders,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Content-Type': 'application/json',
    Vary: 'Origin',
  };
  if (origin && allowedOrigins().includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

// Paluuosoitteet (Stripe return_url / refresh_url): vain omat originit.
function isAllowedUrl(candidate) {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 500) return false;
  try {
    const u = new URL(candidate);
    if (u.username || u.password) return false;
    return allowedOrigins().includes(u.origin);
  } catch {
    return false;
  }
}

function safeUrl(candidate, fallback) {
  return isAllowedUrl(candidate) ? candidate : fallback;
}

// Origin-headerista johdettu perusosoite, vain jos sallittu.
function safeBaseUrl(event, fallback) {
  const origin = getHeader(event, 'origin');
  return origin && allowedOrigins().includes(origin) && origin.startsWith('https://') ? origin : fallback;
}

async function verifyUser(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  if (!token || token.length > 4000) return null;
  const res = await fetch(`${SUPA_URL}/auth/v1/user`, {
    headers: { apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  return user && user.id ? user : null;
}

// Kirjautuneen käyttäjän OMA partneririvi. Pyynnön partner_id:tä ei koskaan käytetä hakuun.
// Vanhat rivit ilman user_id:tä: vain vahvistetun sähköpostin perusteella.
async function findOwnPartner(supaFetch, user, select) {
  const uid = encodeURIComponent(user.id);
  let res = await supaFetch(`/rest/v1/partners?user_id=eq.${uid}&select=${select}`);
  let rows = res.ok ? await res.json().catch(() => []) : [];
  if (Array.isArray(rows) && rows[0]) return rows[0];
  if (user.email && user.email_confirmed_at) {
    res = await supaFetch(
      `/rest/v1/partners?email=eq.${encodeURIComponent(user.email)}&user_id=is.null&select=${select}`
    );
    rows = res.ok ? await res.json().catch(() => []) : [];
    if (Array.isArray(rows) && rows[0]) return rows[0];
  }
  return null;
}

module.exports = {
  SUPA_URL,
  allowedOrigins,
  corsFor,
  isAllowedUrl,
  safeUrl,
  safeBaseUrl,
  verifyUser,
  findOwnPartner,
};
