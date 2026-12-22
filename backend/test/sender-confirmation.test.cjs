// Sender mailbox confirmation during campaign suspension (opt-in exception).
// Fully in-memory: no database, no network. Resend is a mocked fetcher.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
// These tests cover the pre-billing provider gates; the billing retirement of SMTP and customer-key relays is covered in billing-postgres (B17).
Object.assign(process.env,{BILLING_ENFORCEMENT:'off',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,3).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test'});
const {senderConfirmationOptIn,confirmationSuspension,senderConfirmationBlock}=require('../dist/sending/sender-confirmation');
const {SendingSetupService}=require('../dist/sending/sending-setup.service');
const {SendingService}=require('../dist/sending/sending.service');
const {encryptCredentials}=require('../dist/sending/security');

const W='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222',RELAY='33333333-3333-4333-8333-333333333333',SENDER='44444444-4444-4444-8444-444444444444';
const PROVIDER='55555555-5555-4555-8555-555555555555';
const BASE_ENV={ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_SENDING_SUSPENDED:'true',SENDER_CONFIRMATION_DURING_SUSPENSION:undefined,UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,3).toString('base64')};
function env(over={}){for(const [k,v] of Object.entries({...BASE_ENV,...over})){if(v===undefined)delete process.env[k];else process.env[k]=v;}}

function harness(o={}){
  const state={platform:o.platform??null,setting:{workspaceId:W,smtpEnabled:true,suspended:false,platformApprovedAt:new Date(),...o.setting},buckets:new Map(),updates:[],audits:[],requests:[],platformCalls:0};
  const relay={id:RELAY,workspaceId:W,mode:'RESEND',enabled:true,status:'CONNECTED',version:3,testedVersion:3,allowedDomains:['news.example.test'],providerReference:PROVIDER,credentials:encryptCredentials(W,RELAY,{apiKey:'re_mock_domain_key',managedDomain:'news.example.test'}),...o.relay};
  const sender={id:SENDER,workspaceId:W,email:'hello@news.example.test',displayName:'QA',disabledAt:null,relayId:RELAY,relay,sendingDomain:{id:'d1',workspaceId:W,domain:'news.example.test',status:'VERIFIED',disabledAt:null},...o.sender};
  const tx={$executeRaw:async()=>0,sendRateBucket:{findUnique:async({where})=>state.buckets.get(where.key)||null,upsert:async({where,create,update})=>{const b=state.buckets.get(where.key);if(!b)state.buckets.set(where.key,{...create});else state.buckets.set(where.key,update.count?.increment?{...b,count:b.count+1}:{...b,...update});}}};
  const db={...tx,$transaction:async fn=>fn(tx),
    senderAddress:{findFirst:async({where})=>where.id===sender.id&&where.workspaceId===sender.workspaceId&&(where.disabledAt!==null||!sender.disabledAt)?sender:null,update:async a=>{state.updates.push(a);return sender;}},
    workspaceSendingSetting:{findUnique:async()=>({...state.setting}),upsert:async()=>({...state.setting})},
    platformSendingControl:{findUnique:async()=>{state.platformCalls++;return typeof state.platform==='function'?state.platform(state.platformCalls):state.platform;}},
    auditEvent:{create:async a=>{state.audits.push(a);}}};
  const svc=new SendingSetupService(db);
  svc.resend.fetcher=async(url,init)=>{state.requests.push({url,init,body:JSON.parse(init.body)});return Response.json({id:'66666666-6666-4666-8666-666666666666'});};
  return {svc,state,sender,relay,confirm:(w=W,id=SENDER)=>svc.requestConfirmation(w,id,'actor')};
}
const refused=async(p,re,status=400)=>{await assert.rejects(p,e=>{assert.equal(e.getStatus?.(),status);if(re)assert.match(e.getResponse().message,re);return true;});};

test('opt-in is RESEND-only and requires the exact value "true"',()=>{
  assert.equal(senderConfirmationOptIn('RESEND',{SENDER_CONFIRMATION_DURING_SUSPENSION:'true'}),true);
  for(const v of [undefined,'','false','TRUE','1','yes'])assert.equal(senderConfirmationOptIn('RESEND',{SENDER_CONFIRMATION_DURING_SUSPENSION:v}),false);
  for(const m of ['SMTP','CAPTURE','GMAIL'])assert.equal(senderConfirmationOptIn(m,{SENDER_CONFIRMATION_DURING_SUSPENSION:'true'}),false);
});

