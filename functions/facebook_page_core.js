'use strict';

const crypto = require('node:crypto');
const social = require('./social_core');
const GRAPH_VERSION = 'v26.0';
const REDIRECT_URI = 'https://us-central1-brandnextdoor.cloudfunctions.net/facebookPageOAuthCallback';
const REQUIRED = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
const ALLOWED = new Set([...REQUIRED, 'public_profile', 'business_management']);
const CONTENT_TASKS = new Set(['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL']);

function loginUrl({ appId, configId, state }) {
  if (!social.META_ID.test(appId) || !social.META_ID.test(configId) || !social.parseState(state)) throw new Error('invalid_config');
  const url = new URL('https://www.facebook.com/' + GRAPH_VERSION + '/dialog/oauth');
  url.search = new URLSearchParams({
    client_id: appId, config_id: configId, redirect_uri: REDIRECT_URI,
    state, response_type: 'code', override_default_response_type: 'true',
  }).toString();
  return url.toString();
}
function validScopes(scopes) {
  return Array.isArray(scopes) && REQUIRED.every((s) => scopes.includes(s)) && scopes.every((s) => ALLOWED.has(s));
}
function validDebug(data, appId, now = Date.now()) {
  return !!data && data.is_valid === true && String(data.app_id) === appId &&
    data.type === 'USER' && validScopes(data.scopes) &&
    [data.expires_at, data.data_access_expires_at].every((v) =>
      v == null || (Number.isSafeInteger(v) && (v === 0 || v * 1000 > now)));
}
function pageMetadata(row) {
  if (!row || typeof row.id !== 'string' || !social.META_ID.test(row.id) ||
      typeof row.name !== 'string' || !row.name.trim() || row.name.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(row.name)) return null;
  return { id: row.id, name: row.name.trim() };
}
function normalizeAccounts(rows) {
  if (!Array.isArray(rows)) throw new Error('invalid_assets');
  return [...new Map(rows.map(pageMetadata).filter(Boolean).map((row) => [row.id, row])).values()];
}
function hasPageScope(debug, id) {
  // If Meta reports granular target IDs for these grants, respect those targets.
  const granular = debug.granular_scopes;
  if (granular == null) return true;
  if (!Array.isArray(granular)) return false;
  return REQUIRED.every((scope) => {
    const grants = granular.filter((item) => item?.scope === scope);
    return grants.length === 0 || grants.every((item) => item.target_ids == null) ||
      grants.some((item) => Array.isArray(item.target_ids) && item.target_ids.map(String).includes(id));
  });
}
function authorizedPages(rows, debug) {
  if (!Array.isArray(rows)) throw new Error('invalid_assets');
  const pages = new Map();
  for (const row of rows) {
    const page = pageMetadata(row);
    if (!page || !Array.isArray(row.tasks) || !row.tasks.some((task) => CONTENT_TASKS.has(task)) ||
        !hasPageScope(debug, page.id) || typeof row.access_token !== 'string' ||
        !row.access_token || row.access_token.length > 4096) continue;
    pages.set(page.id, { ...page, token: row.access_token });
  }
  return [...pages.values()];
}
async function graphGet(path, params, bearer, fetcher) {
  const url = new URL('https://graph.facebook.com/' + GRAPH_VERSION + '/' + path);
  url.search = new URLSearchParams(params).toString();
  const result = await fetcher(url, {
    headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!result.ok) throw new Error('meta_request_failed');
  const body = await result.json();
  if (!body || body.error) throw new Error('meta_request_failed');
  return body;
}
async function exchangeAndDiscover({ appId, appSecret, code, fetcher = fetch }) {
  const tokenResult = await graphGet('oauth/access_token', {
    client_id: appId, client_secret: appSecret, redirect_uri: REDIRECT_URI, code,
  }, null, fetcher);
  const token = tokenResult.access_token;
  if (typeof token !== 'string' || !token || token.length > 16000) throw new Error('invalid_token');
  const debug = (await graphGet('debug_token', { input_token: token }, appId + '|' + appSecret, fetcher)).data;
  if (!validDebug(debug, appId)) throw new Error('permissions_unexpected');
  const proof = crypto.createHmac('sha256', appSecret).update(token).digest('hex');
  const rows = [];
  let after;
  for (let i = 0; i < 3; i++) {
    const params = { fields: 'id,name,access_token,tasks', limit: '50', appsecret_proof: proof };
    if (after) params.after = after;
    const result = await graphGet('me/accounts', params, token, fetcher);
    if (!Array.isArray(result.data) || result.data.length > 50) throw new Error('invalid_assets');
    rows.push(...result.data);
    if (!result.paging?.next) {
      const accounts = authorizedPages(rows, debug);
      // Bound temporary encrypted material to well below Firestore's 1 MiB limit.
      if (accounts.length > 25) throw new Error('too_many_assets');
      return { accounts, scopes: [...new Set(debug.scopes)] };
    }
    after = result.paging?.cursors?.after;
    if (typeof after !== 'string' || !after || after.length > 2048) throw new Error('invalid_pagination');
  }
  throw new Error('too_many_assets');
}
function pageTokenOwner(uid, pageId) {
  return JSON.stringify(['facebook-page-v1', uid, pageId]);
}
function sealPageToken(token, secret, uid, attemptId, pageId) {
  return social.sealToken(token, secret, pageTokenOwner(uid, pageId), attemptId);
}
function openPageToken(envelope, secret, uid, attemptId, pageId) {
  return social.openToken(envelope, secret, pageTokenOwner(uid, pageId), attemptId);
}
module.exports = { ...social, REDIRECT_URI, loginUrl, validScopes, validDebug, normalizeAccounts,
  authorizedPages, exchangeAndDiscover, sealPageToken, openPageToken };
