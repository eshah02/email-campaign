require('./local-qa-only.cjs');require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
// Scheduled dispatch lifecycle: saved schedule vs armed job vs provider submission.
// Isolated PostgreSQL and a mocked Resend API only; no real email is ever sent.
test('scheduled dispatch: saved schedules never send, armed jobs send once at due time, every gate holds',{timeout:240000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='scheduled_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false'});
 require('./phase7c-fixtures.cjs').grantsShadowForFixture(); // Phase 7C: unclassified fixture senders (grants are covered by sender-authorization-postgres)
 delete process.env.CAMPAIGN_SENDING_SUSPENDED;
 const {AppModule}=require('../dist/module'),{ApiErrors}=require('../dist/api-errors'),{Database}=require('../dist/database'),{SendingService,LIVE_INCLUDE}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{starterDocument}=require('../dist/campaigns/email-document');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
 const cookies={},webhookSecret='whsec_'+Buffer.alloc(32,9).toString('base64'),providerDomain=randomUUID(),webhookId=randomUUID(),emails=[];let domainStatus=200,confirmation,ws,prefix,sp,relay,identity,domain;
 setup.inspect=async()=>({owned:true,spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
 setup.resend.fetcher=async(url,options)=>{
  assert.equal(new URL(url).origin,'https://api.resend.com');assert.equal(options.redirect,'error');
  if(url.endsWith('/webhooks/'+webhookId))return Response.json({id:webhookId,status:'enabled',endpoint:'https://campaignos.example.test/api/webhooks/email-provider/resend?relayId='+relay.id,events:require('../dist/sending/resend-campaign').resendEvents,signing_secret:webhookSecret});
  if(url.endsWith('/domains/'+providerDomain))return domainStatus===200?Response.json({id:providerDomain,name:'news.example.test',status:'verified',capabilities:{sending:'enabled'}}):new Response('',{status:domainStatus});
  assert.equal(url,'https://api.resend.com/emails');const body=JSON.parse(options.body);
  if(body.tags[0].value==='sender_confirmation'){confirmation=new URL(body.text.match(/https:\/\/\S+/)[0]).searchParams.get('token');return Response.json({id:randomUUID()})}
  emails.push({body,key:options.headers['Idempotency-Key']});return Response.json({id:randomUUID()});
 };
 async function request(actor,route,method='GET',body){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 const utc=minutes=>new Date(Date.now()+minutes*60000).toISOString().slice(0,16);
 async function fresh(){await db.sendRateBucket.updateMany({where:{key:{startsWith:'delivery:'}},data:{resetAt:new Date(0),nextAt:new Date(0)}});await db.sendingDomain.update({where:{id:domain.id},data:{lastCheckedAt:new Date()}});sending.refreshedAt.clear()}
 async function approved(name){await fresh();const email=randomUUID()+'@example.test',company=randomUUID();await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated explicit opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated explicit opt-in'}}}});const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Scheduled QA campaign',senderName:'QA',senderAddressId:identity.id,segmentId:segment.id,document:starterDocument()});c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});c=await good('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});return {c,email}}
 const schedule=(c,minutes=10)=>good('owner',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:utc(minutes),timezone:'UTC'});
 const send=(c,scheduled,key=randomUUID())=>request('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:key,scheduled});
 const view=c=>good('owner',prefix+`/campaigns/${c.id}/delivery`);
 const jobs=c=>db.campaignSendJob.count({where:{campaignId:c.id}});
 // One full worker pass, in the order the live tick runs it.
 async function cycle(){await sending.recover();await sending.finalize();await sending.refreshDispatchEvidence();await sending.prepare();const r=await sending.claim();if(r)await sending.process(r);await sending.finalize();return r}
 try{
  await register(app,good,'owner',{email:'scheduled-owner@example.test',password:'IsolatedSchedule!123',name:'Isolated owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated scheduled dispatch'})).workspace.id;prefix='/workspaces/'+ws;sp=prefix+'/sending';
  domain=await good('owner',sp+'/domains','POST',{domain:'news.example.test',dkimSelector:'resend'});await good('owner',sp+`/domains/${domain.id}/verify`,'POST');
  relay=await good('owner',sp+'/relays','POST',{label:'Resend QA',mode:'RESEND',apiKey:'re_isolated_mock_schedule_key',webhookSecret,webhookId,allowedDomains:[domain.domain],providerReference:providerDomain,perMinute:120,perDay:10000});assert.equal((await good('owner',sp+`/relays/${relay.id}/test`,'POST')).status,'CONNECTED');
  await good('owner',sp+'/settings','PATCH',{smtpEnabled:true,authorized:true,perMinute:120,perDay:10000});await require('./phase7c-fixtures.cjs').platformApproved(db,ws);identity=await good('owner',sp+'/identities','POST',{email:'sender@news.example.test',sendingDomainId:domain.id,relayId:relay.id,displayName:'QA',postalAddress:'123 Local Fixture Street'});
  await good('owner',sp+`/identities/${identity.id}/verify`,'POST');await good('','/public/sender-confirmation','POST',{token:confirmation});

  await t.test('saving a schedule creates no job and the list/delivery views say "saved, not armed"',async()=>{
   const {c}=await approved('Saved only'),s=await schedule(c);assert.equal(s.status,'SCHEDULED');assert.equal(await jobs(c),0);
   const v=await view(c);assert.equal(v.deliveryState.state,'SCHEDULE_SAVED_NOT_ARMED');assert.equal(v.actions.startEligible,true);assert.equal(v.actions.start,true);assert.equal(v.schedule.overdue,false);
   const list=await good('owner',prefix+'/campaigns');assert.equal(list.items.find(x=>x.id===c.id).delivery.state,'SCHEDULE_SAVED_NOT_ARMED');assert.equal(list.items.find(x=>x.id===c.id).sendJobs,undefined);
  });

  await t.test('an overdue unarmed schedule (including pre-upgrade schedules) never sends and cannot be armed late',async()=>{
   const {c}=await approved('Overdue'),s=await schedule(c),before=emails.length;
   await db.campaign.update({where:{id:c.id},data:{scheduledAt:new Date(Date.now()-3600000)}});await db.campaignSchedule.updateMany({where:{campaignId:c.id},data:{scheduledAt:new Date(Date.now()-3600000)}});
   for(let i=0;i<3;i++)assert.equal(await cycle(),null);assert.equal(await jobs(c),0);assert.equal(emails.length,before);
   const v=await view(c);assert.equal(v.deliveryState.state,'SCHEDULE_OVERDUE_NOT_ARMED');assert.equal(v.schedule.overdue,true);
   const late=await send(s,true);assert.equal(late.status,409);assert.match(late.data.message,/passed and was never armed, so nothing was sent/);assert.equal(await jobs(c),0);
  });

  await t.test('saving a schedule while suspended never arms; arming is refused with the blocker shown',async()=>{
   process.env.CAMPAIGN_SENDING_SUSPENDED='true';
   try{const {c}=await approved('Suspended schedule'),s=await schedule(c);assert.equal(await jobs(c),0);const v=await view(c);assert.equal(v.actions.startEligible,true);assert.equal(v.actions.start,false);assert.ok(v.blockers.includes('PLATFORM_SUSPENDED'));const r=await send(s,true);assert.equal(r.status,400);assert.ok(r.data.errors.some(e=>e.code==='PLATFORM_SUSPENDED'));assert.equal(await jobs(c),0)}
   finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED}
  });

  await t.test('an armed future schedule waits, then sends exactly once at due time after refreshing stale DNS and connection evidence',async()=>{
   const {c,email}=await approved('Armed'),s=await schedule(c,30),before=emails.length;
   const job=await good('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:s.version,idempotencyKey:randomUUID(),scheduled:true});assert.equal(job.state,'PREPARING');assert.equal(new Date(job.dueAt).getTime(),new Date(s.scheduledAt).getTime());
   assert.equal((await view(c)).deliveryState.state,'ARMED_WAITING');assert.equal(await cycle(),null);assert.equal(await db.campaignRecipient.count({where:{jobId:job.id}}),0);assert.equal(emails.length,before);
   // Time passes: the 1-hour DNS check and 24-hour connection proof go stale before the due time.
   const old=new Date(Date.now()-30*3600000),d=await db.sendingDomain.findUniqueOrThrow({where:{id:domain.id}}),evidence=JSON.parse(JSON.stringify(d.dnsEvidence));evidence.providerChecks[relay.id].checkedAt=old.toISOString();
   await db.sendingDomain.update({where:{id:domain.id},data:{lastCheckedAt:new Date(Date.now()-2*3600000),dnsEvidence:evidence}});await db.smtpRelayConnection.update({where:{id:relay.id},data:{lastSuccessAt:old}});await db.campaignSendJob.update({where:{id:job.id},data:{dueAt:new Date(Date.now()-1000)}});
   const live=await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id},include:LIVE_INCLUDE}),errors=(await sending.problems(live)).errors;assert.ok(errors.includes('DNS_RECHECK_REQUIRED'));assert.ok(errors.includes('RESEND_CONNECTION_TEST_REQUIRED'));
   sending.refreshedAt.clear();assert.ok(await sending.refreshDispatchEvidence()>=2);
   const r=await cycle();assert.equal(r.jobId,job.id);const row=await db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});assert.equal(row.state,'ACCEPTED_BY_PROVIDER');assert.ok(row.providerMessageId);
   for(let i=0;i<3;i++)await cycle();assert.equal(emails.length,before+1,'exactly one provider submission');
   const sent=emails.at(-1).body;assert.deepEqual([sent.to].flat(),[email]);assert.match(sent.from,/sender@news\.example\.test/);assert.equal(sent.cc,undefined);assert.equal(sent.bcc,undefined);assert.match(sent.headers['List-Unsubscribe'],/^<https:\/\/campaignos\.example\.test\/api\/public\/unsubscribe\?token=/);assert.equal(sent.headers['List-Unsubscribe-Post'],'List-Unsubscribe=One-Click');
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:c.id}})).status,'COMPLETED','a sent scheduled campaign is no longer shown as scheduled');
   const v=await view(c);assert.equal(v.deliveryState.state,'COMPLETED');assert.equal(v.facts.accepted,1);assert.equal(v.facts.delivered,0,'acceptance is not delivery');
  });

  await t.test('refresh never runs while suspended and failed refreshes pause instead of sending',async()=>{
   const {c}=await approved('Stale'),s=await schedule(c,30);const job=await good('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:s.version,idempotencyKey:randomUUID(),scheduled:true}),before=emails.length;
   await db.sendingDomain.update({where:{id:domain.id},data:{lastCheckedAt:new Date(Date.now()-2*3600000)}});await db.campaignSendJob.update({where:{id:job.id},data:{dueAt:new Date(Date.now()-1000)}});
   process.env.CAMPAIGN_SENDING_SUSPENDED='true';try{sending.refreshedAt.clear();assert.equal(await sending.refreshDispatchEvidence(),0);assert.ok((await db.sendingDomain.findUniqueOrThrow({where:{id:domain.id}})).lastCheckedAt<new Date(Date.now()-3600000))}finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED}
   const inspect=setup.inspect;setup.inspect=async()=>{throw Error('DNS lookup unavailable')};
   // Restore real evidence (a failed lookup replaces stored DNS evidence) for later tests.
   try{sending.refreshedAt.clear();await cycle()}finally{setup.inspect=inspect;await setup.verifyDomain(ws,domain.id,undefined,false);await setup.refreshConnection(ws,relay.id)}
   const paused=await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}});assert.equal(paused.state,'PAUSED');assert.equal(emails.length,before);assert.equal((await view(c)).deliveryState.state,'PAUSED');
  });

  await t.test('a paused job never resumes by itself when suspension is lifted, and no unrelated job dispatches',async()=>{
   await fresh();const {c}=await approved('Paused by suspension');process.env.CAMPAIGN_SENDING_SUSPENDED='true';let job;
   try{const blocked=await send(c,false);assert.equal(blocked.status,400);delete process.env.CAMPAIGN_SENDING_SUSPENDED;job=await good('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});process.env.CAMPAIGN_SENDING_SUSPENDED='true';await sending.prepare()}finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED}
   assert.equal((await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}})).reason,'PLATFORM_SUSPENDED');const before=emails.length;
   for(let i=0;i<3;i++){await fresh();assert.equal(await cycle(),null)}assert.equal(emails.length,before);assert.equal((await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}})).state,'PAUSED');
   assert.equal(await db.campaignSendJob.count({where:{workspaceId:ws,state:{in:['PREPARING','QUEUED','RUNNING']}}}),0);
  });

  await t.test('immediate send: concurrent and repeated clicks create one job and one provider submission',async()=>{
   await fresh();const {c,email}=await approved('Immediate'),key=randomUUID(),before=emails.length;
   const same=await Promise.all([send(c,false,key),send(c,false,key),send(c,false,key)]);const ids=new Set(same.filter(r=>r.status<300).map(r=>r.data.id));assert.equal(ids.size,1);
   const other=await send(c,false);assert.equal(other.status,409);assert.equal(await jobs(c),1);
   const r=await cycle();assert.equal(r.normalizedEmail,email);for(let i=0;i<3;i++)await cycle();
   // A restarted worker reuses durable state: nothing new is submitted.
   const {ResendCampaignAdapter}=require('../dist/sending/resend-campaign'),next=new ResendCampaignAdapter(db);next.fetcher=setup.resend.fetcher;setup.resend=next;await sending.recover();assert.equal(await cycle(),null);
   assert.equal(emails.length,before+1);assert.equal(await db.campaignRecipient.count({where:{job:{campaignId:c.id}}}),1);
  });

  await t.test('send now supersedes a saved schedule so it cannot linger',async()=>{
   await fresh();const {c}=await approved('Supersede'),s=await schedule(c,60);const job=await good('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:s.version,idempotencyKey:randomUUID(),scheduled:false});assert.ok(new Date(job.dueAt).getTime()<=Date.now()+1000);
   const row=await db.campaign.findUniqueOrThrow({where:{id:c.id}});assert.equal(row.scheduledAt,null);assert.equal(row.status,'SENDING');assert.equal(await db.campaignSchedule.count({where:{campaignId:c.id,status:'SCHEDULED'}}),0);await cycle();
  });

  await t.test('unconfirmed senders and unauthorized domains are rejected before any job exists',async()=>{
   await fresh();const {c}=await approved('Sender gates');
   await db.senderAddress.update({where:{id:identity.id},data:{verificationStatus:'PENDING'}});try{const r=await send(c,false);assert.equal(r.status,400);assert.ok(r.data.errors.some(e=>e.code==='MAILBOX_CONFIRMATION_REQUIRED'))}finally{await db.senderAddress.update({where:{id:identity.id},data:{verificationStatus:'MAILBOX_CONFIRMED'}})}
   await db.smtpRelayConnection.update({where:{id:relay.id},data:{allowedDomains:['other.example.test']}});try{const r=await send(c,false);assert.equal(r.status,400);assert.ok(r.data.errors.some(e=>e.code==='PROVIDER_SENDER_AUTHORIZATION_REQUIRED'))}finally{await db.smtpRelayConnection.update({where:{id:relay.id},data:{allowedDomains:[domain.domain]}})}
   assert.equal(await jobs(c),0);
  });

  await t.test('consent and suppression are rechecked after queueing and immediately before submission',async()=>{
   await fresh();const {c,email}=await approved('Late suppression');const job=await good('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false}),before=emails.length;
   await sending.prepare();assert.equal(await db.campaignRecipient.count({where:{jobId:job.id,state:'QUEUED'}}),1);
   const r=await sending.claim();assert.equal(r.jobId,job.id);
   // Suppressed after the claim, before transport: the submission gate must refuse.
   await good('owner',prefix+'/suppressions','POST',{email,reason:'manual'});await sending.process(r);
   const row=await db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});assert.notEqual(row.state,'ACCEPTED_BY_PROVIDER');assert.equal(row.submissionStartedAt,null);assert.equal(emails.length,before);
  });
 }finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED;await sending.onModuleDestroy();await app.close()}
});
