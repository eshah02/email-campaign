// Phase 7C unit tests: gate-stop mapping (K-S1), platform policy (K-S2/K-S3), webhook secret
// source and rate limiting (K-S4/K-S5), reservation expiry and domain policy (K-D1/K-D2),
// domain status mapping (K-D3) and SPF/DMARC evaluation (K-D4). No network, no database.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
Object.assign(process.env,{SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,8).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa'});
const {DispatchGateStopped,isGateStop}=require('../dist/sending/dispatch-gate');
const {ResendCampaignAdapter}=require('../dist/sending/resend-campaign');
const {GmailAdapter}=require('../dist/google/gmail-adapter');
const {encryptCredentials,sendingDomainIssue}=require('../dist/sending/security');
const policy=require('../dist/sending/sending-policy');
const secretMod=require('../dist/sending/managed-webhook-secret');
const {WebhookRateLimiter}=require('../dist/sending/webhook-rate-limit');
const {reservationDays,reservationExpiry,reservationLapsed}=require('../dist/sending/domain-reservation');
const {domainCheckOutcome}=require('../dist/sending/domain-status');
const {evaluateSpf,spfIncludes,aligned}=require('../dist/sending/spf-evaluator');
const {authenticationReport,inspectDomain,alignmentAssessment}=require('../dist/sending/domain-dns');
const {hash}=require('../dist/sending/security');
const withEnv=async(vars,fn)=>{const old={};for(const k of Object.keys(vars)){old[k]=process.env[k];if(vars[k]===undefined)delete process.env[k];else process.env[k]=vars[k];}try{return await fn();}finally{for(const k of Object.keys(old)){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}};

// ---------- K-S1: a gate stop is NOT_SUBMITTED in every provider adapter ----------
test('K-S1 Resend: a gate stop before submission is NOT_SUBMITTED with no provider request; other gate errors stay FAILED',async()=>withEnv({ENABLE_RESEND_CAMPAIGNS:'true'},async()=>{
  const recipientId=randomUUID(),relay={id:randomUUID(),workspaceId:randomUUID(),version:1,mode:'RESEND',allowedDomains:['news.example.test'],providerReference:randomUUID()};
  relay.credentials=encryptCredentials(relay.workspaceId,relay.id,{apiKey:'re_isolated_mock_campaign_key',webhookId:randomUUID(),webhookSecret:'whsec_'+Buffer.alloc(32,9).toString('base64')});
  let row;const db={campaignRecipient:{findFirst:async()=>({id:recipientId,normalizedEmail:'optin@example.test'})},campaignApiSubmission:{findUnique:async()=>row,create:async({data})=>row=data,update:async({data})=>Object.assign(row,data)}};
  const adapter=new ResendCampaignAdapter(db);let calls=0;adapter.fetcher=async()=>{calls++;return Response.json({id:randomUUID()})};
  const message={from:{name:'QA',address:'sender@news.example.test'},to:'optin@example.test',subject:'S',text:'T',headers:{'X-CampaignOS-Recipient-ID':recipientId}};
  for(const reasons of [['PLATFORM_SUSPENDED'],['WORKSPACE_SUSPENDED'],['PLATFORM_APPROVAL_REQUIRED'],['SENDER_NOT_AUTHORIZED_FOR_ACTOR']]){
    const r=await adapter.deliver(relay,message,async()=>{throw new DispatchGateStopped(reasons)});assert.deepEqual(r,{state:'NOT_SUBMITTED',errorCode:'DISPATCH_GATE_STOPPED'});}
  assert.equal(calls,0);
  // A non-gate failure before submission keeps its previous meaning (FAILED, not requeued).
  assert.equal((await adapter.deliver(relay,message,async()=>{throw Error('render failure')})).state,'FAILED');assert.equal(calls,0);
  // After the hold clears, exactly one submission is made.
  assert.equal((await adapter.deliver(relay,message,async()=>{})).state,'ACCEPTED_BY_PROVIDER');assert.equal(calls,1);
}));
test('K-S1 Gmail: a gate stop before submission is NOT_SUBMITTED and messages.send is never called',async()=>withEnv({ENABLE_CAMPAIGN_SENDING:'true',GOOGLE_GMAIL_SENDING_ENABLED:'true',GOOGLE_GMAIL_TEST_MODE:'false'},async()=>{
  let sends=0;const google={db:{googleEmailConnection:{findFirst:async()=>({workspaceId:'w',email:'sender@example.test'})}},accessToken:async()=>'isolated-token'};
  const adapter=new GmailAdapter(google,{request:async()=>{sends++;return {status:200,body:{id:'m'}}}});
  const message={from:{name:'QA',address:'sender@example.test'},to:'r@example.test',subject:'S',text:'T'};
  assert.deepEqual(await adapter.deliver({id:'relay',workspaceId:'w',mode:'GMAIL'},message,async()=>{throw new DispatchGateStopped(['PLATFORM_SUSPENDED'])}),{state:'NOT_SUBMITTED',errorCode:'DISPATCH_GATE_STOPPED'});
  assert.equal(sends,0);
  assert.equal((await adapter.deliver({id:'relay',workspaceId:'w',mode:'GMAIL'},message,async()=>{})).state,'ACCEPTED_BY_PROVIDER');assert.equal(sends,1);
}));
test('K-S1 gate stop is a typed 409 with reasons',()=>{const e=new DispatchGateStopped(['PLATFORM_SUSPENDED']);assert.equal(isGateStop(e),true);assert.equal(e.getStatus(),409);assert.deepEqual(e.reasons,['PLATFORM_SUSPENDED']);assert.equal(isGateStop(Error('x')),false);});

// ---------- K-S2 / K-S3: platform policy ----------
test('K-S2 complaint and unhealthy-list suspensions are platform-imposed; a workspace request is not',()=>{
  assert.equal(policy.platformImposed({suspended:true,suspensionReason:'COMPLAINT_THRESHOLD'}),true);
  assert.equal(policy.platformImposed({suspended:true,suspensionReason:'UNHEALTHY_LIST'}),true);
  assert.equal(policy.platformImposed({suspended:true,suspensionReason:'PLATFORM_REVIEW',suspendedBy:'PLATFORM'}),true);
  // Legacy rows (before suspendedBy existed) are protected by their reason alone.
  assert.equal(policy.platformImposed({suspended:true,suspensionReason:'COMPLAINT_THRESHOLD',suspendedBy:null}),true);
  assert.equal(policy.platformImposed({suspended:true,suspensionReason:'WORKSPACE_REQUEST',suspendedBy:'WORKSPACE'}),false);
  assert.equal(policy.platformImposed({suspended:false,suspensionReason:'COMPLAINT_THRESHOLD'}),false);
});
test('K-S2 platform administrators come only from PLATFORM_ADMIN_USER_IDS, exact match',()=>{
  const id=randomUUID(),env={PLATFORM_ADMIN_USER_IDS:' '+id+' , other-admin-id-1 '};
  assert.equal(policy.isPlatformAdmin(id,env),true);assert.equal(policy.isPlatformAdmin(id.toUpperCase(),env),false);assert.equal(policy.isPlatformAdmin('',env),false);assert.equal(policy.isPlatformAdmin(undefined,env),false);
  assert.equal(policy.isPlatformAdmin(id,{}),false);assert.equal(policy.isPlatformAdmin('*',{PLATFORM_ADMIN_USER_IDS:'*'}),false);
});
test('K-S3 only shared-provider (Resend) sending needs platform approval',()=>{assert.equal(policy.platformApprovalRequired('RESEND'),true);for(const m of ['SMTP','GMAIL','CAPTURE',undefined,null])assert.equal(policy.platformApprovalRequired(m),false);});

// ---------- K-S4: dedicated webhook secret ----------
const S1='whsec_'+Buffer.alloc(32,1).toString('base64'),S2='whsec_'+Buffer.alloc(32,2).toString('base64'),HOOK=randomUUID();
function store(rows=[]){let record=null;return {get record(){return record},platformWebhookSecret:{findUnique:async()=>record,upsert:async({create,update})=>record=record?{...record,...update}:{...create}},managedSendingDomain:{findMany:async()=>rows}};}
const binding=(w,domain,hook,secret)=>({workspaceId:w,domain,providerWebhookId:hook,encryptedSetup:encryptCredentials(w,'managed-domain:'+domain,{webhookId:hook,webhookSecret:secret})});
test('K-S4 environment secrets are validated; malformed configuration fails closed',()=>{
  assert.equal(secretMod.environmentWebhook({}),null);
  assert.deepEqual(secretMod.environmentWebhook({RESEND_MANAGED_WEBHOOK_ID:HOOK,RESEND_MANAGED_WEBHOOK_SECRETS:S2+','+S1}),{webhookId:HOOK,secrets:[S2,S1],source:'environment'});
  for(const env of [{RESEND_MANAGED_WEBHOOK_SECRETS:S1},{RESEND_MANAGED_WEBHOOK_ID:HOOK},{RESEND_MANAGED_WEBHOOK_ID:'not-a-uuid',RESEND_MANAGED_WEBHOOK_SECRETS:S1},{RESEND_MANAGED_WEBHOOK_ID:HOOK,RESEND_MANAGED_WEBHOOK_SECRETS:'whsec_short'},{RESEND_MANAGED_WEBHOOK_ID:HOOK,RESEND_MANAGED_WEBHOOK_SECRETS:[S1,S2,S1,S2].join(',')}])
    assert.throws(()=>secretMod.environmentWebhook(env),e=>e.code==='CONFIGURATION_INVALID');
});
test('K-S4 the platform record is the source of truth; rotation keeps the previous secret; a new hook replaces the list',async()=>{
  const db=store([binding('w1','a.example.test',randomUUID(),S2)]);
  await secretMod.recordSharedWebhook(db,HOOK,S1);assert.deepEqual(await secretMod.sharedWebhook(db,{}),{webhookId:HOOK,secrets:[S1],source:'platform'});
  await secretMod.recordSharedWebhook(db,HOOK,S2);assert.deepEqual((await secretMod.sharedWebhook(db,{})).secrets,[S2,S1]);
  const other=randomUUID();await secretMod.recordSharedWebhook(db,other,S1);assert.deepEqual(await secretMod.sharedWebhook(db,{}),{webhookId:other,secrets:[S1],source:'platform'});
  assert.ok(!db.record.encryptedSecrets.includes('whsec_'),'secrets are stored encrypted');
  await assert.rejects(()=>secretMod.recordSharedWebhook(db,'bad',S1),e=>e.code==='CONFIGURATION_INVALID');
  // Environment configuration takes precedence over the record.
  assert.equal((await secretMod.sharedWebhook(db,{RESEND_MANAGED_WEBHOOK_ID:HOOK,RESEND_MANAGED_WEBHOOK_SECRETS:S2})).source,'environment');
});
test('K-S4 fallback uses bindings only when they all agree; order never matters; disagreement fails closed',async()=>{
  const a=binding('w1','a.example.test',HOOK,S1),b=binding('w2','b.example.test',HOOK,S1);
  assert.deepEqual(await secretMod.sharedWebhook(store([a,b]),{}),{webhookId:HOOK,secrets:[S1],source:'consensus'});
  assert.deepEqual(await secretMod.sharedWebhook(store([b,a]),{}),{webhookId:HOOK,secrets:[S1],source:'consensus'});
  // Deleting the oldest row does not change which secret verifies.
  assert.deepEqual((await secretMod.sharedWebhook(store([b]),{})).secrets,[S1]);
  for(const rows of [[a,binding('w3','c.example.test',HOOK,S2)],[a,binding('w3','c.example.test',randomUUID(),S1)],[a,{...b,encryptedSetup:'v1.qa.corrupt'}]])
    await assert.rejects(()=>secretMod.sharedWebhook(store(rows),{}),e=>['AMBIGUOUS','UNAVAILABLE'].includes(e.code));
  await assert.rejects(()=>secretMod.sharedWebhook(store([]),{}),e=>e.code==='NOT_CONFIGURED');
});

// ---------- K-S5: webhook rate limit ----------
test('K-S5 webhook rate limiting is per client and global, in memory, and resets each minute',()=>{
  let now=1_000_000;const limiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'15'},()=>now);
  for(let i=0;i<10;i++)limiter.take('resend','203.0.113.1');
  assert.throws(()=>limiter.take('resend','203.0.113.1'),e=>e.getStatus()===429&&e.getResponse().retryAfterSeconds>=1);
  for(let i=0;i<5;i++)limiter.take('resend','203.0.113.2');
  assert.throws(()=>limiter.take('resend','203.0.113.3'),e=>e.getStatus()===429,'global cap applies to new clients');
  now+=60001;limiter.take('resend','203.0.113.1');
  const defaults=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'0'});assert.equal(defaults.perClient,1200);assert.equal(defaults.total,6000);
});