test('suspension truth table: DB kill switch and workspace suspension always win',()=>{
  const on={CAMPAIGN_SENDING_SUSPENDED:'true',SENDER_CONFIRMATION_DURING_SUSPENSION:'true'},off={CAMPAIGN_SENDING_SUSPENDED:'true'};
  const base={mode:'RESEND',platformControlSuspended:false,workspaceSuspended:false};
  assert.match(confirmationSuspension(base,off),/has not been enabled/);
  assert.equal(confirmationSuspension(base,on),null);
  assert.match(confirmationSuspension({...base,platformControlSuspended:true},on),/platform-wide/);
  assert.match(confirmationSuspension({...base,workspaceSuspended:true},on),/this workspace/);
  assert.match(confirmationSuspension({...base,mode:'SMTP'},on),/has not been enabled/);
  assert.equal(confirmationSuspension(base,{CAMPAIGN_SENDING_SUSPENDED:'false'}),null);
});

test('UI availability mirrors every server gate',()=>{
  const ok={sender:{disabledAt:null},domain:{domain:'news.example.test',status:'VERIFIED',disabledAt:null},relay:{mode:'RESEND',enabled:true,status:'CONNECTED',version:1,testedVersion:1,allowedDomains:['news.example.test'],providerReference:'p'},settings:{configured:true,smtpEnabled:true,suspended:false,platformControlSuspended:false,platformApproved:true}};
  const e={CAMPAIGN_SENDING_SUSPENDED:'true',SENDER_CONFIRMATION_DURING_SUSPENSION:'true',ENABLE_RESEND_CAMPAIGNS:'true'};
  assert.equal(senderConfirmationBlock(ok,e),null);
  assert.match(senderConfirmationBlock(ok,{...e,SENDER_CONFIRMATION_DURING_SUSPENSION:undefined}),/has not been enabled/);
  assert.match(senderConfirmationBlock({...ok,sender:{disabledAt:new Date()}},e),/disabled/);
  assert.match(senderConfirmationBlock({...ok,domain:{...ok.domain,status:'PENDING'}},e),/verified owned domain/);
  assert.match(senderConfirmationBlock({...ok,relay:{...ok.relay,testedVersion:0}},e),/Test this connection/);
  assert.match(senderConfirmationBlock({...ok,relay:{...ok.relay,allowedDomains:['other.example.test']}},e),/provider authorization/);
  assert.match(senderConfirmationBlock({...ok,relay:{...ok.relay,providerReference:''}},e),/provider authorization/);
  assert.match(senderConfirmationBlock({...ok,settings:{...ok.settings,configured:false}},e),/provider authorization/);
  assert.match(senderConfirmationBlock({...ok,settings:{...ok.settings,smtpEnabled:false}},e),/workspace administrator/);
  // Phase 7C (K-S3): the shared Resend account needs platform approval.
  assert.match(senderConfirmationBlock({...ok,settings:{...ok.settings,platformApproved:false}},e),/not approved to send through EmailGenZ yet/);
  assert.match(senderConfirmationBlock({...ok,settings:{...ok.settings,platformControlSuspended:true}},e),/platform-wide/);
  assert.match(senderConfirmationBlock({...ok,settings:{...ok.settings,suspended:true}},e),/this workspace/);
  assert.match(senderConfirmationBlock(ok,{...e,ENABLE_RESEND_CAMPAIGNS:'false'}),/Resend sending/);
});

test('confirmation is blocked by default while suspended: no token written, no provider request',async()=>{
  env();const h=harness();
  await refused(h.confirm(),/has not been enabled by the platform administrator/);
  assert.equal(h.state.requests.length,0);assert.equal(h.state.updates.length,0);
});

