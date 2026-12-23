'use strict';
const assert = require('node:assert/strict');
const { test, beforeEach, after } = require('node:test');
const Module = require('node:module');
const social = require('../social_core');
const images = require('../social_image_core');
const core = require('../social_publish_core');
const data = new Map();
let queue = Promise.resolve(), calls, cfg, clock, outcome, postError, hold, deliveryUrl, submittedCaption;
const ref = path => ({ path, collection: name => ({ doc: id => ref(path + '/' + name + '/' + id) }) });
const db = {
  collection: name => ({ doc: id => ref(name + '/' + id) }),
  runTransaction(fn) {
    const run = queue.then(async () => {
      const writes = [];
      let writing = false;
      const write = fn => { writing = true; writes.push(fn); };
      const tx = {
        get: async r => { assert(!writing, 'reads before writes'); return { data: () => structuredClone(data.get(r.path)) }; },
        set: (r, val) => write(() => data.set(r.path, structuredClone(val))),
        create: (r, val) => write(() => { assert(!data.has(r.path)); data.set(r.path, structuredClone(val)); }),
        update: (r, val) => write(() => { assert(data.has(r.path)); data.set(r.path, { ...data.get(r.path), ...structuredClone(val) }); }),
        delete: r => write(() => data.delete(r.path)),
      };
      const result = await fn(tx);
      writes.forEach(write => write());
      return result;
    });
    queue = run.catch(() => {});
    return run;
  },
};
const id = n => n.toString(16).padStart(32, '0');
const account = '12345678';
const key = Buffer.alloc(32, 7).toString('base64url');
const jpeg = Buffer.from([255,216,255,219,255,217]);
const root = (uid, name) => name + '/' + social.hash(uid);
const workspace = uid => root(uid,'socialDraftWorkspaces');
const connection = uid => root(uid,'connections');
const job = (uid,n) => root(uid,'socialPublishUsage')+'/jobs/'+id(n);
function seed(uid, n, caption = 'Try our cupcakes '+n, { imageOwner = uid } = {}) {
  if (!data.has(connection(uid))) data.set(connection(uid), {
    uid, attemptId: id(99), account: { id: account, username: 'test_bakery' },
    scopes: ['instagram_basic','instagram_content_publish'],
    encrypted: social.sealToken('fake-meta-token',key,uid,id(99)),
  });
  const drafts = data.get(workspace(uid))?.drafts || [];
  data.set(workspace(uid), { uid, drafts: [...drafts,{id:id(n),version:1,caption,hashtags:['#cupcakes'],imageId:id(n+100)}] });
  data.set(images.imageRef(db,uid,id(n+100)).path,{uid:imageOwner,status:'completed',imageBase64:jpeg.toString('base64')});
}
const params = (n, extra = {}) => ({ draftId:id(n),action:'start',expectedVersion:1,accountId:account,confirmed:true,...extra });
const now = () => clock;
const start = (uid,n,extra={}) => core.publish(db,uid,params(n,extra),cfg,api(),now);
const status = (uid,n) => core.status(db,uid,{draftId:id(n)},cfg,now);
const ticket = () => new URL(deliveryUrl).searchParams.get('ticket');
const response = val => ({ok:true,status:200,json:async()=>val});
function api() {
  return core.graphApi(cfg, async (url, opts) => {
    assert.equal(url.origin,'https://graph.facebook.com');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer fake-meta-token');
    const body = opts.method === 'POST' ? new URLSearchParams(opts.body) : url.searchParams;
    assert.match(body.get('appsecret_proof'), /^[a-f0-9]{64}$/);
    assert(!url.href.includes('fake-meta-token'));
    if (url.pathname.endsWith('/media')) {
      calls.push('create');
      deliveryUrl = body.get('image_url');
      assert.equal(new URL(deliveryUrl).origin,'https://us-central1-brandnextdoor.cloudfunctions.net');
      assert.equal(new URL(deliveryUrl).pathname,'/socialPublishImage');
      submittedCaption = body.get('caption');
      assert.match(submittedCaption, /\n\nAI-generated illustration\./);
      assert.deepEqual(await core.deliver(db,ticket(),cfg,now),jpeg);
      assert(!JSON.stringify([...data.values()]).includes(ticket()));
      return response({id:'87654321'});
    }
    if (url.pathname.endsWith('/media_publish')) {
      calls.push('publish');
      assert.equal(body.get('creation_id'),'87654321');
      assert.equal(await core.deliver(db,ticket(),cfg,now),null);
      if (hold) await hold;
      if (postError) throw Error('lost response');
      return response({id:'9999'});
    }
    calls.push('inspect');
    assert.equal(body.get('fields'),'status_code');
    return response({status_code:outcome});
  });
}
class HttpsError extends Error { constructor(code,message){ super(message); this.code = code; } }
const originalLoad=Module._load;
const options=[];
const env=['SOCIAL_PILOT_UIDS','SOCIAL_PUBLISH_PILOT_ENABLED','SOCIAL_META_APP_SECRET','SOCIAL_TOKEN_KEY','SOCIAL_ALLOW_TEMPLATE_SCOPES','SOCIAL_META_APP_ID','SOCIAL_META_CONFIG_ID','SOCIAL_POST_LANDING_URL'];
const previous=Object.fromEntries(env.map(name=>[name,process.env[name]]));
Module._load=function(name,...args) {
  if(name==='firebase-functions/v2/https') return {onCall:(o,f)=>{options.push(o);return f;},onRequest:(o,f)=>{options.push(o);return f;},HttpsError};
  if(name==='firebase-functions/params') return {defineString:(n,o)=>({value:()=>process.env[n]??o.default})};
  if(name==='firebase-admin/firestore') return {getFirestore:n=>{assert.equal(n,'social-studio');return db;}};
  return originalLoad.call(this,name,...args);
};
const handlers=require('../social_publish');
Module._load=originalLoad;
beforeEach(()=>{
  data.clear(); calls=[]; clock=1000000; outcome='FINISHED'; postError=false; hold=null; deliveryUrl=null; submittedCaption=null;
  delete process.env.SOCIAL_POST_LANDING_URL;
  cfg={enabled:true,template:true,allowed:uid=>['a','b','c','d'].includes(uid),appSecret:'fake-app-secret',tokenKey:key};
  Object.assign(process.env,{SOCIAL_PILOT_UIDS:'a,b,c,d',SOCIAL_PUBLISH_PILOT_ENABLED:'true',SOCIAL_META_APP_SECRET:cfg.appSecret,SOCIAL_TOKEN_KEY:key,SOCIAL_ALLOW_TEMPLATE_SCOPES:'true',SOCIAL_META_APP_ID:'1769266224290074',SOCIAL_META_CONFIG_ID:'1193410410337969'});
});
after(()=>{for(const [k,v] of Object.entries(previous)){if(v===undefined) delete process.env[k];else process.env[k]=v;}});
test('callables enforce sign-in, allowlist, flag and isolate credentials',async()=>{
  assert.equal(options[0].secrets,undefined);
  assert.deepEqual(options[1].secrets,['SOCIAL_META_APP_SECRET','SOCIAL_TOKEN_KEY']);
  assert.equal(options[2].invoker,'public');
  assert.equal(options[2].secrets,undefined);
  await assert.rejects(handlers.getSocialPublishStatus({data:params(1)}),{code:'unauthenticated'});
  await assert.rejects(handlers.publishSocialDraft({auth:{uid:'outsider'},data:params(1)}),{code:'permission-denied'});
  delete process.env.SOCIAL_PUBLISH_PILOT_ENABLED;
  assert.equal((await handlers.getSocialPublishStatus({auth:{uid:'a'},data:params(1)})).enabled,false);
  await assert.rejects(handlers.publishSocialDraft({auth:{uid:'a'},data:params(1)}),{code:'failed-precondition'});
  assert.equal(data.size,0);
});
test('explicit confirmation, own saved version/image/account, and granted scope required',async()=>{
  seed('a',1); seed('a',2,'Invalid image owner',{imageOwner:'b'});
  await assert.rejects(start('a',1,{confirmed:false}),{code:'invalid-argument'});
  await assert.rejects(start('a',1,{expectedVersion:2}),{code:'aborted'});
  await assert.rejects(start('a',1,{accountId:'111'}),{code:'failed-precondition'});
  await assert.rejects(start('a',2),{code:'failed-precondition'});
  data.get(connection('a')).scopes=['instagram_basic'];
  await assert.rejects(start('a',1),{code:'failed-precondition'});
  assert.equal(calls.length,0);
  assert.equal((await status('a',1)).remaining,3);
});
test('approved image and caption publish once, ticket revoked, saved status persists',async()=>{
  seed('a',1);
  const first=await start('a',1);
  assert.equal(first.status,'published'); assert.equal(first.mediaId,'9999'); assert.equal(first.remaining,2);
  assert.deepEqual(calls,['create','inspect','publish']);
  assert.equal((await start('a',1)).status,'published');
  assert.equal((await start('a',1,{action:'continue'})).status,'published');
  assert.equal((await status('b',1)).status,'not_started');
  assert.equal(await core.deliver(db,ticket(),cfg,now),null);
  assert.equal(calls.length,3);
  assert(!JSON.stringify([...data.values()]).includes('fake-meta-token'));
});
test('parallel submissions while media_publish is running cannot send another POST',async()=>{
  seed('a',1);
  let release;
  hold=new Promise(resolve=>{release=resolve;});
  const first=start('a',1);
  while(!calls.includes('publish')) await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await start('a',1)).status,'publishing');
  assert.equal((await start('a',1,{action:'continue'})).status,'publishing');
  release();
  assert.equal((await first).status,'published');
  assert.equal(calls.filter(c=>c==='publish').length,1);
});
test('pending container needs explicit continuation and checks no more than once per minute',async()=>{
  seed('a',1); outcome='IN_PROGRESS';
  assert.equal((await start('a',1)).status,'processing');
  assert.deepEqual(await core.deliver(db,ticket(),cfg,now),jpeg);
  assert.equal((await status('a',1)).status,'processing');
  assert.equal((await start('a',1,{action:'continue'})).status,'processing');
  assert.deepEqual(calls,['create','inspect']);
  clock+=core.CHECK_MS; outcome='FINISHED';
  assert.equal((await start('a',1,{action:'continue'})).status,'published');
  assert.deepEqual(calls,['create','inspect','inspect','publish']);
});
test('lost POST response stays unknown; checking queries container only',async()=>{
  seed('a',1); postError=true;
  assert.equal((await start('a',1)).status,'unknown');
  assert.equal((await start('a',1)).status,'unknown');
  assert.equal((await start('a',1,{action:'continue'})).status,'unknown');
  clock+=core.CHECK_MS; outcome='PUBLISHED';
  assert.equal((await start('a',1,{action:'check',confirmed:false})).status,'published');
  assert.deepEqual(calls,['create','inspect','publish','inspect']);
});
test('editing draft, disconnecting or flag removal revokes image; no publish from changed draft',async()=>{
  seed('a',1); outcome='IN_PROGRESS';
  await start('a',1); const nonce=ticket();
  assert.equal(await core.deliver(db,'x'.repeat(43),cfg,now),null);
  assert.equal(await core.deliver(db,nonce,{...cfg,enabled:false},now),null);
  assert.equal(await core.deliver(db,nonce,{...cfg,allowed:()=>false},now),null);
  const conn=data.get(connection('a')); data.delete(connection('a'));
  assert.equal(await core.deliver(db,nonce,cfg,now),null);
  data.set(connection('a'),conn);
  data.get(workspace('a')).drafts[0].version=2;
  assert.equal(await core.deliver(db,nonce,cfg,now),null);
  clock+=core.CHECK_MS;
  assert.equal((await start('a',1,{action:'continue'})).status,'failed');
  assert(!calls.includes('publish'));
});
test('expired ticket is rejected and pre-publish failure releases content lock',async()=>{
  seed('a',1,'Same caption'); seed('a',2,'Same caption'); outcome='IN_PROGRESS';
  await start('a',1);
  await assert.rejects(start('a',2),{code:'already-exists'});
  clock+=core.TICKET_MS;
  assert.equal(await core.deliver(db,ticket(),cfg,now),null);
  assert.equal((await status('a',1)).status,'failed');
  outcome='FINISHED';
  assert.equal((await start('a',2)).status,'published');
});
test('per-seller and global cumulative quotas and published-content duplicate lock',async()=>{
  for(const u of ['a','b','c','d']) for(let n=1;n<=4;n++) seed(u,n);
  for(const u of ['a','b','c']) {
    for(let n=1;n<=3;n++) assert.equal((await start(u,n)).status,'published');
    await assert.rejects(start(u,4),{code:'resource-exhausted'});
  }
  await assert.rejects(start('d',1),{code:'resource-exhausted'});
  assert.equal(calls.filter(c=>c==='publish').length,9);
  seed('a',5,'Try our cupcakes 1');
  await assert.rejects(start('a',5),{code:'already-exists'});
});
test('public HTTP delivery serves only the valid approved image and allows GET/HEAD',async()=>{
  seed('a',1); outcome='IN_PROGRESS'; clock=Date.now();
  await start('a',1);
  async function request(method,nonce) {
    const state={headers:{}};
    const res={set(a,b){Object.assign(state.headers,typeof a==='string'?{[a]:b}:a);return this;},status(c){state.code=c;return this;},send(b){state.body=b;},end(){}};
    await handlers.socialPublishImage({method,query:{ticket:nonce}},res);
    return state;
  }
  const image=await request('GET',ticket()); assert.equal(image.code,200);
  assert.deepEqual(image.body,jpeg); assert.equal(image.headers['Content-Type'],'image/jpeg');
  assert.match(image.headers['Cache-Control'],/no-store/);
  const head=await request('HEAD',ticket()); assert.equal(head.code,200); assert.equal(head.body,undefined);
  assert.equal((await request('POST',ticket())).code,405); assert.equal((await request('GET','invalid')).code,404);
});
test('stale publishing is uncertain and never automatically resubmitted',async()=>{
  seed('a',1);
  let release;
  hold=new Promise(resolve=>{release=resolve;});
  const first=start('a',1);
  while(!calls.includes('publish')) await new Promise(resolve=>setImmediate(resolve));
  clock+=180001;
  assert.equal((await status('a',1)).status,'unknown');
  assert.equal((await start('a',1)).status,'unknown');
  outcome='PUBLISHED';
  assert.equal((await start('a',1,{action:'check'})).status,'published');
  release(); await first;
  assert.equal(calls.filter(c=>c==='publish').length,1);
});
test('explicit test top-up enables a new publish after the original cap without resetting jobs',async()=>{
  const grants=require('../scripts/grant_test_credits_core');
  seed('a',1); seed('a',2); seed('a',3); seed('a',4);
  for(let n=1;n<=3;n++) assert.equal((await start('a',n)).status,'published');
  await assert.rejects(start('a',4),{code:'resource-exhausted'});
  await grants.grantSocial(db,'a',()=>clock);
  assert.equal((await status('a',4)).remaining,3);
  assert.equal((await start('a',4)).status,'published');
  assert.equal((await status('a',4)).remaining,2);
  assert.equal((await start('a',1)).status,'published');
  assert.equal(calls.filter(c=>c==='publish').length,4);
  assert.equal(data.get(root('a','socialPublishUsage')).used,4);
});