// ---------- K-D1 / K-D2: domain policy and reservation expiry ----------
test('K-D1 public suffixes, free-mail and invalid names are rejected with tldts; owned subdomains are allowed',()=>{
  for(const d of ['co.uk','com','github.io','vercel.app'])assert.equal(sendingDomainIssue(d)?.code,'DOMAIN_PUBLIC_SUFFIX',d);
  for(const d of ['gmail.com','hotmail.co.uk','yahoo.fr','outlook.com','gmx.de','proton.me'])assert.equal(sendingDomainIssue(d)?.code,'DOMAIN_FREEMAIL',d);
  for(const d of ['company.co.uk','news.company.com','marketing.example.org','shop.myshopify.com','web.com'])assert.equal(sendingDomainIssue(d),null,d);
});
test('K-D2 reservations last DOMAIN_RESERVATION_DAYS (1-30, default 7) and lapse only while unverified',()=>{
  assert.equal(reservationDays({}),7);assert.equal(reservationDays({DOMAIN_RESERVATION_DAYS:'14'}),14);for(const v of ['0','31','x','1.5'])assert.equal(reservationDays({DOMAIN_RESERVATION_DAYS:v}),7);
  assert.equal(reservationExpiry(0,{}).getTime(),7*86400000);
  const now=Date.now(),past=new Date(now-1000),future=new Date(now+1000);
  assert.equal(reservationLapsed({status:'PENDING',dnsVerifiedAt:null,reservationExpiresAt:past},now),true);
  assert.equal(reservationLapsed({status:'FAILED',dnsVerifiedAt:null,reservationExpiresAt:past},now),true);
  assert.equal(reservationLapsed({status:'PENDING',dnsVerifiedAt:null,reservationExpiresAt:future},now),false);
  assert.equal(reservationLapsed({status:'VERIFIED',dnsVerifiedAt:new Date(),reservationExpiresAt:past},now),false);
  assert.equal(reservationLapsed({status:'SUSPENDED',dnsVerifiedAt:new Date(),reservationExpiresAt:past},now),false);
  assert.equal(reservationLapsed({status:'PENDING',dnsVerifiedAt:null,reservationExpiresAt:null},now),false,'no expiry recorded means held');
});

