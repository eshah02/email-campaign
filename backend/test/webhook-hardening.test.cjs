const {test}=require('node:test'),assert=require('node:assert/strict'),{createHmac,randomUUID}=require('node:crypto');
Object.assign(process.env,{SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa'});
const {encryptCredentials,hash}=require('../dist/sending/security');
const {receiveManagedResend}=require('../dist/sending/managed-events');
const {receiveResend}=require('../dist/sending/resend-events');
const {webhookTelemetry}=require('../dist/sending/webhook-log');
const {SendingService}=require('../dist/sending/sending.service');

const SECRET='whsec_'+Buffer.alloc(32,9).toString('base64'),HOOK=randomUUID(),WA=randomUUID(),WB=randomUUID(),RA=randomUUID(),RB=randomUUID(),RECIPIENT=randomUUID();
const logs=[];webhookTelemetry.write=(level,entry)=>logs.push({level,...entry});
const last=()=>logs.at(-1);
function sign(raw,secret=SECRET,id='msg_'+randomUUID()){const timestamp=String(Math.floor(Date.now()/1000));return {'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+timestamp+'.').update(raw).digest('base64')}}
const event=(type,tags={campaignos_purpose:'campaign',campaignos_recipient:RECIPIENT},extra={})=>Buffer.from(JSON.stringify({type,created_at:new Date().toISOString(),data:{email_id:randomUUID(),from:'Roots <news@a.example.test>',to:['person@example.test'],tags,...extra}}));
const source=()=>({domain:'a.example.test',workspaceId:WA,providerWebhookId:HOOK,encryptedSetup:encryptCredentials(WA,'managed-domain:a.example.test',{webhookSecret:SECRET})});
// Phase 7C (K-S4): the shared secret lives in its dedicated platform record.
const platform=(secrets=[SECRET],webhookId=HOOK)=>({id:'resend-managed',webhookId,encryptedSecrets:encryptCredentials('platform','platform-webhook:resend-managed',{secrets:JSON.stringify(secrets)})});
const relayOf=(w,r,secret=SECRET)=>({id:r,workspaceId:w,mode:'RESEND',webhookProvider:'resend',credentials:encryptCredentials(w,r,{webhookSecret:secret})});
const dbError=()=>Object.assign(new Error('connect ECONNREFUSED postgres://user:pass@db.internal'),{code:'P1001'});
const rejected=async(promise,status,outcome)=>{await assert.rejects(promise,e=>e.getStatus?.()===status&&e.outcome===outcome);assert.equal(last().outcome,outcome);assert.equal(last().status,status)};
function noSecrets(){const text=JSON.stringify(logs);for(const s of ['whsec_',SECRET.slice(6,20),'person@example.test','news@a.example.test','postgres://','ECONNREFUSED','v1,'])assert.ok(!text.includes(s),'Telemetry leaked: '+s)}

test('managed: invalid signature is 403, logged, and never reads tenant data',async()=>{
 let tenantReads=0;const db={platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async q=>{if(q.where.workspaceId)tenantReads++;return source()}},campaignRecipient:{findUnique:async()=>{tenantReads++}}};
 const raw=event('email.bounced');await rejected(receiveManagedResend(db,{},raw,{...sign(raw),'svix-signature':'v1,AAAA'}),403,'SIGNATURE_INVALID');
 await rejected(receiveManagedResend(db,{},raw,sign(raw,'whsec_'+Buffer.alloc(32,1).toString('base64'))),403,'SIGNATURE_INVALID');
 const old={...sign(raw),'svix-timestamp':String(Math.floor(Date.now()/1000)-600)};await rejected(receiveManagedResend(db,{},raw,old),403,'SIGNATURE_INVALID');
 assert.equal(tenantReads,0);noSecrets();
});
test('managed: database and secret faults are retryable 503, not signature failures',async()=>{
 const raw=event('email.complained');
 await rejected(receiveManagedResend({platformWebhookSecret:{findUnique:async()=>{throw dbError()}}},{},raw,sign(raw)),503,'DATABASE_UNAVAILABLE');assert.equal(last().errorClass,'P1001');
 await rejected(receiveManagedResend({platformWebhookSecret:{findUnique:async()=>({...platform(),encryptedSecrets:'v1.qa.corrupt'})}},{},raw,sign(raw)),503,'WEBHOOK_SECRET_UNAVAILABLE');
 await rejected(receiveManagedResend({platformWebhookSecret:{findUnique:async()=>null},managedSendingDomain:{findMany:async()=>[]}},{},raw,sign(raw)),403,'SHARED_WEBHOOK_NOT_CONFIGURED');
 let calls=0;const recipientDown={platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async()=>source()},campaignRecipient:{findUnique:async()=>{calls++;throw dbError()}}};
 await rejected(receiveManagedResend(recipientDown,{},raw,sign(raw)),503,'DATABASE_UNAVAILABLE');assert.equal(calls,1);
 const bindingDown={platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async q=>{if(q.where.workspaceId)throw dbError();return source()}},campaignRecipient:{findUnique:async()=>({workspaceId:WA,job:{relayId:RA,mode:'RESEND'}})}};
 await rejected(receiveManagedResend(bindingDown,{},raw,sign(raw)),503,'DATABASE_UNAVAILABLE');noSecrets();
});
test('managed: unmatched critical events are never acknowledged; non-critical and non-campaign are',async()=>{
 const none={platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async()=>source()},campaignRecipient:{findUnique:async()=>null}};
 for(const type of ['email.bounced','email.complained','email.suppressed']){const raw=event(type);await rejected(receiveManagedResend(none,{},raw,sign(raw)),409,'RECIPIENT_NOT_FOUND');assert.equal(last().level,'error');assert.equal(last().critical,true)}
 for(const type of ['email.delivered','email.sent','email.delivery_delayed']){const raw=event(type);assert.deepEqual(await receiveManagedResend(none,{},raw,sign(raw)),{processed:0,duplicates:0,ignored:1});assert.equal(last().outcome,'RECIPIENT_NOT_FOUND');assert.equal(last().status,200)}
 const badTag=event('email.bounced',{campaignos_purpose:'campaign',campaignos_recipient:'not-a-uuid'});await rejected(receiveManagedResend(none,{},badTag,sign(badTag)),409,'RECIPIENT_TAG_INVALID');
 const smtpJob={platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async()=>source()},campaignRecipient:{findUnique:async()=>({workspaceId:WA,job:{relayId:RA,mode:'SMTP'}})}},raw=event('email.bounced');await rejected(receiveManagedResend(smtpJob,{},raw,sign(raw)),409,'RECIPIENT_NOT_FOUND');
 const confirm=event('email.bounced',{campaignos_purpose:'sender_confirmation'});assert.deepEqual(await receiveManagedResend(none,{},confirm,sign(confirm)),{processed:0,duplicates:0,ignored:1});assert.equal(last().outcome,'NON_CAMPAIGN_IGNORED');noSecrets();
});
test('managed: a recipient tag of another tenant without a matching binding is rejected before relay processing',async()=>{
 let relayReads=0;const db={platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async q=>{if(!q.where.workspaceId)return source();assert.deepEqual(q.where,{workspaceId:WB,relayId:RB,providerWebhookId:HOOK});return null}},managedSenderIdentity:{findFirst:async q=>{assert.deepEqual(q.where,{workspaceId:WB,relayId:RB});return null}},campaignRecipient:{findUnique:async()=>({workspaceId:WB,job:{relayId:RB,mode:'RESEND'}})},smtpRelayConnection:{findUnique:async()=>{relayReads++}}};
 const raw=event('email.complained');await rejected(receiveManagedResend(db,{},raw,sign(raw)),409,'BINDING_NOT_FOUND');assert.equal(last().workspaceId,WB);assert.equal(relayReads,0);
});

