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

// Called by getjust.fi after partner registration to set up Stripe Connect.
// Body: { partnerId, email } — looks up by partnerId if provided, otherwise by email.
// Returns: { url } on success (getjust.fi does `window.location.href = d.url`).
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON' }) }; }

  const { partnerId, email } = body;
  if (!partnerId && !email) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'partnerId or email required' }) };
  }

  // Look up partner row by ID if provided, otherwise by email
  const pQuery = partnerId
    ? `/rest/v1/partners?id=eq.${encodeURIComponent(partnerId)}&select=id,email,stripe_account_id`
    : `/rest/v1/partners?email=eq.${encodeURIComponent(email)}&select=id,email,stripe_account_id`;

  const pRes = await supaFetch(pQuery);
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner) {
    return { statusCode: 404, headers: CORS, body: JSON.stringify({ error: 'Partner not found' }) };
  }

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  let stripeAccountId = partner.stripe_account_id;

  // Create Stripe Express account if not yet linked
  if (!stripeAccountId) {
    let account;
    try {
      account = await stripe.accounts.create({
        type: 'express',
        country: 'FI',
        email: partner.email,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_type: 'individual',
        metadata: { partner_id: String(partner.id) },
      });
    } catch (err) {
      return { statusCode: 502, headers: CORS, body: JSON.stringify({ error: 'Stripe account creation failed: ' + err.message }) };
    }

    stripeAccountId = account.id;
    const upRes = await supaFetch(`/rest/v1/partners?id=eq.${partner.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ stripe_account_id: stripeAccountId }),
    });
    if (!upRes.ok) {
      return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Failed to save stripe_account_id' }) };
    }
  }

  // Generate onboarding link
  let accountLink;
  try {
    const baseUrl = event.headers.origin || 'https://getjust.fi';
    accountLink = await stripe.accountLinks.create({
      account: stripeAccountId,
      refresh_url: `${baseUrl}/?stripe=refresh`,
      return_url:  `${baseUrl}/?stripe=success`,
      type: 'account_onboarding',
    });
  } catch (err) {
    return { statusCode: 502, headers: CORS, body: JSON.stringify({ error: 'Stripe onboarding link failed: ' + err.message }) };
  }

  return {
    statusCode: 200, headers: CORS,
    body: JSON.stringify({ url: accountLink.url }),
  };
};
