'use strict';

// Node-only pilot tests. The callable/HTTP wrappers and Firestore transactions
// are stubbed so we can exercise the actual handlers without cloud credentials.
const assert = require('node:assert/strict');
const { test, beforeEach, after } = require('node:test');
const Module = require('node:module');
const core = require('../social_core');
const APP = '1769266224290074';
const CONFIG = '1193410410337969';
const TOKEN = 'fake-meta-token-not-a-real-credential';
const KEY = Buffer.alloc(32, 7).toString('base64url');
const SECRET = 'fake-secret';
const DELETE = Symbol('delete');
const clock = (t) => ({ toMillis: () => t });
class HttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const data = new Map();
const ref = (path) => ({ path, get: async () => ({ data: () => data.get(path) }) });
const database = {
  collection: (collection) => ({ doc: (id) => ref(collection + '/' + id) }),
  async runTransaction(fn) {
    const operations = [];
    const tx = {
      get: async (r) => r.get(),
      create: (r, value) => operations.push(() => {
        if (data.has(r.path)) throw Error('already exists');
        data.set(r.path, value);
      }),
      set: (r, value) => operations.push(() => data.set(r.path, value)),
      delete: (r) => operations.push(() => data.delete(r.path)),
      update: (r, value) => operations.push(() => {
        assert(data.has(r.path));
        const updated = { ...data.get(r.path) };
        for (const [key, val] of Object.entries(value)) {
          if (val === DELETE) delete updated[key];
          else updated[key] = val;
        }
        data.set(r.path, updated);
      }),
    };
    const result = await fn(tx);
    operations.forEach((operation) => operation());
    return result;
  },
};
const originalLoad = Module._load;
const originalFetch = global.fetch;
const pilot = { value: 'tester-a,tester-b' };
let templateFlag = 'false';
let configOverride = CONFIG;
const templateScopes = [
  'ads_management', 'ads_read', 'instagram_manage_messages',
  'instagram_manage_comments', 'instagram_content_publish',
];
Module._load = function(id, ...args) {
  if (id === 'firebase-functions/v2/https') return { onCall: (_, fn) => fn, onRequest: (_, fn) => fn, HttpsError };
  if (id === 'firebase-functions/params') return {
    defineString: (key, { default: value }) => ({
      value: () => ({
        SOCIAL_PILOT_UIDS: pilot.value,
        SOCIAL_ALLOW_TEMPLATE_SCOPES: templateFlag,
        SOCIAL_META_CONFIG_ID: configOverride,
      })[key] ?? value,
    }),
    defineSecret: (key) => ({ value: () => key === 'SOCIAL_TOKEN_KEY' ? KEY : SECRET }),
  };
  if (id === 'firebase-admin/firestore') return {
    getFirestore: (id) => { assert.equal(id, 'social-studio'); return database; },
    Timestamp: { fromMillis: clock, now: () => clock(Date.now()) },
    FieldValue: { delete: () => DELETE },
  };
  return originalLoad.call(this, id, ...args);
};
const handlers = require('../social');
Module._load = originalLoad;
function req(uid, payload) { return { auth: uid ? { uid } : undefined, data: payload }; }
let metaCalls = [];
let extraScopes = [];
let noAssets = false;
let badApp = false;
beforeEach(() => {
  data.clear();
  metaCalls = [];
  extraScopes = [];
  noAssets = false;
  badApp = false;
  pilot.value = 'tester-a,tester-b';
  templateFlag = 'false';
  configOverride = CONFIG;
  global.fetch = async (url, options) => {
    metaCalls.push({ url, options });
    assert.equal(url.hostname, 'graph.facebook.com');
    assert.equal(options.redirect, 'error');
    let body;
    if (url.pathname.endsWith('/oauth/access_token')) {
      assert.equal(url.searchParams.get('client_secret'), SECRET);
      assert.equal(url.searchParams.get('redirect_uri'), core.REDIRECT_URI);
      body = { access_token: TOKEN };
    } else if (url.pathname.endsWith('/debug_token')) {
      assert.equal(options.headers.Authorization, 'Bearer ' + APP + '|' + SECRET);
      body = { data: { app_id: badApp ? '999' : APP, is_valid: true, scopes: ['instagram_basic', ...extraScopes], expires_at: 0 } };
    } else {
      assert(url.pathname.endsWith('/me/assigned_instagram_accounts'));
      assert.equal(options.headers.Authorization, 'Bearer ' + TOKEN);
      assert(url.searchParams.get('appsecret_proof'));
      body = { data: noAssets ? [] : [{ id: '10', username: 'test_shop' }, { id: '20', username: 'second_shop' }] };
    }
    return { ok: true, json: async () => body };
  };
});
after(() => { global.fetch = originalFetch; });

