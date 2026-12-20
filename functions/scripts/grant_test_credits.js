'use strict';
// Local ADMIN operation only. Not exported as a Firebase Function.
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const core = require('./grant_test_credits_core');
const PROJECT = 'brandnextdoor';

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply') || args.length > 1)
    throw new Error('Use node scripts/grant_test_credits.js [--apply].');
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST)
    throw new Error('Emulator environment detected; stop. This campaign targets brandnextdoor.');
  const config = parseEnv(fs.readFileSync(path.resolve(__dirname, '../.env.brandnextdoor'), 'utf8'));
  const allowed = new Set((config.SOCIAL_PILOT_UIDS || '').split(',').map(uid => uid.trim()).filter(Boolean));
  if (!allowed.size) throw new Error('No SOCIAL_PILOT_UIDS in functions/.env.brandnextdoor. Stop and check the deployed allowlist.');
  const { initializeApp, applicationDefault, deleteApp } = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  const { getFirestore, FieldValue } = require('firebase-admin/firestore');
  const app = initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  try {
    const auth = getAuth(app);
    const walletDb = getFirestore(app);
    const socialDb = getFirestore(app, 'social-studio');
    const candidate = await core.plan(socialDb, auth, allowed);
    const pilotCount = candidate.pilotUids.filter(uid => allowed.has(uid)).length;
    console.log(JSON.stringify({
      project: PROJECT, grantId: core.GRANT_ID,
      mode: args.includes('--apply') ? 'apply' : 'dry-run',
      walletRecipients: candidate.uids.length, socialRecipients: pilotCount,
      skippedDisabledAtSnapshot: candidate.disabled || 0,
      maximumGrantTotals: { wallet: candidate.uids.length * core.AMOUNTS.wallet,
        captions: pilotCount * core.AMOUNTS.captions, images: pilotCount * core.AMOUNTS.images,
        publishing: pilotCount * core.AMOUNTS.publishing },
      amounts: core.AMOUNTS,
    }, null, 2));
    if (!args.includes('--apply')) {
      console.log('Dry run only: no credits were added. Review counts; then run with --apply.');
      return;
    }
    const result = await core.apply({ walletDb, socialDb, auth, allowed, candidate,
      stamp: () => FieldValue.serverTimestamp() });
    console.log('Grant result:', JSON.stringify(result, null, 2));
    console.log('Completed. Reopening the app will read the updated balances. Repeating this campaign does not grant twice.');
  } finally {
    await deleteApp(app);
  }
}
main().catch(error => {
  // Never log Firebase user emails, IDs, credentials, or raw API responses.
  console.error('Grant stopped:', typeof error?.code === 'string' || typeof error?.code === 'number' ? error.code :
    (error?.message?.startsWith('Cannot find module') ? 'Firebase Admin SDK not installed; run npm install in functions.' : 'Configuration, data validation or administrative access error.'));
  console.error('Some accounts may have been granted before the error. Resolve the issue and rerun the same campaign; do not change its ID.');
  process.exitCode = 1;
});