const relayDb=(over={})=>({smtpRelayConnection:{findUnique:async()=>relayOf(WA,RA)},campaignRecipient:{findFirst:async()=>({id:RECIPIENT,workspaceId:WA,normalizedEmail:'person@example.test',jobId:randomUUID()})},deliveryEvent:{findUnique:async()=>null},$transaction:async()=>{throw Error('unexpected')},...over});
test('relay receiver: storage faults during processing are retryable and leave no acknowledgement',async()=>{
 const raw=event('email.bounced');
 await rejected(receiveResend(relayDb({smtpRelayConnection:{findUnique:async()=>{throw dbError()}}}),{},RA,raw,sign(raw)),503,'DATABASE_UNAVAILABLE');
 await rejected(receiveResend(relayDb({smtpRelayConnection:{findUnique:async()=>({...relayOf(WA,RA),credentials:'v1.qa.bad'})}}),{},RA,raw,sign(raw)),503,'WEBHOOK_SECRET_UNAVAILABLE');
 await rejected(receiveResend(relayDb({campaignRecipient:{findFirst:async()=>{throw dbError()}}}),{},RA,raw,sign(raw)),503,'DATABASE_UNAVAILABLE');
 // Fault injection inside the suppression transaction (e.g. suppression write fails).
 await rejected(receiveResend(relayDb({$transaction:async()=>{throw dbError()}}),{},RA,raw,sign(raw)),503,'PROCESSING_ERROR');assert.equal(last().recipientId,RECIPIENT);
 noSecrets();
});
test('relay receiver: concurrent unique conflict is a duplicate only when the durable event exists',async()=>{
 const raw=event('email.complained'),conflict=()=>{throw Object.assign(new Error('unique'),{code:'P2002'})};
 assert.deepEqual(await receiveResend(relayDb({$transaction:async()=>conflict(),deliveryEvent:{findUnique:async()=>({id:'existing'})}}),{},RA,raw,sign(raw)),{processed:0,duplicates:1,ignored:0});assert.equal(last().outcome,'DUPLICATE');
 await rejected(receiveResend(relayDb({$transaction:async()=>conflict()}),{},RA,raw,sign(raw)),409,'UNIQUE_CONFLICT');
});
test('relay receiver: unmatched critical event is retried; relay secret drift on the managed route is distinguished',async()=>{
 const raw=event('email.bounced'),none=relayDb({campaignRecipient:{findFirst:async()=>null}});
 await rejected(receiveResend(none,{},RA,raw,sign(raw)),409,'RECIPIENT_NOT_MATCHED');
 const ok=event('email.delivered');assert.deepEqual(await receiveResend(none,{},RA,ok,sign(ok)),{processed:0,duplicates:0,ignored:1});
 const drift=relayDb({smtpRelayConnection:{findUnique:async()=>relayOf(WA,RA,'whsec_'+Buffer.alloc(32,3).toString('base64'))}});
 await rejected(receiveResend(drift,{},RA,raw,sign(raw),'resend-managed'),403,'RELAY_SECRET_MISMATCH');
 await rejected(receiveResend(drift,{},RA,raw,sign(raw)),403,'SIGNATURE_INVALID');
 await rejected(receiveResend(relayDb({smtpRelayConnection:{findUnique:async()=>null}}),{},RA,raw,sign(raw)),403,'RELAY_NOT_ELIGIBLE');
});
test('telemetry failure never changes webhook semantics',async()=>{
 const write=webhookTelemetry.write;webhookTelemetry.write=()=>{throw Error('sink down')};
 try{const raw=event('email.bounced');await assert.rejects(receiveManagedResend({platformWebhookSecret:{findUnique:async()=>platform()},managedSendingDomain:{findFirst:async()=>source()},campaignRecipient:{findUnique:async()=>null}},{},raw,sign(raw)),e=>e.getStatus()===409)}finally{webhookTelemetry.write=write}
});

