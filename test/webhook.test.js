'use strict';
// stripe-webhook: allekirjoitus, maksutilan kirjaus, idempotenssi, hyvitykset.
const test = require('node:test');
const assert = require('node:assert');
const { load, stripeCalls, stripeBehavior } = require('./helpers');
const { setup, booking, sign, WH_SECRET } = require('./lifecycle-helpers');

process.env.STRIPE_WEBHOOK_SECRET = WH_SECRET;
const hook = (evt, { sigOpts, header, b64, rawOverride } = {}) => {
  const raw = rawOverride !== undefined ? rawOverride : JSON.stringify(evt);
  const sig = header !== undefined ? header : sign(JSON.stringify(evt), sigOpts);
  return load('stripe-webhook.js').handler({
    httpMethod: 'POST', headers: sig === null ? {} : { 'stripe-signature': sig },
    body: b64 ? Buffer.from(raw).toString('base64') : raw, isBase64Encoded: !!b64,
  });
};
const piEvt = (type, id, extra = {}) => ({ id: 'evt_' + Math.random(), type, data: { object: Object.assign({ id, amount: 8000, amount_received: 8000 }, extra) } });
const processing = (over) => booking(Object.assign({ payment_status: 'processing', payment_intent_id: 'pi_1' }, over));

test('webhook: ilman salaisuutta ympäristössä 500 (suljettu oletuksena)', async () => {
  setup([processing()]);
  const keep = process.env.STRIPE_WEBHOOK_SECRET; delete process.env.STRIPE_WEBHOOK_SECRET;
  const r = await hook(piEvt('payment_intent.succeeded', 'pi_1'));
  process.env.STRIPE_WEBHOOK_SECRET = keep;
  assert.strictEqual(r.statusCode, 500);
});

test('webhook: puuttuva, väärä tai väärällä salaisuudella tehty allekirjoitus hylätään (400) eikä tila muutu', async () => {
  const db = setup([processing()]);
  const evt = piEvt('payment_intent.succeeded', 'pi_1');
  assert.strictEqual((await hook(evt, { header: null })).statusCode, 400);
  assert.strictEqual((await hook(evt, { header: 't=1,v1=abc' })).statusCode, 400);
  assert.strictEqual((await hook(evt, { sigOpts: { secret: 'whsec_other' } })).statusCode, 400);
  assert.strictEqual(db.bookings[0].payment_status, 'processing');
});

test('webhook: muokattu body ei läpäise alkuperäistä allekirjoitusta', async () => {
  const db = setup([processing()]);
  const evt = piEvt('payment_intent.succeeded', 'pi_1');
  const tampered = JSON.stringify(evt).replace('"amount":8000', '"amount":1');
  const r = await hook(evt, { header: sign(JSON.stringify(evt)), rawOverride: tampered });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(db.bookings[0].payment_status, 'processing');
});

test('webhook: vanha aikaleima hylätään (replay-suoja)', async () => {
  const db = setup([processing()]);
  const r = await hook(piEvt('payment_intent.succeeded', 'pi_1'), { sigOpts: { t: Math.floor(Date.now() / 1000) - 3600 } });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(db.bookings[0].payment_status, 'processing');
});

test('webhook: succeeded merkitsee varauksen maksetuksi ja tallentaa summan', async () => {
  const db = setup([processing()]);
  const r = await hook(piEvt('payment_intent.succeeded', 'pi_1'));
  assert.strictEqual(r.statusCode, 200);
  const b = db.bookings[0];
  assert.strictEqual(b.payment_status, 'paid');
  assert.strictEqual(b.amount_paid_cents, 8000);
  assert.ok(b.paid_at);
});

test('webhook: base64-koodattu body toimii (Netlify)', async () => {
  const db = setup([processing()]);
  const evt = piEvt('payment_intent.succeeded', 'pi_1');
  const r = await hook(evt, { b64: true, header: sign(JSON.stringify(evt)) });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(db.bookings[0].payment_status, 'paid');
});

