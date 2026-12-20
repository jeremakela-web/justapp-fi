const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

async function supaFetch(path) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${SUPA_URL}${path}`, {
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
  });
}

const { corsFor } = require('../lib/security');
const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';

exports.handler = async (event) => {
  const CORS = corsFor(event, CORS_ALLOW_HEADERS);
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };

  const category = (event.queryStringParameters || {}).category;
  if (!category || category.length > 100) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'category required' }) };

  const res = await supaFetch(
    `/rest/v1/partners?service_category=eq.${encodeURIComponent(category)}&active=eq.true` +
    // id säilytetään: SPA tarvitsee sen varauksen provider_id:ksi. Onboarding-rajapinnat eivät
    // enää luota partner_id:hen (partneri johdetaan istunnosta), joten id:n tunteminen ei anna pääsyä.
    `&select=id,company_name,contact_name,city,rating,job_count,bio,bio_en,avatar_url` +
    `&order=rating.desc.nullslast`
  );

  if (!res.ok) {
    // Ei välitetä Supabasen virhesisältöä asiakkaalle
    console.error('get-partners: upstream error', res.status);
    return { statusCode: 502, headers: CORS, body: JSON.stringify({ error: 'Failed to load partners' }) };
  }

  const data = await res.json();
  return { statusCode: 200, headers: CORS, body: JSON.stringify(data) };
};
