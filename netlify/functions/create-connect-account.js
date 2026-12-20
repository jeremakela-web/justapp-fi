const Stripe = require('stripe');
const { SUPA_URL, corsFor, verifyUser, findOwnPartner } = require('../lib/security');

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

const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';

exports.handler = async (event) => {
  const CORS = corsFor(event, CORS_ALLOW_HEADERS);
  const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });

  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'Method not allowed' });

  const user = await verifyUser((event.headers || {}).authorization || (event.headers || {}).Authorization);
  if (!user) return json(401, { ok: false, error: 'Unauthorized' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return json(400, { ok: false, error: 'Invalid JSON' }); }

  // Partneri johdetaan kirjautuneesta käyttäjästä. Pyynnön partner_id on vain
  // johdonmukaisuustarkistus: jos se ei ole käyttäjän oma -> 403.
  const partner = await findOwnPartner(supaFetch, user, 'id,email,company_name,stripe_account_id');
  if (!partner) return json(404, { ok: false, error: 'Partner not found' });
  if (body.partner_id !== undefined && body.partner_id !== null && String(body.partner_id) !== String(partner.id)) {
    return json(403, { ok: false, error: 'Forbidden' });
  }

  if (partner.stripe_account_id) {
    return json(200, { ok: true, account_id: partner.stripe_account_id, already_exists: true });
  }

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  let account;
  try {
    account = await stripe.accounts.create(
      {
        type: 'express',
        country: 'FI',
        email: partner.email || user.email,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_type: 'individual',
        metadata: { partner_id: String(partner.id) },
      },
      { idempotencyKey: `partner-account-${partner.id}` }
    );
  } catch (err) {
    console.error('create-connect-account: Stripe error', err && err.type);
    return json(502, { ok: false, error: 'Stripe account creation failed' });
  }

  const upRes = await supaFetch(`/rest/v1/partners?id=eq.${encodeURIComponent(partner.id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ stripe_account_id: account.id }),
  });
  if (!upRes.ok) return json(500, { ok: false, error: 'Failed to save stripe_account_id' });

  return json(200, { ok: true, account_id: account.id });
};
