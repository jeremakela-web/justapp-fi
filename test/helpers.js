'use strict';
// Testiapurit: mockattu Supabase (global fetch) ja mockattu Stripe. Ei verkkoyhteyttä, ei oikeita avaimia.
const Module = require('module');
const path = require('path');

process.env.SUPABASE_SERVICE_KEY = 'test-service-key-not-real';
process.env.STRIPE_SECRET_KEY = 'sk_test_not_real_mock';

const FUNCTIONS_DIR = process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'netlify', 'functions');

const stripeCalls = { accountsCreate: [], accountLinksCreate: [], paymentIntentsCreate: [], paymentIntentsRetrieve: [], paymentIntentsCancel: [], refundsCreate: [] };
// Säädettävä Stripe-käytös testeissä.
const stripeBehavior = { createFails: false, refundFails: false, existingPi: null };
let _piSeq = 0;

function makeStripe() {
  return function Stripe() {
    return {
      accounts: {
        create: async (params, opts) => {
          stripeCalls.accountsCreate.push({ params, opts });
          return { id: 'acct_new_' + params.metadata.partner_id };
        },
      },
      accountLinks: {
        create: async (params) => {
          stripeCalls.accountLinksCreate.push(params);
          return { url: 'https://connect.stripe.test/onboard/' + params.account };
        },
      },
      paymentIntents: {
        create: async (params, opts) => {
          stripeCalls.paymentIntentsCreate.push({ params, opts });
          if (stripeBehavior.createFails) throw new Error('stripe down');
          const id = 'pi_mock_' + (++_piSeq);
          return { id, client_secret: 'cs_' + id };
        },
        retrieve: async (id) => { stripeCalls.paymentIntentsRetrieve.push(id); return stripeBehavior.existingPi || { id, status: 'requires_payment_method', amount: 8000, client_secret: 'cs_existing_' + id }; },
        cancel: async (id) => { stripeCalls.paymentIntentsCancel.push(id); return { id, status: 'canceled' }; },
      },
      refunds: {
        create: async (params, opts) => {
          stripeCalls.refundsCreate.push({ params, opts });
          if (stripeBehavior.refundFails) throw new Error('refund declined');
          return { id: 're_mock_' + params.payment_intent };
        },
      },
    };
  };
}

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'stripe') return makeStripe();
  return origLoad.apply(this, arguments);
};

const USERS = {
  'tok-A': { id: 'uA', email: 'a@example.fi', email_confirmed_at: '2026-01-01T00:00:00Z' },
  'tok-B': { id: 'uB', email: 'b@example.fi', email_confirmed_at: '2026-01-01T00:00:00Z' },
  'tok-legacy-unconfirmed': { id: 'uL', email: 'legacy@example.fi', email_confirmed_at: null },
  'tok-legacy': { id: 'uL2', email: 'legacy2@example.fi', email_confirmed_at: '2026-01-01T00:00:00Z' },
};

function freshDb() {
  return {
    partners: [
      { id: 1, user_id: 'uA', email: 'a@example.fi', stripe_account_id: null },
      { id: 2, user_id: 'uB', email: 'b@example.fi', stripe_account_id: 'acct_B' },
      { id: 3, user_id: null, email: 'legacy@example.fi', stripe_account_id: null },
      { id: 4, user_id: null, email: 'legacy2@example.fi', stripe_account_id: null },
    ],
  };
}

function installFetch(db) {
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.pathname === '/auth/v1/user') {
      const tok = ((opts.headers || {}).Authorization || '').replace('Bearer ', '');
      return USERS[tok] ? reply(200, USERS[tok]) : reply(401, { msg: 'bad token' });
    }
    if (u.pathname === '/rest/v1/partners') {
      const method = opts.method || 'GET';
      const q = u.searchParams;
      let rows = db.partners.slice();
      if (q.get('user_id')) {
        const v = q.get('user_id');
        rows = v === 'is.null' ? rows.filter((r) => r.user_id == null) : rows.filter((r) => r.user_id === v.replace('eq.', ''));
      }
      if (q.get('id')) rows = rows.filter((r) => String(r.id) === q.get('id').replace('eq.', ''));
      if (q.get('email')) rows = rows.filter((r) => r.email === q.get('email').replace('eq.', ''));
      if (q.get('service_category')) return reply(200, [{ id: 1, company_name: 'X' }]);
      if (method === 'PATCH') {
        const patch = JSON.parse(opts.body);
        rows.forEach((r) => Object.assign(r, patch));
        return reply(200, rows);
      }
      return reply(200, rows);
    }
    return reply(404, {});
  };
}

function load(name) {
  return require(path.join(FUNCTIONS_DIR, name));
}

function call(name, { method = 'POST', headers = {}, body, query } = {}) {
  return load(name).handler({ httpMethod: method, headers, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: query });
}

module.exports = { call, load, installFetch, freshDb, stripeCalls, stripeBehavior, FUNCTIONS_DIR };