test('explicit opt-in with every other gate satisfied submits exactly one request to the saved sender address',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});const h=harness();
  const r=await h.confirm();
  assert.equal(r.state,'ACCEPTED_BY_PROVIDER');assert.equal(h.state.requests.length,1);
  const {url,init,body}=h.state.requests[0];
  assert.equal(new URL(url).origin+new URL(url).pathname,'https://api.resend.com/emails');
  assert.equal(init.headers.Authorization,'Bearer re_mock_domain_key');
  assert.deepEqual(body.to,['hello@news.example.test']);assert.equal(body.cc,undefined);assert.equal(body.bcc,undefined);
  assert.match(body.from,/<hello@news\.example\.test>$/);assert.equal(body.tags[0].value,'sender_confirmation');
  assert.equal(body.subject,'Confirm your EmailGenZ sender identity');assert.doesNotMatch(body.subject+body.text.split('https://')[0],/campaign\s*os/i); // fixture host is campaignos.example.test
  assert.match(body.text,/^Confirm this EmailGenZ sender identity within 24 hours: https:\/\/campaignos\.example\.test\/api\/public\/sender-confirmation\?token=[A-Za-z0-9_-]{43}$/);
  // Token is stored hashed with a 24h expiry and bound to the connection version.
  const data=h.state.updates[0].data,token=body.text.split('token=')[1];
  assert.notEqual(data.confirmationHash,token);assert.match(data.confirmationHash,/^[a-f0-9]{64}$/);assert.equal(data.confirmedRelayVersion,3);
  assert.ok(Math.abs(data.confirmationExpiresAt.getTime()-Date.now()-86400000)<5000);
});

test('database kill switch and workspace suspension always win, even with opt-in',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});
  let h=harness({platform:{id:'global',suspended:true}});await refused(h.confirm(),/platform-wide/);assert.equal(h.state.requests.length,0);
  h=harness({setting:{suspended:true}});await refused(h.confirm(),/this workspace/);assert.equal(h.state.requests.length,0);
  h=harness({setting:{smtpEnabled:false}});await refused(h.confirm(),/workspace administrator/);assert.equal(h.state.requests.length,0);
  // Phase 7C (K-S3): an unapproved workspace cannot use the shared Resend account, even with opt-in.
  h=harness({setting:{platformApprovedAt:null}});await refused(h.confirm(),/not approved to send through EmailGenZ yet/,403);assert.equal(h.state.requests.length,0);
  // The delivery-time gate re-reads the kill switch independently.
  h=harness({platform:n=>n>=2?{id:'global',suspended:true}:null});await refused(h.confirm(),/could not be submitted/);assert.equal(h.state.requests.length,0);
});

test('opt-in does not apply to SMTP or local capture connections',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});
  for(const mode of ['SMTP','CAPTURE']){const h=harness({relay:{mode,status:mode==='CAPTURE'?'LOCAL_CAPTURE':'CONNECTED'}});await refused(h.confirm(),/has not been enabled/);assert.equal(h.state.requests.length,0);}
});

test('missing configuration blocks confirmation',async()=>{
  for(const over of [{UNSUBSCRIBE_SIGNING_KEY:undefined},{ENABLE_CAMPAIGN_SENDING:'false'}]){env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true',...over});const h=harness();await refused(h.confirm(),/External sending and provider authorization/);assert.equal(h.state.requests.length,0);}
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true',ENABLE_RESEND_CAMPAIGNS:'false'});const h=harness();await refused(h.confirm(),/could not be submitted: RESEND_CAMPAIGNS_DISABLED/);assert.equal(h.state.requests.length,0);
});

test('cross-tenant and unauthorized relay/domain are rejected without provider requests',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});
  let h=harness();await refused(h.confirm(OTHER),/verified owned domain/);assert.equal(h.state.requests.length,0);
  h=harness({relay:{allowedDomains:['other.example.test']}});await refused(h.confirm(),/provider authorization/);assert.equal(h.state.requests.length,0);
  h=harness({relay:{providerReference:''}});await refused(h.confirm(),/provider authorization/);assert.equal(h.state.requests.length,0);
  h=harness({relay:{testedVersion:2}});await refused(h.confirm(),/Test this connection/);assert.equal(h.state.requests.length,0);
  h=harness({sender:{sendingDomain:{id:'d1',workspaceId:W,domain:'news.example.test',status:'PENDING',disabledAt:null}}});await refused(h.confirm(),/verified owned domain/);assert.equal(h.state.requests.length,0);
});

test('repeated confirmation requests are rate-limited',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});const h=harness();
  await h.confirm();await refused(h.confirm(),/Please wait/,429);assert.equal(h.state.requests.length,1);
});