function response() {
  return {
    statusCode: 200, headers: {}, body: '', location: '',
    set(key, val) {
      if (typeof key === 'object') Object.assign(this.headers, key);
      else this.headers[key] = val;
      return this;
    },
    status(n) { this.statusCode = n; return this; },
    type() { return this; },
    send(body) { this.body = body; return this; },
    redirect(n, url) { this.statusCode = n; this.location = url; return this; },
  };
}
async function browser(query, cookie = '', method = 'GET') {
  const res = response();
  await handlers.socialOAuthCallback({ query, method, headers: { cookie } }, res);
  return res;
}
async function start(uid = 'tester-a') {
  const initial = await handlers.startSocialConnection(req(uid));
  const url = new URL(initial.authorizationUrl);
  assert.equal(url.origin + url.pathname, core.REDIRECT_URI);
  const query = Object.fromEntries(url.searchParams);
  return { query, id: query.attempt };
}
async function launch(initial) {
  const res = await browser(initial.query);
  assert.equal(res.statusCode, 302);
  const url = new URL(res.location);
  assert.equal(url.hostname, 'www.facebook.com');
  assert.equal(url.searchParams.get('config_id'), configOverride);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.has('scope'), false);
  assert.equal(url.searchParams.get('redirect_uri'), core.REDIRECT_URI);
  const cookie = res.headers['Set-Cookie'];
  assert(cookie.includes('Secure; HttpOnly; SameSite=Lax'));
  return { state: url.searchParams.get('state'), cookie: cookie.split(';')[0] };
}
async function complete(uid = 'tester-a') {
  const initial = await start(uid);
  const launched = await launch(initial);
  const res = await browser({ state: launched.state, code: 'test-code' }, launched.cookie);
  assert.equal(res.statusCode, 200);
  return { initial, launched };
}

