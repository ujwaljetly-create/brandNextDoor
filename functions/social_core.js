'use strict';

const crypto = require('node:crypto');

const GRAPH_VERSION = 'v26.0';
const REDIRECT_URI = 'https://us-central1-brandnextdoor.cloudfunctions.net/socialOAuthCallback';
const TTL_MS = 10 * 60 * 1000;
const ID = /^[0-9a-f]{32}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const META_ID = /^[0-9]{1,30}$/;
const REQUIRED_SCOPE = 'instagram_basic';
const ALLOWED_SCOPES = new Set([REQUIRED_SCOPE, 'public_profile', 'business_management']);
// Accept exactly the additional permissions in the existing Meta Unified
// Login template only when the private pilot explicitly opts in. This does not
// authorize any new API calls or change the default least-privilege policy.
const TEMPLATE_EXTRA_SCOPES = new Set([
  'ads_management', 'ads_read', 'instagram_manage_messages',
  'instagram_manage_comments', 'instagram_content_publish',
]);

function randomNonce() { return crypto.randomBytes(32).toString('base64url'); }
function randomId() { return crypto.randomBytes(16).toString('hex'); }
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function matchesHash(value, expected) {
  if (typeof value !== 'string' || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return crypto.timingSafeEqual(Buffer.from(hash(value), 'hex'), Buffer.from(expected, 'hex'));
}
function isLive(attempt, uid, now) {
  return !!attempt && attempt.uid === uid && Number.isFinite(attempt.expiresAt?.toMillis?.()) &&
    attempt.expiresAt.toMillis() > now;
}
function parseState(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  return parts.length === 2 && ID.test(parts[0]) && NONCE.test(parts[1]) ?
    { attemptId: parts[0], nonce: parts[1] } : null;
}
function canLaunch(attempt, ticket, now) {
  return !!attempt && isLive(attempt, attempt.uid, now) && attempt.status === 'created' &&
    typeof ticket === 'string' && NONCE.test(ticket) && matchesHash(ticket, attempt.launchHash);
}
function canConsume(attempt, nonce, browserProof, now) {
  return !!attempt && isLive(attempt, attempt.uid, now) && attempt.status === 'launched' &&
    NONCE.test(nonce || '') && NONCE.test(browserProof || '') &&
    matchesHash(nonce, attempt.stateHash) && matchesHash(browserProof, attempt.browserHash);
}
function loginUrl({ appId, configId, state }) {
  if (!META_ID.test(appId) || !META_ID.test(configId) || !parseState(state)) throw new Error('invalid_config');
  const url = new URL('https://www.facebook.com/' + GRAPH_VERSION + '/dialog/oauth');
  url.search = new URLSearchParams({
    client_id: appId, config_id: configId, redirect_uri: REDIRECT_URI,
    state, response_type: 'code', override_default_response_type: 'true',
  }).toString();
  return url.toString();
}
function validScopes(scopes, allowTemplateScopes = false) {
  return Array.isArray(scopes) && scopes.includes(REQUIRED_SCOPE) &&
    scopes.every((s) => ALLOWED_SCOPES.has(s) || (allowTemplateScopes === true && TEMPLATE_EXTRA_SCOPES.has(s)));
}
function validDebug(data, appId, now = Date.now(), allowTemplateScopes = false) {
  if (!data || data.is_valid !== true || String(data.app_id) !== appId ||
      !validScopes(data.scopes, allowTemplateScopes)) return false;
  // Meta may report 0 for a non-expiring system-user token.
  return [data.expires_at, data.data_access_expires_at].every((v) =>
    v == null || (Number.isSafeInteger(v) && (v === 0 || v * 1000 > now)));
}
function normalizeAccounts(rows) {
  if (!Array.isArray(rows)) throw new Error('invalid_assets');
  const result = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !META_ID.test(row.id) ||
        typeof row.username !== 'string' || !/^[A-Za-z0-9._]{1,100}$/.test(row.username)) continue;
    result.set(row.id, { id: row.id, username: row.username });
  }
  return [...result.values()];
}
function keyBytes(secret) {
  if (typeof secret !== 'string' || !NONCE.test(secret)) throw new Error('invalid_encryption_key');
  const key = Buffer.from(secret, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== secret) throw new Error('invalid_encryption_key');
  return key;
}
function sealToken(token, secret, uid, attemptId) {
  if (typeof token !== 'string' || !token || token.length > 16000 || !ID.test(attemptId)) throw new Error('invalid_token');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes(secret), iv);
  cipher.setAAD(Buffer.from(JSON.stringify(['bnd-social-v1', uid, attemptId])));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return { version: 1, iv: iv.toString('base64url'), data: ciphertext.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
}
function openToken(envelope, secret, uid, attemptId) {
  if (envelope?.version !== 1) throw new Error('invalid_envelope');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes(secret), Buffer.from(envelope.iv, 'base64url'));
  decipher.setAAD(Buffer.from(JSON.stringify(['bnd-social-v1', uid, attemptId])));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64url')), decipher.final()]).toString('utf8');
}
async function graphGet(path, params, bearer, fetcher = fetch) {
  // Never follow Graph paging URLs or redirects, and never log the URL/body.
  const url = new URL('https://graph.facebook.com/' + GRAPH_VERSION + '/' + path);
  url.search = new URLSearchParams(params).toString();
  const response = await fetcher(url, {
    headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
    redirect: 'error', signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('meta_request_failed');
  const result = await response.json();
  if (!result || result.error) throw new Error('meta_request_failed');
  return result;
}
async function exchangeAndDiscover({ appId, appSecret, code, allowTemplateScopes = false, fetcher = fetch }) {
  const tokenResult = await graphGet('oauth/access_token', {
    client_id: appId, client_secret: appSecret, redirect_uri: REDIRECT_URI, code,
  }, null, fetcher);
  const token = tokenResult.access_token;
  if (typeof token !== 'string' || !token || token.length > 16000) throw new Error('invalid_token');
  const debug = await graphGet('debug_token', { input_token: token }, appId + '|' + appSecret, fetcher);
  if (!validDebug(debug.data, appId, Date.now(), allowTemplateScopes)) throw new Error('permissions_unexpected');
  const proof = crypto.createHmac('sha256', appSecret).update(token).digest('hex');
  const rows = [];
  let after;
  for (let page = 0; page < 3; page++) {
    const params = { fields: 'id,username', limit: '50', appsecret_proof: proof };
    if (after) params.after = after;
    const result = await graphGet('me/assigned_instagram_accounts', params, token, fetcher);
    if (!Array.isArray(result.data)) throw new Error('invalid_assets');
    rows.push(...result.data);
    if (!result.paging?.next) return { token, accounts: normalizeAccounts(rows), scopes: [...new Set(debug.data.scopes)] };
    after = result.paging?.cursors?.after;
    if (typeof after !== 'string' || !after || after.length > 2048) throw new Error('invalid_pagination');
  }
  throw new Error('too_many_assets');
}
module.exports = {
  REDIRECT_URI, TTL_MS, ID, NONCE, META_ID, randomNonce, randomId, hash, isLive, parseState,
  canLaunch, canConsume, loginUrl, validScopes, validDebug, normalizeAccounts, sealToken, openToken, exchangeAndDiscover,
};
