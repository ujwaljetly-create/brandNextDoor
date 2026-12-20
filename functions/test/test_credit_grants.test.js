'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const core = require('../scripts/grant_test_credits_core');
const content = require('../social_content_core');
const image = require('../social_image_core');
const publish = require('../social_publish_core');
const { bonusRef } = require('../social_test_quota');
const hash = uid => createHash('sha256').update(uid).digest('hex');
const stamp = () => 123456;
function database() {
  const rows = new Map();
  let queue = Promise.resolve();
  const snapshot = p => ({ exists: rows.has(p), data: () => structuredClone(rows.get(p)) });
  const ref = p => ({ path:p, get:async()=>snapshot(p), collection:n=>({doc:id=>ref(p+'/'+n+'/'+id)}) });
  return {
    rows, collection:n=>({doc:id=>ref(n+'/'+id)}),
    runTransaction(fn) {
      const result=queue.then(async()=>{
        let writing=false;
        const writes=[];
        const write=action=>{writing=true;writes.push(action);};
        const t={
          get:async r=>{assert(!writing,'reads must precede writes');return snapshot(r.path);},
          create:(r,v)=>write(()=>{assert(!rows.has(r.path));rows.set(r.path,structuredClone(v));}),
          set:(r,v)=>write(()=>rows.set(r.path,structuredClone(v))),
          update:(r,v)=>write(()=>{assert(rows.has(r.path));rows.set(r.path,{...rows.get(r.path),...structuredClone(v)});}),
          delete:r=>write(()=>rows.delete(r.path)),
        };
        const output=await fn(t);writes.forEach(w=>w());return output;
      });
      queue=result.catch(()=>{});return result;
    },
  };
}
const auth = list => ({
  async listUsers(limit, token) {
    assert.equal(limit,1000);
    const i=token?Number(token):0;
    return {users:list.slice(i,i+2),pageToken:i+2<list.length?String(i+2):undefined};
  },
  async getUser(uid) {
    const user=list.find(u=>u.uid===uid);
    if (!user) throw Object.assign(new Error('not found'),{code:'auth/user-not-found'});
    return user;
  },
});
const root = (name, uid) => name+'/'+hash(uid);
const total=(name,uid)=>root(name,uid)+'/testCreditGrants/total';
const global=name=>name+'/pilot-total/testCreditGrants/total';
const statusId='00000000000000000000000000000001';
const cfg={enabled:true,template:true,allowed:()=>true};
test('dry run inventories paged active users and does not mutate either database',async()=>{
  const db=database();
  const candidate=await core.plan(db,auth([{uid:'c'},{uid:'b',disabled:true},{uid:'a'}]),new Set(['a','b']));
  assert.deepEqual(candidate.uids,['a','c']); assert.deepEqual(candidate.pilotUids,['a']);
  assert.equal(candidate.disabled,1); assert.equal(db.rows.size,0);
});
test('campaign adds wallet credits to all enabled users, social only to allowlist, retry stays idempotent',async()=>{
  const walletDb=database(),socialDb=database();
  const users=[{uid:'a'},{uid:'b'},{uid:'disabled',disabled:true}];
  const allowed=new Set(['a','disabled']);
  walletDb.rows.set('ai_wallets/a',{balance:12,trialGranted:true,lastRequestAt:99});
  socialDb.rows.set(root('captionUsage','a'),{uid:'a',used:10});
  socialDb.rows.set('captionUsage/pilot-total',{used:30});
  const candidate=await core.plan(socialDb,auth(users),allowed);
  const opts={walletDb,socialDb,auth:auth(users),allowed,candidate,stamp};
  const first=await core.apply(opts);
  assert.equal(first.walletGranted,2); assert.equal(first.socialFeaturesGranted,3);
  assert.deepEqual(walletDb.rows.get('ai_wallets/a'),{balance:112,trialGranted:true,lastRequestAt:99,updatedAt:123456});
  assert.equal(walletDb.rows.get('ai_wallets/b').balance,130);
  assert.equal(walletDb.rows.get('ai_wallets/b/ledger/welcome_trial').delta,30);
  assert.equal(walletDb.rows.get('ai_wallets/a/ledger/test_grant_'+core.GRANT_ID).delta,100);
  assert(!walletDb.rows.has('ai_wallets/disabled'));
  assert.equal(socialDb.rows.get(total('captionUsage','a')).bonus,10);
  assert.equal(socialDb.rows.get(global('captionUsage')).bonus,10);
  assert.equal(socialDb.rows.get(root('captionUsage','a')).used,10);
  assert.equal(socialDb.rows.get('captionUsage/pilot-total').used,30);
  assert.equal(socialDb.rows.get(total('socialImageUsage','a')).bonus,3);
  assert.equal(socialDb.rows.get(total('socialPublishUsage','a')).bonus,3);
  assert(!socialDb.rows.has(total('captionUsage','b')));
  users.push({uid:'new'});
  const again=await core.apply({...opts,auth:auth(users),candidate:await core.plan(socialDb,auth(users),allowed)});
  assert.equal(again.walletGranted,0); assert.equal(again.walletAlreadyGranted,2);
  assert.equal(again.socialFeaturesGranted,0); assert.equal(again.socialFeaturesAlreadyGranted,3);
  assert.equal(walletDb.rows.get('ai_wallets/a').balance,112);
  assert(!walletDb.rows.has('ai_wallets/new'));
});
test('concurrent retries preserve exactly one grant and bonus counts',async()=>{
  const wallet=database(),social=database();
  assert.deepEqual((await Promise.all([core.grantWallet(wallet,'a',stamp),core.grantWallet(wallet,'a',stamp)])).sort(),[false,true]);
  assert.deepEqual((await Promise.all([core.grantSocial(social,'a',stamp),core.grantSocial(social,'a',stamp)])).sort(),[0,3]);
  assert.equal(wallet.rows.get('ai_wallets/a').balance,130);
  assert.equal(social.rows.get(global('socialImageUsage')).bonus,3);
});
test('all social status and generation paths observe additional limits while counters stay cumulative',async()=>{
  const db=database();
  for(const [name,per,all] of [['captionUsage',10,30],['socialImageUsage',2,6],['socialPublishUsage',3,9]]) {
    db.rows.set(root(name,'a'),{uid:'a',used:per});
    db.rows.set(name+'/pilot-total',{used:all});
  }
  assert.equal((await content.manage(db,'a',{action:'list'},true)).remaining,0);
  assert.equal((await image.read(db,'a',{action:'status'},true)).remaining,0);
  assert.equal((await publish.status(db,'a',{draftId:statusId},cfg)).remaining,0);
  await core.grantSocial(db,'a',stamp);
  assert.equal((await content.manage(db,'a',{action:'list'},true)).remaining,10);
  assert.equal((await image.read(db,'a',{action:'status'},true)).remaining,3);
  assert.equal((await publish.status(db,'a',{draftId:statusId},cfg)).remaining,3);
  const fields={brandName:'Bakery',brandContext:'Cupcakes',idea:'Sale',tone:'friendly',requestId:statusId};
  const caption=await content.generate(db,'a',fields,true,async()=>({result:{caption:'Try them!',hashtags:['#cupcake']}}));
  assert.equal(caption.remaining,9);
  const picture=await image.generate(db,'a',{...fields,visualBrief:'gold'},true,async()=>({imageBase64:Buffer.from([255,216,255,217]).toString('base64')}));
  assert.equal(picture.remaining,2);
  assert.equal(db.rows.get(root('captionUsage','a')).used,11);
  assert.equal(db.rows.get(root('socialImageUsage','a')).used,3);
  assert.equal(db.rows.get(global('captionUsage')).bonus,10);
});
test('global bonus accumulated across testers and still bounds requests; invalid bonus fails closed',async()=>{
  const db=database();
  await core.grantSocial(db,'a',stamp);await core.grantSocial(db,'b',stamp);
  assert.equal(db.rows.get(global('socialPublishUsage')).bonus,6);
  db.rows.set('socialPublishUsage/pilot-total',{used:15});
  assert.equal((await publish.status(db,'a',{draftId:statusId},cfg)).remaining,0);
  db.rows.set(total('captionUsage','a'),{uid:'b',bonus:10});
  await assert.rejects(content.manage(db,'a',{action:'list'},true),/Invalid private test allowance/);
});
test('invalid wallet or preexisting inconsistent ledger refuses rather than overwriting',async()=>{
  const db=database();
  db.rows.set('ai_wallets/a',{balance:-1});
  await assert.rejects(core.grantWallet(db,'a',stamp),/Wallet balance requires review/);
  assert.equal(db.rows.get('ai_wallets/a').balance,-1);
  db.rows.set('ai_wallets/b/ledger/welcome_trial',{delta:30});
  await assert.rejects(core.grantWallet(db,'b',stamp),/Trial ledger exists/);
});
test('a disabled/deleted user or removed tester in a resumed campaign gets no further grants',async()=>{
  const walletDb=database(),socialDb=database();
  const allowed=new Set(['a','b','c']);
  const candidate=await core.plan(socialDb,auth([{uid:'a'},{uid:'b'},{uid:'c'}]),allowed);
  await core.reserveCampaign(socialDb,candidate,stamp);
  const result=await core.apply({walletDb,socialDb,auth:auth([{uid:'a'},{uid:'b',disabled:true}]),allowed:new Set(['b']),candidate,stamp});
  assert.equal(result.walletGranted,1); assert.equal(result.skippedDisabledOrDeleted,2);
  assert.equal(result.skippedRemovedFromPilot,1); assert.equal(result.socialFeaturesGranted,0);
});
test('budget safety cap rejects more than 250 eligible accounts before any writes',async()=>{
  const db=database();
  await assert.rejects(core.plan(db,auth(Array.from({length:251},(_,i)=>({uid:'u'+i}))),new Set()),/More than 250/);
  assert.equal(db.rows.size,0);
});
