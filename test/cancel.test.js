'use strict';
// cancel-booking: tilatarkistus, 24 h hyvityssääntö, idempotenssi.
const test = require('node:test');
const assert = require('node:assert');
const { call, stripeCalls, stripeBehavior } = require('./helpers');
const { setup, booking, FUTURE, H } = require('./lifecycle-helpers');

const cancel = (id = 'b1', tok = 'tok-C') => call('cancel-booking.js', { headers: H(tok), body: { booking_id: id } });
const parse = (r) => JSON.parse(r.body);
const paid = (over) => booking(Object.assign({ payment_status: 'paid', payment_intent_id: 'pi_1' }, over));

test('peruutus: maksamaton varaus peruuntuu ilman hyvitystä', async () => {
  const db = setup([booking({ status: 'pending' })]);
  const r = await cancel();
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(db.bookings[0].status, 'cancelled');
  assert.ok(db.bookings[0].cancelled_at);
  assert.strictEqual(parse(r).refund.status, 'none');
  assert.strictEqual(stripeCalls.refundsCreate.length, 0);
});

test('peruutus: maksettu varaus, alkuun yli 24 h -> koko maksu hyvitetään (provisio ja tekijän osuus takaisin)', async () => {
  const db = setup([paid({ scheduled_at: FUTURE(48) })]);
  const r = await cancel();
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(parse(r).refund.status, 'refunded');
  const rc = stripeCalls.refundsCreate[0];
  assert.strictEqual(rc.params.payment_intent, 'pi_1');
  assert.strictEqual(rc.params.reverse_transfer, true);
  assert.strictEqual(rc.params.refund_application_fee, true);
  assert.strictEqual(rc.opts.idempotencyKey, 'refund-b1');
  assert.strictEqual(db.bookings[0].payment_status, 'refunded');
  assert.strictEqual(db.bookings[0].status, 'cancelled');
});

test('peruutus: maksettu varaus, alkuun alle 24 h -> peruuntuu mutta maksua EI hyvitetä', async () => {
  const db = setup([paid({ scheduled_at: FUTURE(2) })]);
  const r = await cancel();
  assert.strictEqual(r.statusCode, 200);
  assert.deepStrictEqual(parse(r).refund, { status: 'none', reason: 'late_cancellation' });
  assert.strictEqual(stripeCalls.refundsCreate.length, 0);
  assert.strictEqual(db.bookings[0].payment_status, 'paid');
  assert.strictEqual(db.bookings[0].status, 'cancelled');
});

test('peruutus: raja – juuri yli 24 h hyvitetään, juuri alle ei', async () => {
  setup([paid({ scheduled_at: FUTURE(24.05) })]);
  assert.strictEqual(parse(await cancel()).refund.status, 'refunded');
  setup([paid({ scheduled_at: FUTURE(23.95) })]);
  assert.strictEqual(parse(await cancel()).refund.reason, 'late_cancellation');
});

test('peruutus: toinen peruutus ei tee mitään eikä hyvitä kahdesti', async () => {
  const db = setup([paid({ scheduled_at: FUTURE(48) })]);
  await cancel();
  const r2 = await cancel();
  assert.strictEqual(r2.statusCode, 200);
  assert.strictEqual(parse(r2).already_cancelled, true);
  assert.strictEqual(stripeCalls.refundsCreate.length, 1);
  assert.strictEqual(db.bookings[0].payment_status, 'refunded');
});

test('peruutus: valmista (completed) varausta ei voi perua (409), tila ei muutu', async () => {
  const db = setup([booking({ status: 'completed', payment_status: 'paid', payment_intent_id: 'pi_1' })]);
  const r = await cancel();
  assert.strictEqual(r.statusCode, 409);
  assert.strictEqual(db.bookings[0].status, 'completed');
  assert.strictEqual(stripeCalls.refundsCreate.length, 0);
});

test('peruutus: toisen asiakkaan varausta ei voi perua (404) eikä sitä hyvitetä', async () => {
  const db = setup([paid({ scheduled_at: FUTURE(48) })]);
  const r = await cancel('b1', 'tok-X');
  assert.strictEqual(r.statusCode, 404);
  assert.strictEqual(db.bookings[0].status, 'confirmed');
  assert.strictEqual(stripeCalls.refundsCreate.length, 0);
});

test('peruutus: ilman kirjautumista 401', async () => {
  setup();
  assert.strictEqual((await call('cancel-booking.js', { headers: { origin: 'https://justapp.fi' }, body: { booking_id: 'b1' } })).statusCode, 401);
});

test('peruutus: hyvityksen epäonnistuminen – varaus peruttu, tila refund_failed, vastaus kertoo virheestä', async () => {
  const db = setup([paid({ scheduled_at: FUTURE(48) })]);
  stripeBehavior.refundFails = true;
  const r = await cancel();
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(parse(r).refund.status, 'failed');
  assert.strictEqual(db.bookings[0].status, 'cancelled');
  assert.strictEqual(db.bookings[0].payment_status, 'refund_failed');
});

test('peruutus: kesken oleva maksu (processing) -> PaymentIntent yritetään perua', async () => {
  setup([booking({ payment_status: 'processing', payment_intent_id: 'pi_open' })]);
  const r = await cancel();
  assert.strictEqual(r.statusCode, 200);
  assert.deepStrictEqual(stripeCalls.paymentIntentsCancel, ['pi_open']);
});

test('peruutus: puuttuva alkuaika katsotaan hyvityskelpoiseksi', async () => {
  setup([paid({ scheduled_at: null })]);
  assert.strictEqual(parse(await cancel()).refund.status, 'refunded');
});
