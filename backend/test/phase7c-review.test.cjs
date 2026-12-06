// Phase 7C review findings M3-M6 and L1-L11: unit-level regression tests (no database).
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{randomUUID,createHmac}=require('node:crypto');
Object.assign(process.env,{SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,8).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa'});
const policy=require('../dist/sending/sending-policy');
const {WebhookRateLimiter,providerKey}=require('../dist/sending/webhook-rate-limit');
const secretMod=require('../dist/sending/managed-webhook-secret');
const {managedSignatureValid,resetManagedSecretCache}=require('../dist/sending/managed-events');
const {validDualCidr,evaluateSpf}=require('../dist/sending/spf-evaluator');
const {authenticationReport}=require('../dist/sending/domain-dns');
const {reconcileManagedBinding}=require('../dist/sending/managed-domain-reconciliation');
const {proxyHops,configureProxyTrust}=require('../dist/http-proxy');
const {ABSOLUTE_CLAIM_LIMIT}=require('../dist/sending/sending.service');

// ---------- M5: who may lift a suspension (fail closed) ----------
test('M5 only a suspension recorded as the workspace\'s own is tenant-liftable; legacy and unknown rows need the platform',()=>{
  const cases=[
    [{suspended:true,suspendedBy:'WORKSPACE',suspensionReason:null},false],
    [{suspended:true,suspendedBy:'PLATFORM',suspensionReason:'COMPLAINT_THRESHOLD'},true],
    [{suspended:true,suspendedBy:'PLATFORM',suspensionReason:'UNHEALTHY_LIST'},true],
    [{suspended:true,suspendedBy:null,suspensionReason:null},true],            // legacy, unclassified
    [{suspended:true,suspendedBy:null,suspensionReason:'LEGACY_UNRECORDED'},true],
    [{suspended:true,suspendedBy:null,suspensionReason:'COMPLAINT_THRESHOLD'},true],
    [{suspended:true,suspendedBy:'SOMETHING_NEW',suspensionReason:'X'},true],  // unrecognized
    [{suspended:true},true],
    [{suspended:false,suspendedBy:null},false],[{suspended:false,suspendedBy:'PLATFORM'},false],[null,false],[undefined,false],
  ];
  for(const [s,expected] of cases)assert.equal(policy.platformImposed(s),expected,JSON.stringify(s));
  assert.equal(policy.LEGACY_UNRECORDED_REASON,'LEGACY_UNRECORDED');
});
function suspendTx(previous){const calls={};return {calls,workspaceSendingSetting:{findUnique:async()=>previous,updateMany:async a=>{calls.update=a;return {count:previous?1:0}}},auditEvent:{create:async a=>{calls.audit=a}}};}
test('M5 platformSuspend converts NULL reason / NULL suspendedBy rows (explicit null-safe predicate) and audits the previous state',async()=>{
  const tx=suspendTx({suspended:true,suspensionReason:null,suspendedBy:null});
  assert.equal(await policy.platformSuspend(tx,'w1','COMPLAINT_THRESHOLD',{complaints:3}),true);
  const or=tx.calls.update.where.OR;
  for(const clause of [{suspended:false},{suspensionReason:null},{suspendedBy:null},{suspensionReason:{not:'COMPLAINT_THRESHOLD'}},{suspendedBy:{not:'PLATFORM'}}])assert.ok(or.some(c=>JSON.stringify(c)===JSON.stringify(clause)),'missing '+JSON.stringify(clause));
  assert.deepEqual({...tx.calls.update.data,suspendedAt:undefined},{suspended:true,suspensionReason:'COMPLAINT_THRESHOLD',suspendedBy:'PLATFORM',suspendedAt:undefined});
  const m=tx.calls.audit.data.metadata;assert.equal(m.previousSuspended,true);assert.equal(m.previousReason,null);assert.equal(m.previousSuspendedBy,null);assert.equal(m.complaints,3);assert.equal(m.automatic,true);
});

// ---------- M4: approval scope ----------
test('M4 every Resend connection (managed or BYOK) needs approval; Gmail and SMTP do not; message names Resend',()=>{
  assert.equal(policy.platformApprovalRequired('RESEND'),true);
  for(const m of ['GMAIL','SMTP','CAPTURE','',null,undefined])assert.equal(policy.platformApprovalRequired(m),false);
  assert.match(policy.PLATFORM_APPROVAL_MESSAGE,/awaiting EmailGenZ approval before it can send campaigns through Resend/);
});

// ---------- L7: platform ceilings ----------
test('L7 thresholds are capped at platform ceilings; stricter workspace values are kept; invalid env falls back',()=>{
  assert.deepEqual(policy.thresholdCeilings({}),{complaintLimit:1,bouncePercent:5,bounceMinimum:20});
  assert.deepEqual(policy.effectiveThresholds({complaintLimit:50,bouncePercent:100,bounceMinimum:100000},{}),{complaintLimit:1,bouncePercent:5,bounceMinimum:20});
  assert.deepEqual(policy.effectiveThresholds({complaintLimit:1,bouncePercent:2,bounceMinimum:10},{}),{complaintLimit:1,bouncePercent:2,bounceMinimum:10});
  assert.deepEqual(policy.thresholdCeilings({SENDING_MAX_COMPLAINT_LIMIT:'3',SENDING_MAX_BOUNCE_PERCENT:'8',SENDING_MAX_BOUNCE_MINIMUM:'50'}),{complaintLimit:3,bouncePercent:8,bounceMinimum:50});
  for(const bad of ['0','6','1.5','x','-1'])assert.equal(policy.thresholdCeilings({SENDING_MAX_COMPLAINT_LIMIT:bad}).complaintLimit,1,bad);
  assert.equal(policy.thresholdCeilings({SENDING_MAX_BOUNCE_PERCENT:'11'}).bouncePercent,5);
});

// ---------- M6: complaint window ----------
test('M6 complaints count only from the last reactivation; before any reactivation all complaints count',async()=>{
  const seen=[];const tx=n=>({campaignRecipient:{count:async a=>{seen.push(a.where);return n}}});
  const since=new Date('2026-12-01T00:00:00Z'),setting={complaintLimit:1,bouncePercent:5,bounceMinimum:20};
  assert.equal(await policy.complaintThresholdReached(tx(1),'w1',{...setting,healthWindowStartedAt:since}),true);
  assert.deepEqual(seen.pop(),{workspaceId:'w1',complainedAt:{gte:since}});
  assert.equal(await policy.complaintThresholdReached(tx(0),'w1',{...setting,healthWindowStartedAt:since}),false);seen.pop();
  assert.equal(await policy.complaintThresholdReached(tx(1),'w1',{...setting,healthWindowStartedAt:null}),true);
  assert.deepEqual(seen.pop(),{workspaceId:'w1',complainedAt:{not:null}});
  // A looser workspace limit is still capped by the platform ceiling (L7 + M6 together).
  assert.equal(await policy.complaintThresholdReached(tx(1),'w1',{...setting,complaintLimit:10}),true);
  assert.equal(policy.healthSince(null),null);assert.equal(policy.healthSince({healthWindowStartedAt:since}),since);
});

// ---------- M3: provider-isolated webhook limits ----------
const clock=(t=0)=>{const c={t,now:()=>c.t};return c;};
test('M3 one provider\'s flood never consumes another provider\'s budget',()=>{
  const c=clock(),l=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'20',WEBHOOK_RATE_LIMIT_PER_MINUTE:'10'},c.now);
  for(let i=0;i<20;i++)l.take('sendgrid','10.0.0.'+i);
  assert.throws(()=>l.take('sendgrid','10.9.9.9'),e=>e.getStatus()===429);
  for(const p of ['resend','resend-managed','signed','made-up-route'])assert.doesNotThrow(()=>l.take(p,'10.0.0.1'),p);
  assert.equal(l.pending('sendgrid'),20);assert.equal(l.pending('resend'),1);
});
test('M3 the per-provider limit still bounds a client spreading over many addresses; per-client limit still applies',()=>{
  const c=clock(),l=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'50',WEBHOOK_RATE_LIMIT_PER_MINUTE:'10'},c.now);
  for(let i=0;i<10;i++)l.take('resend','1.1.1.1');
  assert.throws(()=>l.take('resend','1.1.1.1'),e=>e.getStatus()===429);
  for(let i=0;i<40;i++)l.take('resend','spoof-'+i);
  assert.throws(()=>l.take('resend','spoof-new'),e=>e.getStatus()===429&&e.getResponse().retryAfterSeconds>=1);
  c.t+=60001;assert.doesNotThrow(()=>l.take('resend','spoof-new'));
});
test('M3 unknown provider names share one bounded "other" budget and cannot mint new budgets',()=>{
  assert.equal(providerKey('made-up-1'),'other');assert.equal(providerKey('resend'),'resend');for(const real of ['resend-managed','resend','sendgrid','signed'])assert.equal(providerKey(real),real);for(const fake of ['postmark','generic','other','constructor'])assert.equal(providerKey(fake),'other');assert.equal(providerKey(undefined),'other');
  const c=clock(),l=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_PER_MINUTE:'100'},c.now);
  for(let i=0;i<10;i++)l.take('x'+i,'c');
  assert.throws(()=>l.take('another-new-name','c'),e=>e.getStatus()===429);
  assert.doesNotThrow(()=>l.take('resend','c'));assert.doesNotThrow(()=>l.take('signed','c'),'the real signed route is not starved by junk route names');
});
test('M3 authenticated requests are refunded within the same window only; stale tickets are ignored',()=>{
  const c=clock(),l=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_PER_MINUTE:'1000'},c.now);
  for(let i=0;i<100;i++){const t=l.take('resend','genuine');l.verified(t);}
  assert.equal(l.pending('resend'),0,'genuine traffic does not use up the unauthenticated budget');
  const t=l.take('resend','a');c.t+=60001;l.take('resend','b');l.verified(t);assert.equal(l.pending('resend'),1,'refund from an old window does not touch the new one');
  l.verified(null);l.verified(undefined);
});
test('M3 verified (signature pre-checked) traffic has its own ceiling and ignores the unauthenticated budget',()=>{
  const c=clock(),l=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_VERIFIED_PER_MINUTE:'100'},c.now);
  for(let i=0;i<10;i++)l.take('resend-managed','junk-'+i);
  assert.throws(()=>l.take('resend-managed','junk-x'),e=>e.getStatus()===429);
  for(let i=0;i<100;i++)l.takeVerified('resend-managed');
  assert.throws(()=>l.takeVerified('resend-managed'),e=>e.getStatus()===429);
});

