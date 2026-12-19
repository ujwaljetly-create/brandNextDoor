'use strict';

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineString, defineSecret } = require('firebase-functions/params');
const { getFirestore, Timestamp, FieldValue } = require('firebase-admin/firestore');
const core = require('./social_core');

// Named database only: no fallback to the app's existing default database.
// Keep the pilot closed by default and configure only explicit Firebase test UIDs.
const pilotUids = defineString('SOCIAL_PILOT_UIDS', { default: '' });
const metaAppId = defineString('SOCIAL_META_APP_ID', { default: '1769266224290074' });
const metaConfigId = defineString('SOCIAL_META_CONFIG_ID', { default: '1193410410337969' });
const allowTemplate = defineString('SOCIAL_ALLOW_TEMPLATE_SCOPES', { default: 'false' });
const metaSecret = defineSecret('SOCIAL_META_APP_SECRET');
const tokenKey = defineSecret('SOCIAL_TOKEN_KEY');
const options = { region: 'us-central1', maxInstances: 3, timeoutSeconds: 60 };
const COOKIE = '__Host-bnd-social';

function db() { return getFirestore('social-studio'); }
function sessionRef(database, uid) { return database.collection('sessions').doc(core.hash(uid)); }
function connectionRef(database, uid) { return database.collection('connections').doc(core.hash(uid)); }
function attemptRef(database, id) { return database.collection('attempts').doc(id); }
function allowed(uid) { return !!uid && pilotUids.value().split(',').map((s) => s.trim()).includes(uid); }
function authUid(request, requirePilot = true) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Please sign in again.');
  if (requirePilot && !allowed(uid)) throw new HttpsError('permission-denied', 'Social Studio is currently in private testing.');
  return uid;
}
function expireAfter(ms) { return Timestamp.fromMillis(Date.now() + ms); }
function config() { return { appId: metaAppId.value(), configId: metaConfigId.value() }; }
function templateEnabled() {
  // This exception is bound to the exact existing configuration and remains
  // disabled by default. Only an allowlisted user can reach the token exchange.
  return allowTemplate.value() === 'true' &&
    metaAppId.value() === '1769266224290074' && metaConfigId.value() === '1193410410337969';
}
function statusMessage(status) {
  return ({
    created: 'Open the Meta login link to continue.',
    launched: 'Complete Meta login in your browser, then return here.',
    processing: 'Checking your Meta account. Refresh in a moment.',
    ready: 'Choose the Instagram account you want to connect.',
    cancelled: 'The connection was cancelled. You can try again.',
    failed: 'We could not complete the connection. Check your Meta permissions and try again.',
    expired: 'The connection request expired. Please start again.',
  })[status] || '';
}
function friendlyError(error) {
  if (error instanceof HttpsError) throw error;
  // Do not disclose raw Firebase, Meta, or credential errors.
  throw new HttpsError('unavailable', 'Social Studio is temporarily unavailable. Please try again.');
}

exports.startSocialConnection = onCall(options, async (request) => {
  const uid = authUid(request);
  try {
    const cfg = config();
    if (!core.META_ID.test(cfg.appId) || !core.META_ID.test(cfg.configId)) throw new HttpsError('failed-precondition', 'Social Studio has not been configured yet.');
    const database = db();
    const id = core.randomId();
    const ticket = core.randomNonce();
    const session = sessionRef(database, uid);
    const expiresAt = expireAfter(core.TTL_MS);
    await database.runTransaction(async (tx) => {
      const old = (await tx.get(session)).data();
      if (old?.lastStartedAt?.toMillis() > Date.now() - 30000) throw new HttpsError('resource-exhausted', 'Please wait 30 seconds before trying again.');
      if (core.ID.test(old?.attemptId || '')) tx.delete(attemptRef(database, old.attemptId));
      tx.create(attemptRef(database, id), { uid, status: 'created', launchHash: core.hash(ticket), expiresAt });
      tx.set(session, { uid, attemptId: id, lastStartedAt: Timestamp.now() });
    });
    const url = new URL(core.REDIRECT_URI);
    url.search = new URLSearchParams({ attempt: id, launch: ticket }).toString();
    return { authorizationUrl: url.toString(), expiresAt: expiresAt.toMillis() };
  } catch (error) { friendlyError(error); }
});