// ---------- K-D3: status mapping ----------
test('K-D3 wrong ownership value is FAILED with an actionable reason; missing is PENDING; invalid records are reported',()=>{
  const ok=authenticationReport(['proof'],hash('proof'),[],[],[]);assert.equal(ok.ownershipState,'VERIFIED');assert.equal(domainCheckOutcome(ok).status,'VERIFIED');
  const wrong=authenticationReport(['campaignos-domain-verification=old'],hash('campaignos-domain-verification=new'),[],[],[]);assert.equal(wrong.ownershipState,'MISMATCH');
  const w=domainCheckOutcome(wrong);assert.equal(w.status,'FAILED');assert.equal(w.failures[0].code,'OWNERSHIP_RECORD_MISMATCH');assert.match(w.failures[0].message,/wrong value/);
  const missing=authenticationReport(['unrelated'],hash('x'),[],[],[]);assert.equal(missing.ownershipState,'MISSING');assert.equal(domainCheckOutcome(missing).status,'PENDING');
  const invalid=authenticationReport(['proof'],hash('proof'),['v=spf1 -all','v=spf1 ~all'],[],['v=DMARC1; p=bogus']);const o=domainCheckOutcome(invalid);
  assert.equal(o.status,'VERIFIED','record problems never override ownership');assert.deepEqual(o.failures.map(f=>f.code).sort(),['DMARC_INVALID','SPF_INVALID']);
  assert.match(o.failures.find(f=>f.code==='SPF_INVALID').message,/more than one SPF record/);
});

