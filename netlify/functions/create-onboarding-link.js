const Stripe = require('stripe');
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

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: JSON.stringify({ ok: false, error: 'Method not allowed' }) };

  const user = await verifyUser(event.headers.authorization);
  if (!user) return { statusCode: 401, headers: CORS, body: JSON.stringify({ ok: false, error: 'Unauthorized' }) };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Invalid JSON' }) }; }

  const { partner_id, return_url, refresh_url } = body;

  // Resolve partner: by explicit partner_id or by calling user's email
  const pQuery = partner_id
    ? `/rest/v1/partners?id=eq.${partner_id}&select=id,stripe_account_id`
    : `/rest/v1/partners?email=eq.${encodeURIComponent(user.email)}&select=id,stripe_account_id`;

  const pRes = await supaFetch(pQuery);
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner || !partner.stripe_account_id) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'Partner has no Stripe account. Call create-connect-account first.' }) };
  }

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  const accountLink = await stripe.accountLinks.create({
    account: partner.stripe_account_id,
    refresh_url: refresh_url || 'https://justapp.fi/?stripe=refresh',
    return_url:  return_url  || 'https://justapp.fi/?stripe=success',
    type: 'account_onboarding',
  });

  return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, url: accountLink.url }) };
};
