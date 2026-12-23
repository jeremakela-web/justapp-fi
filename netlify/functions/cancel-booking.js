const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

async function verifyUser(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  const res = await fetch(`${SUPA_URL}/auth/v1/user`, {
    headers: {
      apikey: process.env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) return null;
  return res.json();
}

async function supaFetch(path, options = {}) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${SUPA_URL}${path}`, {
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

const { corsFor } = require('../lib/security');
const { refundBooking, REFUND_WINDOW_HOURS } = require('../lib/payments');
const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';

exports.handler = async (event) => {
  const CORS = corsFor(event, CORS_ALLOW_HEADERS);
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: JSON.stringify({ ok: false, error: 'Method not allowed' }) };

  const user = await verifyUser(event.headers.authorization);
  if (!user) return { statusCode: 401, headers: CORS, body: JSON.stringify({ ok: false, error: 'Unauthorized' }) };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Invalid JSON' }) }; }

  const { booking_id } = body;
  if (!booking_id) return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'booking_id required' }) };

  const bid = encodeURIComponent(booking_id);
  const sel = 'id,user_id,provider_id,status,scheduled_at,payment_status,payment_intent_id,agreed_price_cents';

  // Haku sekä id:llä ETTÄ user_id:llä – asiakas voi perua vain omansa.
  const gRes = await supaFetch(`/rest/v1/bookings?id=eq.${bid}&user_id=eq.${user.id}&select=${sel}`);
  const gData = gRes.ok ? await gRes.json() : null;
  const booking = Array.isArray(gData) ? gData[0] : null;
  if (!booking) return { statusCode: 404, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking not found or not yours' }) };

  // Idempotentti: toinen peruutus ei tee mitään (eikä hyvitä kahdesti).
  if (booking.status === 'cancelled') {
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, already_cancelled: true, booking }) };
  }
  if (!['pending', 'confirmed'].includes(booking.status)) {
    return { statusCode: 409, headers: CORS, body: JSON.stringify({ ok: false, error: 'This booking can no longer be cancelled' }) };
  }

  // Atominen tilasiirtymä: vain jos varaus on yhä pending/confirmed.
  const res = await supaFetch(
    `/rest/v1/bookings?id=eq.${bid}&user_id=eq.${user.id}&status=in.(pending,confirmed)`,
    { method: 'PATCH', body: JSON.stringify({ status: 'cancelled', cancelled_at: new Date().toISOString() }) }
  );
  const data = res.ok ? await res.json() : null;
  if (!res.ok) return { statusCode: 500, headers: CORS, body: JSON.stringify({ ok: false, error: 'Update failed' }) };
  const updated = Array.isArray(data) ? data[0] : null;
  if (!updated) return { statusCode: 409, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking state changed, try again' }) };

  // Hyvityssääntö: maksettu varaus hyvitetään kokonaan, jos alkuun on vähintään REFUND_WINDOW_HOURS tuntia.
  // Myöhemmin peruttua maksua ei hyvitetä. Puuttuva tai tulkitsematon aika katsotaan asiakkaalle edulliseksi.
  const startMs = booking.scheduled_at ? Date.parse(booking.scheduled_at) : NaN;
  const hoursLeft = Number.isFinite(startMs) ? (startMs - Date.now()) / 3600000 : Infinity;
  let refund = { status: 'none' };

  if (booking.payment_status === 'paid') {
    if (hoursLeft >= REFUND_WINDOW_HOURS) {
      const Stripe = require('stripe');
      refund = await refundBooking(Stripe(process.env.STRIPE_SECRET_KEY), booking);
    } else {
      refund = { status: 'none', reason: 'late_cancellation' };
    }
  } else if (booking.payment_status === 'processing' && booking.payment_intent_id) {
    // Maksu on kesken: yritetään perua PaymentIntent. Jos maksu ehtii silti onnistua, webhook hyvittää sen.
    try {
      const Stripe = require('stripe');
      await Stripe(process.env.STRIPE_SECRET_KEY).paymentIntents.cancel(booking.payment_intent_id);
    } catch (e) { /* best effort */ }
  }

  return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, booking: updated, refund }) };
};
