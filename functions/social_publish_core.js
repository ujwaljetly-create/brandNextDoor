'use strict';
const { readBonus } = require('./social_test_quota');
const crypto = require('node:crypto');
const social = require('./social_core');
const images = require('./social_image_core');
const USER_LIMIT = 3, GLOBAL_LIMIT = 9;
const TICKET_MS = 10 * 60 * 1000, STALE_MS = 180000, CHECK_MS = 60000;
const GRAPH = 'https://graph.facebook.com/v26.0/';
const DELIVERY = 'https://us-central1-brandnextdoor.cloudfunctions.net/socialPublishImage';
class PublishError extends Error { constructor(code, message) { super(message); this.code = code; } }
const fail = (code, message) => { throw new PublishError(code, message); };
function validId(value) { return typeof value === 'string' && social.ID.test(value); }
function accountId(value) { return typeof value === 'string' && social.META_ID.test(value); }
function refs(db, uid, draftId) {
  const key = social.hash(uid), user = db.collection('socialPublishUsage').doc(key);
  return {
    conn: db.collection('connections').doc(key),
    workspace: db.collection('socialDraftWorkspaces').doc(key),
    user, global: db.collection('socialPublishUsage').doc('pilot-total'),
    job: user.collection('jobs').doc(draftId),
  };
}
const ticketRef = (db, hash) => db.collection('socialPublishTickets').doc(hash);
const lockRef = (db, hash) => db.collection('socialPublishLocks').doc(hash);
function owner(doc, uid) {
  if (doc && doc.uid !== uid) fail('permission-denied', 'Publishing workspace unavailable.');
}
function eligible(conn, uid, cfg) {
  return conn?.uid === uid && validId(conn.attemptId) &&
    accountId(conn.account?.id) && typeof conn.account?.username === 'string' &&
    /^[A-Za-z0-9._]{1,100}$/.test(conn.account.username) &&
    social.validScopes(conn.scopes, cfg.template === true) &&
    conn.scopes.includes('instagram_content_publish') && !!conn.encrypted;
}
function currentConnection(conn, job, uid, cfg) {
  return eligible(conn, uid, cfg) && conn.account.id === job.accountId && conn.attemptId === job.connectionAttemptId;
}
function getDraft(workspace, uid, id) {
  owner(workspace, uid);
  return workspace?.drafts?.find(d => d.id === id);
}
function draftCaption(draft) {
  if (typeof draft?.caption !== 'string' || !draft.caption.trim() || draft.caption.length > 1800 ||
      !Array.isArray(draft.hashtags) || draft.hashtags.length > 5 ||
      draft.hashtags.some(tag => typeof tag !== 'string' || !/^#[\p{L}\p{N}_]{1,80}$/u.test(tag))) {
    fail('failed-precondition', 'Save a valid caption and hashtags before publishing.');
  }
  const caption = [draft.caption.trim(), draft.hashtags.join(' ')].filter(Boolean).join('\n\n');
  if (caption.length > 2000) fail('failed-precondition', 'Shorten your caption and hashtags.');
  return caption + '\n\nAI-generated illustration.';
}
// The landing link is public deployment configuration, never client input.
function configuredFooter(cfg) {
  if (cfg.landingUrl === undefined || cfg.landingUrl === '') return '';
  const value = cfg.landingUrl;
  if (typeof value !== 'string' || value.length > 120 || !/^[\x21-\x7e]+$/.test(value))
    fail('failed-precondition', 'The app download link is not configured correctly.');
  let parsed;
  try { parsed = new URL(value); } catch (_) { fail('failed-precondition', 'The app download link is not configured correctly.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
      parsed.search || parsed.hash || !parsed.hostname.includes('.') || !value.startsWith('https://'))
    fail('failed-precondition', 'The app download link is not configured correctly.');
  return 'Find this brand on the Brand Next Door app.\nApp availability & download: ' + value;
}
function approvedFooter(data, footer) {
  // Legacy clients are supported only for unbranded or pre-existing jobs.
  // Never add a new footer that was not shown to the confirming seller.
  if ((data.expectedFooter ?? '') !== footer)
    fail('aborted', 'The app link changed or this app version is outdated. Refresh and review the complete post before publishing.');
}
function count(doc) {
  if (!doc) return 0;
  if (!Number.isSafeInteger(doc.used) || doc.used < 0) fail('unavailable', 'Publishing allowance unavailable.');
  return doc.used;
}
const remaining = (user, global, bonus) => Math.max(0, Math.min(USER_LIMIT + bonus.user - count(user), GLOBAL_LIMIT + bonus.global - count(global)));
function checkedDraftId(data) {
  if (!validId(data?.draftId)) fail('invalid-argument', 'Invalid saved draft.');
  return data.draftId;
}
function requireConfirmation(data) {
  if (data.confirmed !== true || !Number.isSafeInteger(data.expectedVersion) || data.expectedVersion < 1 || !accountId(data.accountId))
    fail('invalid-argument', 'Review the saved post and confirm its destination before publishing.');
}
function sameDraft(draft, job) {
  if (draft?.version !== job.draftVersion || draft.imageId !== job.imageId) return false;
  try { return social.hash(draftCaption(draft)) === job.captionHash; }
  catch (_) { return false; }
}
function view(job, conn, uid, cfg, left, now) {
  return {
    enabled: cfg.enabled === true, authorized: eligible(conn, uid, cfg),
    account: eligible(conn, uid, cfg) ? { id: conn.account.id, username: conn.account.username } : null,
    remaining: left, status: job?.status || 'not_started',
    postFooter: job ? (job.postFooter || '') : configuredFooter(cfg),
    ...(job ? {
      draftVersion: job.draftVersion, targetUsername: job.username, targetAccountId: job.accountId,
      ...(job.mediaId ? { mediaId: job.mediaId } : {}),
      ...(job.reason ? { reason: job.reason } : {}),
      ...(job.lastCheckedAt ? { retryAfterMs: Math.max(0, job.lastCheckedAt + CHECK_MS - now) } : {}),
    } : {}),
  };
}
// Delete the short-lived capability; retain a fingerprint lock unless no POST
// to media_publish could possibly have happened.
function finishWrites(tx, db, r, job, status, now, extra = {}) {
  tx.update(r.job, { status, phaseAt: now, ...extra });
  if (job.ticketHash) tx.delete(ticketRef(db, job.ticketHash));
  if (status === 'failed' && job.fingerprint) tx.delete(lockRef(db, job.fingerprint));
}
async function status(db, uid, data, cfg, now = Date.now) {
  const id = checkedDraftId(data), r = refs(db, uid, id);
  return db.runTransaction(async tx => {
    let job = (await tx.get(r.job)).data();
    const conn = (await tx.get(r.conn)).data();
    const user = (await tx.get(r.user)).data();
    const global = (await tx.get(r.global)).data();
    const bonus = await readBonus(tx, r.user, r.global, uid);
    owner(job, uid); owner(user, uid);
    const t = now();
    if (job && (['creating','checking'].includes(job.status) && t - job.phaseAt >= STALE_MS ||
        job.status === 'processing' && t >= job.expiresAtMs)) {
      finishWrites(tx, db, r, job, 'failed', t, { reason: 'expired_before_publish' });
      job = { ...job, status: 'failed', reason: 'expired_before_publish' };
    } else if (job?.status === 'publishing' && t - job.phaseAt >= STALE_MS) {
      finishWrites(tx, db, r, job, 'unknown', t, { reason: 'publish_uncertain' });
      job = { ...job, status: 'unknown', reason: 'publish_uncertain' };
    }
    return view(job, conn, uid, cfg, remaining(user, global, bonus), t);
  });
}
class MetaError extends Error {
  constructor(httpStatus, body) {
    super('Meta publishing request failed');
    this.httpStatus = Number.isInteger(httpStatus) ? httpStatus : undefined;
    this.metaCode = Number.isInteger(body?.error?.code) ? body.error.code : undefined;
    this.metaSubcode = Number.isInteger(body?.error?.error_subcode) ? body.error.error_subcode : undefined;
  }
}
function safeLog(stage, error) {
  console.warn('Social publishing request failed', { stage,
    ...(error instanceof MetaError && error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    ...(error instanceof MetaError && error.metaCode !== undefined ? { metaCode: error.metaCode } : {}),
    ...(error instanceof MetaError && error.metaSubcode !== undefined ? { metaSubcode: error.metaSubcode } : {}),
  });
}
function graphApi(cfg, fetcher = fetch) {
  async function request(path, token, params, method = 'GET') {
    if (typeof token !== 'string' || !token || !cfg.appSecret) throw new Error('missing_credentials');
    const proof = crypto.createHmac('sha256', cfg.appSecret).update(token).digest('hex');
    const url = new URL(GRAPH + path);
    const data = new URLSearchParams({ ...params, appsecret_proof: proof });
    const options = { method, redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: 'Bearer ' + token } };
    if (method === 'POST') {
      options.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      options.body = data.toString();
    } else url.search = data.toString();
    const response = await fetcher(url, options);
    let body;
    try { body = await response.json(); } catch (_) {}
    if (!response.ok || !body || body.error) throw new MetaError(response.status, body);
    return body;
  }
  const token = (conn, uid) => social.openToken(conn.encrypted, cfg.tokenKey, uid, conn.attemptId);
  return {
    async create(conn, uid, url, caption) {
      const result = await request(conn.account.id + '/media', token(conn, uid), { image_url: url, caption }, 'POST');
      if (!accountId(result.id)) throw new Error('invalid_container');
      return result.id;
    },
    async inspect(conn, uid, containerId) {
      if (!accountId(containerId)) throw new Error('invalid_container');
      const result = await request(containerId, token(conn, uid), { fields: 'status_code' });
      return result.status_code;
    },
    async publish(conn, uid, containerId) {
      const result = await request(conn.account.id + '/media_publish', token(conn, uid), { creation_id: containerId }, 'POST');
      if (!accountId(result.id)) throw new Error('invalid_media');
      return result.id;
    },
  };
}
function jpeg(value) {
  if (typeof value !== 'string' || value.length > images.MAX_BASE64 || !value.length ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 ||
      bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217 || bytes.toString('base64') !== value) return null;
  return bytes;
}
async function reserve(db, uid, data, cfg, now) {
  const id = checkedDraftId(data), r = refs(db, uid, id);
  const nonce = social.randomNonce(), ticketHash = social.hash(nonce);
  return db.runTransaction(async tx => {
    const prior = (await tx.get(r.job)).data();
    const conn = (await tx.get(r.conn)).data();
    const workspace = (await tx.get(r.workspace)).data();
    const user = (await tx.get(r.user)).data();
    const global = (await tx.get(r.global)).data();
    const bonus = await readBonus(tx, r.user, r.global, uid);
    owner(prior, uid); owner(user, uid);
    if (prior) return null; // persistent one-publish-per-draft reservation
    if (!eligible(conn, uid, cfg) || conn.account.id !== data.accountId)
      fail('failed-precondition', 'Refresh or reconnect the approved Instagram account with publishing access.');
    const draft = getDraft(workspace, uid, id);
    if (!draft || draft.version !== data.expectedVersion) fail('aborted', 'Save and reopen the latest draft before publishing.');
    const caption = draftCaption(draft);
    const postFooter = configuredFooter(cfg);
    approvedFooter(data, postFooter);
    const finalCaption = postFooter ? caption + '\n\n' + postFooter : caption;
    if (finalCaption.length > 2200) fail('invalid-argument', 'Shorten the caption so the app link and hashtags fit in the Instagram caption.');
    if (!validId(draft.imageId)) fail('failed-precondition', 'Save an image with the draft before publishing.');
    const image = (await tx.get(images.imageRef(db, uid, draft.imageId))).data();
    if (image?.uid !== uid || image.status !== 'completed' || !jpeg(image.imageBase64))
      fail('failed-precondition', 'The saved image is unavailable.');
    // Keep duplicate protection and draft validation based on the original
    // canonical caption, not the configurable link or footer version.
    const fingerprint = social.hash(JSON.stringify([uid, conn.account.id, social.hash(image.imageBase64), caption]));
    const duplicate = (await tx.get(lockRef(db, fingerprint))).data();
    if (duplicate) fail('already-exists', 'This image and caption already have a publication request. Check Instagram before posting again.');
    if (!remaining(user, global, bonus)) fail('resource-exhausted', 'Private publishing allowance reached.');
    const t = now();
    const job = { uid, draftId: id, draftVersion: draft.version, imageId: draft.imageId,
      accountId: conn.account.id, username: conn.account.username, connectionAttemptId: conn.attemptId,
      fingerprint, captionHash: social.hash(caption), postFooter, ticketHash, status: 'creating', startedAt: t, phaseAt: t, expiresAtMs: t + TICKET_MS };
    tx.set(r.user, { uid, used: count(user) + 1 });
    tx.set(r.global, { used: count(global) + 1 });
    tx.create(r.job, job);
    tx.create(lockRef(db, fingerprint), { uid, draftId: id });
    tx.create(ticketRef(db, ticketHash), { uid, draftId: id, imageId: draft.imageId, expiresAtMs: job.expiresAtMs });
    return { conn, caption: finalCaption, nonce };
  });
}
async function transition(db, uid, id, required, status, now, extra = {}) {
  const r = refs(db, uid, id);
  return db.runTransaction(async tx => {
    const job = (await tx.get(r.job)).data();
    owner(job, uid);
    if (!job || job.status !== required) return false;
    if (['failed','unknown','published'].includes(status)) finishWrites(tx, db, r, job, status, now(), extra);
    else tx.update(r.job, { status, phaseAt: now(), ...extra });
    return true;
  });
}
async function advance(db, uid, data, cfg, api, now) {
  const id = checkedDraftId(data), r = refs(db, uid, id);
  const claim = await db.runTransaction(async tx => {
    const job = (await tx.get(r.job)).data();
    const conn = (await tx.get(r.conn)).data();
    const draft = getDraft((await tx.get(r.workspace)).data(), uid, id);
    owner(job, uid);
    if (!job || job.status !== 'processing') return null;
    if (job.accountId !== data.accountId || job.draftVersion !== data.expectedVersion)
      fail('aborted', 'Review the original saved post and account.');
    approvedFooter(data, job.postFooter || '');
    const t = now();
    if (!sameDraft(draft, job) || !currentConnection(conn, job, uid, cfg) || t >= job.expiresAtMs) {
      finishWrites(tx, db, r, job, 'failed', t, { reason: 'draft_or_account_changed' });
      return null;
    }
    if (job.lastCheckedAt && t - job.lastCheckedAt < CHECK_MS) return null;
    tx.update(r.job, { status: 'checking', phaseAt: t, lastCheckedAt: t });
    return { job, conn };
  });
  if (!claim) return;
  let result;
  try { result = await api.inspect(claim.conn, uid, claim.job.containerId); }
  catch (error) {
    safeLog('container_status', error);
    await transition(db, uid, id, 'checking', 'processing', now);
    return;
  }
  if (result === 'ERROR' || result === 'EXPIRED') {
    await transition(db, uid, id, 'checking', 'failed', now, { reason: 'container_failed' });
    return;
  }
  if (result === 'PUBLISHED') {
    await transition(db, uid, id, 'checking', 'published', now);
    return;
  }
  if (result !== 'FINISHED') {
    await transition(db, uid, id, 'checking', 'processing', now);
    return;
  }
  // The only path allowed to send media_publish. Reserve it before the call.
  const ready = await db.runTransaction(async tx => {
    const job = (await tx.get(r.job)).data();
    const conn = (await tx.get(r.conn)).data();
    const draft = getDraft((await tx.get(r.workspace)).data(), uid, id);
    owner(job, uid);
    if (!job || job.status !== 'checking') return null;
    if (!sameDraft(draft, job) || !currentConnection(conn, job, uid, cfg) || now() >= job.expiresAtMs) {
      finishWrites(tx, db, r, job, 'failed', now(), { reason: 'draft_or_account_changed' });
      return null;
    }
    tx.update(r.job, { status: 'publishing', phaseAt: now() });
    tx.delete(ticketRef(db, job.ticketHash));
    return { job, conn };
  });
  if (!ready) return;
  let mediaId;
  try { mediaId = await api.publish(ready.conn, uid, ready.job.containerId); }
  catch (error) {
    safeLog('media_publish', error);
    // Any error/lost response after the publish call is ambiguous. Never retry POST.
    await transition(db, uid, id, 'publishing', 'unknown', now, { reason: 'publish_uncertain' });
    return;
  }
  await transition(db, uid, id, 'publishing', 'published', now, { mediaId });
}
async function reconcile(db, uid, data, cfg, api, now) {
  const id = checkedDraftId(data), r = refs(db, uid, id);
  await status(db, uid, data, cfg, now); // expire stale publishing claims first
  const claim = await db.runTransaction(async tx => {
    const job = (await tx.get(r.job)).data();
    const conn = (await tx.get(r.conn)).data();
    owner(job, uid);
    if (job?.status !== 'unknown' || !currentConnection(conn, job, uid, cfg) || !accountId(job.containerId)) return null;
    const t = now();
    if (job.lastCheckedAt && t - job.lastCheckedAt < CHECK_MS) return null;
    tx.update(r.job, { lastCheckedAt: t });
    return { job, conn };
  });
  if (!claim) return;
  try {
    if (await api.inspect(claim.conn, uid, claim.job.containerId) === 'PUBLISHED')
      await transition(db, uid, id, 'unknown', 'published', now, { reason: 'confirmed_by_container' });
  } catch (error) { safeLog('reconcile_status', error); }
}
async function publish(db, uid, data, cfg, api, now = Date.now) {
  const id = checkedDraftId(data);
  if (!cfg.enabled) fail('failed-precondition', 'Publishing is not enabled for this pilot.');
  if (data.action === 'check') {
    await reconcile(db, uid, data, cfg, api, now);
    return status(db, uid, data, cfg, now);
  }
  if (!['start','continue'].includes(data.action)) fail('invalid-argument', 'Invalid publishing action.');
  requireConfirmation(data);
  if (data.action === 'start') {
    const reserved = await reserve(db, uid, data, cfg, now);
    if (!reserved) return status(db, uid, data, cfg, now);
    let containerId;
    try {
      const url = DELIVERY + '?ticket=' + reserved.nonce;
      containerId = await api.create(reserved.conn, uid, url, reserved.caption);
    } catch (error) {
      safeLog('create_container', error);
      await transition(db, uid, id, 'creating', 'failed', now, { reason: 'create_failed' });
      return status(db, uid, data, cfg, now);
    }
    if (!await transition(db, uid, id, 'creating', 'processing', now, { containerId })) return status(db, uid, data, cfg, now);
  }
  await advance(db, uid, data, cfg, api, now);
  return status(db, uid, data, cfg, now);
}
async function deliver(db, ticket, cfg, now = Date.now) {
  if (!cfg.enabled || typeof ticket !== 'string' || !social.NONCE.test(ticket)) return null;
  const hash = social.hash(ticket);
  return db.runTransaction(async tx => {
    const capability = (await tx.get(ticketRef(db, hash))).data();
    if (!capability || !cfg.allowed(capability.uid) || !validId(capability.draftId) ||
        !validId(capability.imageId) || !Number.isFinite(capability.expiresAtMs) || now() >= capability.expiresAtMs) return null;
    const r = refs(db, capability.uid, capability.draftId);
    const job = (await tx.get(r.job)).data(), conn = (await tx.get(r.conn)).data();
    if (job?.uid !== capability.uid || job.ticketHash !== hash || job.imageId !== capability.imageId ||
        !['creating','processing','checking'].includes(job.status) || !currentConnection(conn, job, capability.uid, cfg)) return null;
    const workspace = (await tx.get(r.workspace)).data();
    if (!sameDraft(getDraft(workspace, capability.uid, capability.draftId), job)) return null;
    const image = (await tx.get(images.imageRef(db, capability.uid, capability.imageId))).data();
    if (image?.uid !== capability.uid || image.status !== 'completed') return null;
    return jpeg(image.imageBase64);
  });
}
module.exports = { PublishError, status, publish, deliver, graphApi, USER_LIMIT, GLOBAL_LIMIT, CHECK_MS, TICKET_MS };
