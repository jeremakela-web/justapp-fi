const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

async function verifyUser(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  const res = await fetch(`${SUPA_URL}/auth/v1/user`, {
    headers: { apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return res.json();
}

async function supaFetch(path) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${SUPA_URL}${path}`, {
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
  });
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'GET') return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };

  const user = await verifyUser(event.headers.authorization);
  if (!user) return { statusCode: 401, headers: CORS, body: JSON.stringify({ error: 'Unauthorized' }) };

  // Find partner by email match
  const pRes = await supaFetch(
    `/rest/v1/partners?email=eq.${encodeURIComponent(user.email)}&select=id,company_name,contact_name,stripe_account_id,subscription_tier`
  );
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner) return { statusCode: 404, headers: CORS, body: JSON.stringify({ error: 'No partner account for this email' }) };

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
