'use strict';

// Bonus totals live separately from the lifetime consumption counters, so even
// an older function revision finishing during a rollout cannot overwrite them.
const bonusRef = usage => usage.collection('testCreditGrants').doc('total');
function bonusCount(doc, uid) {
  if (!doc) return 0;
  if ((uid !== undefined && doc.uid !== uid) ||
      !Number.isSafeInteger(doc.bonus) || doc.bonus < 0 ||
      doc.bonus > Number.MAX_SAFE_INTEGER - 1000) {
    throw new Error('Invalid private test allowance');
  }
  return doc.bonus;
}
async function readBonus(tx, user, global, uid) {
  const [u, g] = await Promise.all([tx.get(bonusRef(user)), tx.get(bonusRef(global))]);
  return { user: bonusCount(u.data(), uid), global: bonusCount(g.data()) };
}
module.exports = { bonusRef, bonusCount, readBonus };