// ---------- M3: managed signature pre-check ----------
const S1='whsec_'+Buffer.alloc(32,1).toString('base64'),S2='whsec_'+Buffer.alloc(32,2).toString('base64');
const sign=(secret,id,ts,body)=>'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+ts+'.'+body).digest('base64');
test('M3 managed pre-check admits only a valid signature, caches the secret (one read per period) and caches failures too',async()=>{
  const prior={...process.env};
  try{
    delete process.env.RESEND_MANAGED_WEBHOOK_ID;delete process.env.RESEND_MANAGED_WEBHOOK_SECRETS;
    let reads=0,record=null;const db={platformWebhookSecret:{findUnique:async()=>{reads++;return record},upsert:async({create,update})=>record=record?{...record,...update}:{...create}},managedSendingDomain:{findMany:async()=>{reads++;return []}}};
    resetManagedSecretCache();
    const body=Buffer.from('{"type":"email.delivered"}'),ts=String(Math.floor(Date.now()/1000)),id='msg_1';
    const now=Date.now();
    assert.equal(await managedSignatureValid(db,body,{'svix-id':id,'svix-timestamp':ts,'svix-signature':sign(S1,id,ts,body)},now),false,'no secret configured');
    const afterFail=reads;
    await secretMod.recordSharedWebhook(db,randomUUID(),S1);
    for(let i=0;i<50;i++)assert.equal(await managedSignatureValid(db,body,{'svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,junk'},now+1000),false);
    assert.equal(reads,afterFail+1,'failed load cached: one fresh read only after expiry, none per junk request');
    resetManagedSecretCache();
    assert.equal(await managedSignatureValid(db,body,{'svix-id':id,'svix-timestamp':ts,'svix-signature':sign(S1,id,ts,body)},now),true);
    assert.equal(await managedSignatureValid(db,body,{'svix-id':id,'svix-timestamp':ts,'svix-signature':sign(S2,id,ts,body)},now),false,'wrong secret');
    assert.equal(await managedSignatureValid(db,'not a buffer',{},now),false);
    assert.equal(await managedSignatureValid(db,Buffer.alloc(262145),{},now),false,'oversized body');
  }finally{process.env=prior;resetManagedSecretCache();}
});

