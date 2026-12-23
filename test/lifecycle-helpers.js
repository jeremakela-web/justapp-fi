'use strict';
// Yhteinen mockattu Supabase (PostgREST-suodatus + atominen PATCH) ja Stripe-webhookin allekirjoitus testeille.
const crypto = require('crypto');
const { stripeCalls, stripeBehavior } = require('./helpers');

const FUTURE = (h) => new Date(Date.now() + h * 3600000).toISOString();
const USERS = {
  'tok-C': { id: 'uC', email: 'c@example.fi', email_confirmed_at: '2026-01-01T00:00:00Z' },
  'tok-X': { id: 'uX', email: 'x@example.fi', email_confirmed_at: '2026-01-01T00:00:00Z' },
};

function matches(row, params) {
  for (const [k, v] of params.entries()) {
    if (['select', 'order', 'limit'].includes(k)) continue;
    const val = row[k] === undefined ? null : row[k];
    if (v.startsWith('eq.')) { if (String(val) !== v.slice(3)) return false; }
    else if (v.startsWith('neq.')) { if (String(val) === v.slice(4)) return false; }
    else if (v.startsWith('in.(')) { if (!v.slice(4, -1).split(',').includes(String(val))) return false; }
    else if (v === 'is.null') { if (val !== null) return false; }
    else return false; // tuntematon operaattori -> ei täsmää (testi paljastaa)
  }
  return true;
}

function booking(over) {
  return Object.assign({ id: 'b1', user_id: 'uC', provider_id: 7, status: 'confirmed', agreed_price_cents: 8000,
    payment_status: 'unpaid', payment_intent_id: null, scheduled_at: FUTURE(72) }, over);
}

function setup(bookings) {
  const db = {
    bookings: bookings || [booking()],
    partners: [{ id: 7, user_id: 'uP', email: 'p@example.fi', stripe_account_id: 'acct_P', subscription_tier: 'pro' }],
    patches: [],
  };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.pathname === '/auth/v1/user') {
      const t = ((opts.headers || {}).Authorization || '').replace('Bearer ', '');
      return USERS[t] ? reply(200, USERS[t]) : reply(401, {});
    }
    if (u.pathname === '/rest/v1/partners') {
      return reply(200, db.partners.filter((p) => matches(p, u.searchParams)));
    }
    if (u.pathname === '/rest/v1/bookings') {
      const rows = db.bookings.filter((b) => matches(b, u.searchParams));
      if ((opts.method || 'GET') === 'PATCH') {
        const p = JSON.parse(opts.body);
        db.patches.push({ filter: u.search, patch: p, hit: rows.length });
        rows.forEach((r) => Object.assign(r, p)); // suodatus + päivitys samassa synkronisessa lohkossa = atominen
        return reply(200, rows);
      }
      return reply(200, rows);
    }
    return reply(404, {});
  };
  for (const k of Object.keys(stripeCalls)) stripeCalls[k].length = 0;
  stripeBehavior.createFails = false; stripeBehavior.refundFails = false; stripeBehavior.existingPi = null;
  return db;
}

const H = (t) => ({ origin: 'https://justapp.fi', authorization: 'Bearer ' + t });

const WH_SECRET = 'whsec_test_not_real';
function sign(raw, { secret = WH_SECRET, t = Math.floor(Date.now() / 1000) } = {}) {
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

module.exports = { setup, booking, FUTURE, H, sign, WH_SECRET };