function unsubscribeHarness(rows){
 const svc=Object.create(SendingService.prototype),limits=[],audits=[],claimed=new Set(),state={suppressions:0};
 svc.setup={limit:async(key,max)=>{limits.push(key);const n=limits.filter(k=>k===key).length;if(n>max){const e=new Error('limited');e.getStatus=()=>429;throw e}}};
 svc.suppress=async()=>{state.suppressions++};
 const tx={unsubscribeToken:{updateMany:async q=>{if(claimed.has(q.where.id))return {count:0};claimed.add(q.where.id);return {count:1}}},campaignRecipient:{updateMany:async()=>({count:1})},auditEvent:{create:async q=>{audits.push(q)}}};
 svc.db={unsubscribeToken:{findUnique:async q=>rows.get(q.where.tokenHash)||null},$transaction:async fn=>{await new Promise(r=>setImmediate(r));return fn(tx)}};
 return {svc,limits,audits,state};
}
const token=()=>'v1.'+randomUUID()+'.'+Buffer.alloc(32,5).toString('base64url');
test('unsubscribe: valid tokens from one shared proxy IP are never rate-limited, concurrent use audits once',async()=>{
 const rows=new Map(),tokens=Array.from({length:150},()=>token());for(const t of tokens)rows.set(hash(t),{id:randomUUID(),workspaceId:WA,recipientId:randomUUID(),normalizedEmail:'p@example.test',usedAt:null,revokedAt:null});
 const h=unsubscribeHarness(rows);
 const results=await Promise.all(tokens.map(t=>h.svc.unsubscribe(t,'ip:10.0.0.1')));assert.ok(results.every(r=>r.ok));
 assert.equal(h.limits.filter(k=>k.startsWith('unsubscribe-invalid')).length,0,'Valid tokens must not consume the shared-IP budget');assert.equal(h.audits.length,150);
 const same=tokens[0];const again=await Promise.all(Array.from({length:20},()=>h.svc.unsubscribe(same,'ip:10.0.0.1')));assert.ok(again.every(r=>r.ok));assert.equal(h.audits.length,150,'Repeated use is idempotent');
});
test('unsubscribe: unknown or malformed tokens consume only the per-client budget and a valid token still succeeds',async()=>{
 const valid=token(),rows=new Map([[hash(valid),{id:randomUUID(),workspaceId:WA,recipientId:randomUUID(),normalizedEmail:'p@example.test',usedAt:null,revokedAt:null}]]),h=unsubscribeHarness(rows);
 let limited=0;for(let i=0;i<70;i++){try{await h.svc.unsubscribe(i%2?token():'garbage-'+i,'ip:10.0.0.1')}catch(e){assert.equal(e.getStatus(),429);limited++}}
 assert.equal(limited,10);assert.equal(h.state.suppressions,0);
 assert.deepEqual(await h.svc.unsubscribe(valid,'ip:10.0.0.1'),{ok:true});assert.equal(h.state.suppressions,1);assert.equal(h.audits.length,1);
 const revoked=token();rows.set(hash(revoked),{id:randomUUID(),workspaceId:WA,recipientId:randomUUID(),normalizedEmail:'r@example.test',usedAt:null,revokedAt:new Date()});await assert.rejects(()=>h.svc.unsubscribe(revoked,'ip:10.0.0.1'),e=>e.getStatus()===429);assert.equal(h.state.suppressions,1);
});
test('unsubscribe: a flood on an already-used token is acknowledged without further writes',async()=>{
 const t=token(),rows=new Map([[hash(t),{id:randomUUID(),workspaceId:WA,recipientId:randomUUID(),normalizedEmail:'p@example.test',usedAt:new Date(),revokedAt:null}]]),h=unsubscribeHarness(rows);
 for(let i=0;i<30;i++)assert.deepEqual(await h.svc.unsubscribe(t,'ip:1.1.1.1'),{ok:true});assert.equal(h.state.suppressions,10,'Re-applied (re-subscribed contacts) up to the per-token budget, then acknowledged without writes');
});
