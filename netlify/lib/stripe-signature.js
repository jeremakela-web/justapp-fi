'use strict';
// Stripe-webhookin allekirjoituksen tarkistus (Stripen dokumentoima skeema):
//   Stripe-Signature: t=<unix>,v1=<hmac_sha256(secret, `${t}.${rawBody}`)>[,v1=...]
// Tarkistus tehdään RAAKAA bodya vasten, vakioaikaisella vertailulla ja 5 min aikarajalla (replay-suoja).
const crypto = require('crypto');

function verifyStripeSignature(rawBody, header, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!secret || !header) return false;
  if (!(typeof rawBody === 'string' || Buffer.isBuffer(rawBody))) return false;
  const parts = String(header).split(',').map((s) => s.trim().split('='));
  const tPart = parts.find((p) => p[0] === 't');
  const t = tPart && tPart[1];
  const sigs = parts.filter((p) => p[0] === 'v1' && p[1]).map((p) => p[1]);
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(t + '.').update(rawBody).digest();
  return sigs.some((s) => {
    if (!/^[0-9a-fA-F]{64}$/.test(s)) return false;
    return crypto.timingSafeEqual(Buffer.from(s, 'hex'), expected);
  });
}

module.exports = { verifyStripeSignature };
