'use strict';
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const { getFirestore } = require('firebase-admin/firestore');
const core = require('./social_image_core');
const enabled = defineString('SOCIAL_IMAGE_PILOT_ENABLED', { default: 'false' });
const options = { region: 'us-central1', maxInstances: 2, memory: '512MiB' };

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
    if (error instanceof core.ImageError) throw new HttpsError(error.code, error.message);
    throw new HttpsError('unavailable', 'Social images are temporarily unavailable. Try again.');
  }
}
exports.getSocialImage = onCall({ ...options, timeoutSeconds: 60 }, request => safe(() => {
  const uid = uidFor(request);
  return core.read(getFirestore('social-studio'), uid, request.data, enabled.value() === 'true');
}));
exports.generateSocialImage = onCall({ ...options, timeoutSeconds: 180, secrets: ['SOCIAL_IMAGE_API_KEY'] }, request => safe(() => {
  const uid = uidFor(request);
  if (enabled.value() !== 'true') throw new HttpsError('failed-precondition', 'Image generation is not enabled.');
  const key = process.env.SOCIAL_IMAGE_API_KEY?.trim();
  if (!key || /\s/.test(key)) throw new HttpsError('failed-precondition', 'AI image generation is temporarily unavailable.');
  return core.generate(getFirestore('social-studio'), uid, request.data, true, fields => core.openAiImage(fields, key));
}));
