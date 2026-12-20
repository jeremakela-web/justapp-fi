const Stripe = require('stripe');
const { SUPA_URL, corsFor, safeUrl, verifyUser, findOwnPartner } = require('../lib/security');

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

  const { partner_id, return_url, refresh_url } = body;

  // Partneri johdetaan kirjautuneesta käyttäjästä; partner_id vain johdonmukaisuustarkistus.
  const partner = await findOwnPartner(supaFetch, user, 'id,stripe_account_id');
  if (!partner) return json(404, { ok: false, error: 'Partner not found' });
  if (partner_id !== undefined && partner_id !== null && String(partner_id) !== String(partner.id)) {
    return json(403, { ok: false, error: 'Forbidden' });
  }
  if (!partner.stripe_account_id) {
    return json(400, { ok: false, error: 'Partner has no Stripe account. Call create-connect-account first.' });
  }

  try {
    const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
    const accountLink = await stripe.accountLinks.create({
      account: partner.stripe_account_id,
      refresh_url: safeUrl(refresh_url, 'https://justapp.fi/?stripe=refresh'),
      return_url: safeUrl(return_url, 'https://justapp.fi/?stripe=success'),
      type: 'account_onboarding',
    });
    return json(200, { ok: true, url: accountLink.url });
  } catch (err) {
    console.error('create-onboarding-link: Stripe error', err && err.type);
    return json(502, { ok: false, error: 'Stripe onboarding link failed' });
  }
};
