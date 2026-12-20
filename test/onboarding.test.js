'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { call, installFetch, freshDb, stripeCalls } = require('./helpers');

function reset() {
  const db = freshDb();
  installFetch(db);
  stripeCalls.accountsCreate.length = 0;
  stripeCalls.accountLinksCreate.length = 0;
  return db;
}
const GJ = { origin: 'https://getjust.fi' };
const bearer = (t) => ({ ...GJ, authorization: 'Bearer ' + t });
const parse = (r) => JSON.parse(r.body || '{}');

test('setup-partner-stripe: kutsu ilman kirjautumista hylätään (401)', async () => {
  reset();
  const r = await call('setup-partner-stripe', { headers: GJ, body: { partnerId: 1, email: 'a@example.fi' } });
  assert.strictEqual(r.statusCode, 401);
  assert.strictEqual(stripeCalls.accountsCreate.length, 0);
  assert.strictEqual(stripeCalls.accountLinksCreate.length, 0);
});

test('setup-partner-stripe: väärä token hylätään (401)', async () => {
  reset();
  const r = await call('setup-partner-stripe', { headers: bearer('tok-nope'), body: { partnerId: 1 } });
  assert.strictEqual(r.statusCode, 401);
});

test('setup-partner-stripe: toisen partnerin id:llä ei saa linkkiä (403)', async () => {
  reset();
  // Käyttäjä A yrittää partneri 2:n (B) onboardingia
  const r = await call('setup-partner-stripe', { headers: bearer('tok-A'), body: { partnerId: 2 } });
  assert.strictEqual(r.statusCode, 403);
  assert.strictEqual(stripeCalls.accountLinksCreate.length, 0);
});

test('setup-partner-stripe: rekisteröintivirta (oma token + oma partnerId) läpäisee ja palauttaa url:n', async () => {
  const db = reset();
  const r = await call('setup-partner-stripe', {
    headers: bearer('tok-A'),
    body: {
      partnerId: 1,
      return_url: 'https://getjust.fi/liity-tekijaksi?stripe=success',
      refresh_url: 'https://getjust.fi/liity-tekijaksi?stripe=refresh',
    },
  });
  assert.strictEqual(r.statusCode, 200);
  assert.match(parse(r).url, /^https:\/\/connect\.stripe\.test\//);
  assert.strictEqual(stripeCalls.accountsCreate.length, 1);
  assert.strictEqual(stripeCalls.accountsCreate[0].opts.idempotencyKey, 'partner-account-1');
  assert.strictEqual(db.partners[0].stripe_account_id, 'acct_new_1');
  assert.strictEqual(stripeCalls.accountLinksCreate[0].return_url, 'https://getjust.fi/liity-tekijaksi?stripe=success');
});

test('setup-partner-stripe: vieras return_url/refresh_url korvataan omalla oletuksella', async () => {
  reset();
  const r = await call('setup-partner-stripe', {
    headers: bearer('tok-A'),
    body: { return_url: 'https://evil.example/steal', refresh_url: 'https://getjust.fi.evil.example/x' },
  });
  assert.strictEqual(r.statusCode, 200);
  const link = stripeCalls.accountLinksCreate[0];
  assert.ok(link.return_url.startsWith('https://getjust.fi/'), link.return_url);
  assert.ok(link.refresh_url.startsWith('https://getjust.fi/'), link.refresh_url);
});

test('setup-partner-stripe: vieras Origin-header ei ohjaa paluuosoitetta', async () => {
  reset();
  const r = await call('setup-partner-stripe', { headers: { origin: 'https://evil.example', authorization: 'Bearer tok-A' }, body: {} });
  assert.strictEqual(r.statusCode, 200);
  assert.ok(stripeCalls.accountLinksCreate[0].return_url.startsWith('https://getjust.fi/'));
  assert.strictEqual(r.headers['Access-Control-Allow-Origin'], undefined);
});

test('create-onboarding-link: toisen partnerin partner_id ei anna linkkiä (403)', async () => {
  reset();
  const r = await call('create-onboarding-link', { headers: bearer('tok-A'), body: { partner_id: 2 } });
  assert.strictEqual(r.statusCode, 403);
  assert.strictEqual(stripeCalls.accountLinksCreate.length, 0);
});

test('create-onboarding-link: oma partneri toimii, vieras return_url korvataan', async () => {
  const db = reset();
  db.partners[0].stripe_account_id = 'acct_A';
  const r = await call('create-onboarding-link', { headers: bearer('tok-A'), body: { return_url: 'https://evil.example/' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(stripeCalls.accountLinksCreate[0].account, 'acct_A');
  assert.strictEqual(stripeCalls.accountLinksCreate[0].return_url, 'https://justapp.fi/?stripe=success');
});

test('create-connect-account: toisen partnerin id:llä ei paljasteta account_id:tä (403)', async () => {
  reset();
  const r = await call('create-connect-account', { headers: bearer('tok-A'), body: { partner_id: 2 } });
  assert.strictEqual(r.statusCode, 403);
  assert.ok(!/acct_B/.test(r.body), 'vieras account_id vuoti vastaukseen');
});

test('create-connect-account: omistaja saa oman account_id:nsä', async () => {
  reset();
  const r = await call('create-connect-account', { headers: bearer('tok-B'), body: {} });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(parse(r).account_id, 'acct_B');
});

test('vanha rivi ilman user_id:tä: vain vahvistetulla sähköpostilla', async () => {
  reset();
  const unconfirmed = await call('create-connect-account', { headers: bearer('tok-legacy-unconfirmed'), body: {} });
  assert.strictEqual(unconfirmed.statusCode, 404);
  const confirmed = await call('create-connect-account', { headers: bearer('tok-legacy'), body: {} });
  assert.strictEqual(confirmed.statusCode, 200);
});

test('get-partners: virheen sisältöä ei välitetä asiakkaalle', async () => {
  reset();
  global.fetch = async () => ({ ok: false, status: 500, text: async () => 'SECRET INTERNAL DETAIL', json: async () => ({}) });
  const r = await call('get-partners', { method: 'GET', headers: GJ, query: { category: 'x' } });
  assert.ok(!/SECRET INTERNAL/.test(r.body));
  assert.ok(r.statusCode >= 500);
});
