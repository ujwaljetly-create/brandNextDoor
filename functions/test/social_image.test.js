'use strict';
const assert = require('node:assert/strict');
const { test, beforeEach, after } = require('node:test');
const Module = require('node:module');
const { createHash } = require('node:crypto');
const core = require('../social_image_core');
const draftCore = require('../social_content_core');
const data = new Map();
let queue = Promise.resolve(), calls = 0, image = '', httpStatus, wait;
const ref = path => ({ path, collection: name => ({ doc: id => ref(path + '/' + name + '/' + id) }) });
const db = {
  collection: name => ({ doc: id => ref(name + '/' + id) }),
  runTransaction(fn) {
    const run = queue.then(async () => {
      const writes = [];
      let writing = false;
      const tx = {
        get: async r => { assert(!writing, 'reads before writes'); return { data: () => structuredClone(data.get(r.path)) }; },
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
const originalLoad = Module._load, originalFetch = global.fetch;
const env = ['SOCIAL_PILOT_UIDS','SOCIAL_IMAGE_PILOT_ENABLED','SOCIAL_IMAGE_API_KEY','SOCIAL_OPENAI_API_KEY','OPENAI_API_KEY'];
const previous = Object.fromEntries(env.map(name => [name, process.env[name]]));
const options = [];
Module._load = function(id, ...args) {
  if (id === 'firebase-functions/v2/https') return { onCall: (opts, fn) => { options.push(opts); return fn; }, HttpsError };
  if (id === 'firebase-functions/params') return { defineString: (name, opts) => ({ value: () => process.env[name] ?? opts.default }) };
  if (id === 'firebase-admin/firestore') return { getFirestore: name => { assert.equal(name, 'social-studio'); return db; } };
  return originalLoad.call(this, id, ...args);
};
const handlers = require('../social_image');
Module._load = originalLoad;
const payload = { brandName: 'Test store', brandContext: 'Handmade', idea: 'New candles', visualBrief: 'Amber tones' };
const id = n => n.toString(16).padStart(32, '0');
const req = (uid, data) => ({ auth: uid ? { uid } : undefined, data });
const generate = (uid, n, fields = payload) => handlers.generateSocialImage(req(uid, { ...fields, requestId: id(n) }));
const read = (uid, n) => handlers.getSocialImage(req(uid, n === undefined ? { action: 'status' } : { action: 'get', imageId: id(n) }));
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0xff, 0xd9]).toString('base64'); // synthetic marker fixture
const job = (uid,n) => core.imageRef(db, uid, id(n)).path;
const draft = (extra = {}) => ({ action: 'save', id: id(99), expectedVersion: 0, ...payload, tone: 'friendly', caption: 'New candles', hashtags: ['#candles'], ...extra });
beforeEach(() => {
  data.clear(); calls = 0; image = jpeg; httpStatus = null; wait = null;
  process.env.SOCIAL_PILOT_UIDS = 'a,b,c,d';
  process.env.SOCIAL_IMAGE_PILOT_ENABLED = 'true';
  process.env.SOCIAL_IMAGE_API_KEY = 'fake-image-secret';
  process.env.SOCIAL_OPENAI_API_KEY = 'caption-key';
  process.env.OPENAI_API_KEY = 'wallet-key';
  global.fetch = async (url, opts) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/images/generations');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.Authorization, 'Bearer fake-image-secret');
    const body = JSON.parse(opts.body);
    assert.equal(body.model, 'gpt-image-2.6-flare');
    assert.equal(body.quality, 'low');
    assert.equal(body.size, '1024x1024');
    assert.equal(body.n, 1);
    assert.equal(body.output_format, 'jpeg');
    assert.equal(body.output_compression, 65);
    assert(body.prompt.includes('Amber tones'));
    if (wait) await wait;
    if (httpStatus) return { ok: false, status: httpStatus };
    return { ok: true, json: async () => ({ data: [{ b64_json: image }], usage: {
      input_tokens: 100, output_tokens: 200, total_tokens: 300, input_tokens_details: { text_tokens: 100, image_tokens: 0 },
    } }) };
  };
});
after(() => {
  global.fetch = originalFetch;
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});
test('image endpoint uses separate credential and private allowlist; disabled/missing secret causes no attempt', async () => {
  assert.equal(options[0].secrets, undefined);
  assert.deepEqual(options[1].secrets, ['SOCIAL_IMAGE_API_KEY']);
  await assert.rejects(read(null), { code: 'unauthenticated' });
  await assert.rejects(read('outsider'), { code: 'permission-denied' });
  await assert.rejects(generate('outsider', 1), { code: 'permission-denied' });
  delete process.env.SOCIAL_IMAGE_PILOT_ENABLED;
  assert.deepEqual(await read('a'), { enabled: false, remaining: 2 });
  await assert.rejects(generate('a', 1), { code: 'failed-precondition' });
  process.env.SOCIAL_IMAGE_PILOT_ENABLED = 'true';
  delete process.env.SOCIAL_IMAGE_API_KEY;
  await assert.rejects(generate('a', 1), { code: 'failed-precondition' });
  assert.equal(calls, 0); assert.equal(data.size, 0);
});
test('generate, persist and read own private JPEG; replay uses no extra provider call', async () => {
  const first = await generate('a', 1);
  assert.deepEqual(first, { status: 'completed', imageId: id(1), imageBase64: jpeg, remaining: 1 });
  assert.deepEqual(await generate('a', 1), first);
  assert.deepEqual(await read('a', 1), { ...first, enabled: true });
  await assert.rejects(read('b', 1), { code: 'not-found' });
  await assert.rejects(generate('a', 1, {...payload, visualBrief: 'Different'}), { code: 'invalid-argument' });
  assert.equal(calls, 1);
  assert.equal(data.get(job('a',1)).usage.output_tokens, 200);
  assert(!JSON.stringify([...data.values()]).includes('fake-image-secret'));
  assert(!JSON.stringify([...data.values()]).includes('Amber tones'));
  delete process.env.SOCIAL_IMAGE_PILOT_ENABLED;
  assert.equal((await read('a',1)).imageBase64, jpeg);
});
test('concurrent duplicate request returns pending and one provider call', async () => {
  let release;
  wait = new Promise(resolve => { release = resolve; });
  const first = generate('a', 1);
  while (!calls) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await generate('a', 1), { status: 'pending', remaining: 1 });
  release();
  assert.equal((await first).status, 'completed');
  assert.equal(calls, 1);
});
test('user and global quotas hold for simultaneous requests', async () => {
  const a = await Promise.allSettled([generate('a',1), generate('a',2), generate('a',3)]);
  assert.equal(a.filter(x => x.status === 'fulfilled').length, 2);
  assert.equal(a.find(x => x.status === 'rejected').reason.code, 'resource-exhausted');
  for (const uid of ['b','c']) for (const n of [1,2]) await generate(uid,n);
  await assert.rejects(generate('d',1), { code: 'resource-exhausted' });
  assert.equal(calls, 6); assert.equal((await read('d')).remaining, 0);
});
test('bad input, malformed or oversized output and provider configuration failures are safe', async () => {
  await assert.rejects(generate('a',1,{...payload,visualBrief:'x'.repeat(601)}), {code:'invalid-argument'});
  assert.equal(calls,0);
  image = 'not jpeg';
  assert.deepEqual(await generate('a',1), {status:'failed',reason:'invalid_image',remaining:1});
  assert.equal((await generate('a',1)).reason,'invalid_image');
  image = 'A'.repeat(core.MAX_BASE64 + 4);
  assert.equal((await generate('b',1)).reason,'invalid_image');
  httpStatus = 401;
  assert.equal((await generate('a',2)).reason,'provider_configuration');
  assert.equal(data.get(job('a',2)).httpStatus,401);
  assert.equal(calls,3);
});
test('image attaches atomically to own saved draft; legacy saves preserve it; removal is explicit', async () => {
  await generate('a',1);
  const first = await draftCore.manage(db,'a',draft({imageId:id(1)}),true);
  assert.equal(first.drafts[0].imageId,id(1));
  assert.equal(first.drafts[0].visualBrief,'Amber tones');
  assert(!JSON.stringify(first).includes(jpeg));
  await assert.rejects(draftCore.manage(db,'b',draft({imageId:id(1)}),true), {code:'invalid-argument'});
  const legacy = draft({expectedVersion:1});
  delete legacy.visualBrief;
  const updated = await draftCore.manage(db,'a',legacy,true);
  assert.equal(updated.drafts[0].imageId,id(1));
  assert.equal(updated.drafts[0].visualBrief,'Amber tones');
  await assert.rejects(draftCore.manage(db,'a',draft({expectedVersion:1,imageId:null}),true), {code:'aborted'});
  const removed = await draftCore.manage(db,'a',draft({expectedVersion:2,imageId:null,visualBrief:''}),true);
  assert.equal(removed.drafts[0].imageId,undefined);
  assert.equal(removed.drafts[0].visualBrief,undefined);
});
test('expired pending image fails closed without another provider call', async () => {
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const owner = createHash('sha256').update('a').digest('hex');
  data.set('socialImageUsage/'+owner,{uid:'a',used:1});
  data.set('socialImageUsage/pilot-total',{used:1});
  data.set(job('a',1),{uid:'a',digest,status:'pending',startedAt:0});
  assert.deepEqual(await core.generate(db,'a',{...payload,requestId:id(1)},true,()=>{throw Error('must not call');},()=>240001),{status:'failed',reason:'request_expired',remaining:1});
  assert.equal(calls,0);
});
