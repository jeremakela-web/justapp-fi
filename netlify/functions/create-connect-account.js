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

  const { partner_id } = body;

  // Resolve partner: by explicit partner_id, or by the calling user's email
  let pQuery = partner_id
    ? `/rest/v1/partners?id=eq.${partner_id}&select=id,email,company_name,stripe_account_id`
    : `/rest/v1/partners?email=eq.${encodeURIComponent(user.email)}&select=id,email,company_name,stripe_account_id`;

  const pRes = await supaFetch(pQuery);
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner) return { statusCode: 404, headers: CORS, body: JSON.stringify({ ok: false, error: 'Partner not found' }) };

  if (partner.stripe_account_id) {
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, account_id: partner.stripe_account_id, already_exists: true }) };
  }

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  const account = await stripe.accounts.create({
    type: 'express',
    country: 'FI',
    email: partner.email || user.email,
    capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
    business_type: 'individual',
    metadata: { partner_id: String(partner.id) },
  });

  // Store stripe_account_id in partners table
  const upRes = await supaFetch(`/rest/v1/partners?id=eq.${partner.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ stripe_account_id: account.id }),
  });

  if (!upRes.ok) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ ok: false, error: 'Failed to save stripe_account_id' }) };
  }

  return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, account_id: account.id }) };
};