// ---------- L3: webhook secret grace period ----------
test('L3 retired secrets verify only during the grace period; the current secret always verifies',()=>{
  const now=Date.parse('2026-12-06T12:00:00Z'),h=3600000,iso=t=>new Date(t).toISOString();
  const entries=[{secret:'cur'},{secret:'recent',retiredAt:iso(now-h)},{secret:'old',retiredAt:iso(now-73*h)},'legacy-bare',{secret:'future',retiredAt:iso(now+h)}];
  assert.deepEqual(secretMod.activeSecrets(entries,now,{}),['cur','recent']);
  assert.deepEqual(secretMod.activeSecrets(entries,now,{WEBHOOK_SECRET_GRACE_HOURS:'100'}),['cur','recent','old']);
  assert.deepEqual(secretMod.activeSecrets(['bare-current'],now,{}),['bare-current']);
  assert.deepEqual(secretMod.activeSecrets([],now,{}),[]);
  assert.deepEqual(secretMod.retainedEntries(entries,now,{}).map(e=>e.secret),['recent','future']);
  for(const bad of ['0','721','x'])assert.equal(secretMod.secretGraceMs({WEBHOOK_SECRET_GRACE_HOURS:bad}),72*h);
});
test('L3 rotation records a retirement time and the public view never exposes stored entries',async()=>{
  const prior={...process.env};delete process.env.RESEND_MANAGED_WEBHOOK_ID;delete process.env.RESEND_MANAGED_WEBHOOK_SECRETS;
  try{
    let record=null;const db={platformWebhookSecret:{findUnique:async()=>record,upsert:async({create,update})=>record=record?{...record,...update}:{...create}},managedSendingDomain:{findMany:async()=>[]}};
    const hook=randomUUID();await secretMod.recordSharedWebhook(db,hook,S1);await secretMod.recordSharedWebhook(db,hook,S2);
    const view=await secretMod.sharedWebhook(db,{});assert.deepEqual(view,{webhookId:hook,secrets:[S2,S1],source:'platform'});
    await secretMod.recordSharedWebhook(db,hook,S2);assert.deepEqual((await secretMod.sharedWebhook(db,{})).secrets,[S2,S1],'re-recording the current secret changes nothing');
  }finally{process.env=prior}
});