function browserProof(req) {
  const cookies = (req.headers.cookie || '').split(';').map((part) => part.trim());
  const matching = cookies.filter((part) => part.startsWith(COOKIE + '='));
  return matching.length === 1 ? matching[0].slice(COOKIE.length + 1) : '';
}
function browserPage(res, status, message) {
  res.status(status).type('text/plain').send(message + '\nReturn to Brand Next Door and refresh Social Studio.');
}
function activeAttempt(attempt, session, id) {
  return attempt && allowed(attempt.uid) && session?.uid === attempt.uid && session.attemptId === id;
}
async function finalize(database, ref, id, uid, update) {
  return database.runTransaction(async (tx) => {
    const snapshot = (await tx.get(ref)).data();
    const session = (await tx.get(sessionRef(database, uid))).data();
    if (!core.isLive(snapshot, uid, Date.now()) || snapshot.status !== 'processing' || !activeAttempt(snapshot, session, id)) return false;
    tx.update(ref, update);
    return true;
  });
}

exports.socialOAuthCallback = onRequest({ ...options, secrets: [metaSecret, tokenKey], invoker: 'public' }, async (req, res) => {
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  });
  if (req.method !== 'GET') return res.status(405).set('Allow', 'GET').send('Method not allowed.');
  try {
    const database = db();
    if (typeof req.query.launch === 'string') {
      const id = req.query.attempt;
      if (typeof id !== 'string' || !core.ID.test(id)) return browserPage(res, 400, 'Invalid connection link.');
      const stateNonce = core.randomNonce();
      const proof = core.randomNonce();
      const target = core.loginUrl({ ...config(), state: id + '.' + stateNonce });
      const accepted = await database.runTransaction(async (tx) => {
        const ref = attemptRef(database, id);
        const attempt = (await tx.get(ref)).data();
        if (!core.canLaunch(attempt, req.query.launch, Date.now())) return false;
        const session = (await tx.get(sessionRef(database, attempt.uid))).data();
        if (!activeAttempt(attempt, session, id)) return false;
        tx.update(ref, { status: 'launched', launchHash: FieldValue.delete(), stateHash: core.hash(stateNonce), browserHash: core.hash(proof) });
        return true;
      });
      if (!accepted) return browserPage(res, 400, 'This connection link is expired or has already been opened.');
      res.set('Set-Cookie', COOKIE + '=' + proof + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600');
      return res.redirect(302, target);
    }

    const state = core.parseState(req.query.state);
    if (!state) return browserPage(res, 400, 'Invalid or expired connection request.');
    const ref = attemptRef(database, state.attemptId);
    const uid = await database.runTransaction(async (tx) => {
      const attempt = (await tx.get(ref)).data();
      if (!core.canConsume(attempt, state.nonce, browserProof(req), Date.now())) return null;
      const session = (await tx.get(sessionRef(database, attempt.uid))).data();
      if (!activeAttempt(attempt, session, state.attemptId)) return null;
      // Consume before exchanging the code, including errors and cancellations.
      tx.update(ref, { status: 'processing', stateHash: FieldValue.delete(), browserHash: FieldValue.delete() });
      return attempt.uid;
    });
    if (!uid) return browserPage(res, 400, 'Invalid or expired connection request.');
    res.set('Set-Cookie', COOKIE + '=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    if (req.query.error || typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 4096) {
      await finalize(database, ref, state.attemptId, uid, { status: 'cancelled' });
      return browserPage(res, 200, 'Connection cancelled.');
    }
    try {
      const result = await core.exchangeAndDiscover({
        appId: config().appId, appSecret: metaSecret.value(), code: req.query.code,
        allowTemplateScopes: templateEnabled(),
      });
      if (result.accounts.length === 0) throw new Error('no_instagram_assets');
      const encrypted = core.sealToken(result.token, tokenKey.value(), uid, state.attemptId);
      if (!await finalize(database, ref, state.attemptId, uid, {
        status: 'ready', accounts: result.accounts, scopes: result.scopes, encrypted, expiresAt: expireAfter(core.TTL_MS),
      })) return browserPage(res, 400, 'This connection request expired or was replaced.');
      return browserPage(res, 200, 'Meta authorization received. Confirm your Instagram account in the app.');
    } catch (_) {
      await finalize(database, ref, state.attemptId, uid, { status: 'failed' });
      return browserPage(res, 200, 'We could not discover an authorized Instagram account.');
    }
  } catch (_) {
    return browserPage(res, 503, 'Social Studio is temporarily unavailable.');
  }
});