test('Resend confirm() accepts only a single self-addressed recipient on an authorized domain',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});const h=harness(),gate=async()=>{};
  const msg={from:{name:'QA',address:'hello@news.example.test'},to:'hello@news.example.test',subject:'Confirm',text:'x'};
  for(const bad of [{to:'victim@example.test'},{to:['hello@news.example.test','victim@example.test']},{cc:'victim@example.test'},{bcc:'victim@example.test'},{from:{name:'QA',address:'hello@other.example.test'},to:'hello@other.example.test'}]){
    const r=await h.svc.resend.confirm(h.relay,{...msg,...bad},gate);assert.equal(r.state,'FAILED');assert.equal(r.errorCode,'RESEND_CONFIRMATION_RECIPIENT_INVALID');}
  assert.equal(h.state.requests.length,0);
  assert.equal((await h.svc.resend.confirm(h.relay,msg,gate)).state,'ACCEPTED_BY_PROVIDER');assert.equal(h.state.requests.length,1);
});

test('campaign, automation and experiment dispatch stay suspended with the opt-in enabled',async()=>{
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true'});
  const tx=new Proxy({},{get:(_,model)=>new Proxy({},{get:(_,method)=>async()=>model==='membership'?{status:'ACTIVE',role:'OWNER'}:model==='workspaceSendingSetting'?{smtpEnabled:true,suspended:false}:model==='workspace'?{}:null})});
  const relay={id:RELAY,mode:'RESEND',version:3,testedVersion:3,enabled:true,status:'CONNECTED',allowedDomains:['news.example.test'],providerReference:PROVIDER,webhookProvider:'resend',perDay:500,dkimAttested:true,lastSuccessAt:new Date()};
  const job={id:'j',workspaceId:W,actorUserId:'u',mode:'RESEND',relayId:RELAY,relayVersion:3,relay,snapshot:{sender:{email:'hello@news.example.test',version:1}},campaign:{version:1,status:'APPROVED',deletedAt:null},revision:{id:'r',version:1,actorUserId:'u'},approval:{reviewedBy:'v'},sender:{email:'hello@news.example.test',version:1,verifiedAt:new Date(),verificationStatus:'MAILBOX_CONFIRMED',relayId:RELAY,disabledAt:null,confirmedRelayVersion:3,sendingDomain:{domain:'news.example.test',status:'VERIFIED',disabledAt:null}},automationExecutionId:null,experimentVariantId:null};
  const svc=Object.create(SendingService.prototype);svc.google={problems:async()=>[]};
  for(const variant of [{},{automationExecutionId:'a'},{experimentVariantId:'e'}]){const {errors}=await svc.problems({...job,...variant},tx,false);assert.ok(errors.includes('PLATFORM_SUSPENDED'),JSON.stringify(errors));}
  // Control: the block comes from the suspension itself.
  env({SENDER_CONFIRMATION_DURING_SUSPENSION:'true',CAMPAIGN_SENDING_SUSPENDED:'false'});
  assert.ok(!(await svc.problems(job,tx,false)).errors.includes('PLATFORM_SUSPENDED'));
  env();
});

test('the opt-in flag is read only by the sender-confirmation path',()=>{
  const dir=path.join(__dirname,'../src');const hits=[];
  (function walk(d){for(const f of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,f.name);if(f.isDirectory())walk(p);else if(/\.ts$/.test(f.name)&&fs.readFileSync(p,'utf8').includes('SENDER_CONFIRMATION_DURING_SUSPENSION'))hits.push(path.relative(dir,p).replaceAll('\\','/'));}})(dir);
  assert.deepEqual(hits.sort(),['sending/sender-confirmation.ts','sending/sending-setup.service.ts']);
  const dispatch=fs.readFileSync(path.join(dir,'sending/sending.service.ts'),'utf8');
  assert.ok(!dispatch.includes('sender-confirmation'));assert.ok(dispatch.includes("process.env.CAMPAIGN_SENDING_SUSPENDED==='true'||platform?.suspended)errors.push('PLATFORM_SUSPENDED')"));
  for(const f of ['provider-router.ts','relay-adapter.ts'])assert.ok(!fs.readFileSync(path.join(dir,'sending',f),'utf8').includes('sender-confirmation'));
});