// ---------- L10: SPF dual-cidr and DMARC case ----------
test('L10 SPF a/mx dual-cidr-length follows RFC 7208',async()=>{
  for(const ok of [undefined,'','/24','//64','/24//64','/0','//0','/32//128'])assert.equal(validDualCidr(ok),true,String(ok));
  for(const bad of ['/33','//129','/24/64','/','//','/a','///64','/24//'])assert.equal(validDualCidr(bad),false,bad);
  const lookup=async()=>['v=spf1 a//64 mx/24//64 a:mail.example.com/28 -all'];
  assert.equal((await evaluateSpf('example.com',lookup)).result,'VALID');
  assert.equal((await evaluateSpf('example.com',async()=>['v=spf1 a/24/64 -all'])).result,'PERMERROR');
  assert.equal((await evaluateSpf('example.com',async()=>['v=spf1 ptr/24 -all'])).result,'PERMERROR');
  const report=spf=>authenticationReport([],'x',[spf],[],[]).spfStatus;
  assert.equal(report('v=spf1 a//64 mx/24//64 a:mail.example.com/28 -all'),'PUBLISHED_NOT_EVALUATED');
  assert.equal(report('v=spf1 a/24/64 -all'),'INVALID');assert.equal(report('v=spf1 a/33 -all'),'INVALID');
});
test('L10 DMARC enumerated tag values are case-insensitive; v=DMARC1 stays exact',()=>{
  const status=r=>authenticationReport([],'x',[],[],[r]).dmarcStatus;
  for(const ok of ['v=DMARC1; p=REJECT','v=DMARC1; p=Quarantine; adkim=S; aspf=R','v=DMARC1; p=none; sp=REJECT; fo=D:S'])assert.equal(status(ok),'POLICY_PUBLISHED',ok);
  for(const bad of ['v=dmarc1; p=reject','v=DMARC1; p=BLOCK','v=DMARC1; p=reject; adkim=X'])assert.notEqual(status(bad),'POLICY_PUBLISHED',bad);
});

