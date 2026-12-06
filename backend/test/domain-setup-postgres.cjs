// Phase 7B: guided domain setup against isolated PostgreSQL with a mocked provider and
// a fake TXT resolver. No real DNS, no provider account, no email. Covers the new
// status fields, separate readiness flags, freshness, tenant isolation, SPF guidance,
// new-domain validation, and regressions for existing SMTP, managed, previously
// verified and incomplete domains (rows never re-validated or rewritten by reads).
require('./local-qa-only.cjs');require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('phase 7B guided domain setup uses isolated PostgreSQL, a mocked provider and a fake resolver only',{timeout:240000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='domain_setup_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migrated=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migrated.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_platform_management_key',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',CAMPAIGN_SENDING_SUSPENDED:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000'});
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{hash}=require('../dist/sending/security');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
 let owned=true,providerVerified=false,txtRows={},txtCalls=[];const cookies={},domains=new Map(),hooks=new Map();
 setup.inspect=async()=>({owned,spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
 setup.onboarding.discover=async()=>({id:'other',name:'Your DNS provider',url:null,automaticAvailable:false,method:'GUIDED',nameservers:[]});
 // Read-only fake resolver: records every lookup so the test proves only TXT reads happen.
 setup.onboarding.txt=async name=>{txtCalls.push(name);if(txtRows[name]==='FAIL')throw Error('DNS_UNAVAILABLE');return txtRows[name]||[]};
 const providerRecords=()=>[{type:'TXT',name:'resend._domainkey',value:'published-test-public-key',record:'DKIM'},{type:'TXT',name:'send',value:'v=spf1 include:amazonses.com ~all',record:'SPF'},{type:'MX',name:'send',value:'feedback-smtp.example.test',priority:10,record:'SPF'}];
 const view=d=>({...d,status:providerVerified?'verified':'pending',records:d.records.map(r=>({...r,status:providerVerified?'verified':'pending'}))});
 setup.onboarding.provider.fetcher=async(url,init)=>{
  assert.equal(new URL(url).origin,'https://api.resend.com');assert.equal(init.redirect,'error');const p=new URL(url).pathname,b=init.body?JSON.parse(init.body):null;
  if(p==='/webhooks'&&init.method==='GET')return Response.json({data:[...hooks.values()],has_more:false});
  if(p==='/domains'&&init.method==='GET')return Response.json({data:[...domains.values()],has_more:false});
  if(p==='/domains'&&init.method==='POST'){const id=randomUUID();domains.set(id,{id,name:b.name,status:'pending',capabilities:{sending:'enabled'},records:providerRecords()});return Response.json(view(domains.get(id)))}
  if(p.endsWith('/verify'))return Response.json({object:'domain',id:p.split('/')[2]});
  if(p.startsWith('/domains/'))return Response.json(view(domains.get(p.split('/')[2])));
  if(p==='/api-keys')return Response.json({id:randomUUID(),token:'re_isolated_domain_sending_key_'+b.domain_id.replaceAll('-','')});
  if(p==='/webhooks'){const hook={id:randomUUID(),signing_secret:'whsec_'+Buffer.alloc(32,9).toString('base64'),endpoint:b.endpoint,events:b.events,status:'enabled'};hooks.set(hook.id,hook);return Response.json(hook)}
  throw Error('Unexpected provider fixture operation '+p);
 };
 setup.resend.fetcher=async(url,init)=>{const p=new URL(url).pathname;if(p.startsWith('/domains/'))return Response.json(view(domains.get(p.split('/')[2])));if(p.startsWith('/webhooks/'))return Response.json(hooks.get(p.split('/')[2]));throw Error('No email may be sent in this suite: '+p)};
 async function req(actor,route,method='GET',body){const r=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});if(r.headers.get('set-cookie'))cookies[actor]=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:(r.headers.get('content-type')||'').includes('json')?await r.json():await r.text()}}
 async function good(...args){const r=await req(...args);assert.ok(r.status<300,'Expected success: '+r.status+' '+JSON.stringify(r.data));return r.data}
 async function reset(){await db.sendRateBucket.updateMany({where:{OR:[{key:{startsWith:'managed-'}},{key:{startsWith:'relay-test:'}},{key:{startsWith:'sending-api:'}},{key:{startsWith:'domain-check:'}}]},data:{resetAt:new Date(0)}})}
 const holdRow=async()=>{const r=await db.platformSendingControl.findUnique({where:{id:'global'}});return JSON.stringify(r?{suspended:r.suspended,reason:r.reason}:null)};
 const snapshot=async id=>{const r=await db.sendingDomain.findUniqueOrThrow({where:{id}});return JSON.stringify(r)};
 let ws,other,sp,osp,me,d;
 try{
  await register(app,good,'owner',{email:'setup-owner@example.test',password:'IsolatedSetup!123',name:'Setup owner'});ws=(await good('owner','/workspaces','POST',{name:'Guided setup A'})).workspace.id;sp='/workspaces/'+ws+'/sending';
  await register(app,good,'other',{email:'setup-other@example.test',password:'IsolatedSetup!123',name:'Other owner'});other=(await good('other','/workspaces','POST',{name:'Guided setup B'})).workspace.id;osp='/workspaces/'+other+'/sending';
  me=(await good('owner','/auth/me')).user.id;
  const holdsBefore={env:process.env.CAMPAIGN_SENDING_SUSPENDED,row:await holdRow()};

  await t.test('new-domain validation rejects public suffixes, free-mail and pasted emails/URLs on both entry points and creates nothing',async()=>{
   for(const [domain,code] of [['gmail.com','DOMAIN_FREEMAIL'],['news.gmail.com','DOMAIN_FREEMAIL'],['hotmail.co.uk','DOMAIN_FREEMAIL'],['co.uk','DOMAIN_PUBLIC_SUFFIX'],['github.io','DOMAIN_PUBLIC_SUFFIX'],['hello@company.example.test','DOMAIN_LOOKS_LIKE_EMAIL'],['https://company.example.test/','DOMAIN_LOOKS_LIKE_URL'],['not a domain','DOMAIN_INVALID']]){
    await reset();const r=await req('owner',sp+'/onboarding','POST',{domain});assert.equal(r.status,400,domain);assert.equal(r.data.code,code,domain);assert.ok(!JSON.stringify(r.data).includes('stack'));
   }
   const plain=await req('owner',sp+'/domains','POST',{domain:'yahoo.fr'});assert.equal(plain.status,400);assert.equal(plain.data.code,'DOMAIN_FREEMAIL');
   assert.equal(await db.sendingDomain.count(),0);
  });

  await t.test('a fresh reservation returns the new fields with nothing authenticated or ready',async()=>{
   await reset();d=await good('owner',sp+'/onboarding','POST',{domain:'news.company.example.test'});
   assert.equal(d.status,'PENDING');assert.equal(d.lastCheckedAt,null);assert.equal(d.domainAuthenticated,false);assert.equal(d.readyToSend,false);assert.equal(d.setupComplete,false);assert.equal(d.stage,'NEEDS_ACTION');assert.equal(d.managed,false);
   assert.deepEqual(d.records.map(r=>r.key),['ownership','dmarc']);assert.equal(d.records[0].host,'_campaignos.news.company.example.test');assert.equal(d.checks.ownership.code,'NOT_CHECKED_YET');
   assert.ok(d.blockers.every(b=>['domain','sender','platform'].includes(b.group)&&typeof b.code==='string'&&typeof b.message==='string'));
   assert.ok(d.blockers.some(b=>b.code==='OWNERSHIP_NOT_VERIFIED'));assert.ok(d.blockers.some(b=>b.code==='SENDING_PAUSED_PLATFORM'));
   // Resuming the same domain is idempotent and returns the same reservation.
   await reset();assert.equal((await good('owner',sp+'/onboarding','POST',{domain:'News.Company.Example.Test.'})).id,d.id);
  });

  await t.test('provider records pending: waiting-for-DNS grouping, SPF host looked up read-only, merge guidance for an existing SPF',async()=>{
   txtRows={'send.news.company.example.test':['v=spf1 include:_spf.google.com ~all','unrelated-verification=1']};
   await reset();let s=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});
   assert.equal(s.phase,'DNS_REQUIRED');assert.equal(s.managed,true);assert.ok(s.lastCheckedAt);assert.equal(s.checkFresh,true);
   assert.deepEqual(txtCalls,['send.news.company.example.test']);
   assert.equal(s.spf.length,1);assert.equal(s.spf[0].host,'send.news.company.example.test');assert.equal(s.spf[0].classification,'SPF_MERGE_REQUIRED');assert.deepEqual(s.spf[0].existing,['v=spf1 include:_spf.google.com ~all']);
   assert.deepEqual(s.spf[0].suggestion,{ok:true,value:'v=spf1 include:_spf.google.com include:amazonses.com ~all',added:['include:amazonses.com']});
   const spfKey=s.records.find(r=>r.type==='TXT'&&r.value.startsWith('v=spf1')).key,dkimKey=s.records.find(r=>r.purpose==='DKIM').key;
   assert.deepEqual(s.checks[spfKey],{group:'needs_fixing',code:'SPF_MERGE_REQUIRED'});assert.deepEqual(s.checks[dkimKey],{group:'waiting',code:'PROVIDER_PENDING'});
   assert.equal(s.domainAuthenticated,false);assert.equal(s.stage,'NEEDS_ACTION');
   // Two SPF records at the host are a configuration error with no suggested value.
   txtRows={'send.news.company.example.test':['v=spf1 include:a.example ~all','v=spf1 include:b.example ~all']};
   await reset();s=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(s.spf[0].classification,'SPF_MULTIPLE');assert.equal(s.spf[0].suggestion.ok,false);
   // A failed lookup never blocks the check and is not reported as a configuration error.
   txtRows={'send.news.company.example.test':'FAIL'};
   await reset();s=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(s.spf[0].classification,'SPF_INCONCLUSIVE');assert.deepEqual(s.checks[spfKey],{group:'waiting',code:'PROVIDER_PENDING'});assert.equal(s.stage,'WAITING_FOR_DNS');
   txtRows={};await reset();s=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});assert.equal(s.spf[0].classification,'SPF_NOT_FOUND');
   const row=await db.sendingDomain.findUniqueOrThrow({where:{id:d.id}});assert.equal(row.dnsEvidence.owned,true);assert.ok(Array.isArray(row.dnsEvidence.spfHosts));
  });

  await t.test('provider verified: Domain Authenticated is true while both holds keep Ready to Send false',async()=>{
   providerVerified=true;txtRows={'send.news.company.example.test':['v=spf1 include:amazonses.com ~all']};
   await reset();let s=await good('owner',sp+'/onboarding/'+d.id+'/check','POST',{});
   assert.equal(s.phase,'ACTIVE');assert.equal(s.connectionStatus,'CONNECTED');assert.equal(s.spf[0].classification,'SPF_OK');
   assert.equal(s.domainAuthenticated,true);assert.equal(s.readyToSend,false);assert.equal(s.setupComplete,false);assert.equal(s.stage,'AUTHENTICATED_NEEDS_SENDER');
   assert.deepEqual(s.blockers.filter(b=>b.group==='domain'),[]);
   assert.ok(s.blockers.some(b=>b.code==='MAILBOX_NOT_CONFIRMED'&&b.group==='sender'));assert.ok(s.blockers.some(b=>b.code==='SENDING_PAUSED_PLATFORM'));assert.ok(s.blockers.some(b=>b.code==='WORKSPACE_NOT_AUTHORIZED'));
   // A confirmed mailbox (written directly; no email is sent) still leaves sending paused.
   await setup.updateSettings(ws,me,{smtpEnabled:true,authorized:true});await require('./phase7c-fixtures.cjs').platformApproved(db,ws);
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:s.relayId}});
   await db.senderAddress.create({data:{workspaceId:ws,sendingDomainId:d.id,relayId:relay.id,email:'hello@news.company.example.test',displayName:'QA',postalAddress:'1 Test Street',verificationStatus:'MAILBOX_CONFIRMED',verifiedAt:new Date(),confirmedRelayVersion:relay.version}});
   s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.domainAuthenticated,true);assert.equal(s.readyToSend,false);assert.equal(s.stage,'AUTHENTICATED_SENDING_PAUSED');assert.deepEqual(s.blockers.map(b=>b.code),['SENDING_PAUSED_PLATFORM']);
   // The database hold alone also pauses (environment hold lifted in-process only, then restored).
   await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true},update:{suspended:true}});
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{
    s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.readyToSend,false);assert.equal(s.stage,'AUTHENTICATED_SENDING_PAUSED');
    await db.platformSendingControl.update({where:{id:'global'},data:{suspended:false}});
    s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.readyToSend,true);assert.equal(s.setupComplete,true);assert.equal(s.stage,'READY_TO_SEND');assert.equal(s.state,'SETUP_COMPLETE');
    await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{suspended:true}});
    s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.readyToSend,false);assert.deepEqual(s.blockers.map(b=>b.code),['SENDING_PAUSED_WORKSPACE']);
    await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{suspended:false}});
   }finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';if(holdsBefore.row==='null')await db.platformSendingControl.deleteMany({where:{id:'global'}});else{const r=JSON.parse(holdsBefore.row);await db.platformSendingControl.update({where:{id:'global'},data:{suspended:r.suspended,reason:r.reason}})}}
   assert.equal(process.env.CAMPAIGN_SENDING_SUSPENDED,holdsBefore.env);assert.equal(await holdRow(),holdsBefore.row);
  });

  await t.test('freshness: stale DNS checks and stale connection tests stop displaying authenticated, without any write on read',async()=>{
   const original=await db.sendingDomain.findUniqueOrThrow({where:{id:d.id}});
   await db.sendingDomain.update({where:{id:d.id},data:{lastCheckedAt:new Date(Date.now()-2*3600000)}});
   const before=await snapshot(d.id);let s=await good('owner',sp+'/onboarding/'+d.id);
   assert.equal(s.domainAuthenticated,false);assert.equal(s.readyToSend,false);assert.equal(s.checkFresh,false);assert.equal(s.stage,'NEEDS_FRESH_CHECK');assert.ok(s.blockers.some(b=>b.code==='CHECK_STALE'));
   assert.equal(await snapshot(d.id),before,'status reads never rewrite the domain');
   const list=(await good('owner',sp+'/domains')).items;const card=list.find(x=>x.id===d.id);assert.equal(card.setup.domainAuthenticated,false);assert.equal(card.setup.stage,'NEEDS_FRESH_CHECK');
   await db.sendingDomain.update({where:{id:d.id},data:{lastCheckedAt:original.lastCheckedAt}});
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:s.relayId}});
   await db.smtpRelayConnection.update({where:{id:relay.id},data:{lastSuccessAt:new Date(Date.now()-25*3600000)}});
   s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.domainAuthenticated,false);assert.ok(s.blockers.some(b=>b.code==='CONNECTION_NOT_VERIFIED'));
   await db.smtpRelayConnection.update({where:{id:relay.id},data:{lastSuccessAt:relay.lastSuccessAt}});
   // A rotated ownership challenge is not authenticated even with fresh timestamps.
   await db.sendingDomain.update({where:{id:d.id},data:{ownershipToken:'campaignos-domain-verification=rotated'}});
   s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.domainAuthenticated,false);assert.ok(s.blockers.some(b=>b.code==='OWNERSHIP_CHALLENGE_CHANGED'));
   await db.sendingDomain.update({where:{id:d.id},data:{ownershipToken:original.ownershipToken}});
   s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.domainAuthenticated,true);
  });

  await t.test('tenant isolation: another workspace cannot read, check or make this domain ready, and vice versa',async()=>{
   assert.equal((await req('other',osp+'/onboarding/'+d.id)).status,404);
   await reset();assert.equal((await req('other',osp+'/onboarding/'+d.id+'/check','POST',{})).status,404);
   assert.equal((await req('other',sp+'/onboarding/'+d.id)).status,403);
   await reset();const taken=await req('other',osp+'/onboarding','POST',{domain:'news.company.example.test'});assert.equal(taken.status,409);
   assert.ok(!(await good('other',osp+'/domains')).items.some(x=>x.domain===d.domain));
   // Workspace B is authorised and unpaused; workspace A is not authorised. A must not become ready.
   await setup.updateSettings(other,(await good('other','/auth/me')).user.id,{smtpEnabled:true,authorized:true});await require('./phase7c-fixtures.cjs').platformApproved(db,other);
   await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{smtpEnabled:false}});
   let s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.readyToSend,false);assert.ok(s.blockers.some(b=>b.code==='WORKSPACE_NOT_AUTHORIZED'));
   await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{smtpEnabled:true}});
   // A binding pointed at another workspace's connection (tampered row) is ignored, fail closed.
   const binding=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}});
   const foreign=await db.smtpRelayConnection.create({data:{workspaceId:other,label:'B relay',host:'api.resend.com',port:443,tlsMode:'HTTPS',mode:'RESEND',status:'CONNECTED',enabled:true,testedVersion:1,lastSuccessAt:new Date(),allowedDomains:[d.domain],providerReference:binding.providerDomainId,webhookProvider:'resend'}});
   try{
    // The schema itself refuses binding A to B's connection (composite foreign key).
    await assert.rejects(()=>db.managedSendingDomain.update({where:{domain:d.domain},data:{relayId:foreign.id}}),e=>e.code==='P2003');
    // B's connection naming A's domain neither changes A's assessment nor appears for A.
    s=await good('owner',sp+'/onboarding/'+d.id);assert.equal(s.relayId,binding.relayId);assert.equal(s.domainAuthenticated,true);
    const smtpView=(await good('owner',sp+'/domains')).items.find(x=>x.id===d.id);assert.ok(!smtpView.authentication.connections.some(c=>c.relayId===foreign.id));
   }finally{await db.smtpRelayConnection.delete({where:{id:foreign.id}})}
   // A sender row of workspace B for this domain cannot exist (composite foreign key).
   await assert.rejects(()=>db.senderAddress.create({data:{workspaceId:other,sendingDomainId:d.id,relayId:binding.relayId,email:'x@news.company.example.test',displayName:'X',verificationStatus:'MAILBOX_CONFIRMED',verifiedAt:new Date(),confirmedRelayVersion:1}}));
  });

  await t.test('regression: existing SMTP domain keeps its behaviour and is assessed with SMTP rules; reads never modify it',async()=>{
   const token='campaignos-domain-verification=smtp-fixture';
   const smtp=await db.sendingDomain.create({data:{workspaceId:ws,domain:'smtp.company.example.test',dkimSelector:'s1',ownershipToken:token,challengeHash:hash(token),status:'VERIFIED',dnsVerifiedAt:new Date(),lastCheckedAt:new Date(),spfStatus:'PUBLISHED_NOT_EVALUATED',dkimStatus:'KEY_PUBLISHED',dmarcStatus:'POLICY_PUBLISHED',dnsEvidence:{owned:true}}});
   const relay=await db.smtpRelayConnection.create({data:{workspaceId:ws,label:'SMTP',host:'smtp.relay.example.test',port:587,tlsMode:'STARTTLS',mode:'SMTP',status:'CONNECTED',enabled:true,testedVersion:1,lastSuccessAt:new Date(),allowedDomains:[smtp.domain],providerReference:'relay-account',dkimAttested:true}});
   const before=await snapshot(smtp.id);
   let card=(await good('owner',sp+'/domains')).items.find(x=>x.id===smtp.id);
   assert.equal(card.setup.managed,false);assert.equal(card.setup.domainAuthenticated,true);assert.equal(card.setup.readyToSend,false);assert.equal(card.setup.stage,'AUTHENTICATED_NEEDS_SENDER');
   assert.ok(card.authentication.connections.some(c=>c.relayId===relay.id),'existing authentication field preserved');
   const s=await good('owner',sp+'/onboarding/'+smtp.id);assert.equal(s.managed,false);assert.equal(s.domainAuthenticated,true);assert.equal(s.checks.spf.code,'SPF_FOUND');assert.equal(s.checks.dkim.code,'DKIM_FOUND');assert.ok(!s.blockers.some(b=>b.code==='METHOD_NOT_ENABLED'));
   await db.smtpRelayConnection.update({where:{id:relay.id},data:{dkimAttested:false}});
   card=(await good('owner',sp+'/domains')).items.find(x=>x.id===smtp.id);assert.equal(card.setup.domainAuthenticated,false);
   assert.equal(await snapshot(smtp.id),before,'SMTP domain row unchanged by Phase 7B reads');
   assert.equal(await db.managedSendingDomain.count({where:{domain:smtp.domain}}),0,'no managed binding created for an SMTP domain');
  });

  await t.test('regression: previously verified and legacy rows are shown, never re-validated or rewritten',async()=>{
   const token='campaignos-domain-verification=legacy';
   // A row created before Phase 7B under a name the new policy would refuse, last checked days ago.
   const legacy=await db.sendingDomain.create({data:{workspaceId:ws,domain:'old.vercel.app',dkimSelector:'resend',ownershipToken:token,challengeHash:hash(token),status:'VERIFIED',dnsVerifiedAt:new Date(Date.now()-3*86400000),lastCheckedAt:new Date(Date.now()-3*86400000),spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',dnsEvidence:{owned:true}}});
   const before=await snapshot(legacy.id);
   await reset();const resumed=await good('owner',sp+'/onboarding','POST',{domain:'old.vercel.app'});assert.equal(resumed.id,legacy.id,'existing reservation resumes; policy applies to new domains only');
   assert.equal(resumed.domainAuthenticated,false);assert.equal(resumed.stage,'NEEDS_FRESH_CHECK');assert.ok(resumed.blockers.some(b=>b.code==='CHECK_STALE'));
   const card=(await good('owner',sp+'/domains')).items.find(x=>x.id===legacy.id);assert.equal(card.status,'VERIFIED');assert.equal(card.setup.domainAuthenticated,false);
   assert.equal(await snapshot(legacy.id),before);
   // A legacy row with no challenge is never authenticated.
   const bare=await db.sendingDomain.create({data:{workspaceId:ws,domain:'bare.company.example.test',dkimSelector:'default',status:'VERIFIED',dnsVerifiedAt:new Date(),lastCheckedAt:new Date(),dmarcStatus:'POLICY_PUBLISHED',dnsEvidence:{owned:true}}});
   const bareCard=(await good('owner',sp+'/domains')).items.find(x=>x.id===bare.id);assert.equal(bareCard.setup.domainAuthenticated,false);
  });

  await t.test('regression: incomplete and suspended configurations',async()=>{
   await reset();const pending=await good('owner',sp+'/onboarding','POST',{domain:'pending.company.example.test'});
   owned=false;await reset();let s=await good('owner',sp+'/onboarding/'+pending.id+'/check','POST',{});owned=true;
   assert.equal(s.state,'SETUP_REQUIRED');assert.equal(s.domainAuthenticated,false);assert.equal(s.stage,'WAITING_FOR_DNS');assert.equal(s.checks.ownership.code,'OWNERSHIP_NOT_VISIBLE');
   await db.sendingDomain.update({where:{id:pending.id},data:{disabledAt:new Date(),status:'SUSPENDED'}});
   const card=(await good('owner',sp+'/domains')).items.find(x=>x.id===pending.id);assert.equal(card.setup.stage,'SUSPENDED');assert.equal(card.setup.domainAuthenticated,false);
   assert.equal((await req('owner',sp+'/onboarding/'+pending.id)).status,404,'disabled domains stay out of guided setup');
  });

  await t.test('Phase 7D: received test-message headers are evaluated, summarised without raw headers, tenant-scoped and kept across DNS checks',async()=>{
   const before=await db.sendingDomain.findUniqueOrThrow({where:{id:d.id}}),route=sp+'/domains/'+d.id+'/received-message-check';
   const headers=['Authentication-Results: mx.mailbox.example; dkim=pass header.d='+d.domain+'; spf=pass smtp.mailfrom=bounces.provider.example; dmarc=pass header.from='+d.domain,'From: News <news@'+d.domain+'>','To: owner@mailbox.example','Subject: private subject line','','private body'].join(String.fromCharCode(13,10));
   assert.equal((await req('other','/workspaces/'+other+'/sending/domains/'+d.id+'/received-message-check','POST',{headers})).status,404);
   assert.equal((await req('other',route,'POST',{headers})).status,403);
   const r=await good('owner',route,'POST',{headers});assert.equal(r.verdict,'PASS');assert.equal(r.source,'USER_SUPPLIED_HEADERS');
   const after=await db.sendingDomain.findUniqueOrThrow({where:{id:d.id}});assert.equal(after.status,before.status);assert.equal(after.dnsVerifiedAt?.getTime(),before.dnsVerifiedAt?.getTime());assert.equal(after.dnsEvidence.receivedMessage.verdict,'PASS');assert.ok(!JSON.stringify(after.dnsEvidence).includes('private'));
   assert.ok(await db.auditEvent.findFirst({where:{workspaceId:ws,action:'sending.domain-received-message-checked'}}));
   assert.equal((await req('owner',route,'POST',{headers})).status,429);
   await db.sendRateBucket.updateMany({where:{key:{startsWith:'received-message-check:'}},data:{resetAt:new Date(0)}});assert.equal((await req('owner',route,'POST',{headers:'not headers'})).status,400);assert.equal((await req('owner',route,'POST',{headers,extra:1})).status,400);
   await setup.verifyDomain(ws,d.id,undefined,false);assert.equal((await db.sendingDomain.findUniqueOrThrow({where:{id:d.id}})).dnsEvidence.receivedMessage.verdict,'PASS');
  });
  await t.test('holds and sending configuration untouched by every setup read and check',async()=>{
   assert.equal(process.env.CAMPAIGN_SENDING_SUSPENDED,'true');assert.equal(await holdRow(),holdsBefore.row);
   assert.equal(await db.campaignRecipient.count(),0);assert.equal(await db.campaignSendJob.count(),0);
  });
 }finally{await app.close();const admin=new PrismaClient();await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);await admin.$disconnect()}
});
