'use strict';
// Partnerin tunnistus istunnosta (partners.user_id), ei sähköpostista: approve-booking ja get-partner-bookings.
const test = require('node:test');
const assert = require('node:assert');
const { call } = require('./helpers');

const CONFIRMED = '2026-01-01T00:00:00Z';
const USERS = {
  'tok-P': { id: 'uP', email: 'p@example.fi', email_confirmed_at: CONFIRMED },
  'tok-Q': { id: 'uQ', email: 'q@example.fi', email_confirmed_at: CONFIRMED },
  // Huijari: sama sähköposti kuin partnerilla P, mutta eri käyttäjätunnus
  'tok-imp-unconf': { id: 'uZ1', email: 'p@example.fi', email_confirmed_at: null },
  'tok-imp-conf': { id: 'uZ2', email: 'p@example.fi', email_confirmed_at: CONFIRMED },
  // Vanha partneririvi ilman user_id:tä
  'tok-legacy': { id: 'uL1', email: 'legacy@example.fi', email_confirmed_at: CONFIRMED },
  'tok-legacy-unconf': { id: 'uL2', email: 'legacy@example.fi', email_confirmed_at: null },
};

function setup() {
  const db = {
    partners: [
      { id: 7, user_id: 'uP', email: 'p@example.fi', company_name: 'P Oy', contact_name: 'P', stripe_account_id: null, subscription_tier: 'free' },
      { id: 8, user_id: 'uQ', email: 'q@example.fi', company_name: 'Q Oy', contact_name: 'Q', stripe_account_id: null, subscription_tier: 'free' },
      { id: 9, user_id: null, email: 'legacy@example.fi', company_name: 'L Oy', contact_name: 'L', stripe_account_id: null, subscription_tier: 'free' },
    ],
    bookings: [
      { id: 'b-p', provider_id: 7, status: 'pending', agreed_price_cents: null, service_type: 'Autopesu' },
      { id: 'b-q', provider_id: 8, status: 'pending', agreed_price_cents: null, service_type: 'Renkaat' },
      { id: 'b-l', provider_id: 9, status: 'pending', agreed_price_cents: null, service_type: 'Muu' },
    ],
    patches: [],
  };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    const q = (k) => (u.searchParams.get(k) || '').replace('eq.', '');
    if (u.pathname === '/auth/v1/user') {
      const t = ((opts.headers || {}).Authorization || '').replace('Bearer ', '');
      return USERS[t] ? reply(200, USERS[t]) : reply(401, {});
    }
    if (u.pathname === '/rest/v1/partners') {
      const ui = u.searchParams.get('user_id');
      const rows = db.partners.filter((p) =>
        (!q('id') || String(p.id) === q('id')) &&
        (!q('email') || p.email === q('email')) &&
        (!ui || (ui === 'is.null' ? p.user_id == null : String(p.user_id) === ui.replace('eq.', '')))
      );
      return reply(200, rows);
    }
    if (u.pathname === '/rest/v1/bookings') {
      const rows = db.bookings.filter((b) => (!q('id') || b.id === q('id')) && (!q('provider_id') || String(b.provider_id) === q('provider_id')));
      if ((opts.method || 'GET') === 'PATCH') { const p = JSON.parse(opts.body); db.patches.push(p); rows.forEach((r) => Object.assign(r, p)); }
      return reply(200, rows);
    }
    return reply(404, {});
  };
  return db;
}
const H = (t) => ({ origin: 'https://justapp.fi', ...(t ? { authorization: 'Bearer ' + t } : {}) });
const approve = (t, body) => call('approve-booking.js', { headers: H(t), body });

test('approve-booking: ilman kirjautumista 401, mitään ei muuteta', async () => {
  const db = setup();
  const r = await approve(null, { booking_id: 'b-p', price_cents: 8000 });
  assert.strictEqual(r.statusCode, 401);
  assert.strictEqual(db.patches.length, 0);
});

test('approve-booking: pelkkä sähköposti rungossa ei riitä tunnistukseen', async () => {
  const db = setup();
  const r = await approve(null, { booking_id: 'b-p', price_cents: 8000, email: 'p@example.fi', partner_id: 7 });
  assert.strictEqual(r.statusCode, 401);
  assert.strictEqual(db.patches.length, 0);
});

test('approve-booking: oikea partneri hyväksyy ja agreed_price_cents tallentuu kuten ennen', async () => {
  const db = setup();
  const r = await approve('tok-P', { booking_id: 'b-p', price_cents: 8000 });
  assert.strictEqual(r.statusCode, 200);
  assert.deepStrictEqual(db.patches, [{ status: 'confirmed', agreed_price_cents: 8000 }]);
});

test('approve-booking: toisen partnerin varausta ei voi hyväksyä eikä sen hintaa asettaa (404)', async () => {
  const db = setup();
  const r = await approve('tok-Q', { booking_id: 'b-p', price_cents: 1 * 100 });
  assert.strictEqual(r.statusCode, 404);
  assert.strictEqual(db.patches.length, 0);
  assert.strictEqual(db.bookings[0].status, 'pending');
});

test('approve-booking: huijari jolla on partnerin sähköposti mutta eri käyttäjätunnus ei pääse läpi (403)', async () => {
  for (const tok of ['tok-imp-unconf', 'tok-imp-conf']) {
    const db = setup();
    const r = await approve(tok, { booking_id: 'b-p', price_cents: 8000 });
    assert.strictEqual(r.statusCode, 403, tok);
    assert.strictEqual(db.patches.length, 0, tok);
  }
});

test('approve-booking: vanha rivi ilman user_id:tä – vain vahvistetulla sähköpostilla', async () => {
  let db = setup();
  assert.strictEqual((await approve('tok-legacy-unconf', { booking_id: 'b-l', price_cents: 8000 })).statusCode, 403);
  assert.strictEqual(db.patches.length, 0);
  db = setup();
  assert.strictEqual((await approve('tok-legacy', { booking_id: 'b-l', price_cents: 8000 })).statusCode, 200);
  assert.strictEqual(db.patches.length, 1);
});

test('approve-booking: hinnan validointi ja tilatarkistus säilyvät ennallaan', async () => {
  const db = setup();
  assert.strictEqual((await approve('tok-P', { booking_id: 'b-p', price_cents: 10 })).statusCode, 400);
  assert.strictEqual((await approve('tok-P', { booking_id: 'b-p', price_cents: 8000 })).statusCode, 200);
  const again = await approve('tok-P', { booking_id: 'b-p', price_cents: 8000 });
  assert.strictEqual(again.statusCode, 400); // ei enää pending
  assert.strictEqual(db.patches.length, 1);
});

test('get-partner-bookings: partneri näkee vain omansa; huijari ja kirjautumaton eivät pääse (404/401)', async () => {
  setup();
  const ok = await call('get-partner-bookings.js', { method: 'GET', headers: H('tok-P') });
  assert.strictEqual(ok.statusCode, 200);
  const body = JSON.parse(ok.body);
  assert.strictEqual(body.partner.id, 7);
  assert.ok(body.bookings.every((b) => b.id !== 'b-q'));
  assert.strictEqual((await call('get-partner-bookings.js', { method: 'GET', headers: H('tok-imp-conf') })).statusCode, 404);
  assert.strictEqual((await call('get-partner-bookings.js', { method: 'GET', headers: H(null) })).statusCode, 401);
});
