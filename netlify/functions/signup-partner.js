const Stripe = require('stripe');
const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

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

async function geocodeCity(city) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city + ', Finland')}&format=json&limit=1&countrycodes=fi`;
  const res = await fetch(url, { headers: { 'User-Agent': 'justapp.fi/1.0' } });
  const data = await res.json();
  if (data && data[0]) return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
  return { lat: null, lng: null };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

const REQUIRED = ['email', 'password', 'company_name', 'city'];

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: JSON.stringify({ ok: false, error: 'Method not allowed' }) };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Invalid JSON' }) }; }

  const missing = REQUIRED.filter(f => !body[f]);
  if (missing.length) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: `Missing required fields: ${missing.join(', ')}` }) };
  }

  const { email, password, company_name, contact_name, phone, city, service_radius_km, service_category } = body;

  if (password.length < 8) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Salasanan on oltava vähintään 8 merkkiä.' }) };
  }

  // 1. Check if email already registered as a partner
  const existRes = await supaFetch(`/rest/v1/partners?email=eq.${encodeURIComponent(email)}&select=id`);
  const existData = await existRes.json();
  if (Array.isArray(existData) && existData.length > 0) {
    return { statusCode: 409, headers: CORS, body: JSON.stringify({ ok: false, error: 'Tällä sähköpostilla on jo tekijätili.' }) };
  }

  // 2. Create Supabase auth user (admin API, email pre-confirmed)
  const authRes = await supaFetch('/auth/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const authData = await authRes.json();
  if (!authRes.ok) {
    const msg = authData?.msg || authData?.message || 'Tilin luonti epäonnistui.';
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: msg }) };
  }
  const userId = authData.id;

  // 3. Geocode city → lat/lng
  const { lat, lng } = await geocodeCity(city);

  // 4. Insert partners row
  const partnerRes = await supaFetch('/rest/v1/partners', {
    method: 'POST',
    body: JSON.stringify({
      email,
      company_name,
      contact_name: contact_name || company_name,
      phone: phone || null,
      city,
      home_base_lat: lat,
      home_base_lng: lng,
      service_radius_km: service_radius_km ? parseInt(service_radius_km, 10) : 30,
      service_category: service_category || null,
      active: true,
      subscription_tier: 'free',
    }),
  });
  const partnerData = await partnerRes.json();
  if (!partnerRes.ok) {
    // Roll back auth user on partner insert failure
    await supaFetch(`/auth/v1/admin/users/${userId}`, { method: 'DELETE' });
    const row = Array.isArray(partnerData) ? partnerData[0] : partnerData;
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ ok: false, error: row?.message || 'Partnerin lisäys epäonnistui.' }) };
  }
  const partner = Array.isArray(partnerData) ? partnerData[0] : partnerData;

  // 5. Create Stripe Express account
  let stripeAccountId = null;
  let onboardingUrl = null;
  try {
    const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
    const account = await stripe.accounts.create({
      type: 'express',
      country: 'FI',
      email,
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      business_type: 'individual',
      metadata: { partner_id: String(partner.id) },
    });
    stripeAccountId = account.id;

    // Save stripe_account_id
    await supaFetch(`/rest/v1/partners?id=eq.${partner.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ stripe_account_id: stripeAccountId }),
    });

    // 6. Create onboarding link
    const baseUrl = event.headers.origin || 'https://justapp.fi';
    const accountLink = await stripe.accountLinks.create({
      account: stripeAccountId,
      refresh_url:  `${baseUrl}/?partner=refresh`,
      return_url:   `${baseUrl}/?partner=onboarded`,
      type: 'account_onboarding',
    });
    onboardingUrl = accountLink.url;
  } catch (stripeErr) {
    // Stripe failure is non-fatal — partner can complete onboarding later from the partner tab
    console.error('Stripe setup failed:', stripeErr.message);
  }

  return {
    statusCode: 201, headers: CORS,
    body: JSON.stringify({
      ok: true,
      partner_id: partner.id,
      onboarding_url: onboardingUrl,
      stripe_skipped: !onboardingUrl,
    }),
  };
};
