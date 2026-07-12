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

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

// Called by getjust.fi after creating a partner row, to set up Stripe Connect and return an onboarding URL.
// Body: { email, return_url?, refresh_url? }
// Returns: { ok: true, onboarding_url } or { ok: true, already_connected: true } if Stripe already set up.
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: JSON.stringify({ ok: false, error: 'Method not allowed' }) };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Invalid JSON' }) }; }

  const { email, return_url, refresh_url } = body;
  if (!email) return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'email required' }) };

  // Look up partner row
  const pRes = await supaFetch(`/rest/v1/partners?email=eq.${encodeURIComponent(email)}&select=id,email,company_name,stripe_account_id`);
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner) return { statusCode: 404, headers: CORS, body: JSON.stringify({ ok: false, error: 'Partner not found. Register first.' }) };

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  let stripeAccountId = partner.stripe_account_id;

  // Create Stripe Express account if not yet linked
  if (!stripeAccountId) {
    const account = await stripe.accounts.create({
      type: 'express',
      country: 'FI',
      email: partner.email,
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      business_type: 'individual',
      metadata: { partner_id: String(partner.id) },
    });
    stripeAccountId = account.id;
    await supaFetch(`/rest/v1/partners?id=eq.${partner.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ stripe_account_id: stripeAccountId }),
    });
  }

  const baseUrl = event.headers.origin || 'https://getjust.fi';
  const accountLink = await stripe.accountLinks.create({
    account: stripeAccountId,
    refresh_url:  refresh_url  || `${baseUrl}/?stripe=refresh`,
    return_url:   return_url   || `${baseUrl}/?stripe=success`,
    type: 'account_onboarding',
  });

  return {
    statusCode: 200, headers: CORS,
    body: JSON.stringify({ ok: true, onboarding_url: accountLink.url }),
  };
};
