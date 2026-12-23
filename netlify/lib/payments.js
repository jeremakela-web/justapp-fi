'use strict';
// Jaetut maksuapurit: Supabase-kutsu (palvelinavaimella) ja hyvityksen teko.
const { SUPA_URL } = require('./security');

const REFUND_WINDOW_HOURS = 24; // Maksuton peruminen vähintään näin kauan ennen alkua (päätös 20.12.2026)

async function supa(path, options = {}) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${SUPA_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(options.headers || {}),
    },
  });
}

const enc = encodeURIComponent;

// Hyvittää koko maksun asiakkaalle (myös alustan provisio ja tekijälle siirretty osuus palautetaan).
// Idempotentti: sama varaus -> sama Stripe-idempotenssiavain, eikä ehdollinen päivitys kirjaa kahdesti.
async function refundBooking(stripe, booking) {
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: booking.payment_intent_id, reverse_transfer: true, refund_application_fee: true },
      { idempotencyKey: `refund-${booking.id}` }
    );
    await supa(`bookings?id=eq.${enc(booking.id)}&payment_status=in.(paid,refund_failed)`, {
      method: 'PATCH',
      body: JSON.stringify({ payment_status: 'refunded', refund_id: refund.id, refunded_at: new Date().toISOString() }),
    });
    return { status: 'refunded', refund_id: refund.id };
  } catch (e) {
    await supa(`bookings?id=eq.${enc(booking.id)}&payment_status=eq.paid`, {
      method: 'PATCH',
      body: JSON.stringify({ payment_status: 'refund_failed' }),
    }).catch(() => {});
    console.error('refund failed for booking', booking.id, e && e.message);
    return { status: 'failed' };
  }
}

module.exports = { supa, enc, refundBooking, REFUND_WINDOW_HOURS };