// ---------- L11: supplied approvals are always validated ----------
test('L11 a supplied failed-duplicate approval is validated even when the duplicate is pending',async()=>{
  const ws=randomUUID(),orig=randomUUID(),bad=randomUUID();
  const proof={domain:'news.example.com',owned:true,providerDnsMatches:true,checkedAt:Date.now(),workspaceId:ws,original:{id:orig,name:'news.example.com',status:'verified',capabilities:{sending:'enabled'}},incorrect:{id:bad,name:'news.example.com',status:'pending'}};
  let reached=0;const db={$transaction:async()=>{reached++;return 'reached'}};
  const approval=over=>({domain:'news.example.com',workspaceId:ws,originalProviderId:orig,incorrectProviderId:bad,approvedBy:'owner',ticket:'OPS-1',approvedAt:new Date(Date.now()-60000).toISOString(),...over});
  assert.equal(await reconcileManagedBinding(db,proof,false,null),'reached','no approval needed for a pending duplicate');
  assert.equal(await reconcileManagedBinding(db,proof,false,approval()),'reached','a valid approval is accepted');
  for(const over of [{workspaceId:randomUUID()},{incorrectProviderId:randomUUID()},{approvedAt:new Date(Date.now()-8*86400000).toISOString()},{ticket:'x y'}])
    await assert.rejects(()=>reconcileManagedBinding(db,proof,false,approval(over)),e=>/approval does not match/.test(e.message),JSON.stringify(over));
  assert.equal(reached,2);
  // A failed duplicate still needs a valid approval.
  await assert.rejects(()=>reconcileManagedBinding(db,{...proof,incorrect:{...proof.incorrect,status:'failed'}},false,null),/Provider identities changed/);
});

// ---------- L1: claim ceiling ----------
test('L1 an absolute claim ceiling exists independently of gate-stop accounting',()=>{assert.equal(ABSOLUTE_CLAIM_LIMIT,50)});

// ---------- M3: proxy trust (real Express request path) ----------
test('M3 proxy hops: only 0-2 accepted; anything else fails startup',()=>{
  assert.equal(proxyHops({}),0);assert.equal(proxyHops({AUTH_TRUST_PROXY_HOPS:'1'}),1);assert.equal(proxyHops({AUTH_TRUST_PROXY_HOPS:'2'}),2);
  for(const bad of ['3','-1','1.5','x','true'])assert.throws(()=>proxyHops({AUTH_TRUST_PROXY_HOPS:bad}),e=>e.code==='CONFIG_PROXY_HOPS',bad);
  const set=[];assert.equal(configureProxyTrust({set:(k,v)=>set.push([k,v])},{}),0);assert.deepEqual(set,[['trust proxy',false]]);
});
async function clientIp(hops,headers){
  const express=require('express'),app=express();configureProxyTrust(app,{AUTH_TRUST_PROXY_HOPS:String(hops)});app.get('/ip',(req,res)=>res.send(req.ip));
  const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});
  try{return await new Promise((resolve,reject)=>{http.get({host:'127.0.0.1',port:server.address().port,path:'/ip',headers},res=>{let b='';res.on('data',d=>b+=d);res.on('end',()=>resolve(b))}).on('error',reject)});}finally{server.close()}
}
test('M3 spoofed X-Forwarded-For cannot choose the client key: hops 0 ignores it; hops N uses only the Nth entry from the right',async()=>{
  const spoof={'x-forwarded-for':'6.6.6.6, 203.0.113.9'};
  assert.match(await clientIp(0,spoof),/127\.0\.0\.1$/);
  assert.equal(await clientIp(1,spoof),'203.0.113.9','the address added by the one trusted proxy');
  assert.equal(await clientIp(1,{'x-forwarded-for':'1.1.1.1, 2.2.2.2, 203.0.113.9'}),'203.0.113.9','extra left-hand entries are ignored');
  assert.equal(await clientIp(2,spoof),'6.6.6.6','two trusted hops read two entries; only correct if two proxies really exist');
});

