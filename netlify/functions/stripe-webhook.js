'use strict';
// Stripe-webhook: kirjaa maksun lopputuloksen varaukseen. Tämä on ainoa paikka, jossa varaus merkitään maksetuksi
// (selain ei voi väittää maksaneensa). Kutsun tekee Stripe, ei selain -> ei CORS-otsikoita.
//
// Tarvittava ympäristömuuttuja: STRIPE_WEBHOOK_SECRET (Stripe Dashboard -> Developers -> Webhooks -> Signing secret).
// Tilattavat tapahtumat: payment_intent.succeeded, payment_intent.payment_failed, payment_intent.canceled, charge.refunded
// Osoite: https://<sivusto>/.netlify/functions/stripe-webhook
const { verifyStripeSignature } = require('../lib/stripe-signature');
const { supa, enc, refundBooking } = require('../lib/payments');

const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'Method not allowed' });

  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return json(500, { ok: false, error: 'Webhook not configured' }); // suljettu oletuksena

  const headers = event.headers || {};
  const sig = headers['stripe-signature'] || headers['Stripe-Signature'];
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64') : (event.body || '');
  if (!verifyStripeSignature(raw, sig, secret)) return json(400, { ok: false, error: 'Invalid signature' });

  let evt;
  try { evt = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw); }
  catch { return json(400, { ok: false, error: 'Invalid JSON' }); }

  const obj = evt && evt.data && evt.data.object;
  if (!obj) return json(200, { ok: true, ignored: true });

  try {
    switch (evt.type) {
      case 'payment_intent.succeeded': {
        const piId = obj.id;
        const r = await supa(`bookings?payment_intent_id=eq.${enc(piId)}&select=id,status,payment_status,payment_intent_id`);
        const rows = r.ok ? await r.json() : null;
        if (!Array.isArray(rows)) throw new Error('lookup failed');
        const b = rows[0];
        if (!b) return json(200, { ok: true, ignored: 'unknown payment intent' });

        if (['processing', 'unpaid', 'failed'].includes(b.payment_status)) {
          const u = await supa(`bookings?id=eq.${enc(b.id)}&payment_status=in.(processing,unpaid,failed)`, {
            method: 'PATCH',
            body: JSON.stringify({
              payment_status: 'paid', paid_at: new Date().toISOString(),
              amount_paid_cents: Number.isInteger(obj.amount_received) ? obj.amount_received : obj.amount,
            }),
          });
          if (!u.ok) throw new Error('update failed');
          b.payment_status = 'paid';
        }
        // Varaus ehdittiin perua ennen kuin maksu valmistui -> asiakas ei saa jäädä maksajaksi.
        if (b.status === 'cancelled' && ['paid', 'refund_failed'].includes(b.payment_status)) {
          const Stripe = require('stripe');
          const out = await refundBooking(Stripe(process.env.STRIPE_SECRET_KEY), b);
          if (out.status === 'failed') return json(500, { ok: false, error: 'refund failed' }); // Stripe yrittää uudelleen
        }
        return json(200, { ok: true });
      }
      case 'payment_intent.payment_failed':
      case 'payment_intent.canceled': {
        const u = await supa(`bookings?payment_intent_id=eq.${enc(obj.id)}&payment_status=eq.processing`, {
          method: 'PATCH', body: JSON.stringify({ payment_status: 'failed' }),
        });
        if (!u.ok) throw new Error('update failed');
        return json(200, { ok: true });
      }
      case 'charge.refunded': {
        if (obj.refunded !== true || !obj.payment_intent) return json(200, { ok: true, ignored: 'partial refund' });
        const u = await supa(`bookings?payment_intent_id=eq.${enc(obj.payment_intent)}&payment_status=in.(paid,refund_failed)`, {
          method: 'PATCH', body: JSON.stringify({ payment_status: 'refunded', refunded_at: new Date().toISOString() }),
        });
        if (!u.ok) throw new Error('update failed');
        return json(200, { ok: true });
      }
      default:
        return json(200, { ok: true, ignored: evt.type });
    }
  } catch (e) {
    console.error('stripe-webhook error', evt && evt.type, e && e.message);
    return json(500, { ok: false, error: 'Processing failed' }); // Stripe lähettää uudelleen
  }
};
