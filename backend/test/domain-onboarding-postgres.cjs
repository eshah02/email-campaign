require('./local-qa-only.cjs');require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHmac}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('managed domain onboarding uses isolated PostgreSQL, captured auth mail and mocked provider only',{timeout:240000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='onboarding_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migrated=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migrated.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_platform_management_key',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',CAMPAIGN_SENDING_SUSPENDED:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000'});
 require('./phase7c-fixtures.cjs').grantsShadowForFixture(); // Phase 7C: unclassified fixture senders (grants are covered by sender-authorization-postgres)
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{decryptCredentials,encryptCredentials}=require('../dist/sending/security'),{resendEvents}=require('../dist/sending/resend-campaign');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
 const campaignBodies=[];let countDelay=0,owned=false,providerVerified=false,failKey=false,failHook=false,refuseDomain=false,confirmationToken;const cookies={},requests=[],domains=new Map(),hooks=new Map();
 setup.inspect=async()=>({owned,spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});setup.onboarding.discover=async()=>({id:'other',name:'Your DNS provider',url:null,automaticAvailable:false,method:'GUIDED',nameservers:[]});
 setup.onboarding.provider.fetcher=async(url,init)=>{
  if(new URL(url).pathname==='/webhooks'&&init.method==='GET'){assert.equal(new URL(url).origin,'https://api.resend.com');assert.equal(init.headers.Authorization,'Bearer re_isolated_platform_management_key');assert.equal(init.redirect,'error');return Response.json({data:[...hooks.values()],has_more:false})}
  assert.equal(new URL(url).origin,'https://api.resend.com');assert.equal(init.headers.Authorization,'Bearer re_isolated_platform_management_key');assert.equal(init.redirect,'error');const p=new URL(url).pathname,b=init.body?JSON.parse(init.body):null;requests.push({path:p,method:init.method,body:b});
  if(p==='/domains'&&init.method==='GET'){if(countDelay)await new Promise(r=>setTimeout(r,countDelay));return Response.json({data:[...domains.values()],has_more:false})}
  if(p==='/domains'&&init.method==='POST'){if(b.name==='legacy.example.test')return new Response('',{status:409});if(refuseDomain)return new Response('',{status:429});const id=randomUUID();domains.set(id,{id,name:b.name,status:'pending',capabilities:{sending:'enabled'},records:[{type:'TXT',name:'resend._domainkey',value:'published-test-public-key',record:'DKIM',status:'pending'}]});assert.equal(b.capabilities.receiving,'disabled');return Response.json(domains.get(id))}
  if(p.endsWith('/verify'))return Response.json({object:'domain',id:p.split('/')[2]});
  if(p.startsWith('/domains/')){const d=domains.get(p.split('/')[2]);assert.ok(d);return Response.json({...d,status:providerVerified?'verified':'pending',records:d.records.map(r=>({...r,status:providerVerified?'verified':'pending'}))})}
  if(p==='/api-keys'){assert.equal(b.permission,'sending_access');assert.ok(domains.has(b.domain_id));if(failKey)return new Response('',{status:503});return Response.json({id:randomUUID(),token:'re_isolated_domain_sending_key_'+b.domain_id.replaceAll('-','')})}
  if(p==='/webhooks'){assert.deepEqual(b.events,resendEvents);assert.equal(new URL(b.endpoint).origin,'https://campaignos.example.test');assert.equal(new URL(b.endpoint).pathname,'/api/webhooks/email-provider/resend-managed');assert.equal(new URL(b.endpoint).search,'');await assert.rejects(()=>setup.onboarding.sharedWebhook({workspaceId:other,domain:'concurrent.example.test'},{},randomUUID(),async()=>{throw Error('Must not update a competing binding')}),e=>e.code==='PROVIDER_SETUP_BUSY');if(failHook)return new Response('',{status:503});const hook={id:randomUUID(),signing_secret:'whsec_'+Buffer.alloc(32,9).toString('base64'),endpoint:b.endpoint,events:b.events,status:'enabled'};hooks.set(hook.id,hook);return Response.json(hook)}
  throw Error('Unexpected provider fixture operation');
 };
 setup.resend.fetcher=async(url,init)=>{assert.equal(init.redirect,'error');const p=new URL(url).pathname;if(p.startsWith('/domains/')){assert.equal(init.headers.Authorization,'Bearer re_isolated_platform_management_key');const d=domains.get(p.split('/')[2]);return Response.json({...d,status:providerVerified?'verified':'pending',records:d.records.map(r=>({...r,status:providerVerified?'verified':'pending'}))})}if(p.startsWith('/webhooks/')){assert.equal(init.headers.Authorization,'Bearer re_isolated_platform_management_key');return Response.json(hooks.get(p.split('/')[2]))}assert.equal(p,'/emails');assert.match(init.headers.Authorization,/^Bearer re_isolated_domain_sending_key_/);const b=JSON.parse(init.body);if(b.tags[0].value==='campaign'){campaignBodies.push(b);const id=randomUUID();return Response.json({id})}assert.equal(b.tags[0].value,'sender_confirmation');confirmationToken=new URL(b.text.match(/https:\/\/\S+/)[0]).searchParams.get('token');return Response.json({id:randomUUID()})};
 async function req(actor,route,method='GET',body,headers={}){const r=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(r.headers.get('set-cookie'))cookies[actor]=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:(r.headers.get('content-type')||'').includes('json')?await r.json():await r.text()}}
 async function good(...args){const r=await req(...args);assert.ok(r.status<300,'Expected success: '+r.status+' '+JSON.stringify(r.data));return r.data}
 async function reset(){await db.sendRateBucket.updateMany({where:{OR:[{key:{startsWith:'managed-'}},{key:{startsWith:'relay-test:'}},{key:{startsWith:'sending-api:'}}]},data:{resetAt:new Date(0)}})}
 let ws,other,sp,d;
 try{
  await register(app,good,'owner',{email:'onboarding-owner@example.test',password:'IsolatedOnboard!123',name:'Isolated owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated domain onboarding'})).workspace.id;sp='/workspaces/'+ws+'/sending';
  await register(app,good,'other',{email:'onboarding-other@example.test',password:'IsolatedOnboard!123',name:'Other owner'});other=(await good('other','/workspaces','POST',{name:'Other isolated workspace'})).workspace.id;
  await t.test('disabled availability fails closed and unauthenticated access is rejected',async()=>{process.env.ENABLE_MANAGED_SENDING_ONBOARDING='false';assert.equal((await good('owner',sp+'/onboarding')).available,false);assert.equal((await req('',sp+'/onboarding')).status,401);process.env.ENABLE_MANAGED_SENDING_ONBOARDING='true'});
  await t.test('duplicate registration preserves one global workspace owner',async()=>{const results=await Promise.all([req('owner',sp+'/onboarding','POST',{domain:'news.example.test'}),req('owner',sp+'/onboarding','POST',{domain:'news.example.test'})]);assert.ok(results.some(r=>r.status<300));assert.ok(results.every(r=>r.status<300||r.status===409));d=results.find(r=>r.status<300).data;assert.equal(await db.sendingDomain.count({where:{domain:d.domain}}),1);assert.equal((await req('other','/workspaces/'+other+'/sending/onboarding','POST',{domain:d.domain})).status,409);assert.equal((await req('other','/workspaces/'+other+'/sending/onboarding/'+d.id)).status,404)});
  await t.test('missing ownership cannot provision a domain or authorize sending',async()=>{const data=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(data.state,'SETUP_REQUIRED');assert.equal(requests.length,0);assert.equal(await db.managedSendingDomain.count(),0);assert.equal(data.setupComplete,false)});
  await t.test('ownership and rate limits precede provider provisioning',async()=>{assert.equal((await req('owner',sp+'/onboarding/'+d.id+'/check','POST',{})).status,429);await reset();owned=true;const data=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(data.phase,'DNS_REQUIRED');assert.equal(data.provider.automaticAvailable,false);assert.ok(data.records.some(r=>r.purpose==='DKIM'));assert.equal(requests.filter(r=>r.path==='/domains'&&r.method==='POST').length,1);// Billing core (PR1): discovery, then a read-only count of the account's domains (capacity check), then the create.
assert.deepEqual(requests.slice(0,3).map(r=>r.method),['GET','GET','POST']);assert.equal(requests[1].path,'/domains')});
  await t.test('pending DNS safely triggers verification without creating keys',async()=>{await reset();const data=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(data.phase,'DNS_REQUIRED');assert.equal(data.setupComplete,false);assert.equal(requests.filter(r=>r.path==='/api-keys').length,0)});
  await t.test('verified domain provisions a scoped key and signed webhook with encrypted checkpoints',async()=>{await reset();providerVerified=true;const data=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(data.phase,'ACTIVE');assert.equal(data.connectionStatus,'CONNECTED');assert.equal(data.state,'SENDER_SETUP_REQUIRED');assert.equal(data.confirmationAvailable,false);const binding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}}),relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:binding.relayId}});assert.ok(binding.encryptedSetup.startsWith('v1.'));assert.ok(!binding.encryptedSetup.includes('re_isolated'));const c=decryptCredentials(ws,relay.id,relay.credentials);assert.match(c.apiKey,/^re_isolated_domain_sending_key_/);assert.equal(c.managedDomain,d.domain);assert.ok(!JSON.stringify(data).includes('re_isolated'));assert.ok(!JSON.stringify(data).includes('whsec_'));assert.ok(!JSON.stringify(c).includes('re_isolated_platform_management_key'));d=data;assert.equal((await req('owner',sp+'/relays/'+relay.id,'PATCH',{mode:'RESEND',version:relay.version,label:'Hijack',apiKey:'re_replacement_secret_key'})).status,409)});
  await t.test('existing leases and repeated checks cannot duplicate keys or hooks',async()=>{const before=requests.filter(r=>['/api-keys','/webhooks'].includes(r.path)).length;await reset();await db.managedSendingDomain.update({where:{domain:d.domain},data:{leaseToken:randomUUID(),leaseUntil:new Date(Date.now()+60000)}});assert.equal((await req('owner',sp+'/onboarding/'+d.id+'/check','POST',{})).status,409);await db.managedSendingDomain.update({where:{domain:d.domain},data:{leaseToken:null,leaseUntil:null}});await reset();await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(requests.filter(r=>['/api-keys','/webhooks'].includes(r.path)).length,before)});
  await t.test('sender confirmation is suspended until explicit authorization; only scoped key submits mock confirmation',async()=>{const me=await good('owner','/auth/me');await setup.updateSettings(ws,me.user.id,{smtpEnabled:true,authorized:true});await require('./phase7c-fixtures.cjs').platformApproved(db,ws);assert.equal((await req('owner',sp+'/identities','POST',{email:'hello@other.example.test',displayName:'QA',postalAddress:'Test business address',sendingDomainId:d.id,relayId:d.relayId})).status,400);const s=await good('owner',sp+'/identities','POST',{email:'hello@news.example.test',displayName:'QA',postalAddress:'Test business address',sendingDomainId:d.id,relayId:d.relayId});assert.equal((await req('owner',sp+'/identities/'+s.id+'/verify','POST',{})).status,400);assert.equal(confirmationToken,undefined);await db.sendRateBucket.updateMany({where:{key:'sender-confirm:'+s.id},data:{resetAt:new Date(0)}});process.env.CAMPAIGN_SENDING_SUSPENDED='false';await good('owner',sp+'/identities/'+s.id+'/verify','POST',{});assert.ok(confirmationToken);await good('','/public/sender-confirmation','POST',{token:confirmationToken});const data=await good('owner',sp+'/onboarding/'+d.id);assert.equal(data.setupComplete,true);assert.equal(data.campaignApprovalRequired,true);process.env.CAMPAIGN_SENDING_SUSPENDED='true';assert.equal((await good('owner',sp+'/onboarding/'+d.id)).setupComplete,false)});
  await t.test('opt-in sender confirmation during suspension: blocked by default, one self-addressed mock submission when enabled, kill switch wins, campaigns stay suspended',async()=>{
   assert.equal(process.env.CAMPAIGN_SENDING_SUSPENDED,'true');delete process.env.SENDER_CONFIRMATION_DURING_SUSPENSION;
   const s=await good('owner',sp+'/identities','POST',{email:'confirm-optin@news.example.test',displayName:'QA opt-in',postalAddress:'Test business address',sendingDomainId:d.id,relayId:d.relayId});
   const unlock=()=>db.sendRateBucket.updateMany({where:{key:'sender-confirm:'+s.id},data:{resetAt:new Date(0)}}),card=async()=>(await good('owner',sp+'/identities')).items.find(x=>x.id===s.id);
   try{
    let c=await card();assert.equal(c.confirmation.available,false);assert.match(c.confirmation.reason,/has not been enabled/);assert.deepEqual(Object.keys(c.relay).sort(),['id','label','mode','version']);
    const before=confirmationToken;let r=await req('owner',sp+'/identities/'+s.id+'/verify','POST',{});assert.equal(r.status,400);assert.match(r.data.message,/has not been enabled by the platform administrator/);
    assert.equal(confirmationToken,before);assert.equal((await db.senderAddress.findUniqueOrThrow({where:{id:s.id}})).confirmationHash,null);
    process.env.SENDER_CONFIRMATION_DURING_SUSPENSION='true';await unlock();
    c=await card();assert.equal(c.confirmation.available,true);assert.equal(c.confirmation.reason,null);assert.equal((await good('owner',sp+'/onboarding/'+d.id)).confirmationAvailable,true);
    await good('owner',sp+'/identities/'+s.id+'/verify','POST',{});assert.ok(confirmationToken&&confirmationToken!==before);
    const row=await db.senderAddress.findUniqueOrThrow({where:{id:s.id}});assert.match(row.confirmationHash,/^[a-f0-9]{64}$/);assert.notEqual(row.confirmationHash,confirmationToken);assert.equal(row.verificationStatus,'PENDING');
    assert.equal((await req('owner',sp+'/identities/'+s.id+'/verify','POST',{})).status,429);
    // Cross-tenant: another workspace cannot request this sender's confirmation.
    await unlock();assert.equal((await req('other','/workspaces/'+other+'/sending/identities/'+s.id+'/verify','POST',{})).status,400);assert.equal((await req('other',sp+'/identities/'+s.id+'/verify','POST',{})).status,403);
    // Campaign readiness is still suspended while the exception is enabled.
    const status=await good('owner',sp+'/onboarding/'+d.id);assert.equal(status.setupComplete,false);
    // Database kill switch always wins.
    await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true},update:{suspended:true}});await unlock();
    try{c=await card();assert.equal(c.confirmation.available,false);assert.match(c.confirmation.reason,/platform-wide/);r=await req('owner',sp+'/identities/'+s.id+'/verify','POST',{});assert.equal(r.status,400);assert.match(r.data.message,/platform-wide/)}
    finally{await db.platformSendingControl.update({where:{id:'global'},data:{suspended:false}})}
   }finally{delete process.env.SENDER_CONFIRMATION_DURING_SUSPENSION;await db.senderAddress.update({where:{id:s.id},data:{disabledAt:new Date()}})}
  });
  await t.test('managed dispatch submits with a restricted key and confirms delivery only through the signed shared bridge',async()=>{
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{
    const sender=await db.senderAddress.findFirstOrThrow({where:{workspaceId:ws,relayId:d.relayId,verificationStatus:'MAILBOX_CONFIRMED'}}),company=randomUUID(),email='recipient-'+randomUUID()+'@example.test';
    await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated explicit opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated explicit opt-in'}}}});
    const prefix='/workspaces/'+ws,segment=await good('owner',prefix+'/segments','POST',{name:'Managed sending QA',filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});
    let c=await good('owner',prefix+'/campaigns','POST',{name:'Managed mock dispatch',subject:'Isolated managed message',senderName:'QA',senderAddressId:sender.id,segmentId:segment.id,document:require('../dist/campaigns/email-document').starterDocument()});
    c=await good('owner',prefix+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});c=await good('owner',prefix+'/campaigns/'+c.id+'/approve','POST',{version:c.version});
    const key=randomUUID(),job=await good('owner',prefix+'/campaigns/'+c.id+'/send','POST',{version:c.version,idempotencyKey:key,scheduled:false});assert.equal((await good('owner',prefix+'/campaigns/'+c.id+'/send','POST',{version:c.version,idempotencyKey:key,scheduled:false})).id,job.id);
    await sending.prepare();const r=await sending.claim();assert.equal(r.jobId,job.id);await sending.process(r);await sending.finalize();const recipient=await db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});assert.equal(recipient.state,'ACCEPTED_BY_PROVIDER');assert.equal(recipient.deliveredAt,null);
    const envelope=await db.campaignApiSubmission.findUniqueOrThrow({where:{recipientId:r.id}}),body=JSON.parse(decryptCredentials(ws,'campaign-api:'+r.id,envelope.payloadCiphertext).body),hook=[...hooks.values()][0],eventId='msg_'+randomUUID(),timestamp=String(Math.floor(Date.now()/1000));
    const raw=JSON.stringify({type:'email.delivered',created_at:new Date().toISOString(),data:{email_id:recipient.providerMessageId,from:body.from,to:body.to,tags:Object.fromEntries(body.tags.map(t=>[t.name,t.value]))}}),signature=createHmac('sha256',Buffer.from(hook.signing_secret.slice(6),'base64')).update(eventId+'.'+timestamp+'.'+raw).digest('base64'),headers={'svix-id':eventId,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature};
    assert.equal((await req('','/webhooks/email-provider/resend-managed','POST',raw,{...headers,'svix-signature':'v1,bad'})).status,403);
    const events=await Promise.all([req('','/webhooks/email-provider/resend-managed','POST',raw,headers),req('','/webhooks/email-provider/resend-managed','POST',raw,headers)]);assert.ok(events.every(e=>e.status===201));assert.equal(events.reduce((n,e)=>n+e.data.processed,0),1);assert.equal(events.reduce((n,e)=>n+e.data.duplicates,0),1);
    const delivery=await good('owner',prefix+'/campaigns/'+c.id+'/delivery');assert.equal(delivery.facts.accepted,1);assert.equal(delivery.facts.delivered,1);assert.equal(await db.deliveryEvent.count({where:{recipientId:r.id,eventType:'DELIVERED'}}),1);
   }finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true'}
  });
  // ---- Billing (review round 2): enforcement ON inside these tests only; the runner's development override is removed. ----
  const BILLED={BILLING_ENFORCEMENT:undefined,BILLING_ENABLED:'true',PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:'pdl_sdbx_apikey_isolatedfakekey0123456789',PADDLE_CLIENT_TOKEN:'test_isolatedfaketoken0123',PADDLE_WEBHOOK_SECRET:'pdl_ntfset_isolatedfakesecret0123456789',BILLING_LIVE_MODE:undefined,APP_PUBLIC_URL:'https://app.example.test',PADDLE_PRICE_GOOGLE:'pri_qagoogle000000000000000001',PADDLE_PRICE_DOMAIN:'pri_qadomain000000000000000001',PADDLE_PRICE_COMPANY_STANDARD:'pri_qacostd0000000000000000001',PADDLE_PRICE_COMPANY_UNLIMITED:'pri_qacounl0000000000000000001',DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'1000',COMPANY_DAILY_SEND_LIMIT:'100',COMPANY_MONTHLY_SEND_LIMIT:'1000',RESEND_ACCOUNT_DAILY_LIMIT:'1000',RESEND_ACCOUNT_MONTHLY_LIMIT:'10000',BILLING_SENDING_ACTIVATED:'true'};
  const envWith=async(changes,fn)=>{const saved={};for(const [k,v] of Object.entries(changes)){saved[k]=process.env[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}try{return await fn();}finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}};
  // A paid Paddle plan (production row). Sandbox rows count only while billing runs in the Paddle sandbox (billing-postgres B27).
  const domainPlan=(w,extra={})=>db.subscription.create({data:{workspaceId:w,product:'DOMAIN',status:'ACTIVE',provider:'PADDLE',livemode:true,billingSubscriptionId:'sub_onb_'+randomUUID().slice(0,12),currentPeriodEnd:new Date(Date.now()+10*86400000),...extra}});
  await t.test('billing full flow: the real job processor submits nothing without activation and a plan, and submits with both',async()=>envWith({...BILLED,CAMPAIGN_SENDING_SUSPENDED:'false'},async()=>{
   const sender=await db.senderAddress.findFirstOrThrow({where:{workspaceId:ws,relayId:d.relayId,verificationStatus:'MAILBOX_CONFIRMED'}}),prefix='/workspaces/'+ws;
   const make=async name=>{const company=randomUUID(),email='billing-'+randomUUID()+'@example.test';await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated explicit opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated explicit opt-in'}}}});const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Billing flow',senderName:'QA',senderAddressId:sender.id,segmentId:segment.id,document:require('../dist/campaigns/email-document').starterDocument()});c=await good('owner',prefix+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});return good('owner',prefix+'/campaigns/'+c.id+'/approve','POST',{version:c.version});};
   const send=c=>req('owner',prefix+'/campaigns/'+c.id+'/send','POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});
   const codes=r=>(r.data?.errors||[]).map(e=>e.code);
   const submitted=()=>campaignBodies.length;
   const process1=async job=>{await db.sendRateBucket.updateMany({where:{key:{startsWith:'delivery:'}},data:{resetAt:new Date(0),nextAt:new Date(0)}});await sending.prepare();const r=await sending.claim();if(r){assert.equal(r.jobId,job.id);await sending.process(r);}await sending.finalize();return db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}});};
   // 1. Not activated: a workspace with a paid Domain plan still cannot start, and nothing reaches the provider.
   const plan=await domainPlan(ws);const before=submitted();
   let c=await make('Not activated');
   await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{const r=await send(c);assert.equal(r.status,400);assert.ok(codes(r).includes('BILLING_NOT_ACTIVATED'),JSON.stringify(r.data));});
   // 2. Activated without a plan: refused with the subscription code.
   await db.subscription.delete({where:{id:plan.id}});
   let r=await send(c);assert.equal(r.status,400);assert.ok(codes(r).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),JSON.stringify(r.data));
   // 3. Activated with a plan: the job is processed end to end and one message is submitted (to the local mock).
   const paid=await domainPlan(ws);
   let job=(await send(c)).data;assert.ok(job.id,JSON.stringify(job));
   let after=await process1(job);assert.equal(submitted(),before+1,'one message submitted');assert.notEqual(after.state,'PAUSED');
   // 4. A queued job whose activation is withdrawn before processing is paused at claim; nothing is submitted.
   c=await make('Deactivated before processing');job=(await send(c)).data;
   await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{after=await process1(job);});
   assert.equal(after.state,'PAUSED');assert.equal(after.reason,'BILLING_NOT_ACTIVATED');assert.equal(submitted(),before+1);
   // 5. Payment failure between start and processing pauses at claim immediately.
   c=await make('Payment failed before processing');job=(await send(c)).data;
   await db.subscription.update({where:{id:paid.id},data:{status:'PAST_DUE'}});
   after=await process1(job);assert.equal(after.state,'PAUSED');assert.equal(after.reason,'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');assert.equal(submitted(),before+1);
   // 6. Renewal grace through the processor: a renewal webhook 1 h late still sends; 25 h late does not.
   await db.subscription.update({where:{id:paid.id},data:{status:'ACTIVE',currentPeriodEnd:new Date(Date.now()-3600000)}});
   c=await make('Renewal pending');job=(await send(c)).data;after=await process1(job);assert.notEqual(after.state,'PAUSED');assert.equal(submitted(),before+2,'sent within the renewal grace');
   c=await make('Renewal overdue');job=(await send(c)).data;
   await db.subscription.update({where:{id:paid.id},data:{currentPeriodEnd:new Date(Date.now()-25*3600000)}});
   after=await process1(job);assert.equal(after.state,'PAUSED');assert.equal(after.reason,'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');assert.equal(submitted(),before+2);
   await db.subscription.deleteMany({where:{workspaceId:ws,billingSubscriptionId:{startsWith:'sub_onb_'}}});
  }));
  await t.test('billing: a Domain Sending mailbox confirmation needs the Domain plan (not campaign activation) and is really submitted with it',async()=>{
   const s=await good('owner',sp+'/identities','POST',{email:'confirm-billing@news.example.test',displayName:'QA billing',postalAddress:'Test business address',sendingDomainId:d.id,relayId:d.relayId});
   const unlock=()=>db.sendRateBucket.updateMany({where:{key:'sender-confirm:'+s.id},data:{resetAt:new Date(0)}});
   // Billed campaign sending is NOT activated here: verification email is independent of it, but still needs the plan.
   await envWith({...BILLED,BILLING_SENDING_ACTIVATED:undefined,SENDER_CONFIRMATION_DURING_SUSPENSION:'true'},async()=>{
    const before=confirmationToken;
    const r=await req('owner',sp+'/identities/'+s.id+'/verify','POST',{});
    assert.equal(r.status,403,JSON.stringify(r.data));assert.equal(r.data.code,'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');
    assert.equal(confirmationToken,before,'nothing submitted without the plan');assert.equal((await db.senderAddress.findUniqueOrThrow({where:{id:s.id}})).confirmationHash,null);
    const plan=await domainPlan(ws);
    try{
     await unlock();const ok=await good('owner',sp+'/identities/'+s.id+'/verify','POST',{});
     assert.equal(ok.externallySent,true,'accepted by the (mock) provider');
     assert.ok(confirmationToken&&confirmationToken!==before,'a confirmation email carrying a new link was submitted');
     const row=await db.senderAddress.findUniqueOrThrow({where:{id:s.id}});assert.equal(row.verificationStatus,'PENDING');assert.match(row.confirmationHash,/^[a-f0-9]{64}$/);
     assert.equal((await req('owner',sp+'/identities/'+s.id+'/verify','POST',{})).status,429,'still rate limited to one per minute');
    }finally{await db.subscription.delete({where:{id:plan.id}})}
   });
  });
  await t.test('a second workspace reuses the signed platform webhook with its own domain-only sending key',async()=>{const osp='/workspaces/'+other+'/sending';const second=await good('other',osp+'/onboarding','POST',{domain:'tenant-b.example.test'});await reset();await good('other',osp+'/onboarding/'+second.id+'/check','POST',{});await reset();const next=await good('other',osp+'/onboarding/'+second.id+'/check','POST',{});assert.equal(next.phase,'ACTIVE');assert.equal(requests.filter(r=>r.path==='/webhooks').length,1);const a=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}}),b=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:second.domain}});assert.equal(a.providerWebhookId,b.providerWebhookId);const ca=decryptCredentials(ws,'managed-domain:'+a.domain,a.encryptedSetup),cb=decryptCredentials(other,'managed-domain:'+b.domain,b.encryptedSetup);assert.notEqual(ca.apiKey,cb.apiKey);assert.equal(ca.webhookSecret,cb.webhookSecret)});
  await t.test('two tenants sharing one signed webhook stay isolated: tags, From, To, message IDs, duplicates, order, suspension and unsubscribe',async()=>{
   const hook=[...hooks.values()][0],secret=hook.signing_secret,shared='shared-'+randomUUID()+'@example.test',onlyB='only-b-'+randomUUID()+'@example.test';
   const post=(raw,headers)=>req('','/webhooks/email-provider/resend-managed','POST',raw,headers);
   const signed=(payload,ts=Math.floor(Date.now()/1000))=>{const raw=JSON.stringify(payload),id='msg_'+randomUUID(),timestamp=String(ts);return {raw,headers:{'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+timestamp+'.'+raw).digest('base64')}}};
   const evt=(type,body,emailId,over={},createdAt=new Date())=>signed({type,created_at:createdAt.toISOString(),data:{email_id:emailId,from:body.from,to:body.to,tags:Object.fromEntries(body.tags.map(x=>[x.name,x.value])),...over}});
   const {LIVE_INCLUDE}=require('../dist/sending/sending.service');
   async function dispatch(actor,w,senderId,emails){
    const company=randomUUID();for(const email of emails)await db.contact.create({data:{workspaceId:w,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated explicit opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated explicit opt-in'}}}});
    const prefix='/workspaces/'+w,segment=await good(actor,prefix+'/segments','POST',{name:'Shared webhook '+company.slice(0,8),filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});
    let c=await good(actor,prefix+'/campaigns','POST',{name:'Isolation '+company.slice(0,8),subject:'Isolated shared webhook message',senderName:'QA',senderAddressId:senderId,segmentId:segment.id,document:require('../dist/campaigns/email-document').starterDocument()});
    c=await good(actor,prefix+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});c=await good(actor,prefix+'/campaigns/'+c.id+'/approve','POST',{version:c.version});
    const job=await good(actor,prefix+'/campaigns/'+c.id+'/send','POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});
    for(let i=0;i<5&&(await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}})).state==='PREPARING';i++)await sending.prepare();
    const items=[];for(let i=0;i<emails.length;i++){await db.sendRateBucket.updateMany({where:{key:{startsWith:'delivery:'}},data:{nextAt:new Date(0)}});const r=await sending.claim();assert.ok(r,'Expected a claimable recipient: '+JSON.stringify(await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id},select:{state:true,reason:true}})));assert.equal(r.jobId,job.id);const before=campaignBodies.length;await sending.process(r);const recipient=await db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});assert.equal(recipient.state,'ACCEPTED_BY_PROVIDER',recipient.reason);const envelope=await db.campaignApiSubmission.findUniqueOrThrow({where:{recipientId:r.id}});items.push({recipient,body:JSON.parse(decryptCredentials(w,'campaign-api:'+r.id,envelope.payloadCiphertext).body),sent:campaignBodies[before]})}
    await sending.finalize();return {job,items};
   }
   // Tenant B uses its own managed domain and key. Mailbox confirmation is set
   // directly here (covered end-to-end by the sender-confirmation test above).
   const bBinding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:'tenant-b.example.test'}}),bRelay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:bBinding.relayId}}),bDomain=await db.sendingDomain.findUniqueOrThrow({where:{domain:'tenant-b.example.test'}});
   const otherMe=await good('other','/auth/me');await setup.updateSettings(other,otherMe.user.id,{smtpEnabled:true,authorized:true});await require('./phase7c-fixtures.cjs').platformApproved(db,other);
   const bSender=await good('other','/workspaces/'+other+'/sending/identities','POST',{email:'hello@tenant-b.example.test',displayName:'Tenant B',postalAddress:'Tenant B address',sendingDomainId:bDomain.id,relayId:bRelay.id});
   await db.senderAddress.update({where:{id:bSender.id},data:{verificationStatus:'MAILBOX_CONFIRMED',verifiedAt:new Date(),confirmedRelayVersion:bRelay.version}});
   const aSender=await db.senderAddress.findFirstOrThrow({where:{workspaceId:ws,verificationStatus:'MAILBOX_CONFIRMED'}});
   let A,B;process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{A=await dispatch('owner',ws,aSender.id,[shared]);B=await dispatch('other',other,bSender.id,[shared,onlyB])}finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true'}
   assert.equal(bBinding.providerWebhookId,(await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}})).providerWebhookId,'Both tenants share one recorded webhook');
   const a=A.items[0],b=B.items.find(x=>x.recipient.normalizedEmail===shared),b2=B.items.find(x=>x.recipient.normalizedEmail===onlyB);
   assert.match(a.body.from,/@news\.example\.test>$/);assert.match(b.body.from,/@tenant-b\.example\.test>$/);
   const aState=()=>db.campaignRecipient.findUniqueOrThrow({where:{id:a.recipient.id}}),suppression=(w,email)=>db.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId:w,normalizedEmail:email}}});
   const providerEvents=id=>db.deliveryEvent.count({where:{recipientId:id,providerEventId:{not:{startsWith:'submission:'}}}});
   // Sending suspension is enforced for dispatch while signed events keep flowing.
   assert.equal(process.env.CAMPAIGN_SENDING_SUSPENDED,'true');
   const liveA=await db.campaignSendJob.findUniqueOrThrow({where:{id:A.job.id},include:LIVE_INCLUDE});assert.ok((await sending.problems(liveA)).errors.includes('PLATFORM_SUSPENDED'));
   // Forged/unauthenticated requests never reach tenant data.
   let e=evt('email.bounced',a.body,a.recipient.providerMessageId);
   assert.equal((await post(e.raw,{...e.headers,'svix-signature':'v1,'+Buffer.alloc(32).toString('base64')})).status,403);
   const stale=signed(JSON.parse(e.raw),Math.floor(Date.now()/1000)-900);assert.equal((await post(stale.raw,stale.headers)).status,403);
   // Validly signed cross-tenant manipulations are all rejected without acknowledgement.
   const crossTenant=[
    ['A recipient tag with tenant B From',evt('email.bounced',{...a.body,from:b.body.from},a.recipient.providerMessageId),409],
    ['A recipient tag with B-only To address',evt('email.complained',{...a.body,to:[onlyB]},a.recipient.providerMessageId),409],
    ['A recipient tag with tenant B provider message ID',evt('email.bounced',a.body,b.recipient.providerMessageId),409],
    ['B recipient tag with tenant A From',evt('email.complained',{...b.body,from:a.body.from},b.recipient.providerMessageId),409],
    ['B recipient tag with tenant A provider message ID',evt('email.suppressed',b.body,a.recipient.providerMessageId),409],
    ['unknown recipient tag',evt('email.bounced',{...a.body,tags:[{name:'campaignos_purpose',value:'campaign'},{name:'campaignos_recipient',value:randomUUID()}]},a.recipient.providerMessageId),409]];
   for(const [label,x,status] of crossTenant){const r=await post(x.raw,x.headers);assert.equal(r.status,status,label+': '+JSON.stringify(r.data))}
   assert.equal((await aState()).bouncedAt,null);assert.equal((await aState()).complainedAt,null);assert.equal((await aState()).state,'ACCEPTED_BY_PROVIDER');
   assert.equal(await suppression(ws,shared),null);assert.equal(await suppression(other,shared),null);assert.equal(await providerEvents(a.recipient.id),0);assert.equal(await providerEvents(b.recipient.id),0);
   // Tenant B: concurrent duplicate complaint counts once; a late delivered event cannot undo it.
   e=evt('email.complained',b.body,b.recipient.providerMessageId);
   const dup=await Promise.all([post(e.raw,e.headers),post(e.raw,e.headers),post(e.raw,e.headers)]);assert.ok(dup.every(r=>r.status===201),JSON.stringify(dup.map(r=>r.status)));
   assert.equal(dup.reduce((n,r)=>n+r.data.processed,0),1);assert.equal(dup.reduce((n,r)=>n+r.data.duplicates,0),2);
   const late=evt('email.delivered',b.body,b.recipient.providerMessageId,{},new Date(Date.now()-60000));assert.equal((await post(late.raw,late.headers)).data.processed,1);
   const bNow=await db.campaignRecipient.findUniqueOrThrow({where:{id:b.recipient.id}});assert.equal(bNow.state,'COMPLAINED');assert.ok(bNow.complainedAt);
   assert.equal((await suppression(other,shared)).reason,'complaint');assert.equal(await suppression(ws,shared),null,'Tenant B complaint must not suppress the same address in tenant A');
   assert.equal((await db.contact.findFirstOrThrow({where:{workspaceId:ws,normalizedEmail:shared}})).status,'SUBSCRIBED');
   assert.equal((await setup.settings(other)).suspended,true);assert.equal((await setup.settings(ws)).suspended,false,'Complaint threshold is per tenant');
   // Tenant A still processes its own genuine event after all of the above.
   e=evt('email.delivered',a.body,a.recipient.providerMessageId);const own=await post(e.raw,e.headers);assert.equal(own.status,201);assert.equal(own.data.processed,1);assert.equal((await aState()).state,'DELIVERED');
   // One-click unsubscribe: a shared-IP burst beyond the old 60/min limit, concurrent and repeated.
   const tokenOf=item=>decodeURIComponent(/\/api\/public\/unsubscribe\?token=([A-Za-z0-9._%-]+)/.exec(item.sent.text)[1]);
   const unsubscribe=t=>req('','/public/unsubscribe?token='+encodeURIComponent(t),'POST','List-Unsubscribe=One-Click',{'Content-Type':'application/x-www-form-urlencoded'});
   const tb=tokenOf(b2),burst=await Promise.all(Array.from({length:25},()=>unsubscribe(tb)));for(let i=0;i<50;i++)burst.push(await unsubscribe(tb));
   assert.ok(burst.every(r=>r.status>=200&&r.status<300),JSON.stringify([...new Set(burst.map(r=>r.status))]));
   assert.equal((await suppression(other,onlyB)).reason,'unsubscribed');assert.ok((await db.campaignRecipient.findUniqueOrThrow({where:{id:b2.recipient.id}})).unsubscribedAt);
   assert.equal(await db.auditEvent.count({where:{workspaceId:other,action:'sending.unsubscribe'}}),1,'Concurrent and repeated one-click requests audit exactly once');
   assert.equal(await suppression(ws,onlyB),null);
   // Unknown tokens from the same proxy IP exhaust only their own budget; a valid first-use token still succeeds.
   let limited=0;for(let i=0;i<65;i++){const r=await unsubscribe('v1.'+randomUUID()+'.'+Buffer.alloc(32,i).toString('base64url'));if(r.status===429)limited++;else assert.ok(r.status>=200&&r.status<300,String(r.status))}
   assert.ok(limited>=5,'Invalid-token abuse remains rate limited');
   assert.ok((await unsubscribe(tokenOf(a))).status<300);assert.equal((await suppression(ws,shared)).reason,'unsubscribed');assert.equal((await suppression(other,shared)).reason,'complaint','Tenant A unsubscribe leaves tenant B suppression unchanged');
  });
  await t.test('sender onboarding: verified domain + authorized relay, existing senders, relay authorization, tenancy, duplicates, pending domain and separate gates',async()=>{
   assert.equal(process.env.CAMPAIGN_SENDING_SUSPENDED,'true','Sender identities are saved while sending stays suspended');
   await reset();const status=()=>good('owner',sp+'/onboarding/'+d.id),base={displayName:'QA sender',postalAddress:'Test business address',sendingDomainId:d.id,relayId:d.relayId};
   let s=await status();assert.equal(s.ownershipVerified,true);assert.equal(s.phase,'ACTIVE');assert.ok(Array.isArray(s.otherSenders));assert.ok(s.senders.some(x=>x.email==='hello@news.example.test'));
   // Sender Identities payload (replyTo:'') and onboarding payload (no replyTo) both succeed for a VERIFIED domain and its authorized relay.
   const viaIdentities=await good('owner',sp+'/identities','POST',{...base,email:'team@news.example.test',replyTo:''});
   const viaOnboarding=await good('owner',sp+'/identities','POST',{...base,email:'news@news.example.test'});
   s=await status();for(const x of [viaIdentities,viaOnboarding])assert.ok(s.senders.some(y=>y.id===x.id),'A sender created in either UI path is listed by onboarding');
   // Duplicate email is a clear 409.
   const dup=await req('owner',sp+'/identities','POST',{...base,email:'TEAM@news.example.test'});assert.equal(dup.status,409);assert.match(dup.data.message,/already exists in this workspace/);
   // Relay allowedDomains validation at save time is deferred until production
   // sender/relay compatibility is checked; confirmation and dispatch still enforce it.
   const unrelated=await db.smtpRelayConnection.create({data:{workspaceId:ws,label:'Unrelated domain connection',host:'api.resend.com',port:443,tlsMode:'HTTPS',mode:'RESEND',allowedDomains:['unrelated.example.test'],providerReference:randomUUID(),webhookProvider:'resend'}});
   try{
    let r;
    await reset();
    // Cross-tenant: another workspace's relay, domain, or member cannot be used.
    const bBinding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:'tenant-b.example.test'}}),bDomain=await db.sendingDomain.findUniqueOrThrow({where:{domain:'tenant-b.example.test'}});
    assert.equal((await req('owner',sp+'/identities','POST',{...base,email:'x@news.example.test',relayId:bBinding.relayId})).status,404);
    assert.equal((await req('owner',sp+'/identities','POST',{...base,email:'x@tenant-b.example.test',sendingDomainId:bDomain.id})).status,400);
    assert.equal((await req('owner',sp+'/identities','POST',{...base,email:'x@tenant-b.example.test'})).status,400);
    assert.equal((await req('other',sp+'/identities','POST',{...base,email:'x@news.example.test'})).status,403);
    assert.equal(await db.senderAddress.count({where:{email:{startsWith:'x@'}}}),0);
    // PENDING domain: onboarding reports it as not verified (UI hides the form) and the backend still refuses.
    const before=await db.sendingDomain.findUniqueOrThrow({where:{id:d.id}});await db.sendingDomain.update({where:{id:d.id},data:{status:'PENDING'}});
    try{s=await status();assert.equal(s.ownershipVerified,false);assert.equal(s.phase,'ACTIVE');r=await req('owner',sp+'/identities','POST',{...base,email:'pending@news.example.test'});assert.equal(r.status,400);assert.match(r.data.message,/owned and verified/)}
    finally{await db.sendingDomain.update({where:{id:d.id},data:{status:before.status}})}
    // A disabled same-domain identity is reported separately instead of inviting a duplicate; no secrets in the payload.
    await db.senderAddress.update({where:{id:viaOnboarding.id},data:{disabledAt:new Date()}});s=await status();
    assert.ok(s.otherSenders.some(x=>x.id===viaOnboarding.id&&x.disabled===true));assert.ok(!s.senders.some(x=>x.id===viaOnboarding.id));assert.deepEqual(Object.keys(s.otherSenders[0]).sort(),['disabled','email','id','verificationStatus']);
    // Mailbox confirmation and real sending remain separately gated.
    assert.equal(s.confirmationAvailable,false);const tokenBefore=confirmationToken;r=await req('owner',sp+'/identities/'+viaIdentities.id+'/verify','POST',{});assert.ok(r.status>=400,String(r.status));assert.equal(confirmationToken,tokenBefore,'No confirmation email is submitted while suspended');
    assert.equal((await db.senderAddress.findUniqueOrThrow({where:{id:viaIdentities.id}})).verificationStatus,'PENDING');
   }finally{await db.senderAddress.updateMany({where:{id:{in:[viaIdentities.id,viaOnboarding.id]}},data:{disabledAt:new Date()}});await db.smtpRelayConnection.update({where:{id:unrelated.id},data:{enabled:false}});await reset()}
  });
  const createPosts=()=>requests.filter(x=>x.method==='POST'&&['/api-keys','/webhooks','/domains'].includes(x.path)).length;
  await t.test('a provider-domain recheck out of ACTIVE still applies signed bounces and re-activates without support or provider creates',async()=>{
   const binding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}}),r=await db.campaignRecipient.findFirstOrThrow({where:{workspaceId:ws,providerMessageId:{not:null},job:{relayId:binding.relayId,mode:'RESEND'}}}),envelope=await db.campaignApiSubmission.findUniqueOrThrow({where:{recipientId:r.id}}),body=JSON.parse(decryptCredentials(ws,'campaign-api:'+r.id,envelope.payloadCiphertext).body),hook=hooks.get(binding.providerWebhookId),creates=createPosts();
   providerVerified=false;await reset();const down=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(down.phase,'DNS_REQUIRED');
   const eventId='msg_'+randomUUID(),timestamp=String(Math.floor(Date.now()/1000)),raw=JSON.stringify({type:'email.bounced',created_at:new Date().toISOString(),data:{email_id:r.providerMessageId,from:body.from,to:body.to,tags:Object.fromEntries(body.tags.map(x=>[x.name,x.value]))}}),signature=createHmac('sha256',Buffer.from(hook.signing_secret.slice(6),'base64')).update(eventId+'.'+timestamp+'.'+raw).digest('base64');
   const event=await req('','/webhooks/email-provider/resend-managed','POST',raw,{'svix-id':eventId,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature});assert.equal(event.status,201);assert.equal(event.data.processed,1);assert.equal(event.data.ignored,0);
   assert.equal((await db.campaignRecipient.findUniqueOrThrow({where:{id:r.id}})).state,'BOUNCED');assert.equal(await db.deliveryEvent.count({where:{recipientId:r.id,eventType:'BOUNCED'}}),1);
   assert.equal((await req('','/webhooks/email-provider/resend-managed','POST',raw,{'svix-id':eventId,'svix-timestamp':timestamp,'svix-signature':'v1,bad'})).status,403);
   providerVerified=true;await reset();const up=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(up.phase,'ACTIVE');assert.equal(up.lastError,null);assert.equal(up.connectionStatus,'CONNECTED');
   const after=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}});assert.equal(after.providerWebhookId,binding.providerWebhookId);assert.equal(after.encryptedSetup,binding.encryptedSetup);assert.equal(createPosts(),creates);
  });
  await t.test('a tenant held only by the shared-webhook fence resumes by reusing the recorded hook, never by a POST',async()=>{
   const osp='/workspaces/'+other+'/sending',fenced=await good('other',osp+'/onboarding','POST',{domain:'fenced.example.test'});await reset();await good('other',osp+'/onboarding/'+fenced.id+'/check','POST',{});await reset();assert.equal((await good('other',osp+'/onboarding/'+fenced.id+'/check','POST',{})).phase,'ACTIVE');
   const shared=(await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}})).providerWebhookId;
   const strand=async lastError=>{const b=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:fenced.domain}}),s=decryptCredentials(other,'managed-domain:'+b.domain,b.encryptedSetup),c=decryptCredentials(other,b.relayId,(await db.smtpRelayConnection.findUniqueOrThrow({where:{id:b.relayId}})).credentials);await db.managedSendingDomain.update({where:{domain:b.domain},data:{phase:'SUPPORT_REQUIRED',lastError,providerWebhookId:null,encryptedSetup:encryptCredentials(other,'managed-domain:'+b.domain,{apiKey:s.apiKey,apiKeyId:s.apiKeyId})}});await db.smtpRelayConnection.update({where:{id:b.relayId},data:{status:'RESEND_WEBHOOK_CONFIGURATION_REQUIRED',credentials:encryptCredentials(other,b.relayId,{apiKey:c.apiKey,managedDomain:b.domain})}});return b};
   // Ambiguous or unrelated support states stay stopped.
   await strand('SETUP_CHECK_FAILED');let count=requests.length;await reset();assert.equal((await good('other',osp+'/onboarding/'+fenced.id+'/check','POST',{})).state,'SUPPORT_REQUIRED');assert.equal(requests.length,count);
   // Without a recorded shared webhook, the fence state stays stopped too.
   await strand('SHARED_WEBHOOK_RECONCILIATION_REQUIRED');const holders=await db.managedSendingDomain.findMany({where:{providerWebhookId:{not:null}},select:{domain:true,providerWebhookId:true}});await db.managedSendingDomain.updateMany({where:{providerWebhookId:{not:null}},data:{providerWebhookId:null}});
   try{count=requests.length;await reset();assert.equal((await good('other',osp+'/onboarding/'+fenced.id+'/check','POST',{})).state,'SUPPORT_REQUIRED');assert.equal(requests.length,count)}finally{for(const h of holders)await db.managedSendingDomain.update({where:{domain:h.domain},data:{providerWebhookId:h.providerWebhookId}})}
   const creates=createPosts();await reset();const resumed=await good('other',osp+'/onboarding/'+fenced.id+'/check','POST',{});assert.equal(resumed.phase,'ACTIVE');assert.equal(resumed.connectionStatus,'CONNECTED');assert.equal(createPosts(),creates);
   const b=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:fenced.domain}});assert.equal(b.providerWebhookId,shared);assert.equal(decryptCredentials(other,'managed-domain:'+b.domain,b.encryptedSetup).webhookId,shared);assert.equal(await db.auditEvent.count({where:{workspaceId:other,action:'sending.managed-shared-webhook-reuse-resumed'}}),1);
  });
  await t.test('an existing provider domain is linked only after fresh ownership proof without altering its configuration',async()=>{const providerId=randomUUID();domains.set(providerId,{id:providerId,name:'legacy.example.test',status:'verified',capabilities:{sending:'enabled'},records:[]});const legacy=await good('owner',sp+'/onboarding','POST',{domain:'legacy.example.test'});await reset();const result=await good('owner',sp+'/onboarding/'+legacy.id+'/check','POST',{});const binding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:legacy.domain}});assert.equal(binding.providerDomainId,providerId);assert.equal(result.phase,'DNS_REQUIRED');assert.equal(domains.get(providerId).status,'verified');assert.equal(result.setupComplete,false)});
  await t.test('verified regional duplicate is adopted without any domain POST',async()=>{const name='regional.example.test',verifiedId=randomUUID(),newId=randomUUID();domains.set(newId,{id:newId,name,status:'pending',region:'us-east-1',records:[]});domains.set(verifiedId,{id:verifiedId,name,status:'verified',region:'ap-northeast-1',capabilities:{sending:'enabled'},records:[]});const domain=await good('owner',sp+'/onboarding','POST',{domain:name});await reset();const providerCount=domains.size,before=requests.filter(r=>r.path==='/domains'&&r.method==='POST').length;await good('owner',sp+'/onboarding/'+domain.id+'/check','POST',{});assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}})).providerDomainId,verifiedId);assert.equal(requests.filter(r=>r.path==='/domains'&&r.method==='POST').length,before);assert.equal(domains.size,providerCount)});
  await t.test('ambiguous regional identities never create another provider domain',async()=>{const name='ambiguous.example.test';for(const region of ['us-east-1','ap-northeast-1']){const id=randomUUID();domains.set(id,{id,name,status:'verified',region,records:[]})}const domain=await good('owner',sp+'/onboarding','POST',{domain:name});await reset();const before=requests.length;const data=await good('owner',sp+'/onboarding/'+domain.id+'/check','POST',{});assert.equal(data.state,'SUPPORT_REQUIRED');assert.equal(data.lastError,'PROVIDER_DOMAIN_REQUIRES_SUPPORT');assert.ok(requests.slice(before).every(r=>r.method==='GET'));assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}})).providerDomainId,null)});
  await t.test('foreign provider reference cannot be adopted by a second tenant',async()=>{const name='foreign.example.test',id=randomUUID();domains.set(id,{id,name,status:'verified',records:[]});await db.smtpRelayConnection.create({data:{workspaceId:other,label:'Foreign reference',mode:'RESEND',host:'api.resend.com',port:443,tlsMode:'HTTPS',providerReference:id}});const domain=await good('owner',sp+'/onboarding','POST',{domain:name});await reset();const data=await good('owner',sp+'/onboarding/'+domain.id+'/check','POST',{});assert.equal(data.state,'SUPPORT_REQUIRED');assert.equal(data.lastError,'PROVIDER_BINDING_MISMATCH')});
  await t.test('billing: adopting an existing provider domain needs a Domain Sending plan; nothing is created or adopted without one',async()=>envWith(BILLED,async()=>{
   const providerId=randomUUID(),name='adopt-billing.example.test';domains.set(providerId,{id:providerId,name,status:'verified',capabilities:{sending:'enabled'},records:[]});
   const adopt=await good('owner',sp+'/onboarding','POST',{domain:name});await reset();
   const writes=()=>requests.filter(r=>r.method==='POST').length,w0=writes(),relays0=await db.smtpRelayConnection.count({where:{workspaceId:ws}});
   const refused=await good('owner',sp+'/onboarding/'+adopt.id+'/check','POST',{});
   let binding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}});
   assert.equal(binding.providerDomainId,null,'not adopted');assert.equal(binding.lastError,'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED',JSON.stringify(refused));
   assert.equal(writes(),w0,'no provider write');assert.equal(await db.smtpRelayConnection.count({where:{workspaceId:ws}}),relays0,'no connection');
   const plan=await domainPlan(ws);await reset();
   await good('owner',sp+'/onboarding/'+adopt.id+'/check','POST',{});
   binding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}});assert.equal(binding.providerDomainId,providerId,'adopted with the plan');
   assert.equal(domains.get(providerId).status,'verified','the existing provider domain is not altered');
   await db.subscription.delete({where:{id:plan.id}});
  }));
  await t.test('billing: concurrent onboardings cannot take the same final capacity slot, and in-flight reservations count as used',async()=>{
   const plan=await domainPlan(ws),pacing=setup.onboarding.pauseProvider,budget=setup.onboarding.provider.reserve;
   // The provider pacing (one call per 1.1 s, in pauseProvider and in the provider's own budget) often refuses the second request on its own; it is switched off here so
   // both requests reach the capacity step together and the serialized reservation itself is what is tested.
   setup.onboarding.pauseProvider=async()=>{};setup.onboarding.provider.reserve=async()=>{};
   // A slow account count makes the two capacity steps overlap unless they are serialized.
   countDelay=400;
   try{
    const a=await good('owner',sp+'/onboarding','POST',{domain:'race-a.example.test'}),b=await good('owner',sp+'/onboarding','POST',{domain:'race-b.example.test'});await reset();
    const posts=()=>requests.filter(r=>r.path==='/domains'&&r.method==='POST').length,p0=posts();
    await envWith({...BILLED,RESEND_DOMAIN_CAPACITY:String(domains.size+1)},async()=>{
     const results=await Promise.all([req('owner',sp+'/onboarding/'+a.id+'/check','POST',{}),req('owner',sp+'/onboarding/'+b.id+'/check','POST',{})]);
     assert.ok(results.every(r=>r.status===201),JSON.stringify(results.map(r=>r.status)));
     assert.equal(posts(),p0+1,'exactly one domain created for the one free slot: '+JSON.stringify({size:domains.size,inFlight:await db.managedSendingDomain.findMany({where:{phase:'DOMAIN_IN_FLIGHT'},select:{domain:true,providerDomainId:true}}),race:await db.managedSendingDomain.findMany({where:{domain:{startsWith:'race-'}},select:{domain:true,phase:true,lastError:true}})}));
     const rows=await db.managedSendingDomain.findMany({where:{domain:{in:['race-a.example.test','race-b.example.test']}}});
     assert.equal(rows.filter(x=>x.providerDomainId).length,1);
     const loser=rows.find(x=>!x.providerDomainId);assert.equal(loser.lastError,'DOMAIN_CAPACITY_REACHED');
    });
    // A reservation in flight (created but not yet recorded, its setup lease still live) occupies its slot.
    const loser=(await db.managedSendingDomain.findMany({where:{domain:{in:['race-a.example.test','race-b.example.test']},providerDomainId:null}}))[0];
    await db.managedSendingDomain.update({where:{domain:loser.domain},data:{phase:'DOMAIN_IN_FLIGHT',leaseToken:randomUUID(),leaseUntil:new Date(Date.now()+120000)}});
    const c=await good('owner',sp+'/onboarding','POST',{domain:'race-c.example.test'});await reset();
    await envWith({...BILLED,RESEND_DOMAIN_CAPACITY:String(domains.size+1)},async()=>{
     await good('owner',sp+'/onboarding/'+c.id+'/check','POST',{});
     assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:'race-c.example.test'}})).lastError,'DOMAIN_CAPACITY_REACHED','the in-flight reservation holds the last slot');
    });
    // Unverifiable capacity refuses as well.
    await reset();await envWith({...BILLED,RESEND_DOMAIN_CAPACITY:undefined},async()=>{await good('owner',sp+'/onboarding/'+c.id+'/check','POST',{});assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:'race-c.example.test'}})).lastError,'DOMAIN_CAPACITY_UNVERIFIED');});
    // An abandoned reservation (its setup lease lapsed, e.g. after a crash) frees its slot: the next domain is created.
    await db.managedSendingDomain.update({where:{domain:loser.domain},data:{leaseUntil:new Date(Date.now()-1000)}});
    await reset();const p1=posts();
    await envWith({...BILLED,RESEND_DOMAIN_CAPACITY:String(domains.size+1)},async()=>{
     // Another check holds the capacity step for a moment: this one waits for it (its setup lease was renewed first) and then proceeds.
     const {CAPACITY_LEASE_KEY}=require('../dist/billing/domain-capacity');
     await db.sendRateBucket.create({data:{key:CAPACITY_LEASE_KEY,count:4242,resetAt:new Date(Date.now()+60000)}});
     const pending=req('owner',sp+'/onboarding/'+c.id+'/check','POST',{});
     await new Promise(r=>setTimeout(r,1500));assert.equal(posts(),p1,'nothing submitted while the capacity step is held');
     const open=Number((await db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND xact_start IS NOT NULL AND now()-xact_start > interval '500 milliseconds' AND pid<>pg_backend_pid()`)[0].n);
     assert.equal(open,0,'waiting holds no database transaction');
     await db.sendRateBucket.deleteMany({where:{key:CAPACITY_LEASE_KEY,count:4242}});
     assert.equal((await pending).status,201);
     const row=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:'race-c.example.test'}});
     assert.ok(row.providerDomainId,'created once the expired reservation stopped counting: '+row.lastError);assert.equal(posts(),p1+1);
    });
    await db.managedSendingDomain.update({where:{domain:loser.domain},data:{phase:loser.phase,leaseToken:null,leaseUntil:null}});
   }finally{countDelay=0;setup.onboarding.pauseProvider=pacing;setup.onboarding.provider.reserve=budget;await db.subscription.delete({where:{id:plan.id}})}
  });
  await t.test('simultaneous checks create at most one provider domain',async()=>{const domain=await good('owner',sp+'/onboarding','POST',{domain:'concurrent-new.example.test'});await reset();const before=requests.filter(r=>r.path==='/domains'&&r.method==='POST').length;const results=await Promise.all([req('owner',sp+'/onboarding/'+domain.id+'/check','POST',{}),req('owner',sp+'/onboarding/'+domain.id+'/check','POST',{})]);assert.ok(results.some(r=>r.status===201));assert.ok(results.every(r=>r.status===201||r.status===429||r.status===409));assert.equal(requests.filter(r=>r.path==='/domains'&&r.method==='POST').length,before+1);assert.equal(await db.managedSendingDomain.count({where:{domain:domain.domain,providerDomainId:{not:null}}}),1)});
  await t.test('ambiguous key creation requires reconciliation and never retries automatically',async()=>{const second=await good('owner',sp+'/onboarding','POST',{domain:'second.example.test'});await reset();await good('owner',sp+'/onboarding/'+second.id+'/check','POST',{});await reset();failKey=true;const data=await good('owner',sp+'/onboarding/'+second.id+'/check','POST',{});assert.equal(data.state,'SUPPORT_REQUIRED');assert.equal(data.lastError,'PROVIDER_UNAVAILABLE');const count=requests.length;await reset();await good('owner',sp+'/onboarding/'+second.id+'/check','POST',{});assert.equal(requests.length,count);failKey=false});
  await t.test('provider 429 leaves resumable state without falsely claiming verification',async()=>{const third=await good('owner',sp+'/onboarding','POST',{domain:'third.example.test'});await reset();refuseDomain=true;const data=await good('owner',sp+'/onboarding/'+third.id+'/check','POST',{});assert.equal(data.phase,'OWNERSHIP_REQUIRED');assert.equal(data.lastError,'PROVIDER_RATE_LIMITED');assert.equal(data.setupComplete,false);refuseDomain=false});
  await t.test('ownership rotation during provider discovery stops creation',async()=>{const domain=await good('owner',sp+'/onboarding','POST',{domain:'rotating.example.test'});await reset();const original=setup.onboarding.provider.fetcher,before=requests.filter(r=>r.path==='/domains'&&r.method==='POST').length;setup.onboarding.provider.fetcher=async(url,init)=>{const result=await original(url,init);if(new URL(url).pathname==='/domains'&&init.method==='GET')await db.sendingDomain.update({where:{id:domain.id},data:{status:'PENDING',challengeHash:'rotated-isolated-challenge'}});return result};try{const data=await good('owner',sp+'/onboarding/'+domain.id+'/check','POST',{});assert.equal(data.setupComplete,false);assert.equal(requests.filter(r=>r.path==='/domains'&&r.method==='POST').length,before);assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:domain.domain}})).providerDomainId,null)}finally{setup.onboarding.provider.fetcher=original}});
  await t.test('reconciliation is read-only by default, guarded, atomic, audited and idempotent',async()=>{
   const {reconcileManagedBinding}=require('../dist/sending/managed-domain-reconciliation'),name='reconcile.example.test',originalId=randomUUID();
   const domain=await good('owner',sp+'/onboarding','POST',{domain:name});await reset();await good('owner',sp+'/onboarding/'+domain.id+'/check','POST',{});
   const d=await db.sendingDomain.findUniqueOrThrow({where:{id:domain.id}});let b=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}});
   const proof={domain:name,workspaceId:ws,challengeHash:d.challengeHash,expectedUpdatedAt:b.updatedAt.toISOString(),owned:true,providerDnsMatches:true,checkedAt:Date.now(),original:{id:originalId,name,status:'verified',capabilities:{sending:'enabled'},records:[]},incorrect:{id:b.providerDomainId,name,status:'pending'}};
   assert.equal((await reconcileManagedBinding(db,proof)).changed,false);assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}})).providerDomainId,b.providerDomainId);
   await assert.rejects(()=>reconcileManagedBinding(db,{...proof,owned:false},true));await assert.rejects(()=>reconcileManagedBinding(db,{...proof,expectedUpdatedAt:new Date(0).toISOString()},true));
   await db.managedSendingDomain.update({where:{domain:name},data:{encryptedSetup:'isolated-checkpoint'}});await assert.rejects(()=>reconcileManagedBinding(db,proof,true));await db.managedSendingDomain.update({where:{domain:name},data:{encryptedSetup:null}});b=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}});proof.expectedUpdatedAt=b.updatedAt.toISOString();
   const foreign=await db.smtpRelayConnection.create({data:{workspaceId:other,label:'Isolated conflict',mode:'RESEND',host:'api.resend.com',port:443,tlsMode:'HTTPS',providerReference:originalId}});await assert.rejects(()=>reconcileManagedBinding(db,proof,true));await db.smtpRelayConnection.delete({where:{id:foreign.id}});
   const noAudit={$transaction:(fn,options)=>db.$transaction(tx=>fn(new Proxy(tx,{get:(target,key)=>key==='auditEvent'?{create:async()=>{throw Error('Isolated audit failure')}}:Reflect.get(target,key)})),options)};await assert.rejects(()=>reconcileManagedBinding(noAudit,proof,true));assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}})).providerDomainId,proof.incorrect.id);
   assert.equal((await reconcileManagedBinding(db,proof,true)).changed,true);assert.equal((await reconcileManagedBinding(db,proof,true)).alreadyApplied,true);assert.equal(await db.auditEvent.count({where:{workspaceId:ws,action:'managed-domain-reconciled',metadata:{path:['domain'],equals:name}}}),1);assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}})).providerDomainId,originalId);
  });
  await t.test('ambiguous webhook creation retains encrypted scoped key and blocks blind retries',async()=>{await db.managedSendingDomain.deleteMany();/* Phase 7C (K-S4): the shared webhook now survives binding deletion in its dedicated record; clear it to model "no shared webhook anywhere". */await db.platformWebhookSecret.deleteMany();await db.sendRateBucket.deleteMany({where:{key:'managed-shared-webhook'}});hooks.clear();const fourth=await good('owner',sp+'/onboarding','POST',{domain:'fourth.example.test'});await reset();await good('owner',sp+'/onboarding/'+fourth.id+'/check','POST',{});await reset();failHook=true;const data=await good('owner',sp+'/onboarding/'+fourth.id+'/check','POST',{});assert.equal(data.state,'SUPPORT_REQUIRED');const count=requests.length;await reset();await good('owner',sp+'/onboarding/'+fourth.id+'/check','POST',{});assert.equal(requests.length,count);failHook=false});
 }finally{await app.close();const admin=new PrismaClient();await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);await admin.$disconnect()}
});
