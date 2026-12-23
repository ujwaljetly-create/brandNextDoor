'use strict';

// Node-only pilot tests. The callable/HTTP wrappers and Firestore transactions
// are stubbed so we can exercise the actual handlers without cloud credentials.
const assert = require('node:assert/strict');
const { test, beforeEach, after } = require('node:test');
const Module = require('node:module');
const core = require('../facebook_page_core');
const APP = '1769266224290074';
const CONFIG = '555555555555555';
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
let pilotFlag = 'true';
let configOverride = CONFIG;
Module._load = function(id, ...args) {
  if (id === 'firebase-functions/v2/https') return { onCall: (_, fn) => fn, onRequest: (_, fn) => fn, HttpsError };
  if (id === 'firebase-functions/params') return {
    defineString: (key, { default: value }) => ({
      value: () => ({
        SOCIAL_PILOT_UIDS: pilot.value,
        FB_PAGE_PILOT_ENABLED: pilotFlag,
        FB_PAGE_META_CONFIG_ID: configOverride,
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
const handlers = require('../facebook_page');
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
  pilotFlag = 'true';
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
      body = { data: { app_id: badApp ? '999' : APP, is_valid: true, type: 'USER', scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', ...extraScopes], expires_at: 0 } };
    } else {
      assert(url.pathname.endsWith('/me/accounts'));
      assert.equal(options.headers.Authorization, 'Bearer ' + TOKEN);
      assert(url.searchParams.get('appsecret_proof'));
      body = { data: noAssets ? [] : [{ id: '10', name: 'Test Shop', access_token: TOKEN + '-page10', tasks: ['CREATE_CONTENT'] }, { id: '20', name: 'Second Shop', access_token: TOKEN + '-page20', tasks: ['MANAGE'] }] };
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
  await handlers.facebookPageOAuthCallback({ query, method, headers: { cookie } }, res);
  return res;
}
async function start(uid = 'tester-a') {
  const initial = await handlers.startFacebookPageConnection(req(uid));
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
  assert.deepEqual(await handlers.getFacebookPageAccounts(req('outsider')), { enabled: false, account: null, pending: null });
  await assert.rejects(handlers.startFacebookPageConnection(req('outsider')), { code: 'permission-denied' });
  await assert.rejects(handlers.confirmFacebookPageConnection(req('outsider')), { code: 'permission-denied' });
  await assert.rejects(handlers.getFacebookPageAccounts(req()), { code: 'unauthenticated' });
  assert.equal(data.size, 0);
});
test('launch, verify, discover, confirm and disconnect without leaking credentials', async () => {
  const { initial, launched } = await complete();
  data.set('connections/' + core.hash('tester-a'), { uid: 'tester-a', account: { id: '99', username: 'existing_ig' } });
  const pending = await handlers.getFacebookPageAccounts(req('tester-a'));
  assert.equal(pending.account, null);
  assert.equal(pending.pending.status, 'ready');
  assert.equal(pending.pending.accounts.length, 2);
  assert(!JSON.stringify(pending).includes(TOKEN));
  assert(!JSON.stringify([...data.values()]).includes(TOKEN));
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-b'))).pending, null);
  await assert.rejects(handlers.confirmFacebookPageConnection(req('tester-b', { attemptId: initial.id, accountId: '10' })), { code: 'failed-precondition' });
  await assert.rejects(handlers.confirmFacebookPageConnection(req('tester-a', { attemptId: initial.id, accountId: '999' })), { code: 'permission-denied' });
  await handlers.confirmFacebookPageConnection(req('tester-a', { attemptId: initial.id, accountId: '10' }));
  const connected = await handlers.getFacebookPageAccounts(req('tester-a'));
  assert.deepEqual(connected.account, { id: '10', name: 'Test Shop' });
  assert.equal(connected.pending, null);
  assert(!JSON.stringify(connected).includes('encrypted'));
  assert(!data.has('facebookPageAttempts/' + initial.id));
  assert.equal((await browser({ state: launched.state, code: 'replay' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 3);
  const saved = data.get('facebookPageConnections/' + core.hash('tester-a'));
  assert.equal(core.openPageToken(saved.encrypted, KEY, saved.uid, saved.attemptId, '10'), TOKEN + '-page10');
  await handlers.disconnectFacebookPageAccount(req('tester-b'));
  assert.deepEqual((await handlers.getFacebookPageAccounts(req('tester-a'))).account, connected.account);
  await handlers.disconnectFacebookPageAccount(req('tester-a'));
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-a'))).account, null);
  assert(!data.has('facebookPageConnections/' + core.hash('tester-a')));
  assert.equal(data.get('connections/' + core.hash('tester-a')).account.username, 'existing_ig');
  await assert.rejects(handlers.startFacebookPageConnection(req('tester-a')), { code: 'resource-exhausted' });
});
test('bad state, missing browser cookie, duplicate launch and replay are rejected', async () => {
  const initial = await start();
  const launched = await launch(initial);
  assert(launched.cookie.startsWith('__Host-bnd-facebook-page='));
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
  data.get('facebookPageAttempts/' + initial.id).expiresAt = clock(Date.now() - 1);
  assert.equal((await browser({ state: launched.state, code: 'code' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 0);
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-a'))).pending.status, 'expired');
});
test('cancellation consumes state without contacting Meta', async () => {
  const initial = await start();
  const launched = await launch(initial);
  const res = await browser({ state: launched.state, error: 'access_denied' }, launched.cookie);
  assert.equal(res.statusCode, 200);
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-a'))).pending.status, 'cancelled');
  assert.equal((await browser({ state: launched.state, code: 'replay' }, launched.cookie)).statusCode, 400);
  assert.equal(metaCalls.length, 0);
});
test('blocked permissions, wrong app or no Facebook Pages never produce a connection', async () => {
  extraScopes = ['ads_management'];
  await complete();
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-a'))).pending.status, 'failed');
  assert.equal(metaCalls.length, 2);
  assert(!JSON.stringify([...data.values()]).includes('encrypted'));
  extraScopes = [];
  badApp = true;
  await complete('tester-b');
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-b'))).pending.status, 'failed');
  data.clear();
  badApp = false;
  noAssets = true;
  await complete();
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-a'))).pending.status, 'failed');
});
test('disconnect cancels an in-progress session; removed tester cannot finish login', async () => {
  const initial = await start();
  const launched = await launch(initial);
  await handlers.disconnectFacebookPageAccount(req('tester-a'));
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
  const valid = { is_valid: true, app_id: APP, type: 'USER', scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], expires_at: 0 };
  assert(core.validDebug(valid, APP));
  assert(!core.validDebug({ ...valid, scopes: [] }, APP));
  assert(!core.validDebug({ ...valid, expires_at: 1 }, APP));
  assert(!core.validDebug({ ...valid, is_valid: false }, APP));
});


test('disabled by flag, or when Instagram configuration is reused', async () => {
  pilotFlag = 'false';
  assert.equal((await handlers.getFacebookPageAccounts(req('tester-a'))).enabled, false);
  await assert.rejects(handlers.startFacebookPageConnection(req('tester-a')), { code: 'permission-denied' });
  pilotFlag = 'true';
  configOverride = '1193410410337969';
  await assert.rejects(handlers.startFacebookPageConnection(req('tester-a')), { code: 'failed-precondition' });
  assert.equal(data.size, 0);
});
test('disabling the pilot or switching configuration prevents pending confirmation', async () => {
  const { initial } = await complete();
  pilotFlag = 'false';
  await assert.rejects(handlers.confirmFacebookPageConnection(req('tester-a', { attemptId: initial.id, accountId: '10' })), { code: 'permission-denied' });
  pilotFlag = 'true';
  configOverride = '222222222222222';
  await assert.rejects(handlers.confirmFacebookPageConnection(req('tester-a', { attemptId: initial.id, accountId: '10' })), { code: 'failed-precondition' });
});
test('Page discovery filters read-only Pages and restricted granular grants', () => {
  const rows = [
    { id: '10', name: 'Allowed', tasks: ['CREATE_CONTENT'], access_token: 'token-a' },
    { id: '20', name: 'Read only', tasks: ['ANALYZE'], access_token: 'token-b' },
    { id: '30', name: 'Not granted', tasks: ['MANAGE'], access_token: 'token-c' },
    { id: '40', name: 'No token', tasks: ['MANAGE'] },
  ];
  assert.deepEqual(core.authorizedPages(rows, {
    granular_scopes: [{ scope: 'pages_manage_posts', target_ids: ['10', '20', '40'] }],
  }), [{ id: '10', name: 'Allowed', token: 'token-a' }]);
  assert.deepEqual(core.normalizeAccounts(rows), rows.map(({ id, name }) => ({ id, name })));
});
test('including a Page token in the wrong Page or Instagram context fails decryption', () => {
  const id = core.randomId();
  const encrypted = core.sealPageToken(TOKEN, KEY, 'tester-a', id, '10');
  assert.equal(core.openPageToken(encrypted, KEY, 'tester-a', id, '10'), TOKEN);
  assert.throws(() => core.openPageToken(encrypted, KEY, 'tester-a', id, '20'));
  assert.throws(() => core.openPageToken(encrypted, KEY, 'tester-b', id, '10'));
  assert.throws(() => core.openToken(encrypted, KEY, 'tester-a', id));
});
test('unexpected system or page token type is rejected as a login token', () => {
  const valid = { is_valid: true, app_id: APP, type: 'USER', scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], expires_at: 0 };
  assert(core.validDebug(valid, APP));
  assert(!core.validDebug({ ...valid, type: 'SYSTEM_USER' }, APP));
  assert(!core.validDebug({ ...valid, type: 'PAGE' }, APP));
});
