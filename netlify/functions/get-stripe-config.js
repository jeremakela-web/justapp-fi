const { corsFor } = require('../lib/security');
const CORS_ALLOW_HEADERS = 'Content-Type';

exports.handler = async (event) => {
  const CORS = corsFor(event, CORS_ALLOW_HEADERS);
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'GET') return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };

  const pk = process.env.STRIPE_PUBLISHABLE_KEY || '';
  return {
    statusCode: 200,
    headers: CORS,
    body: JSON.stringify({ publishable_key: pk }),
  };
};