test('webhook: sama tapahtuma kahdesti (Stripen uudelleenlähetys) ei tuplaa kirjausta eikä hyvitä', async () => {
  const db = setup([processing()]);
  const evt = piEvt('payment_intent.succeeded', 'pi_1');
  await hook(evt);
  const paidAt = db.bookings[0].paid_at;
  const r = await hook(evt);
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(db.bookings[0].paid_at, paidAt);
  assert.strictEqual(stripeCalls.refundsCreate.length, 0);
});

test('webhook: tuntematon PaymentIntent kuitataan 200 ilman muutoksia', async () => {
  const db = setup([processing()]);
  const r = await hook(piEvt('payment_intent.succeeded', 'pi_unknown'));
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(db.bookings[0].payment_status, 'processing');
});

test('webhook: maksu onnistui vaikka varaus ehdittiin perua -> koko maksu hyvitetään (kerran)', async () => {
  const db = setup([processing({ status: 'cancelled' })]);
  const evt = piEvt('payment_intent.succeeded', 'pi_1');
  const r = await hook(evt);
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(stripeCalls.refundsCreate.length, 1);
  const rc = stripeCalls.refundsCreate[0];
  assert.strictEqual(rc.params.payment_intent, 'pi_1');
  assert.strictEqual(rc.params.reverse_transfer, true);
  assert.strictEqual(rc.params.refund_application_fee, true);
  assert.strictEqual(rc.opts.idempotencyKey, 'refund-b1');
  assert.strictEqual(db.bookings[0].payment_status, 'refunded');
  await hook(evt); // uudelleenlähetys
  assert.strictEqual(stripeCalls.refundsCreate.length, 1);
});

test('webhook: hyvityksen epäonnistuminen palauttaa 500, jotta Stripe yrittää uudelleen', async () => {
  const db = setup([processing({ status: 'cancelled' })]);
  stripeBehavior.refundFails = true;
  const r = await hook(piEvt('payment_intent.succeeded', 'pi_1'));
  assert.strictEqual(r.statusCode, 500);
  assert.strictEqual(db.bookings[0].payment_status, 'refund_failed');
  stripeBehavior.refundFails = false;
  assert.strictEqual((await hook(piEvt('payment_intent.succeeded', 'pi_1'))).statusCode, 200); // retry hyvittää
  assert.strictEqual(db.bookings[0].payment_status, 'refunded');
});

test('webhook: payment_failed merkitsee vain käsittelyssä olevan maksun epäonnistuneeksi, ei maksettua', async () => {
  let db = setup([processing()]);
  await hook(piEvt('payment_intent.payment_failed', 'pi_1'));
  assert.strictEqual(db.bookings[0].payment_status, 'failed');
  db = setup([booking({ payment_status: 'paid', payment_intent_id: 'pi_1' })]);
  await hook(piEvt('payment_intent.payment_failed', 'pi_1'));
  assert.strictEqual(db.bookings[0].payment_status, 'paid');
});

test('webhook: charge.refunded (koko) -> refunded, osittainen hyvitys ohitetaan', async () => {
  let db = setup([booking({ payment_status: 'paid', payment_intent_id: 'pi_1' })]);
  await hook({ id: 'evt_a', type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1', refunded: false } } });
  assert.strictEqual(db.bookings[0].payment_status, 'paid');
  await hook({ id: 'evt_b', type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1', refunded: true } } });
  assert.strictEqual(db.bookings[0].payment_status, 'refunded');
  assert.ok(db.bookings[0].refunded_at);
});

test('webhook: GET hylätään (405) ja tuntematon tapahtumatyyppi kuitataan', async () => {
  setup([processing()]);
  assert.strictEqual((await load('stripe-webhook.js').handler({ httpMethod: 'GET', headers: {} })).statusCode, 405);
  assert.strictEqual((await hook({ id: 'e', type: 'customer.created', data: { object: { id: 'cus_1' } } })).statusCode, 200);
});
