'use strict';
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const { getFirestore } = require('firebase-admin/firestore');
const core = require('./social_publish_core');
const enabled = defineString('SOCIAL_PUBLISH_PILOT_ENABLED', { default: 'false' });
const landingUrl = defineString('SOCIAL_POST_LANDING_URL', { default: '' });
const options = { region: 'us-central1', maxInstances: 2, timeoutSeconds: 90, memory: '256MiB' };
function allowed(uid) {
  return !!uid && (process.env.SOCIAL_PILOT_UIDS || '').split(',').map(s => s.trim()).includes(uid);
}
function config() {
  return { enabled: enabled.value() === 'true', allowed, landingUrl: landingUrl.value(),
    template: process.env.SOCIAL_ALLOW_TEMPLATE_SCOPES === 'true' &&
      (process.env.SOCIAL_META_APP_ID || '1769266224290074') === '1769266224290074' &&
      (process.env.SOCIAL_META_CONFIG_ID || '1193410410337969') === '1193410410337969' };
}
function uidFor(request) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Please sign in again.');
  if (!allowed(uid)) throw new HttpsError('permission-denied', 'Social Studio is currently in private testing.');
  return uid;
}
async function safe(action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error instanceof core.PublishError) throw new HttpsError(error.code, error.message);
    throw new HttpsError('unavailable', 'Publishing status is unavailable. Refresh before trying again.');
  }
}
exports.getSocialPublishStatus = onCall(options, request => safe(() => {
  const uid = uidFor(request);
  return core.status(getFirestore('social-studio'), uid, request.data, config());
}));
exports.publishSocialDraft = onCall({ ...options, secrets: ['SOCIAL_META_APP_SECRET', 'SOCIAL_TOKEN_KEY'] }, request => safe(() => {
  const uid = uidFor(request);
  const cfg = { ...config(), appSecret: process.env.SOCIAL_META_APP_SECRET, tokenKey: process.env.SOCIAL_TOKEN_KEY };
  if (!cfg.appSecret || !cfg.tokenKey) throw new HttpsError('failed-precondition', 'Publishing credentials unavailable.');
  return core.publish(getFirestore('social-studio'), uid, request.data, cfg, core.graphApi(cfg));
}));
// Public only to allow Meta to fetch a seller-confirmed media container image.
// No public browsing, Firebase credentials, OpenAI key, account info or token.
exports.socialPublishImage = onRequest({ ...options, timeoutSeconds: 30, invoker: 'public' }, async (req, res) => {
  res.set({ 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
  if (!['GET','HEAD'].includes(req.method)) return res.status(405).set('Allow', 'GET, HEAD').send('');
  try {
    const bytes = await core.deliver(getFirestore('social-studio'), req.query.ticket, config());
    if (!bytes) return res.status(404).send('');
    res.set({ 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length) });
    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(bytes);
  } catch (_) { return res.status(404).send(''); }
});
