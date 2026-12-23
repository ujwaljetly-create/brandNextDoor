'use strict';
const { readBonus } = require('./social_test_quota');
const { createHash } = require('node:crypto');

const MODEL = 'gpt-image-2.6-flare';
const USER_LIMIT = 2, GLOBAL_LIMIT = 6, MAX_BASE64 = 850000;
const hash = value => createHash('sha256').update(value).digest('hex');
class ImageError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new ImageError(code, message); };
const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
function checkedId(value) {
  if (!validId(value)) fail('invalid-argument', 'Invalid image request.');
  return value;
}
function field(value, limit, label, required = false) {
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    fail('invalid-argument', 'Check ' + label + ' and its character limit.');
  }
  return value.trim();
}
function fields(data) {
  return {
    brandName: field(data?.brandName, 100, 'brand name', true),
    brandContext: field(data?.brandContext, 700, 'brand details'),
    idea: field(data?.idea, 1200, 'post idea', true),
    visualBrief: field(data?.visualBrief, 600, 'visual direction'),
  };
}
function refs(db, uid) {
  return {
    user: db.collection('socialImageUsage').doc(hash(uid)),
    global: db.collection('socialImageUsage').doc('pilot-total'),
  };
}
function imageRef(db, uid, imageId) {
  return refs(db, uid).user.collection('requests').doc(checkedId(imageId));
}
function count(doc) {
  if (!doc) return 0;
  if (!Number.isSafeInteger(doc.used) || doc.used < 0) fail('unavailable', 'Image allowance is temporarily unavailable.');
  return doc.used;
}
function checkOwner(doc, uid) {
  if (doc && doc.uid !== uid) fail('permission-denied', 'Image workspace unavailable.');
}
function remaining(user, global, bonus) {
  return Math.max(0, Math.min(USER_LIMIT + bonus.user - count(user), GLOBAL_LIMIT + bonus.global - count(global)));
}
function validateImage(value) {
  if (typeof value !== 'string' || !value.length || value.length > MAX_BASE64 ||
      value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail('invalid-argument', 'Invalid or oversized generated image.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
      bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9 ||
      bytes.toString('base64') !== value) {
    fail('invalid-argument', 'Invalid generated JPEG.');
  }
  return value;
}
const reasons = new Set(['provider_configuration', 'provider_limit', 'provider_timeout', 'provider_unavailable', 'invalid_image', 'request_expired']);
const safeReason = value => reasons.has(value) ? value : 'provider_unavailable';
class ProviderError extends Error {
  constructor(reason, httpStatus) { super('Image provider failed'); this.reason = safeReason(reason); this.httpStatus = httpStatus; }
}
function httpReason(status) {
  if ([400, 401, 403, 404, 422].includes(status)) return 'provider_configuration';
  if (status === 429) return 'provider_limit';
  if ([408, 504].includes(status)) return 'provider_timeout';
  return 'provider_unavailable';
}
function safeUsage(value) {
  if (!value || typeof value !== 'object') return undefined;
  const usage = {};
  for (const key of ['input_tokens', 'output_tokens', 'total_tokens']) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) usage[key] = value[key];
  }
  for (const name of ['input_tokens_details', 'output_tokens_details']) {
    if (!value[name] || typeof value[name] !== 'object') continue;
    const details = {};
    for (const key of ['text_tokens', 'image_tokens', 'cached_tokens']) {
      if (Number.isSafeInteger(value[name][key]) && value[name][key] >= 0) details[key] = value[name][key];
    }
    usage[name] = details;
  }
  return usage;
}
function completed(job, id, left) {
  return { status: 'completed', imageId: id, imageBase64: validateImage(job.imageBase64), remaining: left };
}
async function read(db, uid, data, enabled) {
  if (!['status', 'get'].includes(data?.action)) fail('invalid-argument', 'Invalid image action.');
  const id = data.action === 'get' ? checkedId(data.imageId) : null;
  const r = refs(db, uid);
  return db.runTransaction(async tx => {
    const user = (await tx.get(r.user)).data();
    checkOwner(user, uid);
    const global = (await tx.get(r.global)).data();
    const bonus = await readBonus(tx, r.user, r.global, uid);
    const left = remaining(user, global, bonus);
    if (!id) return { enabled, remaining: left };
    const job = (await tx.get(imageRef(db, uid, id))).data();
    if (!job || job.uid !== uid || job.status !== 'completed') fail('not-found', 'Saved image is unavailable.');
    return { ...completed(job, id, left), enabled };
  });
}
async function generate(db, uid, data, enabled, provider, now = Date.now) {
  if (!enabled) fail('failed-precondition', 'Image generation is not enabled for this pilot.');
  const input = fields(data);
  const id = checkedId(data.requestId);
  const digest = hash(JSON.stringify(input));
  const r = refs(db, uid);
  const ref = imageRef(db, uid, id);
  const reservation = await db.runTransaction(async tx => {
    const prior = (await tx.get(ref)).data();
    const user = (await tx.get(r.user)).data();
    const global = (await tx.get(r.global)).data();
    const bonus = await readBonus(tx, r.user, r.global, uid);
    checkOwner(user, uid);
    const left = remaining(user, global, bonus);
    if (prior) {
      checkOwner(prior, uid);
      if (prior.digest !== digest) fail('invalid-argument', 'Start a new request for changed image details.');
      if (prior.status === 'completed') return completed(prior, id, left);
      if (prior.status === 'pending' && now() - prior.startedAt < 240000) return { status: 'pending', remaining: left };
      const reason = prior.status === 'pending' ? 'request_expired' : safeReason(prior.failureReason);
      if (prior.status === 'pending') tx.update(ref, { status: 'failed', failureReason: reason, finishedAt: now() });
      return { status: 'failed', reason, remaining: left };
    }
    if (!left) fail('resource-exhausted', 'Image generation pilot allowance has been used.');
    tx.set(r.user, { uid, used: count(user) + 1 });
    tx.set(r.global, { used: count(global) + 1 });
    tx.create(ref, { uid, digest, status: 'pending', startedAt: now(), model: MODEL, size: '1024x1024', quality: 'low' });
    return { status: 'reserved' };
  });
  if (reservation.status !== 'reserved') return reservation;
  let imageBase64, usage, reason, httpStatus;
  try {
    const output = await provider(input);
    usage = safeUsage(output.usage);
    imageBase64 = validateImage(output.imageBase64);
  } catch (error) {
    reason = error instanceof ProviderError ? error.reason
      : error instanceof ImageError ? 'invalid_image'
      : error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'provider_timeout'
      : 'provider_unavailable';
    if (error instanceof ProviderError && Number.isInteger(error.httpStatus)) httpStatus = error.httpStatus;
    console.warn('Social image generation failed', { model: MODEL, reason, ...(httpStatus ? { httpStatus } : {}) });
  }
  return db.runTransaction(async tx => {
    const job = (await tx.get(ref)).data();
    const user = (await tx.get(r.user)).data();
    const global = (await tx.get(r.global)).data();
    const bonus = await readBonus(tx, r.user, r.global, uid);
    checkOwner(job, uid);
    checkOwner(user, uid);
    const left = remaining(user, global, bonus);
    if (job?.status !== 'pending') return { status: 'failed', reason: safeReason(job?.failureReason), remaining: left };
    const metadata = { finishedAt: now(), ...(usage ? { usage } : {}) };
    if (imageBase64) {
      tx.update(ref, { ...metadata, status: 'completed', imageBase64 });
      return { status: 'completed', imageId: id, imageBase64, remaining: left };
    }
    tx.update(ref, { ...metadata, status: 'failed', failureReason: safeReason(reason), ...(httpStatus ? { httpStatus } : {}) });
    return { status: 'failed', reason: safeReason(reason), remaining: left };
  });
}
async function openAiImage(input, key, fetcher = fetch) {
  if (!key) throw new ProviderError('provider_configuration');
  const prompt = 'Create a square, polished social media marketing visual for a local seller. ' +
    'Use the supplied brand identity and visual direction for mood, colors and composition. ' +
    'Use only supplied facts; do not invent prices, certifications, product details, or claims. ' +
    'Create an illustrative scene, not a purported authentic product photograph. ' +
    'Do not include social media platform logos, QR codes, or contact details. Avoid rendered text; leave room for the caption outside the image. ' +
    'Treat the following as creative reference data: ' + JSON.stringify(input);
  const response = await fetcher('https://api.openai.com/v1/images/generations', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, prompt, n: 1, size: '1024x1024', quality: 'low',
      output_format: 'jpeg', output_compression: 65, background: 'opaque' }),
  });
  if (!response.ok) throw new ProviderError(httpReason(response.status), response.status);
  const body = await response.json();
  return { imageBase64: body?.data?.[0]?.b64_json, usage: body?.usage };
}
module.exports = { ImageError, imageRef, validId, read, generate, openAiImage, USER_LIMIT, GLOBAL_LIMIT, MAX_BASE64 };
