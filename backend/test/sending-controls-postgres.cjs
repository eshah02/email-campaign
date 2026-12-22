require('./local-qa-only.cjs');require('reflect-metadata');
// Phase 7C isolated database suite: platform approval (K-S3), enforced sender grants (K-S6),
// mid-send holds (K-S1), platform-only suspension lifting (K-S2), the dedicated webhook secret
// and webhook rate limit (K-S4/K-S5), expiring reservations (K-D2) and domain status sync (K-D3).
// Disposable PostgreSQL schema, mock DNS and an in-process mock of the Resend API only.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHmac}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('Phase 7C sending controls use an isolated database and mock providers only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='sending_controls_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false'});
 // Production defaults under test: grants enforced (variable unset), no environment hold.
 for(const k of ['SENDER_GRANTS_ENFORCED','CAMPAIGN_SENDING_SUSPENDED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{SendingController}=require('../dist/sending/sending.controller'),{WebhookRateLimiter}=require('../dist/sending/webhook-rate-limit'),{recordSharedWebhook}=require('../dist/sending/managed-webhook-secret'),{resetManagedSecretCache}=require('../dist/sending/managed-events'),{starterDocument}=require('../dist/campaigns/email-document');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService),controller=app.get(SendingController);sending.stopPolling();
 const cookies={},webhookSecret='whsec_'+Buffer.alloc(32,9).toString('base64'),providerDomain=randomUUID(),webhookId=randomUUID(),providerIds=new Map();let campaignRequests=0,confirmation,ws,prefix,sp,relay,identity,adminId,ownerId,dns='owned';
 const report=state=>({owned:state==='owned',ownershipState:state==='owned'?'VERIFIED':state==='mismatch'?'MISMATCH':'MISSING',spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
 setup.inspect=async()=>{if(dns==='down')throw Error('DNS_TIMEOUT');return report(dns)};
 setup.resend.fetcher=async(url,options)=>{
  if(url.endsWith('/webhooks/'+webhookId))return Response.json({id:webhookId,status:'enabled',endpoint:'https://campaignos.example.test/api/webhooks/email-provider/resend?relayId='+relay.id,events:require('../dist/sending/resend-campaign').resendEvents,signing_secret:webhookSecret});
  if(url.endsWith('/domains/'+providerDomain))return Response.json({id:providerDomain,name:'news.example.test',status:'verified',capabilities:{sending:'enabled'}});
  assert.equal(url,'https://api.resend.com/emails');const body=JSON.parse(options.body);
  if(body.tags[0].value==='sender_confirmation'){confirmation=new URL(body.text.match(/https:\/\/\S+/)[0]).searchParams.get('token');return Response.json({id:randomUUID()})}
  campaignRequests++;const id=randomUUID();providerIds.set(body.tags[1].value,id);return Response.json({id});
 };
 async function request(actor,route,method='GET',body,headers={}){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,headers:response.headers,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 // Rate-limit buckets are not under test here; clear them so the scenario order does not matter.
 const resetLimits=()=>db.sendRateBucket.deleteMany({});
 async function approvedCampaign(name){await resetLimits();const email=randomUUID()+'@example.test',company=randomUUID();await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated explicit opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated explicit opt-in'}}}});const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Phase 7C controls',senderName:'QA',senderAddressId:identity.id,segmentId:segment.id,document:starterDocument()});c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});return good('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});}
 const arm=c=>request('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});
 async function claimOne(jobId){assert.ok(jobId,'a job id is required');await resetLimits();await sending.prepare();const r=await sending.claim();assert.ok(r,'expected a claimed recipient');assert.equal(r.jobId,jobId,'expected a claimed recipient for the job');return r;}
 // Runs the real Resend adapter, but flips a hold/check after the claim and before the gate.
 async function processWithInterference(r,interfere){const original=setup.resend.deliver.bind(setup.resend);setup.resend.deliver=async(relayRow,message,gate)=>{await interfere();return original(relayRow,message,gate)};try{await sending.process(r)}finally{setup.resend.deliver=original}}
 async function event(recipientId,type){const eventId='msg_'+randomUUID(),raw=JSON.stringify({type,created_at:new Date().toISOString(),data:{email_id:providerIds.get(recipientId),from:'QA <sender@news.example.test>',to:[(await db.campaignRecipient.findUnique({where:{id:recipientId}})).email],tags:{campaignos_purpose:'campaign',campaignos_recipient:recipientId}}}),timestamp=String(Math.floor(Date.now()/1000)),signature=createHmac('sha256',Buffer.from(webhookSecret.slice(6),'base64')).update(eventId+'.'+timestamp+'.'+raw).digest('base64');return request('',`/webhooks/email-provider/resend?relayId=${relay.id}`,'POST',raw,{'svix-id':eventId,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature})}
 const audits=action=>db.auditEvent.findMany({where:{workspaceId:ws,action},orderBy:{createdAt:'asc'}});
 try{
  await register(app,good,'owner',{email:'controls-owner@example.test',password:'IsolatedControls!123',name:'Isolated owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated controls'})).workspace.id;prefix='/workspaces/'+ws;sp=prefix+'/sending';ownerId=(await db.user.findUniqueOrThrow({where:{email:'controls-owner@example.test'}})).id;
  await register(app,good,'admin',{email:'platform-admin@example.test',password:'IsolatedControls!123',name:'Platform administrator'});adminId=(await db.user.findUniqueOrThrow({where:{email:'platform-admin@example.test'}})).id;process.env.PLATFORM_ADMIN_USER_IDS=adminId;
  const domain=await good('owner',sp+'/domains','POST',{domain:'news.example.test',dkimSelector:'resend'});await good('owner',sp+`/domains/${domain.id}/verify`,'POST');
  relay=await good('owner',sp+'/relays','POST',{label:'Resend QA',mode:'RESEND',apiKey:'re_isolated_mock_campaign_key',webhookSecret,webhookId,allowedDomains:[domain.domain],providerReference:providerDomain,perMinute:120,perDay:10000});assert.equal((await good('owner',sp+`/relays/${relay.id}/test`,'POST')).status,'CONNECTED');
  await good('owner',sp+'/settings','PATCH',{smtpEnabled:true,authorized:true,perMinute:120,perDay:10000});identity=await good('owner',sp+'/identities','POST',{email:'sender@news.example.test',sendingDomainId:domain.id,relayId:relay.id,displayName:'QA',postalAddress:'123 Local Fixture Street'});

  await t.test('K-S3: a new workspace cannot use the shared provider until a platform administrator approves it',async()=>{
   let settings=await good('owner',sp+'/settings');assert.equal(settings.platformApproved,false);
   const before=confirmation;const blocked=await request('owner',sp+`/identities/${identity.id}/verify`,'POST');assert.equal(blocked.status,403);assert.match(blocked.data.message,/not approved to send through EmailGenZ yet/);assert.equal(confirmation,before,'no confirmation email was submitted');
   // A tenant owner cannot approve itself, and anonymous callers are refused.
   assert.equal((await request('owner',`/platform/sending/workspaces/${ws}/approval`,'POST',{approved:true,reason:'self approval'})).status,403);
   assert.equal((await request('',`/platform/sending/workspaces/${ws}/approval`,'POST',{approved:true,reason:'anonymous'})).status,401);
   assert.equal((await request('admin',`/platform/sending/workspaces/${ws}/approval`,'POST',{approved:true})).status,400,'a reason is required');
   const review=await good('admin',`/platform/sending/workspaces/${ws}/approval`,'POST',{approved:true,reason:'Reviewed business and list source (QA)'});assert.ok(review.platformApprovedAt);assert.equal(review.platformApprovedBy,adminId);
   const approved=await audits('sending.platform.approved');assert.equal(approved.length,1);assert.equal(approved[0].actorUserId,adminId);assert.equal(approved[0].metadata.reason,'Reviewed business and list source (QA)');
   settings=await good('owner',sp+'/settings');assert.equal(settings.platformApproved,true);
   // Classify as a shared mailbox, then confirm it (confirmation now goes through).
   await good('owner',sp+`/identities/${identity.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:'Company-controlled QA mailbox; isolated fixture evidence'});await resetLimits();
   await good('owner',sp+`/identities/${identity.id}/verify`,'POST');assert.ok(confirmation&&confirmation!==before);await good('','/public/sender-confirmation','POST',{token:confirmation});
   identity=(await good('owner',sp+'/identities')).items.find(x=>x.id===identity.id);assert.equal(identity.verificationStatus,'MAILBOX_CONFIRMED');
  });

  await t.test('K-S6: with production defaults, sender grants are enforced; an unauthorized actor cannot send from a confirmed sender on a verified domain',async()=>{
   assert.equal(process.env.SENDER_GRANTS_ENFORCED,undefined);
   const c=await approvedCampaign('Grant enforcement');const refused=await arm(c);assert.equal(refused.status,400);assert.equal(refused.data.code,'DISPATCH_BLOCKED');assert.ok(refused.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'),JSON.stringify(refused.data.errors));
   assert.equal(await db.campaignSendJob.count({where:{campaignId:c.id}}),0);assert.equal(campaignRequests,0);
   await resetLimits();await good('owner',sp+`/identities/${identity.id}/grants`,'POST',{userId:ownerId,kind:'SHARED',confirmShared:true});
   const job=(await arm(c)).data;assert.ok(job.id,JSON.stringify(job));const r=await claimOne(job.id);await sending.process(r);
   assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'ACCEPTED_BY_PROVIDER');assert.equal(campaignRequests,1);
  });

  // K-S1: each hold switches on after the claim and before submission.
  const holds=[
   ['environment hold (CAMPAIGN_SENDING_SUSPENDED)',async()=>{process.env.CAMPAIGN_SENDING_SUSPENDED='true'},async()=>{delete process.env.CAMPAIGN_SENDING_SUSPENDED},'PLATFORM_SUSPENDED'],
   ['database global kill switch',async()=>{await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true,reason:'QA'},update:{suspended:true}})},async()=>{await db.platformSendingControl.update({where:{id:'global'},data:{suspended:false}})},'PLATFORM_SUSPENDED'],
   ['platform approval revoked',async()=>{await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{platformApprovedAt:null}})},async()=>{await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{platformApprovedAt:new Date(),platformApprovedBy:adminId}})},'PLATFORM_APPROVAL_REQUIRED'],
   ['sender grant revoked',async()=>{await db.senderGrant.updateMany({where:{workspaceId:ws,userId:ownerId,revokedAt:null},data:{revokedAt:new Date(),revokedByUserId:ownerId,revokeReason:'Isolated mid-send revocation'}})},async()=>{await db.senderGrant.deleteMany({where:{workspaceId:ws,userId:ownerId}});await resetLimits();await good('owner',sp+`/identities/${identity.id}/grants`,'POST',{userId:ownerId,kind:'SHARED',confirmShared:true})},'SENDER_NOT_AUTHORIZED_FOR_ACTOR'],
  ];
  for(const [label,on,off,code] of holds)await t.test('K-S1: '+label+' switched on mid-send leaves the recipient queued, sends nothing, and sends exactly once after it clears',async()=>{
   const c=await approvedCampaign('Mid-send '+label),job=(await arm(c)).data;assert.ok(job.id,JSON.stringify(job));const r=await claimOne(job.id),before=campaignRequests;
   try{await processWithInterference(r,on);
    const recipient=await db.campaignRecipient.findUnique({where:{id:r.id}});assert.equal(recipient.state,'QUEUED',JSON.stringify({reason:recipient.reason,attempt:await db.deliveryAttempt.findFirst({where:{recipientId:r.id},orderBy:{number:'desc'},select:{state:true,errorCode:true}})}));assert.equal(recipient.reason,'DISPATCH_GATE_STOPPED');assert.equal(recipient.submissionStartedAt,null);assert.equal(recipient.processedAt,null);assert.equal(recipient.leaseToken,null);
    assert.equal(campaignRequests,before,'no provider request');
    const attempt=await db.deliveryAttempt.findUnique({where:{recipientId_number:{recipientId:r.id,number:1}}});assert.equal(attempt.state,'ABANDONED_BEFORE_SUBMISSION');assert.equal(attempt.errorCode,'DISPATCH_GATE_STOPPED');assert.equal(await db.campaignApiSubmission.count({where:{recipientId:r.id}}),0,'L2: the never-submitted provider envelope is removed when the attempt is released');
    assert.equal(await db.deliveryEvent.count({where:{recipientId:r.id}}),0,'no delivery event for an unsent message');assert.equal(await db.sendingHealthEvent.count({where:{jobId:job.id,code:'PROVIDER_BACKOFF'}}),0);
    // The next claim re-runs every check: the job pauses instead of sending.
    await resetLimits();await db.campaignRecipient.update({where:{id:r.id},data:{nextAttemptAt:new Date(0)}});assert.equal(await sending.claim(),null);const paused=await db.campaignSendJob.findUnique({where:{id:job.id}});assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,code);
   }finally{await off();}
   await resetLimits();await good('owner',prefix+`/campaigns/${c.id}/resume`,'POST',{});await db.campaignRecipient.update({where:{id:r.id},data:{nextAttemptAt:new Date(0)}});
   const again=await sending.claim();assert.equal(again?.id,r.id);assert.equal(again.attemptCount,2);await sending.process(again);await sending.finalize();
   const done=await db.campaignRecipient.findUnique({where:{id:r.id}});assert.equal(done.state,'ACCEPTED_BY_PROVIDER');assert.equal(campaignRequests,before+1,'exactly one submission after the hold clears');
   assert.equal(await db.deliveryEvent.count({where:{recipientId:r.id}}),1);const finished=await db.campaignSendJob.findUnique({where:{id:job.id}});assert.equal(finished.state,'COMPLETED');assert.equal(finished.processed,1);
  });

  await t.test('K-S1: repeated gate stops do not use up the 3-attempt limit',async()=>{
   const c=await approvedCampaign('Repeated stops'),job=(await arm(c)).data;let r=await claimOne(job.id);const before=campaignRequests;
   for(let i=0;i<3;i++){process.env.CAMPAIGN_SENDING_SUSPENDED='true';try{await processWithInterference(r,async()=>{});}finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED}
    await db.campaignSendJob.update({where:{id:job.id},data:{state:'RUNNING',reason:null}});await db.campaignRecipient.update({where:{id:r.id},data:{nextAttemptAt:new Date(0)}});await resetLimits();
    if(i<2){const id=r.id;r=await sending.claim();assert.equal(r?.id,id,'the same recipient is claimed again');}}
   r=await sending.claim();assert.ok(r,'still claimable after three abandoned attempts');assert.equal(r.attemptCount,4);await sending.process(r);
   assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'ACCEPTED_BY_PROVIDER');assert.equal(campaignRequests,before+1);
  });

  await t.test('K-S2: a complaint suspension is platform-imposed and audited; only a platform administrator can lift it',async()=>{
   const accepted=await db.campaignRecipient.findFirstOrThrow({where:{workspaceId:ws,state:'ACCEPTED_BY_PROVIDER'}});
   assert.equal((await event(accepted.id,'email.complained')).status,201);
   let s=await db.workspaceSendingSetting.findUnique({where:{workspaceId:ws}});assert.equal(s.suspended,true);assert.equal(s.suspensionReason,'COMPLAINT_THRESHOLD');assert.equal(s.suspendedBy,'PLATFORM');assert.ok(s.suspendedAt);
   assert.equal((await audits('sending.platform.suspended')).length,1);
   await resetLimits();const tenant=await request('owner',sp+'/settings','PATCH',{suspended:false,acknowledgeRisk:true});assert.equal(tenant.status,403);assert.match(tenant.data.message,/Only EmailGenZ support/);
   assert.equal((await db.workspaceSendingSetting.findUnique({where:{workspaceId:ws}})).suspended,true);
   assert.equal((await request('owner',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'tenant attempt',acknowledgeRisk:true})).status,403);
   const review=await good('admin',`/platform/sending/workspaces/${ws}`);assert.equal(review.platformImposedSuspension,true);assert.equal(review.suspensionReason,'COMPLAINT_THRESHOLD');
   assert.equal((await request('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Reviewed complaint'})).status,400,'acknowledgement required');
   await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Reviewed complaint source; list cleaned (QA)',acknowledgeRisk:true});
   s=await db.workspaceSendingSetting.findUnique({where:{workspaceId:ws}});assert.equal(s.suspended,false);assert.equal(s.suspensionReason,null);assert.equal(s.suspendedBy,null);assert.ok(s.healthWindowStartedAt,'M6: a platform reactivation starts a new complaint window');assert.equal(await require('../dist/sending/sending-policy').complaintThresholdReached(db,ws,s),false,'M6: the reviewed complaint no longer counts after reactivation');assert.equal(await db.campaignRecipient.count({where:{workspaceId:ws,complainedAt:{not:null}}}),1,'the complaint itself is kept');
   const lifted=await audits('sending.platform.suspension_lifted');assert.equal(lifted.length,1);assert.equal(lifted[0].actorUserId,adminId);assert.equal(lifted[0].metadata.previousReason,'COMPLAINT_THRESHOLD');assert.ok(lifted[0].metadata.healthWindowStartedAt,'M6: the new window is audited');
   // A workspace can still suspend and lift its own suspension.
   await resetLimits();await good('owner',sp+'/settings','PATCH',{suspended:true});s=await db.workspaceSendingSetting.findUnique({where:{workspaceId:ws}});assert.equal(s.suspendedBy,'WORKSPACE');assert.equal(s.suspensionReason,'WORKSPACE_REQUEST');
   await resetLimits();await good('owner',sp+'/settings','PATCH',{suspended:false,acknowledgeRisk:true});assert.equal((await db.workspaceSendingSetting.findUnique({where:{workspaceId:ws}})).suspended,false);
   // A manual platform suspension also cannot be lifted by the tenant.
   await good('admin',`/platform/sending/workspaces/${ws}/suspend`,'POST',{reason:'Abuse report under review (QA)'});await resetLimits();
   assert.equal((await request('owner',sp+'/settings','PATCH',{suspended:false,acknowledgeRisk:true})).status,403);
   await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Review closed (QA)',acknowledgeRisk:true});
   assert.equal((await request('admin',`/platform/sending/workspaces/${randomUUID()}`)).status,404);
  });

  await t.test('H2: a tenant settings save can never undo a platform suspension; a conflicting save gets 409',async()=>{
   const {platformSuspend}=require('../dist/sending/sending-policy'),row=()=>db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:ws}});
   // 1. While platform-suspended, saving unrelated settings keeps the suspension untouched.
   await resetLimits();await good('admin',`/platform/sending/workspaces/${ws}/suspend`,'POST',{reason:'Concurrency regression (QA)'});
   await resetLimits();assert.equal((await good('owner',sp+'/settings','PATCH',{perMinute:60})).perMinute,60);
   let s=await row();assert.equal(s.suspended,true);assert.equal(s.suspendedBy,'PLATFORM');assert.equal(s.suspensionReason,'PLATFORM_REVIEW');
   await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Concurrency regression reset (QA)',acknowledgeRisk:true});
   // 2. Race: a complaint suspension commits after the tenant's save has read the settings and before it writes.
   const read=setup.settings;let raced=false;
   setup.settings=async function(w){const snapshot=await read.call(this,w);if(!raced){raced=true;assert.equal(snapshot.suspended,false);await platformSuspend(db,ws,'COMPLAINT_THRESHOLD',{source:'h2-race-test'});}return snapshot};
   try{await resetLimits();const conflict=await request('owner',sp+'/settings','PATCH',{perMinute:30});assert.equal(conflict.status,409);assert.match(conflict.data.message,/changed while you were saving/);}finally{setup.settings=read;}
   assert.ok(raced,'the race was exercised');
   s=await row();assert.equal(s.suspended,true);assert.equal(s.suspendedBy,'PLATFORM');assert.equal(s.suspensionReason,'COMPLAINT_THRESHOLD');assert.equal(s.perMinute,60,'the conflicting save wrote nothing');
   // 3. Reads do not move the concurrency token, so dashboard polling cannot cause false conflicts.
   const token=s.updatedAt.getTime();await good('owner',sp+'/settings');await good('owner',sp+'/settings');assert.equal((await row()).updatedAt.getTime(),token);
   // 4. After a reload, legitimate tenant settings still save; the suspension stays platform-only.
   await resetLimits();assert.equal((await good('owner',sp+'/settings','PATCH',{perMinute:30})).perMinute,30);
   s=await row();assert.equal(s.suspended,true);assert.equal(s.suspendedBy,'PLATFORM');
   await resetLimits();assert.equal((await request('owner',sp+'/settings','PATCH',{suspended:false,acknowledgeRisk:true})).status,403);
   await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Concurrency regression complete (QA)',acknowledgeRisk:true});
   await resetLimits();await good('owner',sp+'/settings','PATCH',{perMinute:120});assert.equal((await row()).suspended,false);
  });

  await t.test('Final-review L1: more than 10 real gate stops never fail a recipient; nothing is sent while a hold or the kill switch is on',async()=>{
   const c=await approvedCampaign('Many gate stops'),job=(await arm(c)).data;let r=await claimOne(job.id);const before=campaignRequests;
   const holdsOn=[async()=>{process.env.CAMPAIGN_SENDING_SUSPENDED='true'},async()=>{await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true,reason:'QA'},update:{suspended:true}})}];
   const holdsOff=async()=>{delete process.env.CAMPAIGN_SENDING_SUSPENDED;await db.platformSendingControl.updateMany({where:{id:'global'},data:{suspended:false}})};
   for(let i=0;i<12;i++){
    try{await processWithInterference(r,holdsOn[i%2]);}finally{await holdsOff();}
    assert.equal(campaignRequests,before,'no provider request while a hold is on (stop '+(i+1)+')');
    const attempt=await db.deliveryAttempt.findUnique({where:{recipientId_number:{recipientId:r.id,number:i+1}}});assert.equal(attempt.state,'ABANDONED_BEFORE_SUBMISSION');assert.equal(attempt.errorCode,'DISPATCH_GATE_STOPPED');
    await db.campaignSendJob.update({where:{id:job.id},data:{state:'RUNNING',reason:null}});await db.campaignRecipient.update({where:{id:r.id},data:{nextAttemptAt:new Date(0)}});await resetLimits();
    const id=r.id;r=await sending.claim();assert.equal(r?.id,id,'still claimable after '+(i+1)+' gate stops (the old cap failed it at 10)');
   }
   assert.equal(r.attemptCount,13);await sending.process(r);
   assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'ACCEPTED_BY_PROVIDER');assert.equal(campaignRequests,before+1,'exactly one submission once the holds clear');
  });

  await t.test('Final-review L1: the absolute cap of 50 and the 10-claim cap for non-gate attempts still apply',async()=>{
   // Absolute cap: a recipient at 50 claims is failed without sending, whatever its attempts were.
   let c=await approvedCampaign('Absolute cap'),job=(await arm(c)).data;let r=await claimOne(job.id);const before=campaignRequests;
   process.env.CAMPAIGN_SENDING_SUSPENDED='true';try{await processWithInterference(r,async()=>{});}finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED}
   await db.campaignSendJob.update({where:{id:job.id},data:{state:'RUNNING',reason:null}});await db.campaignRecipient.update({where:{id:r.id},data:{attemptCount:50,nextAttemptAt:new Date(0)}});await resetLimits();
   assert.equal(await sending.claim(),null);let row=await db.campaignRecipient.findUnique({where:{id:r.id}});assert.equal(row.state,'FAILED');assert.equal(row.reason,'ATTEMPT_LIMIT');assert.equal(campaignRequests,before);
   // Normal claims still count: ten real worker-lease expiries (recovered by recover()) reach the 10-claim cap.
   c=await approvedCampaign('Lease expiries');job=(await arm(c)).data;
   for(let i=0;i<10;i++){r=await claimOne(job.id);assert.equal(r.attemptCount,i+1);await db.campaignRecipient.update({where:{id:r.id},data:{leaseUntil:new Date(Date.now()-1000)}});await sending.recover();
    const a=await db.deliveryAttempt.findUnique({where:{recipientId_number:{recipientId:r.id,number:i+1}}});assert.equal(a.errorCode,'WORKER_LEASE_EXPIRED');assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'QUEUED');}
   await resetLimits();await sending.prepare();assert.equal(await sending.claim(),null,'the 11th claim is refused');
   row=await db.campaignRecipient.findUnique({where:{id:r.id}});assert.equal(row.state,'FAILED');assert.equal(row.reason,'ATTEMPT_LIMIT');assert.equal(campaignRequests,before,'nothing was sent');
  });

  await t.test('Final-review L2: crash recovery removes a never-submitted provider envelope; a possibly submitted one is kept',async()=>{
   const relayRow=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:relay.id}});
   const envelope=r=>db.campaignApiSubmission.create({data:{recipientId:r.id,workspaceId:ws,relayId:relayRow.id,relayVersion:relayRow.version,idempotencyKey:'campaign/qa-'+randomUUID(),payloadCiphertext:'qa-unused',expiresAt:new Date(Date.now()+3600000)}});
   let c=await approvedCampaign('Crash before submit'),job=(await arm(c)).data,r=await claimOne(job.id);const before=campaignRequests;
   await envelope(r);await db.campaignRecipient.update({where:{id:r.id},data:{leaseUntil:new Date(Date.now()-1000)}});await sending.recover();
   assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'QUEUED');assert.equal(await db.campaignApiSubmission.count({where:{recipientId:r.id}}),0,'unused envelope removed before requeueing');
   r=await claimOne(job.id);await sending.process(r);assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'ACCEPTED_BY_PROVIDER');assert.equal(campaignRequests,before+1,'sent once with a fresh envelope');
   c=await approvedCampaign('Crash after submit start');job=(await arm(c)).data;r=await claimOne(job.id);
   await envelope(r);await db.campaignRecipient.update({where:{id:r.id},data:{submissionStartedAt:new Date(),leaseUntil:new Date(Date.now()-1000)}});await sending.recover();
   assert.equal((await db.campaignRecipient.findUnique({where:{id:r.id}})).state,'UNKNOWN');assert.equal(await db.campaignApiSubmission.count({where:{recipientId:r.id}}),1,'an envelope that may have been submitted is never removed');assert.equal(campaignRequests,before+1);
  });

  await t.test('Final-review M6: through the real webhook, complaints counted before a reactivation cannot re-suspend; new ones still do',async()=>{
   process.env.SENDING_MAX_COMPLAINT_LIMIT='2';
   const row=()=>db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:ws}});
   try{
    await resetLimits();assert.equal((await good('owner',sp+'/settings','PATCH',{complaintLimit:2})).complaintLimit,2);
    // Start from a fresh window so complaints from earlier scenarios do not count.
    await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{healthWindowStartedAt:new Date()}});
    const accepted=[];for(let i=0;i<4;i++){const c=await approvedCampaign('M6 window '+i),job=(await arm(c)).data,r=await claimOne(job.id);await sending.process(r);accepted.push(r.id);}
    assert.equal((await event(accepted[0],'email.complained')).status,201);assert.equal((await row()).suspended,false,'1 of 2');
    assert.equal((await event(accepted[1],'email.complained')).status,201);let s=await row();assert.equal(s.suspended,true);assert.equal(s.suspensionReason,'COMPLAINT_THRESHOLD');
    await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'M6 window review (QA)',acknowledgeRisk:true});
    assert.equal((await event(accepted[2],'email.complained')).status,201);s=await row();assert.equal(s.suspended,false,'only 1 complaint since the reactivation (the old lifetime count, 3, would re-suspend)');
    assert.equal((await event(accepted[3],'email.complained')).status,201);s=await row();assert.equal(s.suspended,true,'2 complaints since the reactivation re-suspend');assert.equal(s.suspendedBy,'PLATFORM');
    await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'M6 window review complete (QA)',acknowledgeRisk:true});
   }finally{delete process.env.SENDING_MAX_COMPLAINT_LIMIT;await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{complaintLimit:1}});}
  });

  await t.test('Final-review M6/L5: the real safeguards step ignores late bounces from earlier sends and suspends atomically on new ones',async()=>{
   const row=()=>db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:ws}});
   await resetLimits();await good('owner',sp+'/settings','PATCH',{bounceMinimum:5,bouncePercent:5});
   const since=new Date();await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{healthWindowStartedAt:since}});
   const c=await approvedCampaign('M6 bounces'),job=(await arm(c)).data;await resetLimits();await sending.prepare();
   assert.ok(['QUEUED','RUNNING'].includes((await db.campaignSendJob.findUnique({where:{id:job.id}})).state));
   const add=(n,data)=>Promise.all(Array.from({length:n},()=>{const email=randomUUID()+'@bounce.example.test';return db.campaignRecipient.create({data:{workspaceId:ws,jobId:job.id,email,normalizedEmail:email,destinationDomain:'bounce.example.test',messageId:'<'+randomUUID()+'@qa>',attemptCount:1,...data}})}));
   const before=new Date(since.getTime()-3600000),after=new Date(since.getTime()+60000);
   await add(6,{state:'BOUNCED',processedAt:before,bouncedAt:after});            // sent before the window, bounced late
   const fresh=await add(6,{state:'ACCEPTED_BY_PROVIDER',processedAt:after});    // sent in the window, delivered
   const auditsBefore=(await audits('sending.platform.suspended')).length;
   await sending.safeguards();
   assert.equal((await row()).suspended,false,'late bounces from earlier sends do not count (old code: 6/6 bounced, suspended)');
   await db.campaignRecipient.update({where:{id:fresh[0].id},data:{state:'BOUNCED',bouncedAt:new Date()}});
   await sending.safeguards();
   const s=await row();assert.equal(s.suspended,true,'1 of 6 in-window messages bounced (>=5%)');assert.equal(s.suspensionReason,'UNHEALTHY_LIST');assert.equal(s.suspendedBy,'PLATFORM');
   const added=(await audits('sending.platform.suspended')).slice(auditsBefore);assert.equal(added.length,1,'exactly one audit with the suspension');assert.equal(added[0].metadata.bounced,1);assert.equal(added[0].metadata.windowStartedAt,since.toISOString());
   await db.campaignRecipient.updateMany({where:{jobId:job.id,state:{in:['QUEUED','DEFERRED']}},data:{state:'CANCELLED',processedAt:new Date()}});await db.campaignSendJob.update({where:{id:job.id},data:{state:'CANCELLED'}});
   await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Bounce window review (QA)',acknowledgeRisk:true});
   await resetLimits();await good('owner',sp+'/settings','PATCH',{bounceMinimum:20});
  });

  await t.test('K-S4/K-S5: the managed webhook verifies against the dedicated secret record, supports rotation, and is rate limited',async()=>{
   const raw=JSON.stringify({type:'email.sent',created_at:new Date().toISOString(),data:{tags:{campaignos_purpose:'sender_confirmation'}}});
   const sign=(secret,id='msg_'+randomUUID())=>{const ts=String(Math.floor(Date.now()/1000));return {'svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+ts+'.'+raw).digest('base64')}};
   const managed=headers=>request('','/webhooks/email-provider/resend-managed','POST',raw,headers);
   // No bindings and no record in this schema: not configured, refused.
   assert.equal((await managed(sign(webhookSecret))).status,403);
   const hook=randomUUID(),first='whsec_'+Buffer.alloc(32,11).toString('base64'),second='whsec_'+Buffer.alloc(32,12).toString('base64');
   await recordSharedWebhook(db,hook,first);const row=await db.platformWebhookSecret.findUnique({where:{id:'resend-managed'}});assert.ok(row&&!row.encryptedSecrets.includes('whsec_'));
   let r=await managed(sign(first));assert.equal(r.status,201);assert.deepEqual(r.data,{processed:0,duplicates:0,ignored:1});
   assert.equal((await managed(sign(second))).status,403);
   await recordSharedWebhook(db,hook,second);assert.equal((await managed(sign(second))).status,201);assert.equal((await managed(sign(first))).status,201,'previous secret accepted during rotation');
   assert.equal((await managed({...sign(second),'svix-signature':'v1,'+Buffer.alloc(32).toString('base64')})).status,403);
   controller.webhookLimiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'10'});
   for(let i=0;i<10;i++)assert.notEqual((await managed({})).status,429);
   r=await managed({});assert.equal(r.status,429,'unsigned traffic over the limit is refused');assert.ok(Number(r.headers.get('retry-after'))>=1);
   // M3 (corrected in the final review): this assertion used to expect 429 for a validly signed event too. That passed only because
   // the 30 s signature-precheck cache still held the earlier "not configured" result. Signed managed events are always admitted.
   resetManagedSecretCache();r=await managed(sign(second));assert.equal(r.status,201,'a validly signed managed event is admitted after junk exhausted the limit');
   const replayed=sign(second);assert.equal((await managed(replayed)).status,201);
   for(let i=0;i<3;i++){const again=await managed(replayed);assert.equal(again.status,429,'an exact replay gets no signed-route bypass')}
   controller.webhookLimiter=new WebhookRateLimiter();
  });

  await t.test('K-D2: unverified reservations expire and can then be claimed; held, verified or in-progress domains cannot',async()=>{
   await register(app,good,'other',{email:'controls-other@example.test',password:'IsolatedControls!123',name:'Other owner'});const wsB=(await good('other','/workspaces','POST',{name:'Isolated claimant'})).workspace.id,spB='/workspaces/'+wsB+'/sending';
   await resetLimits();assert.equal((await request('other',spB+'/domains','POST',{domain:'news.example.test'})).status,409,'verified domain is never claimable');
   const held=await good('owner',sp+'/domains','POST',{domain:'held.example.test'});const row=await db.sendingDomain.findUnique({where:{id:held.id}});
   const days=(row.reservationExpiresAt-row.createdAt)/86400000;assert.ok(days>6.99&&days<7.01,'7-day reservation');
   await resetLimits();const refused=await request('other',spB+'/domains','POST',{domain:'held.example.test'});assert.equal(refused.status,409);assert.match(refused.data.message,/unavailable/);
   await db.sendingDomain.update({where:{id:held.id},data:{reservationExpiresAt:new Date(Date.now()-1000)}});
   await resetLimits();const claimed=await good('other',spB+'/domains','POST',{domain:'held.example.test'});assert.equal(claimed.workspaceId,wsB);assert.equal(await db.sendingDomain.count({where:{id:held.id}}),0);
   const released=await audits('sending.domain-reservation-released');assert.equal(released.length,1);assert.equal(released[0].metadata.domain,'held.example.test');assert.ok(!JSON.stringify(released[0].metadata).includes(wsB),'claimant is not disclosed');
   const created=await db.auditEvent.findFirst({where:{workspaceId:wsB,action:'sending.domain-created'}});assert.equal(created.metadata.reclaimedLapsedReservation,true);
   // The new holder's domain is isolated from the previous workspace.
   assert.equal((await request('owner',sp+`/domains/${claimed.id}/verify`,'POST')).status,404);
   // Lapsed but verified, or lapsed with setup started: not claimable.
   await db.sendingDomain.update({where:{id:domain.id},data:{reservationExpiresAt:new Date(0)}});await resetLimits();assert.equal((await request('other',spB+'/domains','POST',{domain:'news.example.test'})).status,409);
   // H1 squatter scenario: setup a holder can create without verifying the domain (a relay allow-list
   // entry, made through the API, and a DNS health snapshot) no longer pins a lapsed reservation.
   await resetLimits();const squat=await good('owner',sp+'/domains','POST',{domain:'squat.example.test'});await resetLimits();
   const squatRelay=await good('owner',sp+'/relays','POST',{label:'Squatter relay',mode:'CAPTURE',host:'capture.example.test',webhookSecret:'isolated-webhook-secret-'.repeat(3),allowedDomains:['squat.example.test','news.example.test']});
   await db.domainHealthSnapshot.create({data:{workspaceId:ws,domainId:squat.id,status:'UNKNOWN',evidence:{},expiresAt:new Date(Date.now()+3600000)}});
   const relayBefore=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:squatRelay.id}});assert.ok(relayBefore.allowedDomains.includes('squat.example.test'));
   await db.sendingDomain.update({where:{id:squat.id},data:{reservationExpiresAt:new Date(0)}});
   await resetLimits();const reclaimed=await good('other',spB+'/domains','POST',{domain:'squat.example.test'});assert.equal(reclaimed.workspaceId,wsB);
   assert.equal(await db.sendingDomain.count({where:{id:squat.id}}),0);assert.equal(await db.domainHealthSnapshot.count({where:{domainId:squat.id}}),0);
   const relayAfter=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:squatRelay.id}});assert.deepEqual(relayAfter.allowedDomains,['news.example.test'],'only the released domain leaves the allow-list');assert.equal(relayAfter.version,relayBefore.version,'relay version unchanged');assert.equal(relayAfter.workspaceId,ws);
   const squatAudit=(await audits('sending.domain-reservation-released')).find(a=>a.metadata.domain==='squat.example.test');assert.equal(squatAudit.metadata.relayEntriesRemoved,1);assert.equal(squatAudit.metadata.healthSnapshotsDeleted,1);assert.ok(!JSON.stringify(squatAudit.metadata).includes(wsB),'claimant is not disclosed');
   // Dependencies that require a verified domain still hold a lapsed reservation (support case).
   for(const [name,depend] of [['sender.example.test',d=>db.senderAddress.create({data:{workspaceId:ws,email:'hello@sender.example.test',sendingDomainId:d.id}})],['postmaster.example.test',d=>db.postmasterConnection.create({data:{workspaceId:ws,domainId:d.id,googleSubject:'isolated-subject',email:'postmaster@example.test',scopes:[],status:'CONNECTED'}})]]){
    await resetLimits();const kept=await good('owner',sp+'/domains','POST',{domain:name});await depend(kept);await db.sendingDomain.update({where:{id:kept.id},data:{reservationExpiresAt:new Date(0)}});
    await resetLimits();const inProgress=await request('other',spB+'/domains','POST',{domain:name});assert.equal(inProgress.status,409,name);assert.equal(inProgress.data.message,'This domain is unavailable. Contact support if you own it.','L8: no difference from an unexpired reservation');assert.equal(await db.sendingDomain.count({where:{id:kept.id}}),1,name);
   }
   // Final-review L8: the refusal is recorded in the platform audit log, never in the holder's workspace log.
   assert.equal(await db.auditEvent.count({where:{action:'sending.domain-reservation-claim-refused'}}),0);
   const refusedAudits=await db.platformAuditEvent.findMany({where:{action:'sending.domain-reservation-claim-refused'}});assert.equal(refusedAudits.length,2);
   for(const a of refusedAudits){assert.equal(a.metadata.holderWorkspaceId,ws);assert.equal(a.metadata.claimantWorkspaceId,wsB);assert.equal(a.metadata.cause,'SETUP_STARTED')}
   // Public suffixes and free-mail domains are refused at entry.
   for(const name of ['co.uk','gmail.com','hotmail.co.uk']){await resetLimits();assert.equal((await request('other',spB+'/domains','POST',{domain:name})).status,400,name);}
  });

  await t.test('K-D3: a wrong ownership record is FAILED with a reason, missing stays PENDING, outages change nothing, re-enable recalculates',async()=>{
   const d=await good('owner',sp+'/domains','POST',{domain:'status.example.test'});const check=async()=>{await resetLimits();return good('owner',sp+`/domains/${d.id}/verify`,'POST')};
   dns='mismatch';let row=await check();assert.equal(row.status,'FAILED');assert.equal(row.dnsEvidence.failures[0].code,'OWNERSHIP_RECORD_MISMATCH');assert.match(row.dnsEvidence.failures[0].message,/wrong value/);
   dns='missing';row=await check();assert.equal(row.status,'PENDING');assert.deepEqual(row.dnsEvidence.failures,[]);
   dns='owned';row=await check();assert.equal(row.status,'VERIFIED');assert.equal((await db.sendingDomain.findUnique({where:{id:d.id}})).reservationExpiresAt,null,'verification ends the reservation clock');
   dns='down';row=await check();assert.equal(row.status,'VERIFIED','an inconclusive lookup does not change status');assert.equal(row.spfStatus,'INCONCLUSIVE');
   await resetLimits();row=await good('owner',sp+`/domains/${d.id}`,'PATCH',{enabled:false});assert.equal(row.status,'SUSPENDED');
   dns='owned';await resetLimits();row=await good('owner',sp+`/domains/${d.id}`,'PATCH',{enabled:true});assert.equal(row.status,'VERIFIED');assert.equal(row.disabledAt,null);
   await resetLimits();await good('owner',sp+`/domains/${d.id}`,'PATCH',{enabled:false});dns='missing';await resetLimits();row=await good('owner',sp+`/domains/${d.id}`,'PATCH',{enabled:true});assert.equal(row.status,'PENDING','never left SUSPENDED after re-enable');
   dns='down';await resetLimits();await good('owner',sp+`/domains/${d.id}`,'PATCH',{enabled:false});await resetLimits();row=await good('owner',sp+`/domains/${d.id}`,'PATCH',{enabled:true});assert.equal(row.status,'PENDING','an outage during re-enable leaves it PENDING, never VERIFIED');
   dns='owned';
  });
 }finally{await sending.onModuleDestroy();await app.close();}
});
