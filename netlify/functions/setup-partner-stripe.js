const Stripe = require('stripe');
const { SUPA_URL, corsFor, safeUrl, safeBaseUrl, verifyUser, findOwnPartner } = require('../lib/security');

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

// Kutsutaan getjust.fi:n rekisteröinnin jälkeen Stripe Connect -onboardingin aloittamiseksi.
// Vaatii kirjautuneen käyttäjän Supabase-istuntotokenin (Authorization: Bearer ...).
// Partneri johdetaan TOKENIN käyttäjästä (partners.user_id), ei pyynnöstä.
// Body (valinnainen): { partnerId, return_url, refresh_url }. partnerId on vain
// johdonmukaisuustarkistus: jos se ei vastaa kirjautuneen käyttäjän partneria -> 403.
// Returns: { url }.
exports.handler = async (event) => {
  const CORS = corsFor(event, CORS_ALLOW_HEADERS);
  const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });

  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const user = await verifyUser((event.headers || {}).authorization || (event.headers || {}).Authorization);
  if (!user) return json(401, { error: 'Unauthorized' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return json(400, { error: 'Invalid JSON' }); }

  const partner = await findOwnPartner(supaFetch, user, 'id,email,stripe_account_id');
  if (!partner) return json(404, { error: 'Partner not found' });

  if (body.partnerId !== undefined && body.partnerId !== null && String(body.partnerId) !== String(partner.id)) {
    return json(403, { error: 'Forbidden' });
  }

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  let stripeAccountId = partner.stripe_account_id;

  // Luo Stripe Express -tili, jos sitä ei ole vielä linkitetty
  if (!stripeAccountId) {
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
      console.error('setup-partner-stripe: account creation failed', err && err.type);
      return json(502, { error: 'Stripe account creation failed' });
    }

    stripeAccountId = account.id;
    const upRes = await supaFetch(`/rest/v1/partners?id=eq.${encodeURIComponent(partner.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ stripe_account_id: stripeAccountId }),
    });
    if (!upRes.ok) return json(500, { error: 'Failed to save stripe_account_id' });
  }

  // Onboarding-linkki: paluuosoitteet vain omiin domaineihin
  try {
    const baseUrl = safeBaseUrl(event, 'https://getjust.fi');
    const accountLink = await stripe.accountLinks.create({
      account: stripeAccountId,
      refresh_url: safeUrl(body.refresh_url, `${baseUrl}/?stripe=refresh`),
      return_url: safeUrl(body.return_url, `${baseUrl}/?stripe=success`),
      type: 'account_onboarding',
    });
    return json(200, { url: accountLink.url });
  } catch (err) {
    console.error('setup-partner-stripe: onboarding link failed', err && err.type);
    return json(502, { error: 'Stripe onboarding link failed' });
  }
};
