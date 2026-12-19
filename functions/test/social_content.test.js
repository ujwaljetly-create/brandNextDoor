'use strict';
const assert = require('node:assert/strict');
const { test, beforeEach, after } = require('node:test');
const Module = require('node:module');
const core = require('../social_content_core');
const { createHash } = require('node:crypto');
const key = uid => createHash('sha256').update(uid).digest('hex');
const data = new Map();
let queue = Promise.resolve(), calls = 0, badProvider = false, failure = false, waitProvider, httpStatus, customResult;
const ref = path => ({ path, collection: name => ({ doc: id => ref(path + '/' + name + '/' + id) }) });
const db = {
  collection: name => ({ doc: id => ref(name + '/' + id) }),
  runTransaction(fn) {
    const run = queue.then(async () => {
      const writes = [];
      let writing = false;
      const tx = {
        get: async r => { assert(!writing, 'all reads before writes'); return { data: () => structuredClone(data.get(r.path)) }; },
        set: (r, val) => { writing = true; writes.push(() => data.set(r.path, structuredClone(val))); },
        create: (r, val) => { writing = true; writes.push(() => { assert(!data.has(r.path)); data.set(r.path, structuredClone(val)); }); },
        update: (r, val) => { writing = true; writes.push(() => { assert(data.has(r.path)); data.set(r.path, { ...data.get(r.path), ...structuredClone(val) }); }); },
      };
      const result = await fn(tx);
      writes.forEach(write => write());
      return result;
    });
    queue = run.catch(() => {});
    return run;
  },
};
class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
const originalLoad = Module._load;
const originalFetch = global.fetch;
const previous = Object.fromEntries(['SOCIAL_PILOT_UIDS','SOCIAL_CONTENT_PILOT_ENABLED','SOCIAL_OPENAI_API_KEY','OPENAI_API_KEY'].map(name => [name, process.env[name]]));
const options = [];
Module._load = function(id, ...args) {
  if (id === 'firebase-functions/v2/https') return { onCall: (opts, fn) => { options.push(opts); return fn; }, HttpsError };
  if (id === 'firebase-functions/params') return { defineString: (name, opts) => ({ value: () => process.env[name] ?? opts.default }) };
  if (id === 'firebase-admin/firestore') return { getFirestore: name => { assert.equal(name, 'social-studio'); return db; } };
  return originalLoad.call(this, id, ...args);
};
const handlers = require('../social_content');
Module._load = originalLoad;
const payload = { brandName: 'Test store', brandContext: 'Handmade', idea: 'New candles', tone: 'friendly' };
const id = n => n.toString(16).padStart(32, '0');
const req = (uid, data) => ({ auth: uid ? { uid } : undefined, data });
const manage = (uid, fields) => handlers.manageSocialDrafts(req(uid, fields));
const generate = (uid, n, fields = payload) => handlers.generateSocialCaption(req(uid, { ...fields, requestId: id(n) }));
const save = (uid, n = 1, version = 0) => manage(uid, { action: 'save', id: id(n), expectedVersion: version, ...payload, caption: 'Handmade candles', hashtags: ['#candles', '#Candles'] });
beforeEach(() => {
  data.clear(); calls = 0; badProvider = false; failure = false; waitProvider = null; httpStatus = null; customResult = null;
  process.env.SOCIAL_PILOT_UIDS = 'a,b,c,d';
  process.env.SOCIAL_CONTENT_PILOT_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'unrelated-wallet-key';
  process.env.SOCIAL_OPENAI_API_KEY = 'fake-test-key';
  global.fetch = async (url, opts) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.Authorization, 'Bearer fake-test-key');
    const body = JSON.parse(opts.body);
    assert.equal(body.model, 'gpt-5.4-mini');
    assert.equal(body.max_completion_tokens, 500);
    assert.equal(body.store, false);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.reasoning_effort, 'none');
    if (waitProvider) await waitProvider;
    if (failure) throw new Error('sensitive provider exception fake-test-key');
    if (httpStatus) return { ok: false, status: httpStatus };
    return { ok: true, json: async () => ({
      model: 'gpt-5.4-mini', usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      choices: [{ finish_reason: 'stop', message: { content: badProvider ? 'malformed' : JSON.stringify(customResult ?? { caption: 'Meet our new handmade candles!', hashtags: ['#candles'] }) } }],
    }) };
  };
});
after(() => {
  global.fetch = originalFetch;
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test('only allowlisted signed-in users; only caption function binds dedicated secret', async () => {
  assert.deepEqual(options[1].secrets, ['SOCIAL_OPENAI_API_KEY']);
  assert.equal(options[0].secrets, undefined);
  await assert.rejects(manage(null, { action: 'list' }), { code: 'unauthenticated' });
  await assert.rejects(manage('outside', { action: 'list' }), { code: 'permission-denied' });
  await assert.rejects(generate('outside', 1), { code: 'permission-denied' });
  assert.equal(data.size, 0); assert.equal(calls, 0);
});
test('AI disabled by default; manual drafts still available', async () => {
  delete process.env.SOCIAL_CONTENT_PILOT_ENABLED;
  assert.equal((await save('a')).captionEnabled, false);
  await assert.rejects(generate('a', 1), { code: 'failed-precondition' });
  assert.equal(calls, 0);
});
test('draft CRUD, user separation, normalized hashtags and version conflicts', async () => {
  const result = await save('a');
  assert.equal(result.drafts[0].version, 1);
  assert.deepEqual(result.drafts[0].hashtags, ['#candles']);
  assert.deepEqual((await manage('b', { action: 'list', uid: 'a' })).drafts, []);
  await assert.rejects(manage('b', { action: 'delete', id: id(1), expectedVersion: 1 }), { code: 'aborted' });
  assert.equal((await save('a', 1, 1)).drafts[0].version, 2);
  await assert.rejects(save('a', 1, 1), { code: 'aborted' });
  assert.equal((await manage('a', { action: 'list' })).drafts.length, 1);
  assert.deepEqual((await manage('a', { action: 'delete', id: id(1), expectedVersion: 2 })).drafts, []);
  assert.equal(calls, 0);
});
test('draft count, request bounds and allowed hashtag validation', async () => {
  for (let i = 1; i <= core.MAX_DRAFTS; i++) await save('a', i);
  await assert.rejects(save('a', 21), { code: 'resource-exhausted' });
  await assert.rejects(generate('a', 1, { ...payload, idea: 'x'.repeat(1201) }), { code: 'invalid-argument' });
  await assert.rejects(generate('a', 1, { ...payload, tone: 'unknown' }), { code: 'invalid-argument' });
  await assert.rejects(manage('b', { action: 'save', id: id(1), expectedVersion: 0, ...payload, caption: 'Test', hashtags: ['#bad-tag'] }), { code: 'invalid-argument' });
  assert.equal(calls, 0);
});
test('successful generation reserves once; replay returns result and records usage', async () => {
  const first = await generate('a', 1);
  assert.equal(first.status, 'completed');
  assert.equal(first.remaining, 9);
  assert.deepEqual(await generate('a', 1), first);
  assert.equal(calls, 1);
  const stored = data.get('captionUsage/' + key('a') + '/requests/' + id(1));
  assert.equal(stored.usage.total_tokens, 150);
  assert(!JSON.stringify([...data.values()]).includes('fake-test-key'));
  await assert.rejects(generate('a', 1, { ...payload, idea: 'Different' }), { code: 'invalid-argument' });
  assert.equal(calls, 1);
});
test('simultaneous requests with same ID only call provider once', async () => {
  let release;
  waitProvider = new Promise(resolve => { release = resolve; });
  const first = generate('a', 1);
  while (calls === 0) await new Promise(resolve => setImmediate(resolve));
  const second = await generate('a', 1);
  assert.deepEqual(second, { status: 'pending', remaining: 9 });
  release();
  assert.equal((await first).status, 'completed'); assert.equal(calls, 1);
});
test('failed generation consumes one attempt, is replay-safe, records known usage and hides provider errors', async () => {
  badProvider = true;
  assert.deepEqual(await generate('a', 1), { status: 'failed', reason: 'invalid_response', remaining: 9 });
  assert.equal(data.get('captionUsage/' + key('a') + '/requests/' + id(1)).usage.total_tokens, 150);
  assert.deepEqual(await generate('a', 1), { status: 'failed', reason: 'invalid_response', remaining: 9 });
  failure = true;
  assert.deepEqual(await generate('a', 2), { status: 'failed', reason: 'provider_unavailable', remaining: 8 });
  assert.equal(calls, 2);
  assert(!JSON.stringify([...data.values()]).includes('sensitive provider exception'));
});
test('user and global budgets enforce caps, even for simultaneous distinct requests', async () => {
  const group = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => generate('a', i + 1)));
  assert.equal(group.filter(item => item.status === 'fulfilled').length, 10);
  for (const failed of group.filter(item => item.status === 'rejected')) assert.equal(failed.reason.code, 'resource-exhausted');
  assert.equal(calls, 10);
  for (const uid of ['b', 'c']) for (let n = 1; n <= 10; n++) await generate(uid, n);
  await assert.rejects(generate('d', 1), { code: 'resource-exhausted' });
  assert.equal(calls, 30);
  assert.equal((await manage('d', { action: 'list' })).remaining, 0);
  assert.equal((await save('d')).drafts.length, 1);
});
test('stale reserved requests fail closed instead of making another provider call', async () => {
  const fields = { ...payload, requestId: id(1) };
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  data.set('captionUsage/' + key('a'), { uid: 'a', used: 1 });
  data.set('captionUsage/pilot-total', { used: 1 });
  data.set('captionUsage/' + key('a') + '/requests/' + id(1), { digest, status: 'pending', startedAt: 1 });
  assert.deepEqual(await core.generate(db, 'a', fields, true, () => { throw Error('must not call provider'); }, () => 130000), { status: 'failed', reason: 'request_expired', remaining: 9 });
  assert.equal(calls, 0);
});