// ================= Final independent review =================
require('reflect-metadata');
const {SendingService}=require('../dist/sending/sending.service');
const {WebhookReplayGuard,webhookReplayKey,REPLAY_TTL_MS,MAX_REPLAY_ENTRIES}=require('../dist/sending/webhook-rate-limit');
const {encryptCredentials}=require('../dist/sending/security');
const {receiveResend}=require('../dist/sending/resend-events');

// A database double for the real safeguards() and refreshDispatchEvidence() code paths.
function safeguardDb(jobs,{counts={}}={}){
  const wheres=[];
  return {wheres,platformSendingControl:{findUnique:async()=>null},campaignSendJob:{findMany:async()=>jobs},
    campaignRecipient:{groupBy:async()=>[],count:async a=>{wheres.push(a.where);if(a.where.complainedAt)return counts.complaints||0;if(a.where.bouncedAt)return counts.bounced||0;return counts.attempts||0;}}};
}
const settings={complaintLimit:1,bouncePercent:5,bounceMinimum:20,healthWindowStartedAt:null};
const sharedDomain=(id,ageMs)=>({id,workspaceId:'w',disabledAt:null,lastCheckedAt:new Date(Date.now()-ageMs),dnsEvidence:null});
const job=(id,state,domain,mode='RESEND')=>({id,workspaceId:'w',state,mode,automationExecutionId:null,sender:{sendingDomainId:domain.id,sendingDomain:domain},relay:{id:'r-'+id,mode:'SMTP',workspaceId:'w'}});

