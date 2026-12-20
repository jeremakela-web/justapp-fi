const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

async function supaFetch(path) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${SUPA_URL}${path}`, {
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
  });
}

const { corsFor, verifyUser, findOwnPartner } = require('../lib/security');
const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';

exports.handler = async (event) => {
  const CORS = corsFor(event, CORS_ALLOW_HEADERS);
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'GET') return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };

  const user = await verifyUser((event.headers || {}).authorization || (event.headers || {}).Authorization);
  if (!user) return { statusCode: 401, headers: CORS, body: JSON.stringify({ error: 'Unauthorized' }) };

  // Partneri johdetaan istunnosta (partners.user_id), ei sähköpostista
  const partner = await findOwnPartner(supaFetch, user, 'id,company_name,contact_name,stripe_account_id,subscription_tier');
  if (!partner) return { statusCode: 404, headers: CORS, body: JSON.stringify({ error: 'No partner account for this user' }) };

  // Fetch bookings for this partner (all non-cancelled)
  const bRes = await supaFetch(
    `/rest/v1/bookings?provider_id=eq.${partner.id}&status=neq.cancelled` +
    `&select=id,service_type,scheduled_at,status,notes,service_address,postal_code,requested_window_start,requested_window_end,route_marginal_cost_km,agreed_price_cents` +
    `&order=scheduled_at.asc`
  );
  const bookings = await bRes.json();

  return {
    statusCode: 200, headers: CORS,
    body: JSON.stringify({ partner, bookings: Array.isArray(bookings) ? bookings : [] }),
  };
};
