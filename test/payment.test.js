'use strict';
// Maksusumman palvelinpuoli (agreed_price_cents) ja hyväksyntä. Mockattu Supabase + Stripe.
const test = require('node:test');
const assert = require('node:assert');
const { call, stripeCalls } = require('./helpers');

function setup() {
  const db = {
    bookings: [
      { id: 'b1', user_id: 'uC', provider_id: 7, status: 'confirmed', agreed_price_cents: 8000 },
      { id: 'b2', user_id: 'uC', provider_id: 7, status: 'pending', agreed_price_cents: null },
      { id: 'b3', user_id: 'uC', provider_id: 7, status: 'confirmed', agreed_price_cents: null },
      { id: 'b4', user_id: 'uX', provider_id: 7, status: 'confirmed', agreed_price_cents: 5000 },
    ],
    partners: [{ id: 7, user_id: 'uP', email: 'p@example.fi', stripe_account_id: 'acct_P', subscription_tier: 'pro' }],
    patches: [],
  };
  const users = { 'tok-C': { id: 'uC', email: 'c@example.fi' }, 'tok-P': { id: 'uP', email: 'p@example.fi' } };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    const q = (k) => (u.searchParams.get(k) || '').replace('eq.', '');
    if (u.pathname === '/auth/v1/user') {
      const t = ((opts.headers || {}).Authorization || '').replace('Bearer ', '');
      return users[t] ? reply(200, users[t]) : reply(401, {});
    }
    if (u.pathname === '/rest/v1/bookings') {
      let rows = db.bookings.filter((b) => (!q('id') || b.id === q('id')) && (!q('user_id') || b.user_id === q('user_id')) && (!q('provider_id') || String(b.provider_id) === q('provider_id')));
      if ((opts.method || 'GET') === 'PATCH') { const p = JSON.parse(opts.body); db.patches.push(p); rows.forEach((r) => Object.assign(r, p)); }
      return reply(200, rows);
    }
    if (u.pathname === '/rest/v1/partners') {
      return reply(200, db.partners.filter((p) => (!q('id') || String(p.id) === q('id')) && (!q('email') || p.email === q('email')) && (!q('user_id') || String(p.user_id) === q('user_id'))));
    }
    return reply(404, {});
  };
  stripeCalls.paymentIntentsCreate.length = 0;
  return db;
}
const H = (t) => ({ origin: 'https://justapp.fi', authorization: 'Bearer ' + t });
const parse = (r) => JSON.parse(r.body);

test('maksu: asiakkaan väärennetty summa ohitetaan, veloitetaan sovittu hinta ja provisio tierin mukaan', async () => {
  setup();
  const r = await call('create-payment-intent.js', { headers: H('tok-C'), body: { booking_id: 'b1', amount_cents: 100, currency: 'usd' } });
  assert.strictEqual(r.statusCode, 200);
  const pi = stripeCalls.paymentIntentsCreate[0];
  assert.strictEqual(pi.params.amount, 8000);
  assert.strictEqual(pi.params.currency, 'eur');
  assert.strictEqual(pi.params.application_fee_amount, 400); // pro 5 %
  assert.strictEqual(pi.opts.idempotencyKey, 'booking-b1-8000-first');
});

test('maksu: hyväksymätön (pending) varaus ei ole maksettavissa', async () => {
  setup();
  const r = await call('create-payment-intent.js', { headers: H('tok-C'), body: { booking_id: 'b2', amount_cents: 5000 } });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
});

test('maksu: varaus ilman sovittua hintaa ei ole maksettavissa', async () => {
  setup();
  const r = await call('create-payment-intent.js', { headers: H('tok-C'), body: { booking_id: 'b3', amount_cents: 5000 } });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
});

test('maksu: toisen asiakkaan varausta ei voi maksaa (404)', async () => {
  setup();
  const r = await call('create-payment-intent.js', { headers: H('tok-C'), body: { booking_id: 'b4' } });
  assert.strictEqual(r.statusCode, 404);
});

test('maksu: ilman kirjautumista 401', async () => {
  setup();
  const r = await call('create-payment-intent.js', { headers: { origin: 'https://justapp.fi' }, body: { booking_id: 'b1' } });
  assert.strictEqual(r.statusCode, 401);
});

test('hyväksyntä: hinta pakollinen ja rajattu (50–5 000 000 senttiä)', async () => {
  const db = setup();
  for (const bad of [undefined, 10, '80', 999999999, 49.5]) {
    const r = await call('approve-booking.js', { headers: H('tok-P'), body: { booking_id: 'b2', price_cents: bad } });
    assert.strictEqual(r.statusCode, 400, 'price_cents=' + bad);
  }
  assert.strictEqual(db.patches.length, 0);
  const ok = await call('approve-booking.js', { headers: H('tok-P'), body: { booking_id: 'b2', price_cents: 8000 } });
  assert.strictEqual(ok.statusCode, 200);
  assert.deepStrictEqual(db.patches[0], { status: 'confirmed', agreed_price_cents: 8000 });
});