// ---------- K-D4: SPF and DMARC ----------
const zone=records=>async name=>{const v=records[name.toLowerCase()];if(v instanceof Error)throw v;return v||[]};
test('K-D4 SPF follows nested includes and counts every DNS-querying term',async()=>{
  const z=zone({'example.test':['v=spf1 include:a.test include:b.test mx -all'],'a.test':['v=spf1 include:c.test ip4:192.0.2.1 ~all'],'b.test':['v=spf1 a -all'],'c.test':['v=spf1 ip6:2001:db8::/32 -all']});
  const e=await evaluateSpf('example.test',z);assert.equal(e.result,'VALID');assert.equal(e.lookups,5);assert.deepEqual(e.domains,['example.test','a.test','c.test','b.test']);assert.equal(e.all,'-all');
  assert.equal(spfIncludes(e,'c.test'),true);assert.equal(spfIncludes(e,'amazonses.com'),false);
});
test('K-D4 SPF over 10 lookups across nested includes is a permanent error (direct count alone would pass)',async()=>{
  const recs={'example.test':['v=spf1 include:n1.test include:n2.test -all']};
  recs['n1.test']=['v=spf1 '+Array.from({length:5},(_,i)=>'a:h'+i+'.test').join(' ')+' -all'];recs['n2.test']=['v=spf1 '+Array.from({length:5},(_,i)=>'mx:m'+i+'.test').join(' ')+' -all'];
  const e=await evaluateSpf('example.test',zone(recs));assert.equal(e.result,'PERMERROR');assert.match(e.reason,/more than 10 DNS lookups/);
  const r=await inspectDomain('example.test',hash('proof'),'s',zone({...recs,'_campaignos.example.test':['proof']}));assert.equal(r.spfStatus,'INVALID');assert.match(r.spfNote,/10 DNS lookups/);
});
test('K-D4 SPF loops, multiple records, missing include targets, void lookups and bad syntax are permanent errors',async()=>{
  assert.match((await evaluateSpf('x.test',zone({'x.test':['v=spf1 include:y.test -all'],'y.test':['v=spf1 include:x.test -all']}))).reason,/loop/);
  assert.match((await evaluateSpf('x.test',zone({'x.test':['v=spf1 -all','v=spf1 ~all']}))).reason,/more than one SPF record/);
  assert.match((await evaluateSpf('x.test',zone({'x.test':['v=spf1 include:y.test -all'],'y.test':['v=spf1 include:z.test -all','v=spf1 -all']}))).reason,/y.test has more than one/);
  assert.match((await evaluateSpf('x.test',zone({'x.test':['v=spf1 include:gone.test -all']}))).reason,/no SPF record/);
  assert.equal((await evaluateSpf('x.test',zone({'x.test':['v=spf1 ip4:999.1.1.1 -all']}))).result,'PERMERROR');
  assert.equal((await evaluateSpf('x.test',zone({'x.test':['v=spf1 include:a.test include:b.test include:c.test -all'],'a.test':['nothing'],'b.test':[],'c.test':[]}))).result,'PERMERROR');
  assert.equal((await evaluateSpf('x.test',zone({'x.test':['not spf']}))).result,'NONE');
});
test('K-D4 SPF redirect is followed only without "all"; DNS failure is a temporary error, never a pass',async()=>{
  const r=await evaluateSpf('x.test',zone({'x.test':['v=spf1 redirect=_spf.provider.test'],'_spf.provider.test':['v=spf1 ip4:192.0.2.0/24 -all']}));assert.equal(r.result,'VALID');assert.equal(r.lookups,1);assert.equal(r.all,'-all');
  assert.equal((await evaluateSpf('x.test',zone({'x.test':['v=spf1 redirect=gone.test']}))).result,'PERMERROR');
  const t=await evaluateSpf('x.test',zone({'x.test':['v=spf1 include:flaky.test -all'],'flaky.test':new Error('SERVFAIL')}));assert.equal(t.result,'TEMPERROR');
  const report=await inspectDomain('x.test',hash('proof'),'s',zone({'_campaignos.x.test':['proof'],'x.test':['v=spf1 include:flaky.test -all'],'flaky.test':new Error('SERVFAIL')}));assert.equal(report.spfStatus,'INCONCLUSIVE');assert.equal(report.owned,true);
});
test('K-D4 a valid SPF structure is reported as within limits, never as a pass',async()=>{
  const r=await inspectDomain('x.test',hash('proof'),'s',zone({'_campaignos.x.test':['proof'],'x.test':['v=spf1 include:p.test -all'],'p.test':['v=spf1 ip4:192.0.2.1 -all']}));
  assert.equal(r.spfStatus,'PUBLISHED_NOT_EVALUATED');assert.equal(r.spfEvaluation.result,'VALID');assert.match(r.spfNote,/not proof/);assert.equal(r.alignment.messageAlignment,'NOT_EVALUATED');
});
test('K-D4 DMARC rejects malformed report URIs and tags; alignment is assessed as potential only',async()=>{
  for(const bad of ['v=DMARC1; p=none; rua=https://x.test','v=DMARC1; p=none; rua=mailto:nobody','v=DMARC1; p=none; ri=soon','v=DMARC1; p=none; fo=2','v=DMARC1; p=none; rf=iodef','v=DMARC1; p=none; sp=maybe','v=DMARC1; p=none; pct=101'])
    assert.equal(authenticationReport([],'x',[],[],[bad]).dmarcStatus,'INVALID',bad);
  for(const good of ['v=DMARC1; p=none','v=DMARC1; p=reject; rua=mailto:dmarc@example.test,mailto:agg@example.test!10m; ruf=mailto:f@example.test; fo=0:d; ri=86400; aspf=s; adkim=r'])
    assert.equal(authenticationReport([],'x',[],[],[good]).dmarcStatus,'POLICY_PUBLISHED',good);
  const org=d=>d.split('.').slice(-2).join('.');
  assert.equal(aligned('news.example.test','send.news.example.test','r',org),true);assert.equal(aligned('news.example.test','send.news.example.test','s',org),false);assert.equal(aligned('news.example.test','other.test','r',org),false);
  const relaxed=alignmentAssessment('news.example.com',{spfAlignment:'r',dkimAlignment:'r'},true,'send.news.example.com');assert.equal(relaxed.dkim,'WOULD_ALIGN_IF_SIGNED');assert.equal(relaxed.spf,'WOULD_ALIGN');assert.equal(relaxed.messageAlignment,'NOT_EVALUATED');
  assert.equal(alignmentAssessment('news.example.com',{spfAlignment:'s',dkimAlignment:'s'},true,'send.news.example.com').spf,'WOULD_NOT_ALIGN');
  assert.equal(alignmentAssessment('news.example.com',null,false).dkim,'NO_USABLE_KEY');assert.equal(alignmentAssessment('news.example.com',{spfAlignment:'r',dkimAlignment:'r'},true).spf,'DEPENDS_ON_RETURN_PATH');
});
