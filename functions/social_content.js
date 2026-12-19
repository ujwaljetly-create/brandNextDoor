'use strict';
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const { getFirestore } = require('firebase-admin/firestore');
const core = require('./social_content_core');
const enabled = defineString('SOCIAL_CONTENT_PILOT_ENABLED', { default: 'false' });
const options = { region: 'us-central1', timeoutSeconds: 60, maxInstances: 3 };

function uidFor(request) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Please sign in again.');
  if (!(process.env.SOCIAL_PILOT_UIDS || '').split(',').map(s => s.trim()).includes(uid)) {
    throw new HttpsError('permission-denied', 'Social Studio is currently in private testing.');
  }
  return uid;
}
async function safe(action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error instanceof core.ContentError) throw new HttpsError(error.code, error.message);
    throw new HttpsError('unavailable', 'Social Studio is temporarily unavailable. Try again.');
  }
}
exports.manageSocialDrafts = onCall(options, request => safe(() => {
  const uid = uidFor(request);
  return core.manage(getFirestore('social-studio'), uid, request.data, enabled.value() === 'true');
}));
// Keep the Social Studio provider credential isolated from the existing AI wallet.
exports.generateSocialCaption = onCall({ ...options, secrets: ['SOCIAL_OPENAI_API_KEY'] }, request => safe(() => {
  const uid = uidFor(request);
  const key = process.env.SOCIAL_OPENAI_API_KEY?.trim();
  if (!key || /\s/.test(key)) throw new HttpsError('failed-precondition', 'AI captions are temporarily unavailable.');
  return core.generate(getFirestore('social-studio'), uid, request.data,
    enabled.value() === 'true', fields => core.openAiCaption(fields, key));
}));

