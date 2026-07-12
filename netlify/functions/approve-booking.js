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

  const { booking_id } = body;
  if (!booking_id) return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: 'booking_id required' }) };

  // Verify the calling user is a partner (by email)
  const pRes = await supaFetch(
    `/rest/v1/partners?email=eq.${encodeURIComponent(user.email)}&select=id`
  );
  const pData = await pRes.json();
  const partner = Array.isArray(pData) ? pData[0] : null;
  if (!partner) return { statusCode: 403, headers: CORS, body: JSON.stringify({ ok: false, error: 'Not a partner account' }) };

  // Verify this booking belongs to this partner and is pending
  const bRes = await supaFetch(
    `/rest/v1/bookings?id=eq.${booking_id}&provider_id=eq.${partner.id}&select=id,status`
  );
  const bData = await bRes.json();
  const booking = Array.isArray(bData) ? bData[0] : null;
  if (!booking) return { statusCode: 404, headers: CORS, body: JSON.stringify({ ok: false, error: 'Booking not found or not assigned to you' }) };
  if (booking.status !== 'pending') return { statusCode: 400, headers: CORS, body: JSON.stringify({ ok: false, error: `Booking is already ${booking.status}` }) };

  // Confirm the booking
  const upRes = await supaFetch(
    `/rest/v1/bookings?id=eq.${booking_id}&provider_id=eq.${partner.id}`,
    { method: 'PATCH', body: JSON.stringify({ status: 'confirmed' }) }
  );
  const upData = await upRes.json();

  if (!upRes.ok) {
    const row = Array.isArray(upData) ? upData[0] : upData;
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ ok: false, error: row?.message || 'Update failed' }) };
  }

  const updated = Array.isArray(upData) ? upData[0] : upData;
  return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, booking: updated }) };
};