test('non-testers cannot start, confirm or see accounts; signed-out callers denied', async () => {
  assert.deepEqual(await handlers.getSocialAccounts(req('outsider')), { enabled: false, account: null, pending: null });
  await assert.rejects(handlers.startSocialConnection(req('outsider')), { code: 'permission-denied' });
  await assert.rejects(handlers.confirmSocialConnection(req('outsider')), { code: 'permission-denied' });
  await assert.rejects(handlers.getSocialAccounts(req()), { code: 'unauthenticated' });
  assert.equal(data.size, 0);
});
test('launch, verify, discover, confirm and disconnect without leaking credentials', async () => {
  const { initial, launched } = await complete();
  const pending = await handlers.getSocialAccounts(req('tester-a'));
  assert.equal(pending.account, null);
  assert.equal(pending.pending.status, 'ready');
  assert.equal(pending.pending.accounts.length, 2);
  assert(!JSON.stringify(pending).includes(TOKEN));
  assert(!JSON.stringify([...data.values()]).includes(TOKEN));
  assert.equal((await handlers.getSocialAccounts(req('tester-b'))).pending, null);
  await assert.rejects(handlers.confirmSocialConnection(req('tester-b', { attemptId: initial.id, accountId: '10' })), { code: 'failed-precondition' });
  await assert.rejects(handlers.confirmSocialConnection(req('tester-a', { attemptId: initial.id, accountId: '999' })), { code: 'permission-denied' });
  await handlers.confirmSocialConnection(req('tester-a', { attemptId: initial.id, accountId: '10' }));
  const connected = await handlers.getSocialAccounts(req('tester-a'));
  assert.deepEqual(connected.account, { id: '10', username: 'test_shop' });
  assert.equal(connected.pending, null);
  assert(!JSON.stringify(connected).includes('encrypted'));
  assert(!data.has('attempts/' + initial.id));
  assert.equal((await browser({ state: launched.state, code: 'replay' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 3);
  const saved = data.get('connections/' + core.hash('tester-a'));
  assert.equal(core.openToken(saved.encrypted, KEY, saved.uid, saved.attemptId), TOKEN);
  await handlers.disconnectSocialAccount(req('tester-b'));
  assert.deepEqual((await handlers.getSocialAccounts(req('tester-a'))).account, connected.account);
  await handlers.disconnectSocialAccount(req('tester-a'));
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).account, null);
  assert(!data.has('connections/' + core.hash('tester-a')));
  await assert.rejects(handlers.startSocialConnection(req('tester-a')), { code: 'resource-exhausted' });
});
test('bad state, missing browser cookie, duplicate launch and replay are rejected', async () => {
  const initial = await start();
  const launched = await launch(initial);
  assert.equal((await browser(initial.query)).statusCode, 400);
  assert.equal((await browser({ state: launched.state, code: 'code' })).statusCode, 400);
  assert.equal((await browser({ state: initial.id + '.' + core.randomNonce(), code: 'code' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 0);
  assert.equal((await browser({ state: launched.state, code: 'code' }, launched.cookie)).statusCode, 200);
  assert.equal((await browser({ state: launched.state, code: 'replay' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 3);
});
test('expired or removed pilot request cannot exchange code', async () => {
  const initial = await start();
  const launched = await launch(initial);
  data.get('attempts/' + initial.id).expiresAt = clock(Date.now() - 1);
  assert.equal((await browser({ state: launched.state, code: 'code' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 0);
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).pending.status, 'expired');
});
test('cancellation consumes state without contacting Meta', async () => {
  const initial = await start();
  const launched = await launch(initial);
  const res = await browser({ state: launched.state, error: 'access_denied' }, launched.cookie);
  assert.equal(res.statusCode, 200);
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).pending.status, 'cancelled');
  assert.equal((await browser({ state: launched.state, code: 'replay' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 0);
});
test('blocked permissions, wrong app or no Instagram assets never produce a connection', async () => {
  extraScopes = ['ads_management'];
  await complete();
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).pending.status, 'failed');
  assert.equal(metaCalls.length, 2);
  assert(!JSON.stringify([...data.values()]).includes('encrypted'));
  extraScopes = [];
  badApp = true;
  await complete('tester-b');
  assert.equal((await handlers.getSocialAccounts(req('tester-b'))).pending.status, 'failed');
  data.clear();
  badApp = false;
  noAssets = true;
  await complete();
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).pending.status, 'failed');
});
test('disconnect cancels an in-progress session; removed tester cannot finish login', async () => {
  const initial = await start();
  const launched = await launch(initial);
  await handlers.disconnectSocialAccount(req('tester-a'));
  assert.equal((await browser({ state: launched.state, code: 'code' }, launched.cookie)).statusCode, 400);
  const next = await start('tester-b');
  const launchedNext = await launch(next);
  pilot.value = 'tester-a';
  assert.equal((await browser({ state: launchedNext.state, code: 'code' }, launchedNext.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 0);
});
test('authenticated encryption rejects wrong key, wrong owner and modified data', () => {
  const id = core.randomId();
  const envelope = core.sealToken(TOKEN, KEY, 'tester-a', id);
  assert.equal(core.openToken(envelope, KEY, 'tester-a', id), TOKEN);
  assert.throws(() => core.openToken(envelope, KEY, 'tester-b', id));
  assert.throws(() => core.openToken(envelope, Buffer.alloc(32, 8).toString('base64url'), 'tester-a', id));
  assert.throws(() => core.openToken({ ...envelope, data: Buffer.from('modified').toString('base64url') }, KEY, 'tester-a', id));
});
test('expired or missing required permission is rejected', () => {
  const valid = { is_valid: true, app_id: APP, scopes: ['instagram_basic'], expires_at: 0 };
  assert(core.validDebug(valid, APP));
  assert(!core.validDebug({ ...valid, scopes: [] }, APP));
  assert(!core.validDebug({ ...valid, expires_at: 1 }, APP));
  assert(!core.validDebug({ ...valid, is_valid: false }, APP));
});

test('explicitly opted-in existing template connects only an allowlisted tester', async () => {
  templateFlag = 'true';
  extraScopes = templateScopes;
  const { initial } = await complete();
  const pending = await handlers.getSocialAccounts(req('tester-a'));
  assert.equal(pending.pending.status, 'ready');
  assert.equal(metaCalls.length, 3);
  assert.equal(metaCalls.every((call) => !call.options.method || call.options.method === 'GET'), true);
  assert(!JSON.stringify(pending).includes(TOKEN));
  assert(!JSON.stringify(pending).includes('ads_management'));
  await assert.rejects(handlers.startSocialConnection(req('outsider')), { code: 'permission-denied' });
  await handlers.confirmSocialConnection(req('tester-a', { attemptId: initial.id, accountId: '10' }));
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).account.username, 'test_shop');
  const saved = data.get('connections/' + core.hash('tester-a'));
  assert.deepEqual(saved.scopes, ['instagram_basic', ...templateScopes]);
  assert(!JSON.stringify([...data.values()]).includes(TOKEN));
});
test('unknown permissions or a different configuration are rejected even if template opt-in is true', async () => {
  templateFlag = 'true';
  extraScopes = [...templateScopes, 'pages_manage_posts'];
  await complete();
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).pending.status, 'failed');
  assert.equal(metaCalls.length, 2);
  extraScopes = templateScopes;
  configOverride = '111111111111111';
  await complete('tester-b');
  assert.equal((await handlers.getSocialAccounts(req('tester-b'))).pending.status, 'failed');
  assert.equal(metaCalls.length, 4);
});
test('disabling the template opt-in prevents confirming a pending broad-scope connection', async () => {
  templateFlag = 'true';
  extraScopes = templateScopes;
  const { initial } = await complete();
  templateFlag = 'false';
  await assert.rejects(handlers.confirmSocialConnection(req('tester-a', { attemptId: initial.id, accountId: '10' })), { code: 'permission-denied' });
  assert.equal((await handlers.getSocialAccounts(req('tester-a'))).account, null);
});