test('Final M1: tick() runs the real safeguards step and still prepares and claims while domain verification hangs',async()=>{
  const d=sharedDomain('d-shared',3600000),jobs=[job('j1','QUEUED',d),job('j2','RUNNING',d),job('j3','QUEUED',d,'SMTP')];
  const db=safeguardDb(jobs);let release;const hang=new Promise(r=>{release=r});const verified=[];
  const setup={settings:async()=>settings,verifyDomain:async(w,id)=>{verified.push(id);await hang;},refreshConnection:async()=>{},pause:async()=>{}};
  const svc=new SendingService(db,{},setup,{},{},{}),calls={prepare:0,claim:0};
  Object.assign(svc,{recover:async()=>{},finalize:async()=>{},prepare:async()=>{calls.prepare++},claim:async()=>{calls.claim++;return null},process:async()=>{}}); // safeguards is NOT replaced
  const started=Date.now();await svc.tick();await Promise.all([...svc.active.values()]);
  assert.ok(Date.now()-started<1000,'tick returned while verification is still hanging');
  assert.equal(calls.prepare,1);assert.ok(calls.claim>=1,'workers claimed');
  assert.ok(db.wheres.length>0,'the real safeguards step ran (it counted recipients)');
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(verified,['d-shared'],'one background check for the domain the three jobs share');
  release();await svc.onModuleDestroy();
});
test('Final M1: safeguards() itself never verifies domains',async()=>{
  const d=sharedDomain('d1',3600000),verified=[];
  const svc=new SendingService(safeguardDb([job('a','QUEUED',d),job('b','RUNNING',d)]),{},{settings:async()=>settings,verifyDomain:async(w,id)=>{verified.push(id)},pause:async()=>{}},{},{},{});
  await svc.safeguards();assert.deepEqual(verified,[]);
});
test('Final M1: the background refresh checks each shared domain once, keeps the 5-minute freshness for running jobs and throttles repeats',async()=>{
  const stale=sharedDomain('d-stale',6*60000),fresh=sharedDomain('d-fresh',2*60000),upcoming=sharedDomain('d-upcoming',10*60000);
  const jobs=[job('1','QUEUED',stale),job('2','RUNNING',stale),job('3','QUEUED',stale),job('4','QUEUED',fresh),job('5','PREPARING',upcoming)];
  const verified=[],svc=new SendingService(safeguardDb(jobs),{},{verifyDomain:async(w,id)=>{verified.push(id)},refreshConnection:async()=>{}},{},{},{});
  const now=Date.now();assert.equal(await svc.refreshDispatchEvidence(now),1);
  assert.deepEqual(verified,['d-stale'],'stale running domain once; fresh (<5 min) and upcoming (<45 min) skipped');
  assert.equal(await svc.refreshDispatchEvidence(now+60000),0,'not re-checked a minute later');
  assert.equal(await svc.refreshDispatchEvidence(now+301000),2,'five minutes on: the stale domain again, and the formerly fresh one (now 7 minutes old)');assert.deepEqual(verified,['d-stale','d-stale','d-fresh'],'the upcoming job (15 minutes old, under 45) is still skipped');
});
test('Final M6/L5 (unit): post-reactivation bounces count only messages processed in the window; the suspension goes through a transaction',async()=>{
  const since=new Date(Date.now()-60000),d=sharedDomain('d',0);
  const db=safeguardDb([job('j','RUNNING',d)],{counts:{attempts:30,bounced:10}});let txUsed=0;const writes=[];
  db.$transaction=async fn=>{txUsed++;return fn({workspaceSendingSetting:{findUnique:async()=>({suspended:false,suspensionReason:null,suspendedBy:null}),updateMany:async a=>{writes.push(a);return {count:1}}},auditEvent:{create:async a=>{writes.push(a)}}})};
  const svc=new SendingService(db,{},{settings:async()=>({...settings,bounceMinimum:20,healthWindowStartedAt:since}),pause:async()=>{}},{},{},{});
  await svc.safeguards();
  const bounceWhere=db.wheres.find(w=>w.bouncedAt);assert.deepEqual(bounceWhere.bouncedAt,{gte:since});assert.deepEqual(bounceWhere.processedAt,{gte:since});
  assert.equal(txUsed,1,'suspension and audit in one transaction');assert.equal(writes.length,2);assert.equal(writes[1].data.action,'sending.platform.suspended');
});

// ---------- M3: replay protection ----------
test('Final M3: replay keys bind the signature headers; unsigned requests have none',()=>{
  const h={'svix-id':'msg_1','svix-timestamp':'1700000000','svix-signature':'v1,abc'};
  assert.equal(webhookReplayKey('resend-managed',{}),null);
  assert.equal(webhookReplayKey('resend-managed',h),webhookReplayKey('resend-managed',{...h}));
  for(const changed of [{'svix-timestamp':'1700000001'},{'svix-id':'msg_2'},{'svix-signature':'v1,abd'}])assert.notEqual(webhookReplayKey('resend-managed',h),webhookReplayKey('resend-managed',{...h,...changed}));
  assert.notEqual(webhookReplayKey('resend',h),webhookReplayKey('resend-managed',h),'scoped per route');
  assert.ok(webhookReplayKey('sendgrid',{'x-twilio-email-event-webhook-signature':'s','x-twilio-email-event-webhook-timestamp':'1'}));
  assert.ok(webhookReplayKey('signed',{'x-campaignos-signature':'s','x-campaignos-timestamp':'1'}));
});
test('Final M3: the replay guard remembers verified requests for the TTL and stays bounded',()=>{
  const c=clock(),g=new WebhookReplayGuard(c.now);assert.equal(g.seen(null),false);g.record(null);assert.equal(g.size,0);
  g.record('k');assert.equal(g.seen('k'),true);c.t+=REPLAY_TTL_MS-1;assert.equal(g.seen('k'),true);c.t+=2;assert.equal(g.seen('k'),false,'forgotten after the TTL (> the 5-minute signature tolerance)');
  assert.ok(REPLAY_TTL_MS>300000);
  for(let i=0;i<MAX_REPLAY_ENTRIES+500;i++)g.record('x'+i);assert.ok(g.size<=MAX_REPLAY_ENTRIES);
});

