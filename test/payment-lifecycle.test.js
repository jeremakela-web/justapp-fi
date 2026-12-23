'use strict';
// Maksu vaihe 1: kaksoismaksun esto (atominen varaus), jatkaminen, virhetilanteet.
const test = require('node:test');
const assert = require('node:assert');
const { call, stripeCalls, stripeBehavior } = require('./helpers');
const { setup, booking, H } = require('./lifecycle-helpers');

const pay = (id = 'b1', tok = 'tok-C') => call('create-payment-intent.js', { headers: H(tok), body: { booking_id: id } });
const parse = (r) => JSON.parse(r.body);

test('maksu: onnistunut aloitus varaa varauksen (processing) ja tallentaa PaymentIntentin id:n', async () => {
  const db = setup();
  const r = await pay();
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(db.bookings[0].payment_status, 'processing');
  assert.strictEqual(db.bookings[0].payment_intent_id, parse(r).payment_intent_id);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 1);
});

test('maksu: kaksi samanaikaista pyyntöä – vain yksi PaymentIntent luodaan', async () => {
  const db = setup();
  const [a, b] = await Promise.all([pay(), pay()]);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 1, 'luotiin useampi PaymentIntent');
  const codes = [a.statusCode, b.statusCode].sort();
  assert.ok(codes.includes(200), 'kumpikaan ei onnistunut');
  const other = [a, b].find((x) => x.statusCode !== 200 || parse(x).resumed);
  assert.ok(other && (other.statusCode === 409 || parse(other).resumed === true));
  assert.strictEqual(db.bookings[0].payment_status, 'processing');
});

test('maksu: jo maksettua varausta ei voi maksaa uudelleen (409, ei uutta PaymentIntentiä)', async () => {
  setup([booking({ payment_status: 'paid', payment_intent_id: 'pi_x' })]);
  const r = await pay();
  assert.strictEqual(r.statusCode, 409);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
});

test('maksu: hyvitettyä varausta ei voi maksaa uudelleen (409)', async () => {
  setup([booking({ payment_status: 'refunded', payment_intent_id: 'pi_x' })]);
  assert.strictEqual((await pay()).statusCode, 409);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
});

test('maksu: kesken oleva maksu jatkuu samalla PaymentIntentillä (ikkuna suljettu ja avattu uudelleen)', async () => {
  const db = setup([booking({ payment_status: 'processing', payment_intent_id: 'pi_open' })]);
  const r = await pay();
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(parse(r).resumed, true);
  assert.strictEqual(parse(r).payment_intent_id, 'pi_open');
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
  assert.strictEqual(db.bookings[0].payment_intent_id, 'pi_open');
});

test('maksu: kesken oleva PaymentIntent jolla eri summa tai tila ei jatku (409)', async () => {
  setup([booking({ payment_status: 'processing', payment_intent_id: 'pi_open' })]);
  stripeBehavior.existingPi = { id: 'pi_open', status: 'succeeded', amount: 8000, client_secret: 'x' };
  assert.strictEqual((await pay()).statusCode, 409);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
});

test('maksu: Stripe-virhe vapauttaa varauksen takaisin maksettavaksi (unpaid) ja palauttaa 502', async () => {
  const db = setup();
  stripeBehavior.createFails = true;
  const r = await pay();
  assert.strictEqual(r.statusCode, 502);
  assert.strictEqual(db.bookings[0].payment_status, 'unpaid');
  assert.strictEqual(db.bookings[0].payment_intent_id, null);
  stripeBehavior.createFails = false;
  assert.strictEqual((await pay()).statusCode, 200); // uusi yritys onnistuu
});

test('maksu: epäonnistuneen maksun (failed) jälkeen uusi yritys sallitaan ja idempotenssiavain vaihtuu', async () => {
  setup([booking({ payment_status: 'failed', payment_intent_id: 'pi_old' })]);
  const r = await pay();
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(stripeCalls.paymentIntentsCreate[0].opts.idempotencyKey, 'booking-b1-8000-pi_old');
});

test('maksu: toisen käyttäjän varausta ei voi varata maksuun, eikä sen tila muutu', async () => {
  const db = setup();
  const r = await pay('b1', 'tok-X');
  assert.strictEqual(r.statusCode, 404);
  assert.strictEqual(db.bookings[0].payment_status, 'unpaid');
});

test('maksu: hinnan muutos kesken (agreed_price_cents ei täsmää varaukseen) ei läpäise varausta', async () => {
  const db = setup();
  // Simuloidaan kilpailutilanne: hinta vaihtuu GET:n jälkeen mutta ennen varausta.
  const real = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if ((opts.method || 'GET') === 'PATCH') db.bookings[0].agreed_price_cents = 9999;
    return real(url, opts);
  };
  const r = await pay();
  assert.strictEqual(r.statusCode, 409);
  assert.strictEqual(stripeCalls.paymentIntentsCreate.length, 0);
});
