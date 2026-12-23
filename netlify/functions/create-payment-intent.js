const Stripe = require('stripe');
const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

// Commission rates by subscription tier
const COMMISSION = { free: 0.12, pro: 0.05, business: 0.02, enterprise: 0 };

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

  // Summaa EI lueta pyynnöstä: asiakkaan selain voisi lähettää mitä tahansa.
  // Veloitettava summa on tekijän varausta hyväksyessä asettama hinta
  // (bookings.agreed_price_cents). Pyynnön mahdollinen amount_cents ohitetaan.
  const { booking_id } = body;
  const currency = 'eur';
  if (!booking_id) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'booking_id required' }) };
  }

  // Fetch booking with provider info
  const bRes = await supaFetch(
    `/rest/v1/bookings?id=eq.${encodeURIComponent(booking_id)}&user_id=eq.${user.id}&select=id,provider_id,status,agreed_price_cents,payment_status,payment_intent_id`
  );
  const bData = await bRes.json();
  const booking = Array.isArray(bData) ? bData[0] : null;
  if (!booking) return { statusCode: 404, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking not found or not yours' }) };
  if (booking.status === 'cancelled') return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Cannot pay for a cancelled booking' }) };

  if (booking.status !== 'confirmed') {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking must be confirmed by the provider before payment' }) };
  }
  if (['paid', 'refunded', 'refund_failed'].includes(booking.payment_status)) {
    return { statusCode: 409, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking is already paid' }) };
  }
  const amount_cents = booking.agreed_price_cents;
  if (!Number.isInteger(amount_cents) || amount_cents < 50) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Provider has not set a price for this booking yet' }) };
  }

  if (!booking.provider_id) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking has no provider assigned' }) };
  }

  // Fetch partner stripe account and subscription tier
  const pRes = await supaFetch(
    `/rest/v1/partners?id=eq.${booking.provider_id}&select=id,stripe_account_id,subscription_tier`
  );
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner || !partner.stripe_account_id) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Provider has not connected a Stripe account' }) };
  }

  const tier = (partner.subscription_tier || 'free').toLowerCase();
  const rate = COMMISSION[tier] ?? COMMISSION.free;
  const application_fee_amount = Math.round(amount_cents * rate);

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  const bid = encodeURIComponent(booking.id);

  // Atominen varaus: vain YKSI pyyntö voi siirtää varauksen tilasta unpaid/failed tilaan processing.
  // Ehdollinen päivitys tapahtuu tietokannassa, joten kaksi samanaikaista maksupyyntöä ei voi molemmat läpäistä.
  const claimRes = await supaFetch(
    `/rest/v1/bookings?id=eq.${bid}&user_id=eq.${user.id}&status=eq.confirmed` +
      `&agreed_price_cents=eq.${amount_cents}&payment_status=in.(unpaid,failed)`,
    { method: 'PATCH', body: JSON.stringify({ payment_status: 'processing' }) }
  );
  const claimData = claimRes.ok ? await claimRes.json() : null;
  const claimed = Array.isArray(claimData) && claimData.length > 0;

  if (!claimed) {
    // Joku muu (tai edellinen yritys) on jo varannut maksun. Jos keskeneräinen PaymentIntent on olemassa
    // ja odottaa korttia, jatketaan sillä (esim. asiakas sulki ikkunan ja avasi sen uudelleen).
    const reRes = await supaFetch(`/rest/v1/bookings?id=eq.${bid}&user_id=eq.${user.id}&select=payment_status,payment_intent_id`);
    const reData = await reRes.json();
    const cur = Array.isArray(reData) ? reData[0] : null;
    if (cur && cur.payment_status === 'processing' && cur.payment_intent_id) {
      try {
        const existing = await stripe.paymentIntents.retrieve(cur.payment_intent_id);
        if (['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(existing.status) &&
            existing.amount === amount_cents) {
          return {
            statusCode: 200, headers: CORS,
            body: JSON.stringify({ ok: true, resumed: true, client_secret: existing.client_secret,
              payment_intent_id: existing.id, amount_cents }),
          };
        }
      } catch (e) { console.error('retrieve PI failed', e && e.message); }
    }
    const done = cur && ['paid', 'refunded', 'refund_failed'].includes(cur.payment_status);
    return { statusCode: 409, headers: CORS,
      body: JSON.stringify({ ok: false, error: done ? 'Booking is already paid' : 'Payment is already in progress' }) };
  }

  const release = () => supaFetch(
    `/rest/v1/bookings?id=eq.${bid}&payment_status=eq.processing`,
    { method: 'PATCH', body: JSON.stringify({ payment_status: 'unpaid' }) }
  ).catch(() => {});

  let paymentIntent;
  try {
    paymentIntent = await stripe.paymentIntents.create({
      amount: amount_cents,
      currency,
      application_fee_amount,
      transfer_data: { destination: partner.stripe_account_id },
      metadata: {
        booking_id: String(booking.id),
        user_id: user.id,
        provider_id: String(booking.provider_id),
        commission_tier: tier,
        commission_rate: String(rate),
      },
    }, {
      // Sama varaus + sama summa + sama edellinen PI palauttaa saman PaymentIntentin, joten
      // uudelleenyritys ei luo toista veloitusta. Edellisen PI:n id mukana, jotta peruttu/epäonnistunut PI
      // ei jää loputtomiin palautumaan samalla avaimella.
      idempotencyKey: `booking-${booking.id}-${amount_cents}-${booking.payment_intent_id || 'first'}`,
    });
  } catch (e) {
    console.error('PI create failed', e && e.message);
    await release();
    return { statusCode: 502, headers: CORS, body: JSON.stringify({ ok: false, error: 'Payment could not be started' }) };
  }

  // PI:n id talteen: webhook yhdistää maksun varaukseen tämän perusteella.
  const saveRes = await supaFetch(`/rest/v1/bookings?id=eq.${bid}&payment_status=eq.processing`,
    { method: 'PATCH', body: JSON.stringify({ payment_intent_id: paymentIntent.id }) });
  const saved = saveRes.ok ? await saveRes.json() : null;
  if (!Array.isArray(saved) || saved.length === 0) {
    try { await stripe.paymentIntents.cancel(paymentIntent.id); } catch (e) { /* best effort */ }
    await release();
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ ok: false, error: 'Payment could not be started' }) };
  }

  return {
    statusCode: 200, headers: CORS,
    body: JSON.stringify({
      ok: true,
      client_secret: paymentIntent.client_secret,
      payment_intent_id: paymentIntent.id,
      amount_cents,
      application_fee_amount,
      commission_rate: rate,
    }),
  };
};