// ---------- L3: per-relay secret rotation and verification ----------
test('Final L3: per-relay rotation keeps only in-grace secrets, retires the current one and refuses to drop a valid secret',()=>{
  const now=Date.parse('2026-12-06T12:00:00Z'),h=3600000,iso=t=>new Date(t).toISOString();
  const prev=[{secret:'recent',retiredAt:iso(now-h)},{secret:'expired',retiredAt:iso(now-73*h)},'legacy-bare',{secret:'next',retiredAt:iso(now-h)}];
  assert.deepEqual(secretMod.rotateRelaySecrets(prev,'current','next',now,{}),[{secret:'recent',retiredAt:iso(now-h)},{secret:'current',retiredAt:iso(now)}]);
  assert.deepEqual(secretMod.rotateRelaySecrets(null,'current','next',now,{}),[{secret:'current',retiredAt:iso(now)}]);
  const full=Array.from({length:10},(_,i)=>({secret:'s'+i,retiredAt:iso(now-h)}));assert.equal(secretMod.rotateRelaySecrets(full,'current','next',now,{}),null,'refused rather than dropping a valid secret');
  const nine=full.slice(0,9),out=secretMod.rotateRelaySecrets(nine,'current','next',now,{});assert.equal(out.length,10,'never more than the receiver accepts');
});
test('Final L3: the real per-relay receiver accepts the current and in-grace secrets and rejects expired and legacy ones',async()=>{
  const ws='11111111-1111-4111-8111-111111111111',relayId='22222222-2222-4222-8222-222222222222',h=3600000,iso=t=>new Date(t).toISOString();
  const S=n=>'whsec_'+Buffer.alloc(32,n).toString('base64'),[current,recent,expired,legacy]=[S(21),S(22),S(23),S(24)];
  const credentials=encryptCredentials(ws,relayId,{webhookSecret:current,previousWebhookSecrets:JSON.stringify([{secret:recent,retiredAt:iso(Date.now()-h)},{secret:expired,retiredAt:iso(Date.now()-100*h)},legacy])});
  const db={smtpRelayConnection:{findUnique:async()=>({id:relayId,workspaceId:ws,mode:'RESEND',webhookProvider:'resend',credentials})}};
  const raw=Buffer.from('not json'),outcome=async secret=>{const id='msg_'+randomUUID(),ts=String(Math.floor(Date.now()/1000));try{await receiveResend(db,{},relayId,raw,{'svix-id':id,'svix-timestamp':ts,'svix-signature':sign(secret,id,ts,raw)});return 'accepted'}catch(e){return e.outcome||e.message}};
  // A valid signature gets past verification and stops at the JSON check; an invalid one is refused at the signature.
  assert.equal(await outcome(current),'JSON_INVALID');assert.equal(await outcome(recent),'JSON_INVALID');
  assert.equal(await outcome(expired),'SIGNATURE_INVALID');assert.equal(await outcome(legacy),'SIGNATURE_INVALID');
});

test('Final review: recovery approvals tolerate only small clock skew; the 7-day maximum age is unchanged',()=>{
  const {parseRecoveryScope,MAX_CLOCK_SKEW_MS}=require('../dist/sending/managed-webhook-recovery-scope');const now=Date.parse('2026-12-06T12:00:00.000Z');
  const scope=at=>({workspaceId:'11111111-1111-4111-8111-111111111111',workspaceName:'Tenant',domain:'mail.example.test',providerDomainId:'22222222-2222-4222-8222-222222222222',approvedBy:'admin-user',ticket:'OPS-1',approvedAt:new Date(at).toISOString()});
  assert.equal(MAX_CLOCK_SKEW_MS,60000);
  for(const at of [now+1,now+MAX_CLOCK_SKEW_MS,now,now-7*86400000])assert.equal(parseRecoveryScope(scope(at),now).ticket,'OPS-1',new Date(at).toISOString());
  for(const at of [now+MAX_CLOCK_SKEW_MS+1,now+3600000,now-7*86400000-1])assert.throws(()=>parseRecoveryScope(scope(at),now),e=>e.code==='RECOVERY_SCOPE_APPROVAL_EXPIRED',new Date(at).toISOString());
});