exports.getSocialAccounts = onCall(options, async (request) => {
  const uid = authUid(request, false);
  if (!allowed(uid)) return { enabled: false, account: null, pending: null };
  try {
    const database = db();
    const [sessionSnap, connectionSnap] = await Promise.all([
      sessionRef(database, uid).get(), connectionRef(database, uid).get(),
    ]);
    const session = sessionSnap.data();
    const connection = connectionSnap.data();
    let pending = null;
    if (session?.uid === uid && core.ID.test(session.attemptId || '')) {
      const attempt = (await attemptRef(database, session.attemptId).get()).data();
      if (attempt?.uid === uid) {
        const status = core.isLive(attempt, uid, Date.now()) ? attempt.status : 'expired';
        pending = { attemptId: session.attemptId, status, message: statusMessage(status),
          accounts: status === 'ready' ? core.normalizeAccounts(attempt.accounts) : [] };
      } else pending = { status: 'expired', message: statusMessage('expired'), accounts: [] };
    }
    return { enabled: true, account: connection?.uid === uid ? {
      id: connection.account.id, username: connection.account.username,
    } : null, pending };
  } catch (error) { friendlyError(error); }
});

exports.confirmSocialConnection = onCall(options, async (request) => {
  const uid = authUid(request);
  const { attemptId, accountId } = request.data || {};
  if (typeof attemptId !== 'string' || !core.ID.test(attemptId) || typeof accountId !== 'string' || !core.META_ID.test(accountId)) {
    throw new HttpsError('invalid-argument', 'Please select an authorized Instagram account.');
  }
  try {
    const database = db();
    await database.runTransaction(async (tx) => {
      const session = sessionRef(database, uid);
      const attempt = attemptRef(database, attemptId);
      const current = (await tx.get(session)).data();
      const record = (await tx.get(attempt)).data();
      if (current?.uid !== uid || current.attemptId !== attemptId || !core.isLive(record, uid, Date.now()) || record.status !== 'ready') {
        throw new HttpsError('failed-precondition', 'This connection request expired. Please start again.');
      }
      const account = core.normalizeAccounts(record.accounts).find((item) => item.id === accountId);
      if (!account || !record.encrypted || !core.validScopes(record.scopes, templateEnabled())) {
        throw new HttpsError('permission-denied', 'This account was not authorized.');
      }
      tx.set(connectionRef(database, uid), { uid, account, attemptId, encrypted: record.encrypted,
        scopes: record.scopes, connectedAt: Timestamp.now() });
      tx.delete(attempt);
      tx.update(session, { attemptId: FieldValue.delete() });
    });
    return { connected: true };
  } catch (error) { friendlyError(error); }
});

exports.disconnectSocialAccount = onCall(options, async (request) => {
  const uid = authUid(request, false);
  try {
    const database = db();
    await database.runTransaction(async (tx) => {
      const session = sessionRef(database, uid);
      const current = (await tx.get(session)).data();
      const connection = connectionRef(database, uid);
      const saved = (await tx.get(connection)).data();
      if (current?.uid === uid) {
        if (core.ID.test(current.attemptId || '')) tx.delete(attemptRef(database, current.attemptId));
        // Preserve the start throttle, even on disconnect.
        tx.update(session, { attemptId: FieldValue.delete() });
      }
      if (saved?.uid === uid) tx.delete(connection);
    });
    return { disconnected: true };
  } catch (error) { friendlyError(error); }
});