test('valid caption survives malformed AI hashtags without weakening saved-draft validation', async () => {
  customResult = { caption: 'Our new candles are here!', hashtags: ['#candles', '#Candles', '#bad-tag', '#two words', 'handmade', '', '#local'] };
  const result = await generate('a', 1);
  assert.deepEqual(result, { status: 'completed', caption: 'Our new candles are here!', hashtags: ['#candles', '#handmade', '#local'], remaining: 9 });
  customResult = { caption: 'A usable caption', hashtags: ['#bad-tag'] };
  const captionOnly = await generate('a', 2);
  assert.equal(captionOnly.status, 'completed');
  assert.deepEqual(captionOnly.hashtags, []);
  assert.equal(calls, 2);
  await assert.rejects(manage('a', { action: 'save', id: id(1), expectedVersion: 0, ...payload, caption: 'Test', hashtags: ['#bad-tag'] }), { code: 'invalid-argument' });
});
test('known provider configuration and rate-limit errors return safe diagnostics and never retry', async () => {
  httpStatus = 404;
  const missing = await generate('a', 1);
  assert.deepEqual(missing, { status: 'failed', reason: 'provider_configuration', remaining: 9 });
  assert.deepEqual(await generate('a', 1), missing);
  assert.equal(data.get('captionUsage/' + key('a') + '/requests/' + id(1)).httpStatus, 404);
  httpStatus = 429;
  assert.deepEqual(await generate('a', 2), { status: 'failed', reason: 'provider_limit', remaining: 8 });
  assert.equal(calls, 2);
  assert(!JSON.stringify([...data.values()]).includes('fake-test-key'));
});
test('empty and oversized generated captions are not reported as completed', async () => {
  customResult = { caption: '', hashtags: ['#candles'] };
  assert.equal((await generate('a', 1)).reason, 'invalid_response');
  customResult = { caption: 'x'.repeat(1801), hashtags: [] };
  assert.equal((await generate('a', 2)).reason, 'invalid_response');
  assert.equal(calls, 2);
});


test('missing dedicated key never falls back to wallet key or consumes allowance', async () => {
  delete process.env.SOCIAL_OPENAI_API_KEY;
  await assert.rejects(generate('a', 1), { code: 'failed-precondition' });
  assert.equal(calls, 0);
  assert.equal(data.size, 0);
  process.env.SOCIAL_OPENAI_API_KEY = '  fake-test-key  ';
  assert.equal((await generate('a', 1)).status, 'completed');
  assert.equal(calls, 1);
});
test('malformed dedicated key is rejected before provider reservation', async () => {
  process.env.SOCIAL_OPENAI_API_KEY = 'fake test key';
  await assert.rejects(generate('a', 1), { code: 'failed-precondition' });
  assert.equal(calls, 0);
  assert.equal(data.size, 0);
});
