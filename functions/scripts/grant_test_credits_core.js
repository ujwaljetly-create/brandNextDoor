'use strict';
const { createHash } = require('node:crypto');
const { bonusRef, bonusCount } = require('../social_test_quota');

// One approved, immutable grant campaign. Do not change the ID on retry.
const GRANT_ID = 'social-pilot-test-topup-01';
const AMOUNTS = Object.freeze({ wallet: 100, captions: 10, images: 3, publishing: 3 });
const FEATURES = Object.freeze({ captions: 'captionUsage', images: 'socialImageUsage', publishing: 'socialPublishUsage' });
const MAX_RECIPIENTS = 250;
const hash = uid => createHash('sha256').update(uid).digest('hex');
function validateUid(uid) {
  if (typeof uid !== 'string' || !uid.length || uid.length > 128 || uid.includes('/') ||
      uid === '.' || uid === '..' || /^__.*__$/.test(uid)) throw new Error('Unsupported Firebase user ID; stop and review.');
}
function validateCampaign(c) {
  if (!Array.isArray(c?.uids) || !Array.isArray(c?.pilotUids) || c.uids.length > MAX_RECIPIENTS ||
      new Set(c.uids).size !== c.uids.length || new Set(c.pilotUids).size !== c.pilotUids.length ||
      !c.pilotUids.every(uid => c.uids.includes(uid)) ||
      !Object.keys(AMOUNTS).every(k => c.amounts?.[k] === AMOUNTS[k])) {
    throw new Error('Existing grant campaign is invalid. Stop and review; do not change the grant ID.');
  }
  c.uids.forEach(validateUid);
  return c;
}
async function inventory(auth, allowed) {
  const uids = [];
  const seen = new Set();
  let pageToken, disabled = 0;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const user of page.users) {
      if (user.disabled) { disabled++; continue; }
      validateUid(user.uid);
      if (seen.has(user.uid)) throw new Error('Unexpected duplicate user from Authentication.');
      seen.add(user.uid);
      uids.push(user.uid);
      if (uids.length > MAX_RECIPIENTS) throw new Error('More than 250 enabled users; stop and review the grant budget.');
    }
    pageToken = page.pageToken;
  } while (pageToken);
  uids.sort();
  return validateCampaign({ uids, pilotUids: uids.filter(uid => allowed.has(uid)), amounts: { ...AMOUNTS }, disabled });
}
const campaignRef = db => db.collection('testCreditGrants').doc(GRANT_ID);
async function plan(db, auth, allowed) {
  const prior = await campaignRef(db).get();
  return prior.exists ? validateCampaign(prior.data()) : inventory(auth, allowed);
}
async function reserveCampaign(db, candidate, stamp) {
  validateCampaign(candidate);
  const ref = campaignRef(db);
  return db.runTransaction(async tx => {
    const prior = await tx.get(ref);
    if (prior.exists) return validateCampaign(prior.data());
    const campaign = { ...candidate, createdAt: stamp() };
    tx.create(ref, campaign);
    return campaign;
  });
}
async function grantWallet(db, uid, stamp) {
  validateUid(uid);
  const ref = db.collection('ai_wallets').doc(uid);
  const ledger = ref.collection('ledger').doc('test_grant_' + GRANT_ID);
  const trial = ref.collection('ledger').doc('welcome_trial');
  return db.runTransaction(async tx => {
    const [wallet, event, welcome] = await Promise.all([tx.get(ref), tx.get(ledger), tx.get(trial)]);
    if (event.exists) {
      const prior = event.data();
      if (prior.feature !== 'test_credit_grant' || prior.delta !== AMOUNTS.wallet || prior.status !== 'completed' || !wallet.exists)
        throw new Error('Wallet grant record requires review.');
      return false;
    }
    const at = stamp();
    const entry = { feature: 'test_credit_grant', delta: AMOUNTS.wallet, status: 'completed', createdAt: at, grantId: GRANT_ID };
    if (!wallet.exists) {
      if (welcome.exists) throw new Error('Trial ledger exists without a wallet. Review before granting.');
      // Honor the original 30-credit first-use trial as well as the extra grant.
      tx.create(ref, { balance: 30 + AMOUNTS.wallet, trialGranted: true, createdAt: at, updatedAt: at });
      tx.create(trial, { feature: 'welcome_trial', delta: 30, status: 'completed', createdAt: at });
    } else {
      const balance = wallet.data().balance;
      if (!Number.isSafeInteger(balance) || balance < 0 || balance > Number.MAX_SAFE_INTEGER - AMOUNTS.wallet)
        throw new Error('Wallet balance requires review.');
      tx.update(ref, { balance: balance + AMOUNTS.wallet, updatedAt: at });
    }
    tx.create(ledger, entry);
    return true;
  });
}
async function grantSocial(db, uid, stamp) {
  validateUid(uid);
  return db.runTransaction(async tx => {
    const updates = [];
    for (const [feature, collection] of Object.entries(FEATURES)) {
      const usage = db.collection(collection).doc(hash(uid));
      const global = db.collection(collection).doc('pilot-total');
      const marker = usage.collection('testCreditGrants').doc(GRANT_ID);
      const userTotal = bonusRef(usage), globalTotal = bonusRef(global);
      const [prior, u, g] = await Promise.all([tx.get(marker), tx.get(userTotal), tx.get(globalTotal)]);
      if (prior.exists) {
        const row = prior.data();
        if (row.uid !== uid || row.bonus !== AMOUNTS[feature] || !u.exists || !g.exists)
          throw new Error('Social grant record requires review.');
        continue;
      }
      const add = AMOUNTS[feature];
      const userBonus = bonusCount(u.data(), uid) + add, globalBonus = bonusCount(g.data()) + add;
      if (userBonus > Number.MAX_SAFE_INTEGER - 1000 || globalBonus > Number.MAX_SAFE_INTEGER - 1000)
        throw new Error('Allowance overflow.');
      updates.push({ marker, userTotal, globalTotal, userBonus, globalBonus, add });
    }
    const at = stamp();
    for (const row of updates) {
      tx.set(row.userTotal, { uid, bonus: row.userBonus, updatedAt: at });
      tx.set(row.globalTotal, { bonus: row.globalBonus, updatedAt: at });
      tx.create(row.marker, { uid, bonus: row.add, createdAt: at, grantId: GRANT_ID });
    }
    return updates.length;
  });
}
async function apply({ walletDb, socialDb, auth, allowed, candidate, stamp }) {
  const campaign = await reserveCampaign(socialDb, candidate, stamp);
  const pilotSet = new Set(campaign.pilotUids);
  const result = { walletGranted: 0, walletAlreadyGranted: 0, socialFeaturesGranted: 0,
    socialFeaturesAlreadyGranted: 0, skippedDisabledOrDeleted: 0, skippedRemovedFromPilot: 0 };
  for (const uid of campaign.uids) {
    let user;
    try { user = await auth.getUser(uid); }
    catch (error) {
      if (error?.code === 'auth/user-not-found') { result.skippedDisabledOrDeleted++; continue; }
      throw error;
    }
    if (user.disabled) { result.skippedDisabledOrDeleted++; continue; }
    if (await grantWallet(walletDb, uid, stamp)) result.walletGranted++;
    else result.walletAlreadyGranted++;
    if (pilotSet.has(uid)) {
      if (!allowed.has(uid)) { result.skippedRemovedFromPilot++; continue; }
      const granted = await grantSocial(socialDb, uid, stamp);
      result.socialFeaturesGranted += granted;
      result.socialFeaturesAlreadyGranted += 3 - granted;
    }
  }
  return result;
}
module.exports = { GRANT_ID, AMOUNTS, FEATURES, MAX_RECIPIENTS, inventory, plan, reserveCampaign, grantWallet, grantSocial, apply };
