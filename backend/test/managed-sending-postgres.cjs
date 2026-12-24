require('./local-qa-only.cjs');require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHmac}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
// Managed Sending end to end on isolated PostgreSQL with a mock Resend only: the platform administrator registers the
// shared domain, a subscribed Owner creates a sender on it, a campaign is dispatched through every live gate with the
// domain-restricted key, signed events arrive on the shared route, and the complaint guard pauses the shared domain.
// Sender grants are enforced (no shadow fixture): the Managed sender must be authorized like any other.
test('Managed Sending full lifecycle uses isolated PostgreSQL and a mock provider only',{timeout:240000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='managed_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 const DOMAIN='send.emailgenz.test',webhookSecret='whsec_'+Buffer.alloc(32,9).toString('base64'),webhookId=randomUUID(),providerDomain=randomUUID(),KEY='re_isolated_platform_sending_key';
 Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false',
  ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_management_key',SENDER_GRANTS_ENFORCED:'true'});
 delete process.env.RESEND_MANAGED_WEBHOOK_ID;delete process.env.RESEND_MANAGED_WEBHOOK_SECRETS; // the platform setup creates the shared webhook
 for(const k of ['MANAGED_SENDING_ENABLED','PADDLE_PRICE_MANAGED','MANAGED_DAILY_SEND_LIMIT','MANAGED_MONTHLY_SEND_LIMIT','MANAGED_SENDING_DOMAIN','MANAGED_DOMAIN_COMPLAINT_LIMIT'])delete process.env[k];
 const MANAGED_ENV={MANAGED_SENDING_ENABLED:'true',PADDLE_PRICE_MANAGED:'pri_'+'m'.repeat(26),MANAGED_DAILY_SEND_LIMIT:'100',MANAGED_MONTHLY_SEND_LIMIT:'2000',MANAGED_SENDING_DOMAIN:DOMAIN};
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService,LIVE_INCLUDE}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{starterDocument}=require('../dist/campaigns/email-document'),{decryptCredentials}=require('../dist/sending/security'),{jobSendingMethod}=require('../dist/billing/entitlements');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
 const cookies={},sent=[],providerIds=new Map(),admin=[];let remoteStatus='not_started',ws,prefix,sp,identity;
 // Management API (platform administrator only): list, create, read, verify, key.
 setup.onboarding.provider.reserve=async()=>{};setup.onboarding.pauseProvider=async()=>{};
 setup.onboarding.provider.fetcher=async(url,options)=>{const u=new URL(url),m=options.method||'GET';admin.push(m+' '+u.pathname+u.search);assert.equal(options.headers.Authorization,'Bearer re_isolated_management_key');
  if(m==='GET'&&u.pathname==='/domains')return Response.json({data:[],has_more:false});
  if(m==='POST'&&u.pathname==='/domains'){assert.equal(JSON.parse(options.body).name,DOMAIN);return Response.json({id:providerDomain,name:DOMAIN,status:'not_started',records:[{record:'SPF',name:'send',type:'TXT',value:'v=spf1 include:amazonses.com ~all',ttl:'Auto',status:'not_started'}]})}
  if(m==='GET'&&u.pathname==='/domains/'+providerDomain)return Response.json({id:providerDomain,name:DOMAIN,status:remoteStatus,capabilities:{sending:'enabled'},records:[]});
  if(m==='POST'&&u.pathname==='/domains/'+providerDomain+'/verify')return Response.json({object:'domain',id:providerDomain});
  if(m==='GET'&&u.pathname==='/webhooks')return Response.json({data:[],has_more:false});
  if(m==='POST'&&u.pathname==='/webhooks'){const b=JSON.parse(options.body);assert.equal(b.endpoint,'https://campaignos.example.test/api/webhooks/email-provider/resend-managed');assert.ok(b.events.includes('email.complained'));return Response.json({id:webhookId,signing_secret:webhookSecret})}
  if(m==='POST'&&u.pathname==='/api-keys'){const b=JSON.parse(options.body);assert.deepEqual([b.permission,b.domain_id],['sending_access',providerDomain]);return Response.json({id:randomUUID(),token:KEY})}
  throw Error('Unexpected management call '+m+' '+u.pathname)};
 // Sending API: only POST /emails, always with the domain-restricted platform key.
 setup.resend.fetcher=async(url,options)=>{assert.equal(url,'https://api.resend.com/emails');assert.equal(options.headers.Authorization,'Bearer '+KEY);const body=JSON.parse(options.body);sent.push(body);const id=providerIds.get(body.tags[1]?.value)||randomUUID();providerIds.set(body.tags[1]?.value,id);return Response.json({id})};
 async function request(actor,route,method='GET',body,headers={}){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 async function resetRates(){await db.sendRateBucket.updateMany({where:{key:{startsWith:'delivery:'}},data:{resetAt:new Date(0),nextAt:new Date(0)}})}
 async function campaign(name,replyTo='',senderName='Acme Bakery'){await resetRates();const email=randomUUID()+'@example.test',company=randomUUID();await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated explicit opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated explicit opt-in'}}}});const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Managed campaign',senderName,senderAddressId:identity.senderId,segmentId:segment.id,document:starterDocument(),...(replyTo?{replyTo}:{})});c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});c=await good('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});return c}
 const dispatch=c=>request('owner',prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID()});
 async function processJob(job){await sending.prepare();const r=await sending.claim();assert.equal(r?.jobId,job.id);await sending.process(r);await sending.finalize();return db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}})}
 function signed(raw,eventId='msg_'+randomUUID()){const timestamp=String(Math.floor(Date.now()/1000));return {'svix-id':eventId,'svix-timestamp':timestamp,'svix-signature':'v1,'+createHmac('sha256',Buffer.from(webhookSecret.slice(6),'base64')).update(eventId+'.'+timestamp+'.'+raw).digest('base64')}}
 async function event(recipient,type,route='resend-managed'){const env=await db.campaignApiSubmission.findUniqueOrThrow({where:{recipientId:recipient.id}}),body=JSON.parse(decryptCredentials(ws,'campaign-api:'+recipient.id,env.payloadCiphertext).body);const raw=JSON.stringify({type,created_at:new Date().toISOString(),data:{email_id:providerIds.get(recipient.id),from:body.from,to:body.to,tags:Object.fromEntries(body.tags.map(x=>[x.name,x.value]))}});return request('',route==='resend-managed'?'/webhooks/email-provider/resend-managed':`/webhooks/email-provider/resend?relayId=${identity.relayId}`,'POST',raw,signed(raw))}
 try{
  await register(app,good,'owner',{email:'managed-owner@example.test',password:'IsolatedManaged!123',name:'Managed owner'});ws=(await good('owner','/workspaces','POST',{name:'Acme Bakery'})).workspace.id;prefix='/workspaces/'+ws;sp=prefix+'/sending';
  const owner=await db.user.findUniqueOrThrow({where:{email:'managed-owner@example.test'}});process.env.PLATFORM_ADMIN_USER_IDS=owner.id;
  await register(app,good,'stranger',{email:'managed-stranger@example.test',password:'IsolatedManaged!123',name:'Stranger'});

  await t.test('switched off: Coming soon, nothing to set up, and setup is refused',async()=>{
   const s=await good('owner',sp+'/managed');assert.equal(s.available,false);assert.equal(s.identity,null);
   const r=await request('owner',sp+'/managed','POST',{displayName:'Acme',replyTo:'managed-owner@example.test',postalAddress:'1 Main St',authorized:true});assert.equal(r.status,409);assert.equal(r.data.code,'MANAGED_SENDING_NOT_AVAILABLE');
   assert.equal(await db.smtpRelayConnection.count({where:{workspaceId:ws}}),0);
  });
  Object.assign(process.env,MANAGED_ENV);
  await t.test('platform administrator registers the shared domain; it becomes VERIFIED with a domain-restricted key',async()=>{
   assert.equal((await request('stranger','/platform/sending/managed-domain','POST',{})).status,403,'not a platform administrator');
   let d=await good('owner','/platform/sending/managed-domain','POST',{});assert.equal(d.domain,DOMAIN);assert.equal(d.status,'PENDING');assert.equal(d.sharedWebhook,'CREATED');assert.equal(d.hasSendingKey,false);assert.ok(admin.includes('POST /domains/'+providerDomain+'/verify'));
   assert.equal((await good('owner',sp+'/managed')).domainReady,false);
   remoteStatus='verified';d=await good('owner','/platform/sending/managed-domain','POST',{});assert.equal(d.status,'VERIFIED');assert.equal(d.hasSendingKey,true);assert.equal(d.sharedWebhook,'EXISTING','created once');assert.equal(admin.filter(a=>a==='POST /webhooks').length,1);
   const row=await db.platformSendingDomain.findUniqueOrThrow({where:{domain:DOMAIN}});assert.ok(!row.encryptedKey.includes(KEY),'the key is stored encrypted');assert.ok(!JSON.stringify(d).includes(KEY),'never returned');
   assert.equal(admin.filter(a=>a==='POST /domains').length,1,'registered once');
   assert.equal(await db.platformAuditEvent.count({where:{action:'managed_sending.domain_registered'}}),1);
  });
  await t.test('a customer can never add the shared domain or a subdomain of it as their own',async()=>{
   for(const domain of [DOMAIN,'x.'+DOMAIN]){const r=await request('owner',sp+'/domains','POST',{domain,dkimSelector:'qa'});assert.equal(r.status,400);assert.equal(r.data.code,'DOMAIN_RESERVED');}
  });
  await t.test('subscribed Owner sets up the sender: connection without a key, sender, grant, identity; approved automatically',async()=>{
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Acme Bakery',replyTo:'someone@example.net',postalAddress:'1 Main St, Springfield',authorized:true})).data.code,'REPLY_TO_NOT_VERIFIED');
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Acme Bakery',emailPrefix:'acme-bakery',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield'})).status,400,'consent confirmation is required');
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Acme Bakery',emailPrefix:'admin',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield',authorized:true})).data.code,'PREFIX_RESERVED');
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Acme Bakery',emailPrefix:'acme',domain:'evil.example',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield',authorized:true})).status,400,'the sending domain cannot be submitted');
   assert.deepEqual(await good('owner',sp+'/managed/prefix?prefix=Acme-Bakery'),{prefix:'acme-bakery',available:true,reason:null,message:'Available.'});
   assert.equal((await request('stranger',sp+'/managed/prefix?prefix=acme')).status,403,'another account cannot probe through this workspace');
   const s=await good('owner',sp+'/managed','POST',{displayName:'Acme Bakery',emailPrefix:'Acme-Bakery',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield',authorized:true});
   assert.equal(s.identity.email,'acme-bakery@'+DOMAIN,'the prefix is normalized and the domain is the shared one');assert.equal(s.identity.prefix,'acme-bakery');
   assert.equal((await good('owner',sp+'/managed/prefix?prefix=acme-bakery')).reason,'CURRENT');assert.equal(s.identity.connectionStatus,'CONNECTED');assert.deepEqual(s.blockers,[]);
   const row=await db.managedSenderIdentity.findUniqueOrThrow({where:{workspaceId:ws}});identity={...row,senderId:row.senderAddressId};
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:row.relayId}});assert.deepEqual(decryptCredentials(ws,relay.id,relay.credentials),{platformDomain:DOMAIN});assert.equal(relay.providerReference,providerDomain);
   const grant=await db.senderGrant.findFirstOrThrow({where:{workspaceId:ws,senderAddressId:row.senderAddressId}});assert.deepEqual([grant.userId,grant.kind,grant.senderEmail],[owner.id,'PERSONAL',s.identity.email]);
   const setting=await db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:ws}});assert.equal(setting.smtpEnabled,true);assert.ok(setting.platformApprovedAt,'approved automatically');assert.equal(setting.platformApprovedBy,'AUTOMATIC');
   assert.equal(await jobSendingMethod(db,{workspaceId:ws,mode:'RESEND',relayId:relay.id,relay}),'MANAGED');
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Again',emailPrefix:'again',replyTo:'managed-owner@example.test',postalAddress:'1 Main St',authorized:true})).status,409,'a second sender needs the current version (it is an edit)');
   assert.equal((await request('owner',sp+'/relays/'+relay.id,'PATCH',{version:relay.version,apiKey:'re_customer_key_0000000'})).status,409,'its credentials cannot be replaced');
   for(const change of [{enabled:false},{perDay:5}])assert.equal((await request('owner',sp+'/relays/'+relay.id,'PATCH',{version:relay.version,...change})).status,409,'its operation is run by EmailGenZ: '+JSON.stringify(change));
   assert.equal((await good('owner',sp+'/relays/'+relay.id,'PATCH',{version:relay.version,label:'My sending'})).label,'My sending','a rename is allowed');
   assert.equal((await request('stranger',sp+'/managed')).status,403,'another account cannot read it');
  });
  await t.test('dispatch sends with the platform key from the Managed address; replies go to the Owner; signed events correlate on the shared route',async()=>{
   const c=await campaign('Managed accepted');const job=(await dispatch(c)).data;assert.ok(job.id,JSON.stringify(job));
   const r=await processJob(job);assert.equal(r.state,'ACCEPTED_BY_PROVIDER');
   const body=sent.at(-1);assert.equal(body.from,'"Acme Bakery" <'+identity.localPart+'@'+DOMAIN+'>');assert.equal(body.reply_to,'managed-owner@example.test');
   const spoof=await campaign('Managed name','','PayPal Security'),sj=(await dispatch(spoof)).data;await processJob(sj);assert.equal(sent.at(-1).from,'"Acme Bakery" <'+identity.localPart+'@'+DOMAIN+'>','a campaign cannot change the From name on the shared domain');
   assert.equal((await event(r,'email.delivered','resend')).status,403,'the per-connection route is refused for Managed connections');
   assert.equal((await event(r,'email.delivered')).data.processed,1);assert.equal((await db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}})).state,'DELIVERED');
  });
  await t.test('a campaign cannot send replies anywhere but a verified Owner/Admin email',async()=>{
   const c=await campaign('Managed reply-to','elsewhere@example.net');const r=await dispatch(c);assert.equal(r.status,400);assert.equal(r.data.code,'DISPATCH_BLOCKED');assert.ok(JSON.stringify(r.data).includes('MANAGED_REPLY_TO_CHANGED'),JSON.stringify(r.data));
  });
  await t.test('complaint guard pauses all Managed Sending; dispatch is refused until an administrator resumes it',async()=>{
   process.env.MANAGED_DOMAIN_COMPLAINT_LIMIT='1';const c=await campaign('Managed complaint');const job=(await dispatch(c)).data,r=await processJob(job);
   assert.equal((await event(r,'email.complained')).data.processed,1);
   const row=await db.platformSendingDomain.findUniqueOrThrow({where:{domain:DOMAIN}});assert.ok(row.suspendedAt);assert.equal(row.suspensionReason,'COMPLAINT_THRESHOLD');
   const live=await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id},include:LIVE_INCLUDE});assert.ok((await sending.problems(live)).errors.includes('MANAGED_DOMAIN_SUSPENDED'));
   assert.equal((await good('owner',sp+'/managed')).blockers.includes('MANAGED_DOMAIN_SUSPENDED'),true);
   const before=sent.length;assert.equal((await request('stranger','/platform/sending/managed-domain/suspension','POST',{suspended:false,reason:'x'})).status,403);
   const resumed=await good('owner','/platform/sending/managed-domain/suspension','POST',{suspended:false,reason:'Reviewed the complaint'});assert.equal(resumed.suspendedAt,null);assert.equal(sent.length,before);
   delete process.env.MANAGED_DOMAIN_COMPLAINT_LIMIT;
  });
  await t.test('switching Managed Sending off stops sending at the final gate without touching other settings',async()=>{
   await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{suspended:false,suspensionReason:null,suspendedBy:null,suspendedAt:null}});
   const c=await campaign('Managed off');const job=(await dispatch(c)).data;process.env.MANAGED_SENDING_ENABLED='false';const before=sent.length;
   await sending.prepare();assert.equal((await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}})).state,'PAUSED');assert.equal(sent.length,before,'nothing sent');
   assert.equal((await good('owner',sp+'/managed')).available,false);process.env.MANAGED_SENDING_ENABLED='true';
   assert.ok(await db.managedSenderIdentity.findUnique({where:{workspaceId:ws}}),'the sender is kept');
  });
  await t.test('the background pass retests a Managed connection whose test expired, without calling Resend',async()=>{
   const before=admin.length,sentBefore=sent.length;await db.smtpRelayConnection.update({where:{id:identity.relayId},data:{lastSuccessAt:new Date(Date.now()-30*3600000)}});await db.sendRateBucket.deleteMany({where:{key:'relay-test:'+identity.relayId}});
   await sending.monitorManagedDomains();
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:identity.relayId}});assert.equal(relay.status,'CONNECTED');assert.ok(Date.now()-relay.lastSuccessAt.getTime()<60000,'retested');assert.equal(sent.length,sentBefore);
   assert.ok(admin.slice(before).every(a=>a==='GET /domains/'+providerDomain),'only the shared domain recheck reached Resend');
  });
  let firstJob;
  await t.test('a second customer chooses a different identity; a taken prefix is refused in any letter case',async()=>{
   firstJob=await db.campaignSendJob.findFirstOrThrow({where:{workspaceId:ws,state:'COMPLETED'},orderBy:{createdAt:'asc'}});
   const other=(await good('stranger','/workspaces','POST',{name:'ABC Marketing'})).workspace.id,osp='/workspaces/'+other+'/sending';
   const body={displayName:'ABC Marketing',replyTo:'managed-stranger@example.test',postalAddress:'9 High St, Leeds',authorized:true};
   assert.equal((await good('stranger',osp+'/managed/prefix?prefix=ACME-BAKERY')).reason,'TAKEN');
   const taken=await request('stranger',osp+'/managed','POST',{...body,emailPrefix:'ACME-Bakery'});assert.equal(taken.status,409);assert.equal(taken.data.code,'PREFIX_TAKEN');
   const s=await good('stranger',osp+'/managed','POST',{...body,emailPrefix:'abc'});
   assert.equal(s.identity.email,'abc@'+DOMAIN);assert.equal(s.identity.displayName,'ABC Marketing');
   const mine=await good('owner',sp+'/managed');assert.equal(mine.identity.email,'acme-bakery@'+DOMAIN,'each workspace keeps its own identity');assert.equal(mine.identity.displayName,'Acme Bakery');
   assert.equal((await request('stranger',sp+'/managed','POST',{displayName:'Hijack',emailPrefix:'hijack',replyTo:'managed-stranger@example.test',postalAddress:'x',version:mine.identity.version})).status,403,'another workspace cannot change it');
   const stranger=await db.user.findUniqueOrThrow({where:{email:'managed-stranger@example.test'}});
   await db.membership.create({data:{workspaceId:ws,userId:stranger.id,role:'ADMIN'}});
   assert.equal((await request('stranger',sp+'/managed','POST',{displayName:'Admin edit',emailPrefix:'admin-edit',replyTo:'managed-owner@example.test',postalAddress:'x',version:mine.identity.version})).status,403,'an Admin cannot change it');
   assert.equal((await request('stranger',sp+'/managed/prefix?prefix=x1')).status,403);
   await db.membership.delete({where:{workspaceId_userId:{workspaceId:ws,userId:stranger.id}}});
   // Two workspaces asking for the same new prefix at the same moment: exactly one gets it.
   const theirs=await good('stranger',osp+'/managed');
   const race=await Promise.all([request('owner',sp+'/managed','POST',{displayName:'Acme Bakery',emailPrefix:'offers',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield',version:mine.identity.version}),request('stranger',osp+'/managed','POST',{...body,authorized:undefined,emailPrefix:'offers',version:theirs.identity.version})]);
   assert.deepEqual(race.map(r=>r.status).sort(),[201,409],JSON.stringify(race.map(r=>r.data)));assert.equal(race.find(r=>r.status===409).data.code,'PREFIX_TAKEN');
   assert.equal(await db.managedSenderIdentity.count({where:{localPart:'offers'}}),1);
   // Put the race winner back so the next steps start from a known state.
   const winner=race[0].status===201?{actor:'owner',path:sp,prefix:'acme-bakery',body:{displayName:'Acme Bakery',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield'}}:{actor:'stranger',path:osp,prefix:'abc',body:{...body,authorized:undefined}};
   await good(winner.actor,winner.path+'/managed','POST',{...winner.body,emailPrefix:winner.prefix,version:(await good(winner.actor,winner.path+'/managed')).identity.version});
   await assert.rejects(db.$executeRawUnsafe(`UPDATE "ManagedSenderIdentity" SET "localPart"='ABC-2' WHERE "workspaceId"='${other}'`),/ManagedSenderIdentity_localPart_format/,'the database refuses an unnormalized prefix');
  });
  await t.test('Owner changes name and prefix: new campaigns send as the new identity; history keeps the old one',async()=>{
   await db.sendRateBucket.deleteMany({where:{key:'managed-sender-setup:'+ws}}); // the 10-per-hour save limit was used by the steps above
   const s=await good('owner',sp+'/managed');
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Roots Multimedia',emailPrefix:'roots',replyTo:'someone@example.net',postalAddress:'1 Main St, Springfield',version:s.identity.version})).data.code,'REPLY_TO_NOT_VERIFIED');
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Email GenZ Team',emailPrefix:'roots',replyTo:'managed-owner@example.test',postalAddress:'1 Main St, Springfield',version:s.identity.version})).status,400);
   const next=await good('owner',sp+'/managed','POST',{displayName:'Roots Multimedia',emailPrefix:'Roots',replyTo:'managed-owner@example.test',postalAddress:'2 Main St, Springfield',version:s.identity.version});
   assert.deepEqual([next.identity.displayName,next.identity.email,next.identity.prefix],['Roots Multimedia','roots@'+DOMAIN,'roots']);
   assert.equal((await request('owner',sp+'/managed','POST',{displayName:'Stale',emailPrefix:'stale',replyTo:'managed-owner@example.test',postalAddress:'x',version:s.identity.version})).status,409,'stale version');
   const sender=await db.senderAddress.findUniqueOrThrow({where:{id:identity.senderAddressId}});assert.deepEqual([sender.email,sender.classifiedEmail,sender.ownerConfirmedEmail],Array(3).fill('roots@'+DOMAIN),'authorization stays bound to the new address');
   assert.equal((await db.senderGrant.findFirstOrThrow({where:{senderAddressId:identity.senderAddressId,revokedAt:null}})).senderEmail,'roots@'+DOMAIN);
   const audit=await db.auditEvent.findFirstOrThrow({where:{workspaceId:ws,action:'sending.managed-sender-updated'},orderBy:{createdAt:'desc'}});assert.deepEqual([audit.metadata.previousEmail,audit.metadata.email],['acme-bakery@'+DOMAIN,'roots@'+DOMAIN]);
   const c=await campaign('Managed renamed','','Roots Multimedia');const job=(await dispatch(c)).data;assert.ok(job.id,JSON.stringify(job));await processJob(job);
   assert.equal(sent.at(-1).from,'"Roots Multimedia" <roots@'+DOMAIN+'>','the saved identity is used at dispatch');assert.equal(sent.at(-1).reply_to,'managed-owner@example.test');
   const old=await db.campaignSendJob.findUniqueOrThrow({where:{id:firstJob.id}});assert.deepEqual([old.snapshot.sender.email,old.snapshot.sender.name],['acme-bakery@'+DOMAIN,'Acme Bakery'],'a sent campaign keeps the identity it was sent with');
   const oldRecipient=await db.campaignRecipient.findFirstOrThrow({where:{jobId:firstJob.id}}),env=await db.campaignApiSubmission.findUniqueOrThrow({where:{recipientId:oldRecipient.id}});
   assert.equal(JSON.parse(decryptCredentials(ws,'campaign-api:'+oldRecipient.id,env.payloadCiphertext).body).from,'"Acme Bakery" <acme-bakery@'+DOMAIN+'>');
  });
  await t.test('the old prefix is held for its workspace for exactly 15 days: others are refused, the workspace can take it back, then it is free',async()=>{
   await db.sendRateBucket.deleteMany({where:{key:{startsWith:'managed-sender-setup:'}}});
   const other=(await db.managedSenderIdentity.findFirstOrThrow({where:{localPart:'abc'}})).workspaceId,osp='/workspaces/'+other+'/sending';
   const hold=await db.managedPrefixReservation.findUniqueOrThrow({where:{localPart:'acme-bakery'}});
   assert.equal(hold.workspaceId,ws);assert.equal(hold.expiresAt-hold.releasedAt,15*86400000,'exactly 15 days');assert.ok(Math.abs(hold.releasedAt-Date.now())<120000,'from the moment of the change');
   assert.ok((await good('owner',sp+'/managed')).reservations.some(r=>r.prefix==='acme-bakery'&&r.email==='acme-bakery@'+DOMAIN),'the Owner sees what is held for the workspace');
   // Another workspace: refused by the API, and by the database even when written directly.
   const seen=await good('stranger',osp+'/managed/prefix?prefix=acme-bakery');assert.deepEqual([seen.available,seen.reason],[false,'HELD']);
   const theirs=await good('stranger',osp+'/managed'),body={displayName:'ABC Marketing',replyTo:'managed-stranger@example.test',postalAddress:'9 High St, Leeds'};
   const refused=await request('stranger',osp+'/managed','POST',{...body,emailPrefix:'acme-bakery',version:theirs.identity.version});assert.equal(refused.status,409);assert.equal(refused.data.code,'PREFIX_HELD');
   await assert.rejects(db.$executeRawUnsafe(`UPDATE "ManagedSenderIdentity" SET "localPart"='acme-bakery' WHERE "workspaceId"='${other}'`),/MANAGED_PREFIX_RESERVED/,'the database enforces the hold');
   await assert.rejects(db.managedSenderIdentity.update({where:{workspaceId:other},data:{localPart:'acme-bakery'}}),/MANAGED_PREFIX_RESERVED/,'and the refusal reaches the application through Prisma (mapped to PREFIX_HELD)');
   await assert.rejects(db.$executeRawUnsafe(`UPDATE "ManagedPrefixReservation" SET "expiresAt"="releasedAt"+interval '30 days' WHERE "localPart"='acme-bakery'`),/ManagedPrefixReservation_fifteen_days/,'a hold is always exactly 15 days');
   assert.equal((await db.managedSenderIdentity.findUniqueOrThrow({where:{workspaceId:other}})).localPart,'abc','nothing changed');
   // The workspace takes its old prefix back; the prefix it leaves is now held for it.
   const mine=await good('owner',sp+'/managed/prefix?prefix=acme-bakery');assert.deepEqual([mine.available,mine.reason],[true,'YOURS']);
   const back=await good('owner',sp+'/managed','POST',{displayName:'Roots Multimedia',emailPrefix:'acme-bakery',replyTo:'managed-owner@example.test',postalAddress:'2 Main St, Springfield',version:(await good('owner',sp+'/managed')).identity.version});
   assert.equal(back.identity.email,'acme-bakery@'+DOMAIN);assert.ok(!(await good('owner',sp+'/managed')).reservations.some(r=>r.prefix==='acme-bakery'),'no longer listed as held once taken back');
   assert.equal((await db.managedPrefixReservation.findUniqueOrThrow({where:{localPart:'roots'}})).workspaceId,ws);
   assert.equal((await request('stranger',osp+'/managed','POST',{...body,emailPrefix:'roots',version:theirs.identity.version})).data.code,'PREFIX_HELD');
   // After 15 days the hold has run out: anyone can take the prefix, with no clean-up job needed.
   await db.$executeRawUnsafe(`UPDATE "ManagedPrefixReservation" SET "releasedAt"="releasedAt"-interval '15 days 1 second',"expiresAt"="expiresAt"-interval '15 days 1 second' WHERE "localPart"='roots'`);
   assert.equal((await good('stranger',osp+'/managed/prefix?prefix=roots')).available,true);
   const taken=await good('stranger',osp+'/managed','POST',{...body,emailPrefix:'roots',version:theirs.identity.version});assert.equal(taken.identity.email,'roots@'+DOMAIN);
   assert.equal((await db.managedPrefixReservation.findUniqueOrThrow({where:{localPart:'abc'}})).workspaceId,other,'the other workspace\'s old prefix is now held for it');
  });
 }finally{await sending.onModuleDestroy();await app.close()}
});