test('configured landing CTA is previewed, strictly approved and sent once with exact caption',async()=>{
  seed('a',1); cfg.landingUrl='https://brandnextdoor-app.web.app/';
  const footer='Find this brand on the Brand Next Door app.\nApp availability & download: https://brandnextdoor-app.web.app/';
  assert.equal((await status('a',1)).postFooter,footer);
  await assert.rejects(start('a',1),{code:'aborted'});
  await assert.rejects(start('a',1,{expectedFooter:'https://wrong.example/'}),{code:'aborted'});
  assert.equal(calls.length,0);
  assert.equal((await status('a',1)).remaining,3);
  const result=await start('a',1,{expectedFooter:footer});
  assert.equal(result.status,'published');
  assert.equal(result.postFooter,footer);
  assert.equal(submittedCaption,'Try our cupcakes 1\n\n#cupcakes\n\nAI-generated illustration.\n\n'+footer);
  assert.equal(data.get(job('a',1)).postFooter,footer);
  assert.equal((await start('a',1,{expectedFooter:footer})).status,'published');
  assert.equal(calls.filter(c=>c==='publish').length,1);
});
test('legacy publication locks survive enabling the new footer; no existing post is edited',async()=>{
  seed('a',1,'Same caption'); seed('a',2,'Same caption');
  await start('a',1);
  assert.equal(submittedCaption,'Same caption\n\n#cupcakes\n\nAI-generated illustration.');
  cfg.landingUrl='https://brandnextdoor-app.web.app/';
  const footer=(await status('a',2)).postFooter;
  assert.equal((await status('a',1)).postFooter,'');
  await assert.rejects(start('a',2,{expectedFooter:footer}),{code:'already-exists'});
  assert.equal((await start('a',1,{expectedFooter:footer})).status,'published');
  assert.equal(calls.filter(c=>c==='publish').length,1);
});
test('ongoing job continues only with its originally confirmed CTA even if deployment link changes',async()=>{
  seed('a',1); cfg.landingUrl='https://brandnextdoor-app.web.app/'; outcome='IN_PROGRESS';
  const footer=(await status('a',1)).postFooter;
  assert.equal((await start('a',1,{expectedFooter:footer})).status,'processing');
  cfg.landingUrl='https://brandnextdoor.example/app'; clock+=core.CHECK_MS;
  assert.equal((await status('a',1)).postFooter,footer);
  await assert.rejects(start('a',1,{action:'continue',expectedFooter:'new footer'}),{code:'aborted'});
  outcome='FINISHED';
  assert.equal((await start('a',1,{action:'continue',expectedFooter:footer})).status,'published');
  assert.equal(calls.filter(c=>c==='create').length,1);
  assert.equal(calls.filter(c=>c==='publish').length,1);
});
test('missing link config remains compatible with previous client; invalid URL or overlong final caption fails before reservation',async()=>{
  seed('a',1); cfg.landingUrl='http://brandnextdoor.example/app';
  await assert.rejects(start('a',1),{code:'failed-precondition'});
  cfg.landingUrl='https://username:password@brandnextdoor.example/app';
  await assert.rejects(start('a',1),{code:'failed-precondition'});
  cfg.landingUrl='https://brandnextdoor.example/'+ 'x'.repeat(85);
  const draft=data.get(workspace('a')).drafts[0];
  draft.caption='x'.repeat(1800);
  draft.hashtags=['#'+'a'.repeat(79),'#'+'b'.repeat(79),'#'+'c'.repeat(31)];
  const footer=(await status('a',1)).postFooter;
  await assert.rejects(start('a',1,{expectedFooter:footer}),{code:'invalid-argument'});
  assert.equal(calls.length,0);
  cfg.landingUrl='';
  assert.equal((await start('a',1)).status,'published');
});
test('callable exposes server-configured CTA via the same status path without credentials or public data',async()=>{
  seed('a',1);
  process.env.SOCIAL_POST_LANDING_URL='https://brandnextdoor-app.web.app/';
  const response=await handlers.getSocialPublishStatus({auth:{uid:'a'},data:params(1)});
  assert.equal(response.postFooter,'Find this brand on the Brand Next Door app.\nApp availability & download: https://brandnextdoor-app.web.app/');
  assert(!JSON.stringify(response).includes('fake-meta-token'));
});
