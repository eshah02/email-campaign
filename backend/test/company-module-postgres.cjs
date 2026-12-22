require('./local-qa-only.cjs');require('reflect-metadata');
// Company Campaign Sending (Phase A) isolated database suite. Disposable PostgreSQL schema only;
// no provider, DNS or email traffic. Extended by every Phase A part.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('Company Campaign Sending uses an isolated database only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='company_module_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{COMPANY_MODULE_ENABLED:'true',ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_platform_management_key',CAMPAIGN_SENDING_SUSPENDED:'true',SENDER_CONFIRMATION_DURING_SUSPENSION:'true',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false'});
 for(const k of ['SENDER_GRANTS_ENFORCED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS','AUTH_TRUST_PROXY_HOPS'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database);app.get(SendingService).stopPolling();
 // A2 fakes: no DNS or provider traffic leaves the process.
 const {SendingSetupService}=require('../dist/sending/sending-setup.service'),setup=app.get(SendingSetupService),{randomUUID}=require('node:crypto');
 let owned=false,providerVerified=false;const confirmations=[];const providerDomains=new Map(),hooks=new Map();
 setup.inspect=async()=>({owned,spfStatus:'MISSING',dkimStatus:'MISSING',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
 setup.onboarding.discover=async()=>({id:'cloudflare',name:'Cloudflare',url:'https://dash.cloudflare.com/',automaticAvailable:false,method:'GUIDED',nameservers:[]});
 const providerView=d=>({...d,status:providerVerified?'verified':'pending',records:d.records.map(r=>({...r,status:providerVerified?'verified':'pending'}))});
 setup.onboarding.provider.fetcher=async(url,init)=>{
  assert.equal(new URL(url).origin,'https://api.resend.com');const p=new URL(url).pathname,b=init.body?JSON.parse(init.body):null;
  if(p==='/webhooks'&&init.method==='GET')return Response.json({data:[...hooks.values()],has_more:false});
  if(p==='/domains'&&init.method==='GET')return Response.json({data:[...providerDomains.values()],has_more:false});
  if(p==='/domains'&&init.method==='POST'){const id=randomUUID();providerDomains.set(id,{id,name:b.name,status:'pending',capabilities:{sending:'enabled'},records:[{type:'TXT',name:'resend._domainkey',value:'published-test-public-key',record:'DKIM',status:'pending'}]});return Response.json(providerDomains.get(id))}
  if(p.endsWith('/verify'))return Response.json({object:'domain',id:p.split('/')[2]});
  if(p.startsWith('/domains/'))return Response.json(providerView(providerDomains.get(p.split('/')[2])));
  if(p==='/api-keys')return Response.json({id:randomUUID(),token:'re_isolated_domain_sending_key_'+b.domain_id.replaceAll('-','')});
  if(p==='/webhooks'){const hook={id:randomUUID(),signing_secret:'whsec_'+Buffer.alloc(32,9).toString('base64'),endpoint:b.endpoint,events:b.events,status:'enabled'};hooks.set(hook.id,hook);return Response.json(hook)}
  throw Error('Unexpected provider fixture operation '+init.method+' '+p);
 };
 setup.resend.fetcher=async(url,init)=>{const p=new URL(url).pathname;if(p.startsWith('/domains/'))return Response.json(providerView(providerDomains.get(p.split('/')[2])));if(p.startsWith('/webhooks/'))return Response.json(hooks.get(p.split('/')[2]));const b=JSON.parse(init.body);if(p==='/emails'&&b.tags?.[0]?.value==='sender_confirmation'){confirmations.push(new URL(b.text.match(/https:\/\/\S+/)[0]));return Response.json({id:randomUUID()})}throw Error('No campaign email is sent in the company suite')};
 const cookies={};
 async function request(actor,route,method='GET',body,headers={}){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 const resetLimits=()=>db.sendRateBucket.deleteMany({});
 const userId=async email=>(await db.user.findUniqueOrThrow({where:{email}})).id;
 const pw='CompanyModule!123';
 try{
  await register(app,good,'owner',{email:'co-owner@example.test',password:pw,name:'Company owner'});
  await register(app,good,'employee',{email:'co-employee@example.test',password:pw,name:'Company employee'});
  await register(app,good,'outsider',{email:'co-outsider@example.test',password:pw,name:'Outsider'});
  await register(app,good,'staff',{email:'co-staff@example.test',password:pw,name:'Platform staff'});
  const ownerId=await userId('co-owner@example.test'),employeeId=await userId('co-employee@example.test'),staffId=await userId('co-staff@example.test');
  process.env.PLATFORM_ADMIN_USER_IDS=staffId;
  let company,individual;

  await t.test('A1: the tab context, the module switch and company creation',async()=>{
   process.env.COMPANY_MODULE_ENABLED='false';
   assert.deepEqual(await good('owner','/company/context'),{enabled:false,isPlatformStaff:false,onSale:false,canCreateDirectly:false,companies:[],pending:[]});
   const off=await request('owner','/company','POST',{name:'Acme'});assert.equal(off.status,503);assert.equal(off.data.code,'COMPANY_MODULE_DISABLED');
   process.env.COMPANY_MODULE_ENABLED='true';
   assert.equal((await request('owner','/company','POST',{name:'Acme',plan:'free'})).status,400,'unknown fields are rejected');
   assert.equal((await request('owner','/company','POST',{name:'  '})).status,400);
   assert.equal((await request('owner','/company','POST',{name:'Acme',website:'javascript:alert(1)'})).status,400);
   const foreign=await request('owner','/company','POST',{name:'Acme'},{Origin:'https://evil.example'});assert.equal(foreign.status,403,'writes from another site are refused');
   const created=await good('owner','/company','POST',{name:'Acme Ltd',website:'https://acme.example',postalAddress:'1 Main Street, Springfield',defaultReplyTo:'Hello@Acme.example'});
   company=created.company;assert.equal(company.role,'OWNER');assert.equal(company.access.active,false);
   const row=await db.workspace.findUniqueOrThrow({where:{id:company.id},include:{companyProfile:true,companyPolicy:true,members:true}});
   assert.equal(row.kind,'COMPANY');assert.equal(row.companyProfile.defaultReplyTo,'hello@acme.example');assert.equal(row.companyPolicy.defaultCanSend,true,'D-C3');assert.equal(row.companyPolicy.defaultRequiresApproval,false,'D-C3');assert.deepEqual(row.members.map(m=>[m.userId,m.role]),[[ownerId,'OWNER']]);
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.created',actorUserId:ownerId}}),1);
   const ctx=await good('owner','/company/context');assert.equal(ctx.enabled,true);assert.deepEqual(ctx.companies.map(c=>[c.id,c.role,c.access.active]),[[company.id,'OWNER',false]]);
   assert.deepEqual((await good('outsider','/company/context')).companies,[],'non-members see no companies');
   individual=(await good('owner','/workspaces','POST',{name:'Personal'})).workspace;
   const list=await good('owner','/workspaces');assert.deepEqual(list.map(m=>[m.workspace.id,m.workspace.kind]).sort(),[[company.id,'COMPANY'],[individual.id,'INDIVIDUAL']].sort(),'the workspace list reports the kind so the regular switcher can hide companies');
  });

  await t.test('A1: company detail and profile are member-scoped, admin-only to edit and versioned',async()=>{
   const detail=await good('owner','/company/'+company.id);assert.equal(detail.me.isOwner,true);assert.equal(detail.profile.version,1);assert.equal(detail.counts.members,1);
   for(const actor of ['outsider','staff']){const r=await request(actor,'/company/'+company.id);assert.equal(r.status,404,'non-members get not-found');}
   assert.equal((await request('owner','/company/'+individual.id)).status,404,'an individual workspace is not a company');
   assert.equal((await request('owner','/company/not-a-uuid')).status,404);
   await db.membership.create({data:{workspaceId:company.id,userId:employeeId,role:'CAMPAIGN_MANAGER'}});
   const emp=await good('employee','/company/'+company.id);assert.equal(emp.me.role,'CAMPAIGN_MANAGER');assert.equal(emp.counts,undefined);assert.equal(emp.profile.postalAddress,undefined,'employees see only the public profile');
   const denied=await request('employee','/company/'+company.id+'/profile','PATCH',{legalName:'Hacked',version:1});assert.equal(denied.status,403);assert.equal(denied.data.code,'COMPANY_ADMIN_REQUIRED');
   assert.equal((await request('owner','/company/'+company.id+'/profile','PATCH',{legalName:'Acme Limited'})).status,409,'a version is required');
   const updated=await good('owner','/company/'+company.id+'/profile','PATCH',{name:'Acme',legalName:'Acme Limited',version:1});assert.equal(updated.company.name,'Acme');assert.equal(updated.profile.legalName,'Acme Limited');assert.equal(updated.profile.version,2);
   const stale=await request('owner','/company/'+company.id+'/profile','PATCH',{legalName:'Old tab',version:1});assert.equal(stale.status,409);assert.equal(stale.data.code,'VERSION_CONFLICT');
   const audit=await db.auditEvent.findFirstOrThrow({where:{workspaceId:company.id,action:'company.profile.updated'}});assert.deepEqual(audit.metadata.fields.sort(),['legalName','name']);
   await db.membership.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{status:'SUSPENDED'}});
   assert.equal((await request('employee','/company/'+company.id)).status,404,'suspended members lose access');
   await db.membership.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{status:'ACTIVE'}});
  });

  await t.test('A1: legacy workspace routes are closed to company workspaces for every role; individual workspaces are unchanged',async()=>{
   const routes=[['GET',''],['GET','/members'],['GET','/summary'],['GET','/contacts'],['GET','/segments'],['GET','/campaigns'],['GET','/sending/domains'],['GET','/sending/settings'],['GET','/automations'],['GET','/experiments'],['GET','/verification/jobs'],['POST','/invitations'],['POST','/contacts'],['POST','/segments'],['POST','/campaigns'],['POST','/sending/domains']];
   for(const actor of ['owner','employee','outsider'])for(const [method,suffix] of routes){
    const r=await request(actor,'/workspaces/'+company.id+suffix,method,method==='POST'?{}:undefined);
    assert.equal(r.status,404,actor+' '+method+' '+suffix+' -> '+r.status);assert.equal(r.data.code,'COMPANY_WORKSPACE_ROUTE');
   }
   const encoded=await request('owner','/workspaces/'+encodeURIComponent(company.id).toUpperCase()+'/summary');assert.notEqual(encoded.status,200,'case variants never reach a company workspace');
   assert.equal((await request('owner','/workspaces/'+individual.id)).status,200);
   assert.equal((await request('owner','/workspaces/'+individual.id+'/summary')).status,200);
   assert.equal((await request('owner','/workspaces/'+individual.id+'/campaigns')).status,200);
  });

  await t.test('A1: platform staff grant and revoke early access; nobody else can',async()=>{
   for(const actor of ['owner','employee','outsider']){const r=await request(actor,'/platform/company-grants','POST',{companyId:company.id,reason:'pilot customer'});assert.equal(r.status,403);assert.equal(r.data.code,'PLATFORM_ADMIN_REQUIRED');assert.equal((await request(actor,'/platform/company-grants')).status,403);}
   assert.equal((await request('staff','/platform/company-grants','POST',{companyId:company.id})).status,400,'a reason is required');
   assert.equal((await request('staff','/platform/company-grants','POST',{companyId:company.id,reason:'pilot customer',days:91})).status,400,'at most 90 days');
   assert.equal((await request('staff','/platform/company-grants','POST',{companyId:company.id,reason:'pilot customer',maxDomains:4})).status,400,'at most 3 domains');
   assert.equal((await request('staff','/platform/company-grants','POST',{companyId:company.id,reason:'pilot customer',features:['billing.free']})).status,400);
   const notCompany=await request('staff','/platform/company-grants','POST',{companyId:individual.id,reason:'pilot customer'});assert.equal(notCompany.status,409);assert.equal(notCompany.data.code,'NOT_A_COMPANY');
   await resetLimits();
   const {grant}=await good('staff','/platform/company-grants','POST',{companyId:company.id,reason:'Named pilot: Acme',days:30,monthlySendLimit:5000});
   assert.equal(grant.maxDomains,3);assert.equal(grant.features.length,6);assert.ok(new Date(grant.expiresAt)-Date.now()>29*86400000&&new Date(grant.expiresAt)-Date.now()<=30*86400000);
   const again=await request('staff','/platform/company-grants','POST',{companyId:company.id,reason:'Second grant'});assert.equal(again.status,409);assert.equal(again.data.code,'GRANT_ACTIVE');
   const ctx=(await good('employee','/company/context')).companies.find(c=>c.id===company.id);assert.equal(ctx.access.active,true);assert.equal(ctx.access.source,'INTERNAL_PREVIEW');assert.equal(ctx.access.monthlySendLimit,5000);assert.equal(ctx.access.reason,undefined,'members never see the staff reason');
   const listed=await good('staff','/platform/company-grants?companyId='+company.id);assert.equal(listed.grants.length,1);assert.equal(listed.grants[0].active,true);assert.equal(listed.grants[0].reason,'Named pilot: Acme');
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.preview.granted',actorUserId:staffId}}),1);
   assert.equal(await db.platformAuditEvent.count({where:{action:'company.preview.granted',actorUserId:staffId}}),1);
   assert.equal(await db.subscription?.count?.({where:{workspaceId:company.id}})??0,0,'early access never creates a subscription');
   assert.equal((await request('staff','/platform/company-grants/'+grant.id+'/revoke','POST',{})).status,400,'a revoke reason is required');
   await good('staff','/platform/company-grants/'+grant.id+'/revoke','POST',{reason:'Pilot ended'});
   const twice=await request('staff','/platform/company-grants/'+grant.id+'/revoke','POST',{reason:'Pilot ended'});assert.equal(twice.status,409);
   assert.equal((await good('owner','/company/'+company.id)).access.active,false,'revocation takes effect immediately');
   assert.equal(await db.platformAuditEvent.count({where:{action:'company.preview.revoked'}}),1);
   const expired=await db.companyEntitlementGrant.create({data:{workspaceId:company.id,features:['company.access'],grantedBy:staffId,reason:'expired fixture',startsAt:new Date(Date.now()-2*86400000),expiresAt:new Date(Date.now()-86400000)}});
   assert.equal((await good('owner','/company/'+company.id)).access.active,false,'expired grants give no access');
   await db.companyEntitlementGrant.delete({where:{id:expired.id}});
   await resetLimits();
  });

  await t.test('A1: database constraints back the API rules',async()=>{
   await assert.rejects(db.companyEntitlementGrant.create({data:{workspaceId:company.id,grantedBy:staffId,reason:'bad window',startsAt:new Date(),expiresAt:new Date(Date.now()-1000)}}));
   await assert.rejects(db.companyEntitlementGrant.create({data:{workspaceId:company.id,source:'FREE',grantedBy:staffId,reason:'bad source',expiresAt:new Date(Date.now()+1000)}}));
   await assert.rejects(db.campaign.create({data:{workspaceId:company.id,name:'x',subject:'x',visibility:'PUBLIC'}}));
   assert.equal((await db.campaign.create({data:{workspaceId:individual.id,name:'Legacy',subject:'Hi'}})).visibility,'COMPANY','existing rows keep the previous behaviour');
  });

  await t.test('A2: Domain Connection is admin-only, plan-gated and walks add → ownership → records → connected',async()=>{
   const dp='/company/'+company.id+'/domains';
   await resetLimits();
   const locked=await good('owner',dp);assert.equal(locked.canAdd,false);assert.deepEqual(locked.domains,[]);
   const noPlan=await request('owner',dp,'POST',{domain:'mail.acme.example.test'});assert.equal(noPlan.status,403);assert.equal(noPlan.data.code,'COMPANY_PLAN_REQUIRED');
   await good('staff','/platform/company-grants','POST',{companyId:company.id,reason:'A2 domain tests',days:7,maxDomains:2});
   for(const [m,r,b] of [['GET',dp],['POST',dp,{domain:'x.example.test'}],['POST','/company/'+company.id+'/sending-permission',{confirm:true}]]){const e=await request('employee',r,m,b);assert.equal(e.status,403,m+' '+r);assert.equal(e.data.code,'COMPANY_ADMIN_REQUIRED');}
   assert.equal((await request('owner',dp,'POST',{domain:'mail.acme.example.test',provider:'gmail'})).status,400,'only a domain can be supplied (no other sending provider)');
   let d=await good('owner',dp,'POST',{domain:'mail.acme.example.test'});
   assert.equal(d.status,'NOT_STARTED');assert.equal(d.usable,false);assert.equal(d.provider.name,'Cloudflare');
   const ownership=d.records.find(r=>r.key==='ownership');assert.equal(ownership.type,'TXT');assert.equal(ownership.host,'_campaignos.mail.acme.example.test');assert.match(ownership.value,/^campaignos-domain-verification=/);
   assert.deepEqual(d.steps.map(x=>[x.key,x.state]),[['ownership','waiting'],['email','locked'],['policy','waiting'],['connected','waiting']]);
   assert.match(d.itInstructions,/Cloudflare/);assert.ok(d.itInstructions.includes(ownership.value),'IT instructions include the record');
   assert.deepEqual(d.companyItems.map(x=>x.code).sort(),['PLATFORM_APPROVAL_REQUIRED','SENDING_PAUSED_PLATFORM','WORKSPACE_NOT_AUTHORIZED']);
   for(const item of d.companyItems)assert.ok(item.title&&item.detail&&item.fix);
   assert.equal(d.technical.stage,'NEEDS_ACTION','the technical details panel keeps the engine codes');
   assert.equal((await request('owner','/company/'+company.id+'/sending-permission','POST',{})).status,400);
   const allowed=await good('owner','/company/'+company.id+'/sending-permission','POST',{confirm:true});assert.ok(!allowed.companyItems.some(x=>x.code==='WORKSPACE_NOT_AUTHORIZED'));
   d=await good('owner',dp+'/'+d.id+'/check','POST');assert.equal(d.steps[0].state,'waiting');assert.equal(d.steps[0].explanation.title,'Ownership record not found yet');assert.ok(['WAITING','ACTION_NEEDED'].includes(d.status));
   owned=true;await resetLimits();
   d=await good('owner',dp+'/'+d.id+'/check','POST');assert.equal(d.steps[0].state,'done');assert.ok(d.records.some(r=>r.key.startsWith('provider-')),'the email records appear after ownership');assert.equal(d.steps[1].state,'waiting');assert.equal(d.usable,false);
   providerVerified=true;
   for(let i=0;i<4&&!d.usable;i++){await resetLimits();d=await good('owner',dp+'/'+d.id+'/check','POST');}
   assert.equal(d.status,'CONNECTED',JSON.stringify(d.technical));assert.equal(d.usable,true);assert.deepEqual(d.steps.map(x=>x.state),['done','done','done','done']);assert.deepEqual(d.problems,[]);
   const list=await good('owner',dp);assert.deepEqual(list.domains.map(x=>[x.domain,x.status,x.usable]),[['mail.acme.example.test','CONNECTED',true]]);assert.deepEqual(list.limits,{maxDomains:2,used:1});
   const sender=await db.senderAddress.create({data:{workspaceId:company.id,email:'news@mail.acme.example.test',sendingDomainId:d.id}});
   const inUse=await request('owner',dp+'/'+d.id+'/disconnect','POST');assert.equal(inUse.status,409);assert.equal(inUse.data.code,'DOMAIN_IN_USE');
   await db.senderAddress.update({where:{id:sender.id},data:{disabledAt:new Date()}});
   const off=await good('owner',dp+'/'+d.id+'/disconnect','POST');assert.equal(off.status,'DISCONNECTED');
   assert.equal((await request('owner',dp+'/'+d.id+'/check','POST')).status,409);
   await good('owner',dp,'POST',{domain:'news.acme.example.test'});
   await resetLimits();
   assert.equal((await good('owner',dp+'/'+d.id+'/reconnect','POST')).status!=='DISCONNECTED',true);
   // Security review L1: reconnecting and adding share one guard, so they cannot pass the limit check together.
   assert.equal((await request('owner',dp,'POST',{domain:'third.acme.example.test'})).status,429,'an add right after a reconnect waits its turn');
   await resetLimits();
   const full=await request('owner',dp,'POST',{domain:'third.acme.example.test'});assert.equal(full.status,409);assert.equal(full.data.code,'DOMAIN_LIMIT_REACHED');
   const other=(await good('outsider','/company','POST',{name:'Outsider Co'})).company;
   assert.equal((await request('outsider','/company/'+other.id+'/domains/'+d.id)).status,404,'another company never sees this domain');
   assert.equal((await request('outsider','/company/'+company.id+'/domains/'+d.id)).status,404);
   for(const action of ['company.domain.added','company.domain.checked','company.domain.disconnected','company.domain.reconnected','company.sending.allowed'])assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action,actorUserId:ownerId}}),action);
   await resetLimits();
  });

  await t.test('A3: sender addresses on connected domains, mailbox confirmation, per-employee assignment and the engine rule',async()=>{
   const ap='/company/'+company.id+'/addresses',dp='/company/'+company.id+'/domains';
   await resetLimits();
   assert.deepEqual(await good('employee',ap),{addresses:[]});
   const denied=await request('employee',ap,'POST',{localPart:'x',domainId:company.id,kind:'SHARED',sharedReason:'Marketing team inbox'});assert.equal(denied.status,403);assert.equal(denied.data.code,'COMPANY_ADMIN_REQUIRED');
   const domain=(await good('owner',dp)).domains.find(d=>d.domain==='mail.acme.example.test');
   let d=await good('owner',dp+'/'+domain.id+'/check','POST');for(let i=0;i<3&&!d.usable;i++){await resetLimits();d=await good('owner',dp+'/'+domain.id+'/check','POST');}assert.equal(d.usable,true,JSON.stringify(d.technical));
   let list=await good('owner',ap);assert.equal(list.canCreate,true);assert.deepEqual(list.connectedDomains.map(x=>x.domain),['mail.acme.example.test']);assert.ok(list.people.some(p=>p.userId===employeeId&&p.role==='CAMPAIGN_MANAGER'));assert.equal(list.hasPostalAddress,true);
   assert.equal((await request('owner',ap,'POST',{localPart:'news',domainId:domain.id,kind:'SHARED'})).status,400,'a shared address needs a reason');
   assert.equal((await request('owner',ap,'POST',{localPart:'bad address',domainId:domain.id,kind:'SHARED',sharedReason:'Marketing team inbox'})).status,400);
   const news2=await request('owner',ap,'POST',{localPart:'news',domainId:(await good('owner',dp)).domains.find(x=>x.domain==='news.acme.example.test').id,kind:'SHARED',sharedReason:'Marketing team inbox'});assert.equal(news2.status,409);assert.equal(news2.data.code,'DOMAIN_NOT_CONNECTED','addresses only on connected domains');
   const dup=await request('owner',ap,'POST',{localPart:'news',domainId:domain.id,kind:'SHARED',sharedReason:'Marketing team inbox'});assert.equal(dup.status,409);assert.equal(dup.data.code,'ADDRESS_EXISTS');
   const shared=await good('owner',ap,'POST',{localPart:'hello',domainId:domain.id,displayName:'Acme News',kind:'SHARED',sharedReason:'Marketing team inbox, managed by Jane'});
   assert.equal(shared.email,'hello@mail.acme.example.test');assert.equal(shared.kind,'SHARED');assert.equal(shared.status,'NEEDS_CONFIRMATION');assert.equal(shared.replyTo,'hello@acme.example');
   assert.equal((await request('owner',ap+'/'+shared.id+'/assign','POST',{userId:employeeId})).status,409,'an unconfirmed address cannot be assigned');
   /* Automatic approval (owner decision 2026-12-22): the domain verified in Resend approved the company without a manual step, audited. */const auto=await db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:company.id}});assert.ok(auto.platformApprovedAt,'approved automatically');assert.equal(auto.platformApprovedBy,'AUTOMATIC');assert.equal((await db.auditEvent.count({where:{workspaceId:company.id,action:'sending.platform.approved'}})),1);
   await db.workspaceSendingSetting.update({where:{workspaceId:company.id},data:{platformApprovedAt:new Date(),platformApprovedBy:staffId}});
   await resetLimits();
   const sent=await good('owner',ap+'/'+shared.id+'/send-confirmation','POST');assert.equal(sent.status,'WAITING_FOR_CONFIRMATION');assert.equal(sent.confirmationSent,true);
   const link=confirmations.pop();assert.equal(link.pathname,'/api/public/sender-confirmation');
   const confirmed=await fetch(base+'/api/public/sender-confirmation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:link.searchParams.get('token')})});assert.equal(confirmed.status,201);
   assert.equal((await good('owner',ap)).addresses.find(a=>a.id===shared.id).status,'READY');
   assert.equal((await good('employee',ap)).addresses.length,0,'employees only see addresses given to them');
   const assigned=await good('owner',ap+'/'+shared.id+'/assign','POST',{userId:employeeId});assert.deepEqual(assigned.assigned.map(a=>a.userId),[employeeId]);
   let mine=await good('employee',ap);assert.deepEqual(mine.addresses.map(a=>[a.email,a.usable]),[['hello@mail.acme.example.test',true]]);assert.equal(mine.addresses[0].assigned,undefined,'employees do not see who else has an address');assert.equal(mine.people,undefined);
   const {senderAuthorizationIssues}=require('../dist/sending/sender-authorization');
   const relay=(await db.senderAddress.findUniqueOrThrow({where:{id:shared.id}})).relayId;
   assert.deepEqual(await senderAuthorizationIssues(db,{workspaceId:company.id,senderId:shared.id,relayId:relay,actorUserId:employeeId,mode:'RESEND',sender:{email:shared.email}}),[],'the sending engine authorizes the employee for an assigned company address');
   assert.deepEqual(await senderAuthorizationIssues(db,{workspaceId:company.id,senderId:shared.id,relayId:relay,actorUserId:ownerId,mode:'RESEND',sender:{email:shared.email}}),['SENDER_NOT_AUTHORIZED_FOR_ACTOR'],'admins also need the address assigned to them');
   const personal=await good('owner',ap,'POST',{localPart:'jane',domainId:domain.id,kind:'PERSONAL',ownerUserId:employeeId});assert.equal(personal.kind,'PERSONAL');assert.equal(personal.owner.userId,employeeId);
   mine=await good('employee',ap);assert.equal(mine.addresses.find(a=>a.id===personal.id).waitingForMe,true);
   await resetLimits();await good('owner',ap+'/'+personal.id+'/send-confirmation','POST');
   const plink=confirmations.pop();assert.equal(plink.pathname,'/api/public/personal-mailbox-confirmation');
   const byAdmin=await request('owner','/sending/personal-mailbox-confirmation','POST',{token:plink.searchParams.get('token')},{Accept:'application/json'});assert.ok(byAdmin.status>=400,'an admin cannot confirm an employee mailbox');
   const byOwner=await request('employee','/sending/personal-mailbox-confirmation','POST',{token:plink.searchParams.get('token')},{Accept:'application/json'});assert.ok(byOwner.status<300,JSON.stringify(byOwner.data));
   assert.equal((await request('owner',ap+'/'+personal.id+'/assign','POST',{userId:ownerId})).status,409,'a personal address belongs to one employee');
   await good('owner',ap+'/'+personal.id+'/assign','POST',{userId:employeeId});
   mine=await good('employee',ap);assert.deepEqual(mine.addresses.map(a=>[a.email,a.usable]).sort(),[['hello@mail.acme.example.test',true],['jane@mail.acme.example.test',true]]);
   await good('owner',ap+'/'+shared.id+'/unassign','POST',{userId:employeeId});
   assert.equal((await request('owner',ap+'/'+shared.id+'/unassign','POST',{userId:employeeId})).status,404);
   mine=await good('employee',ap);assert.deepEqual(mine.addresses.map(a=>a.email),['jane@mail.acme.example.test']);
   const off=await good('owner',ap+'/'+shared.id+'/disable','POST');assert.equal(off.status,'OFF');
   assert.equal((await request('owner',ap+'/'+shared.id+'/disable','POST')).status,409);
   const blocked=await request('owner',dp+'/'+domain.id+'/disconnect','POST');assert.equal(blocked.status,409,'the personal address keeps the domain in use');
   const other=(await good('outsider','/company/context')).companies[0];await resetLimits();await good('staff','/platform/company-grants','POST',{companyId:other.id,reason:'Isolation fixture',days:1});
   assert.equal((await request('outsider','/company/'+other.id+'/addresses/'+shared.id+'/assign','POST',{userId:employeeId})).status,404,'another company cannot touch this address');
   for(const action of ['company.address.created','company.address.confirmation_sent','company.address.assigned','company.address.unassigned','company.address.disabled'])assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action,actorUserId:ownerId}}),action);
   await resetLimits();
  });

  await t.test('A4: employees, invitations with permissions, OD-14, removal with reassignment, policies and the activity feed',async()=>{
   const cp='/company/'+company.id,ap=cp+'/addresses';
   await resetLimits();
   assert.equal((await request('employee',cp+'/employees')).status,403,'employees cannot see the people screen');
   assert.equal((await request('outsider',cp+'/employees')).status,404,'other companies get nothing');
   await db.companyEntitlementGrant.updateMany({where:{workspaceId:company.id,revokedAt:null},data:{dailySendLimit:1000,monthlySendLimit:20000}});
   // Policies & limits: company limits stay within the plan, versioned.
   let pol=await good('owner',cp+'/policy');assert.equal(pol.policy.defaultCanSend,true,'D-C3');assert.equal(pol.policy.defaultRequiresApproval,false,'D-C3');assert.equal(pol.access.dailySendLimit,1000);
   const above=await request('owner',cp+'/policy','PATCH',{companyDailyLimit:2000,version:pol.policy.version});assert.equal(above.status,400);
   pol=await good('owner',cp+'/policy','PATCH',{companyDailyLimit:500,companyMonthlyLimit:10000,version:pol.policy.version});assert.equal(pol.policy.companyDailyLimit,500);
   assert.equal((await request('owner',cp+'/policy','PATCH',{defaultCanSend:true,version:pol.policy.version-1})).status,409,'stale policy edits are refused');
   assert.equal((await request('employee',cp+'/policy','PATCH',{defaultCanSend:true,version:pol.policy.version})).status,403);
   // A shared, confirmed address to hand out with the invitation.
   const domain=(await good('owner',cp+'/domains')).domains.find(d=>d.domain==='mail.acme.example.test');
   const team=await good('owner',ap,'POST',{localPart:'team',domainId:domain.id,kind:'SHARED',sharedReason:'Sales team shared inbox'});
   await resetLimits();await good('owner',ap+'/'+team.id+'/send-confirmation','POST');
   const tl=confirmations.pop();assert.equal((await fetch(base+'/api/public/sender-confirmation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:tl.searchParams.get('token')})})).status,201);
   const hello=(await good('owner',ap)).addresses.find(a=>a.email==='hello@mail.acme.example.test');
   // Invitations.
   assert.equal((await request('owner',cp+'/invitations','POST',{email:'not-an-email'})).status,400);
   assert.equal((await request('owner',cp+'/invitations','POST',{email:'co-newhire@example.test',role:'OWNER'})).status,400);
   assert.equal((await request('owner',cp+'/invitations','POST',{email:'co-newhire@example.test',dailyQuota:600})).status,400,'a personal quota cannot exceed the company limit');
   const offAddr=await request('owner',cp+'/invitations','POST',{email:'co-newhire@example.test',addressIds:[hello.id]});assert.equal(offAddr.status,409);assert.equal(offAddr.data.code,'ADDRESS_NOT_AVAILABLE');
   const member=await request('owner',cp+'/invitations','POST',{email:'co-employee@example.test'});assert.equal(member.status,409);assert.equal(member.data.code,'ALREADY_MEMBER');
   const inv=await good('owner',cp+'/invitations','POST',{email:'Co-NewHire@example.test',canSend:true,requiresApproval:false,dailyQuota:100,addressIds:[team.id]});
   assert.equal(inv.email,'co-newhire@example.test');assert.equal(inv.role,'CAMPAIGN_MANAGER');assert.deepEqual(inv.permissions,{canSend:true,requiresApproval:false,canSchedule:true,canImportRecipients:true,dailyQuota:100,monthlyQuota:null,addresses:1});assert.ok(inv.developmentInviteToken);
   const again=await request('owner',cp+'/invitations','POST',{email:'co-newhire@example.test'});assert.equal(again.status,409);assert.equal(again.data.code,'ALREADY_INVITED');
   let people=await good('owner',cp+'/employees');assert.deepEqual(people.invitations.map(i=>[i.email,i.role,i.permissions.addresses]),[['co-newhire@example.test','CAMPAIGN_MANAGER',1]]);assert.equal(people.seatsUsed,3);
   await register(app,good,'newhire',{email:'co-newhire@example.test',password:pw,name:'New Hire'});const newhireId=await userId('co-newhire@example.test');
   assert.equal((await request('employee','/invitations/accept','POST',{token:inv.developmentInviteToken})).status,400,'only the invited person can accept');
   const accepted=await good('newhire','/invitations/accept','POST',{token:inv.developmentInviteToken});assert.equal(accepted.kind,'COMPANY');assert.equal(accepted.workspaceId,company.id);
   const settings=await db.companyMemberSettings.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:newhireId}}});
   assert.deepEqual([settings.canSend,settings.requiresApproval,settings.dailyQuota,settings.monthlyQuota],[true,false,100,null],'the invitation terms become the employee settings');
   assert.ok(await db.senderGrant.findFirst({where:{workspaceId:company.id,userId:newhireId,senderAddressId:team.id,revokedAt:null}}),'the invited address is given on joining');
   assert.deepEqual((await good('newhire',ap)).addresses.map(a=>[a.email,a.usable]),[['team@mail.acme.example.test',true]]);
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.employee.addresses_applied',actorUserId:newhireId}}),1);
   // Employees cannot change their own (or anyone's) settings.
   assert.equal((await request('newhire',cp+'/employees/'+newhireId+'/permissions','PATCH',{dailyQuota:500,version:settings.version})).status,403);
   assert.equal((await request('newhire',cp+'/employees')).status,403);
   // Permission edits: within limits, versioned.
   assert.equal((await request('owner',cp+'/employees/'+newhireId+'/permissions','PATCH',{dailyQuota:501,version:settings.version})).status,400);
   let p=await good('owner',cp+'/employees/'+newhireId+'/permissions','PATCH',{canSchedule:false,dailyQuota:200,version:settings.version});assert.equal(p.permissions.canSchedule,false);assert.equal(p.permissions.dailyQuota,200);
   assert.equal((await request('owner',cp+'/employees/'+newhireId+'/permissions','PATCH',{canSend:false,version:settings.version})).status,409,'stale permission edits are refused');
   assert.equal((await request('owner',cp+'/employees/'+ownerId+'/permissions','PATCH',{canSend:false})).status,403,'nobody changes their own access');
   // OD-14: an admin manages employees, but only the owner manages admins.
   await resetLimits();
   const adminInv=await good('owner',cp+'/invitations','POST',{email:'co-admin@example.test',role:'ADMIN'});assert.equal(adminInv.permissions.canSend,false);
   await register(app,good,'admin',{email:'co-admin@example.test',password:pw,name:'Company admin'});const adminId=await userId('co-admin@example.test');
   await good('admin','/invitations/accept','POST',{token:adminInv.developmentInviteToken});
   assert.equal(await db.companyMemberSettings.count({where:{workspaceId:company.id,userId:adminId}}),0,'admins have no employee settings');
   const adminInvites=await request('admin',cp+'/invitations','POST',{email:'co-admin2@example.test',role:'ADMIN'});assert.equal(adminInvites.status,403);assert.equal(adminInvites.data.code,'OWNER_REQUIRED');
   const promote=await request('admin',cp+'/employees/'+newhireId+'/role','POST',{role:'ADMIN'});assert.equal(promote.status,403);assert.equal(promote.data.code,'OWNER_REQUIRED');
   assert.equal((await request('admin',cp+'/employees/'+ownerId+'/suspend','POST')).status,403,'an admin cannot suspend the owner');
   assert.equal((await request('admin',cp+'/employees/'+adminId+'/suspend','POST')).status,403,'nobody suspends themselves');
   const viaAdmin=await good('admin',cp+'/employees/'+employeeId+'/permissions','PATCH',{canSend:true});assert.equal(viaAdmin.permissions.canSend,true,'an admin can set an employee without settings');assert.equal(viaAdmin.permissions.requiresApproval,false,'D-C3 fallback: no approval unless an admin asks for it');
   const suspended=await good('admin',cp+'/employees/'+employeeId+'/suspend','POST');assert.equal(suspended.status,'SUSPENDED');
   assert.equal((await request('admin',cp+'/employees/'+employeeId+'/suspend','POST')).status,409);
   assert.equal((await good('admin',cp+'/employees/'+employeeId+'/reactivate','POST')).status,'ACTIVE');
   const listAsAdmin=await good('admin',cp+'/employees');assert.equal(listAsAdmin.people.find(x=>x.userId===ownerId).manageable,false);assert.equal(listAsAdmin.people.find(x=>x.userId===employeeId).manageable,true);
   const demoted=await good('owner',cp+'/employees/'+adminId+'/role','POST',{role:'EMPLOYEE'});assert.equal(demoted.role,'CAMPAIGN_MANAGER','the old name EMPLOYEE is still accepted');assert.equal(demoted.permissions.canSend,pol.policy.defaultCanSend,'a demoted admin starts from the company defaults');
   assert.equal((await request('admin',cp+'/employees')).status,403,'the demoted admin lost admin access');
   const lastOwner=await request('owner',cp+'/employees/'+ownerId+'/role','POST',{role:'EMPLOYEE'});assert.equal(lastOwner.status,403);
   // Removal moves campaigns and recipient lists to another member.
   const camp=await db.campaign.create({data:{workspaceId:company.id,name:'Spring offer',subject:'Hello',ownerUserId:newhireId}});
   const seg=await db.segment.create({data:{workspaceId:company.id,name:'Spring list',ownerUserId:newhireId}});
   assert.equal((await request('owner',cp+'/employees/'+newhireId+'/remove','POST',{})).status,400,'removal needs confirmation');
   assert.equal((await request('owner',cp+'/employees/'+newhireId+'/remove','POST',{confirm:true,reassignTo:newhireId})).status,400);
   assert.equal((await request('owner',cp+'/employees/'+newhireId+'/remove','POST',{confirm:true,reassignTo:company.id})).status,400,'work goes only to a member');
   // D-C6: this person shares their contacts, so removal moves them (the locked path is C16 in company-phase-c).
   await good('newhire',cp+'/contacts/sharing','POST',{shared:true});
   const removed=await good('owner',cp+'/employees/'+newhireId+'/remove','POST',{confirm:true,reassignTo:employeeId});assert.deepEqual([removed.campaigns,removed.lists,removed.reassignedTo],[1,1,employeeId]);
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:camp.id}})).ownerUserId,employeeId);assert.equal((await db.segment.findUniqueOrThrow({where:{id:seg.id}})).ownerUserId,employeeId);
   assert.equal(await db.membership.count({where:{workspaceId:company.id,userId:newhireId}}),0);
   assert.equal(await db.senderGrant.count({where:{workspaceId:company.id,userId:newhireId,revokedAt:null}}),0,'a removed person keeps no address access');
   assert.equal((await request('newhire',cp+'/employees')).status,404);
   // People limit (members + open invitations) and cancelling an invitation.
   await resetLimits();
   people=await good('owner',cp+'/employees');await db.companyEntitlementGrant.updateMany({where:{workspaceId:company.id,revokedAt:null},data:{maxEmployees:people.seatsUsed+1}});
   const last=await good('owner',cp+'/invitations','POST',{email:'co-seat@example.test'});
   const full=await request('owner',cp+'/invitations','POST',{email:'co-seat2@example.test'});assert.equal(full.status,409);assert.equal(full.data.code,'PEOPLE_LIMIT_REACHED');
   await good('owner',cp+'/invitations/'+last.id+'/cancel','POST');
   assert.equal((await request('owner',cp+'/invitations/'+last.id+'/cancel','POST')).status,409);
   assert.equal((await request('employee','/invitations/accept','POST',{token:last.developmentInviteToken})).status,400,'a cancelled invitation cannot be used');
   await good('owner',cp+'/invitations','POST',{email:'co-seat2@example.test'});
   await db.companyEntitlementGrant.updateMany({where:{workspaceId:company.id,revokedAt:null},data:{maxEmployees:25}});
   // Activity feed: plain sentences, admins only.
   assert.equal((await request('employee',cp+'/activity')).status,403);
   const feed=(await good('owner',cp+'/activity')).items.map(i=>i.text);
   assert.ok(feed.includes('New Hire joined the company as a campaign manager.'),feed.join('\n'));
   assert.ok(feed.some(x=>/^Company owner removed New Hire and moved their campaigns, lists and contacts to Company employee\.$/.test(x)),feed.join('\n'));
   assert.ok(feed.includes('Company admin suspended Company employee.'));
   assert.ok(feed.every(x=>!/company\.[a-z]|undefined|null|EDITOR|workspace/i.test(x)),'no technical words in the feed');
   for(const action of ['company.employee.invited','company.employee.permissions_changed','company.employee.role_changed','company.employee.removed','company.employee.invitation_cancelled','company.policy.updated'])assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action}}),action);
   await resetLimits();
  });

  await t.test('A5: company campaigns and lists with visibility, approvals, the engine company rule and company limits',async()=>{
   const cp='/company/'+company.id,adminId=await userId('co-admin@example.test');
   await resetLimits();
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{canSend:true,requiresApproval:true,canSchedule:true,dailyQuota:null,monthlyQuota:null}});
   const addrs=(await good('owner',cp+'/addresses')).addresses,jane=addrs.find(a=>a.email==='jane@mail.acme.example.test'),team=addrs.find(a=>a.email==='team@mail.acme.example.test');
   // Drafts: employee campaigns are private by default (OD-3).
   let d=await good('employee',cp+'/campaigns','POST',{name:'Winter news'});
   assert.equal(d.visibility,'PRIVATE');assert.equal(d.owner.userId,employeeId);assert.equal(d.mine,true);assert.equal(d.status,'DRAFT');assert.equal(d.statusText,'Draft');
   assert.deepEqual([d.rights.canEdit,d.rights.canApprove,d.rights.needsAdminApproval],[true,false,true]);
   assert.equal(d.senderName,(await db.companyProfile.findUniqueOrThrow({where:{workspaceId:company.id}})).legalName,'the sender name starts as the legal company name');
   assert.equal((await request('admin',cp+'/campaigns/'+d.id)).status,404,'another employee cannot see a private campaign');
   assert.ok(!(await good('admin',cp+'/campaigns')).campaigns.some(x=>x.id===d.id));
   assert.ok((await good('owner',cp+'/campaigns')).campaigns.some(x=>x.id===d.id&&x.owner.userId===employeeId),'admins see every campaign');
   assert.equal((await request('outsider',cp+'/campaigns')).status,404);
   // Editor options: an employee only sees their own addresses.
   const opts=await good('employee',cp+'/campaign-options');assert.deepEqual(opts.addresses.map(a=>a.email),['jane@mail.acme.example.test']);
   // Lists: always private to their creator and limited to the creator's own contacts.
   const list=await good('employee',cp+'/lists','POST',{name:'Winter list'});assert.equal(list.visibility,'PRIVATE');assert.equal(list.mine,true);assert.equal(list.kind,'MANUAL');assert.equal(list.canShare,false);
   assert.equal((await request('employee',cp+'/lists','POST',{name:'Bad',kind:'TAG'})).status,400);
   const empShare=await request('employee',cp+'/lists','POST',{name:'Shared by employee',visibility:'COMPANY'});assert.equal(empShare.status,403,'employees cannot share lists');assert.equal(empShare.data.code,'COMPANY_ADMIN_REQUIRED');
   assert.equal((await request('employee',cp+'/lists/'+list.id+'/visibility','POST',{visibility:'COMPANY'})).status,403);
   assert.ok(!(await good('admin',cp+'/lists')).lists.some(l=>l.id===list.id),'another employee cannot see a private list');
   assert.ok(!(await good('owner',cp+'/lists')).lists.some(l=>l.id===list.id),'R-14 / D-C2: neither the Owner nor admins see an employee’s private list unless the employee shares');
   let ownerList=await good('owner',cp+'/lists','POST',{name:'Everyone',kind:'ALL'});assert.equal(ownerList.visibility,'PRIVATE','admin lists start private too');assert.equal(ownerList.kind,'ALL');
   const notOwn=await request('owner',cp+'/lists/'+list.id+'/visibility','POST',{visibility:'COMPANY'});assert.equal(notOwn.status,404,'an admin cannot share (or even find) an employee’s private list');
   ownerList=await good('owner',cp+'/lists/'+ownerList.id+'/visibility','POST',{visibility:'COMPANY'});assert.equal(ownerList.visibility,'COMPANY');
   assert.ok((await good('admin',cp+'/lists')).lists.some(l=>l.id===ownerList.id),'company lists are visible to employees');
   assert.equal((await request('admin',cp+'/lists/'+ownerList.id+'/visibility','POST',{visibility:'PRIVATE'})).status,403);
   // Editing.
   const notMine=await request('employee',cp+'/campaigns/'+d.id,'PATCH',{senderAddressId:team.id,version:d.version});assert.equal(notMine.status,403);assert.equal(notMine.data.code,'SENDER_NOT_YOURS');
   const hidden=await request('admin',cp+'/campaigns/'+d.id,'PATCH',{subject:'x',version:d.version});assert.equal(hidden.status,404);
   d=await good('employee',cp+'/campaigns/'+d.id,'PATCH',{subject:'Winter is here',heading:'Hello {{first_name}}',message:'Our winter offer is live.',senderAddressId:jane.id,segmentId:list.id,version:d.version});
   assert.deepEqual([d.subject,d.heading,d.message,d.senderAddressId,d.segmentId],['Winter is here','Hello {{first_name}}','Our winter offer is live.',jane.id,list.id]);
   const stale=await request('employee',cp+'/campaigns/'+d.id,'PATCH',{subject:'Old',version:d.version-1});assert.equal(stale.status,409);
   assert.equal((await request('employee',cp+'/campaigns/'+d.id,'PATCH',{message:'x'.repeat(20001),version:d.version})).status,400);
   // Collaborators.
   assert.equal((await request('employee',cp+'/campaigns/'+d.id+'/collaborators','POST',{userId:company.id})).status,400);
   d=await good('employee',cp+'/campaigns/'+d.id+'/collaborators','POST',{userId:adminId});assert.deepEqual(d.collaborators.map(x=>x.userId),[adminId]);
   // D-C3 gives new Campaign Managers sending by default; this collaborator has had it switched off by an admin.
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:adminId}},data:{canSend:false}});
   const asCollab=await good('admin',cp+'/campaigns/'+d.id);assert.equal(asCollab.rights.canEdit,true);assert.equal(asCollab.rights.canSend,false,'this collaborator has no permission to send');
   assert.equal((await request('admin',cp+'/campaigns/'+d.id+'/visibility','POST',{visibility:'COMPANY'})).status,403,'only the campaign owner or an admin changes who can see it');
   // Approvals (in-app only).
   d=await good('employee',cp+'/campaigns/'+d.id+'/request-approval','POST',{version:d.version});assert.equal(d.status,'IN_REVIEW');assert.equal(d.statusText,'Waiting for approval');
   const self=await request('employee',cp+'/campaigns/'+d.id+'/approve','POST',{version:d.version});assert.equal(self.status,403);assert.equal(self.data.code,'ADMIN_APPROVAL_REQUIRED');
   assert.equal((await request('admin',cp+'/campaigns/'+d.id+'/approve','POST',{version:d.version})).status,403,'an employee cannot approve someone else’s campaign');
   assert.equal((await request('employee',cp+'/campaigns/'+d.id+'/reject','POST',{version:d.version,comments:'no'})).status,403);
   const inbox=await good('owner',cp+'/approvals');assert.deepEqual(inbox.items.map(i=>[i.campaignId,i.requestedBy.userId]),[[d.id,employeeId]]);
   assert.deepEqual((await good('admin',cp+'/approvals')).items,[],'employees only see their own waiting campaigns');
   assert.equal((await good('employee',cp+'/approvals')).items.length,1);
   assert.equal((await request('owner',cp+'/campaigns/'+d.id+'/reject','POST',{version:d.version})).status,400,'changes need an explanation');
   d=await good('owner',cp+'/campaigns/'+d.id+'/reject','POST',{version:d.version,comments:'Please add the store hours.'});assert.equal(d.status,'CHANGES_REQUESTED');assert.equal(d.approvals[0].comments,'Please add the store hours.');
   d=await good('employee',cp+'/campaigns/'+d.id+'/request-approval','POST',{version:d.version});
   d=await good('owner',cp+'/campaigns/'+d.id+'/approve','POST',{version:d.version});assert.equal(d.status,'APPROVED');assert.equal(d.approvals[0].reviewedBy.userId,ownerId);
   // Sending: permission first, then every engine safety check. The platform hold stays on, so nothing is sent.
   const noPerm=await request('admin',cp+'/campaigns/'+d.id+'/send','POST',{version:d.version});assert.equal(noPerm.status,403);assert.equal(noPerm.data.code,'NO_SEND_PERMISSION');
   const blocked=await request('employee',cp+'/campaigns/'+d.id+'/send','POST',{version:d.version});
   assert.equal(blocked.status,400);assert.equal(blocked.data.code,'SEND_BLOCKED');assert.match(blocked.data.message,/^This campaign could not be sent\. Nothing was sent\. .*EmailGenZ has paused all sending for now\./);
   assert.doesNotMatch(blocked.data.message,/[A-Z]{3,}_[A-Z_]+|workspace|Owner, Admin/,'no codes or workspace wording');
   assert.equal(await db.campaignSendJob.count({where:{workspaceId:company.id}}),0,'no dispatch job was created');
   // The engine company rule, checked directly at the dispatch gate.
   const sending=app.get(SendingService);
   const camp=await db.campaign.findUniqueOrThrow({where:{id:d.id}}),revision=await db.campaignRevision.findUniqueOrThrow({where:{campaignId_version:{campaignId:camp.id,version:camp.version}}}),approval=await db.campaignApproval.findFirstOrThrow({where:{campaignId:camp.id,status:'APPROVED'}});
   const sender=await db.senderAddress.findUniqueOrThrow({where:{id:jane.id},include:{sendingDomain:true,relay:true}});
   const job=(actor,appr=approval)=>({workspaceId:company.id,campaign:camp,approval:appr,revision,sender,relay:sender.relay,relayId:sender.relay.id,relayVersion:sender.relay.version,actorUserId:actor,mode:sender.relay.mode,snapshot:{sender:{email:sender.email,version:sender.version}}});
   const codes=async(...a)=>(await sending.problems(job(...a))).errors;
   let e=await codes(employeeId);assert.ok(e.includes('PLATFORM_SUSPENDED'));for(const c of ['DISPATCH_AUTHORIZATION_REVOKED','APPROVER_AUTHORIZATION_REVOKED','COMPANY_PLAN_REQUIRED'])assert.ok(!e.includes(c),c+' '+e);
   assert.ok((await codes(adminId)).includes('DISPATCH_AUTHORIZATION_REVOKED'),'an employee without permission to send is refused by the engine');
   assert.ok(!(await codes(ownerId)).includes('DISPATCH_AUTHORIZATION_REVOKED'));
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{canSend:false}});
   assert.ok((await codes(employeeId)).includes('DISPATCH_AUTHORIZATION_REVOKED'),'turning permission off stops the next dispatch step');
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{canSend:true}});
   const selfApproved={...approval,reviewedBy:employeeId,requestedBy:employeeId};
   assert.ok((await codes(employeeId,selfApproved)).includes('APPROVER_AUTHORIZATION_REVOKED'),'an employee who needs approval cannot approve themselves');
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{requiresApproval:false}});
   assert.ok(!(await codes(employeeId,selfApproved)).includes('APPROVER_AUTHORIZATION_REVOKED'),'an employee trusted to send without approval may approve their own campaign');
   assert.ok((await codes(employeeId,{...approval,reviewedBy:employeeId,requestedBy:adminId})).includes('APPROVER_AUTHORIZATION_REVOKED'),'but never someone else’s');
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{requiresApproval:true}});
   const grant=await db.companyEntitlementGrant.findFirstOrThrow({where:{workspaceId:company.id,revokedAt:null}});
   await db.companyEntitlementGrant.update({where:{id:grant.id},data:{features:grant.features.filter(f=>f!=='company.sending')}});
   assert.ok((await codes(ownerId)).includes('COMPANY_PLAN_REQUIRED'),'the engine requires the company sending feature');
   const planless=await request('employee',cp+'/campaigns/'+d.id+'/send','POST',{version:d.version});assert.equal(planless.status,403);assert.equal(planless.data.code,'COMPANY_PLAN_REQUIRED');
   const planlessSchedule=await request('employee',cp+'/campaigns/'+d.id+'/schedule','POST',{version:d.version,localDateTime:new Date(Date.now()+3*86400000).toISOString().slice(0,16),timezone:'UTC'});assert.equal(planlessSchedule.status,403,'review finding: a schedule that could never be armed is refused');assert.equal(planlessSchedule.data.code,'COMPANY_PLAN_REQUIRED');
   await db.companyEntitlementGrant.update({where:{id:grant.id},data:{features:grant.features}});
   process.env.COMPANY_MODULE_ENABLED='false';
   try{assert.ok((await codes(ownerId)).includes('COMPANY_MODULE_DISABLED'),'review finding: turning the module off stops the engine for company jobs');}finally{process.env.COMPANY_MODULE_ENABLED='true';}
   assert.ok(!(await codes(ownerId)).includes('COMPANY_MODULE_DISABLED'));
   const noVersion=await request('employee',cp+'/campaigns/'+d.id+'/send','POST',{});assert.equal(noVersion.status,400,'review finding: send needs the version the user saw');assert.equal(noVersion.data.code,'VERSION_REQUIRED');
   // Company limits: buckets are reserved per message and checked at every dispatch step.
   const rules=require('../dist/sending/company-rules');
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{dailyQuota:2}});
   assert.deepEqual((await rules.companyBuckets(db,job(employeeId))).map(b=>[b.code,b.max]),[['COMPANY_DAILY_LIMIT_REACHED',500],['COMPANY_MONTHLY_LIMIT_REACHED',10000],['EMPLOYEE_DAILY_LIMIT_REACHED',2]],'company limits never exceed the access limits; personal limits apply to employees');
   assert.deepEqual((await rules.companyBuckets(db,job(ownerId))).map(b=>b.code),['COMPANY_DAILY_LIMIT_REACHED','COMPANY_MONTHLY_LIMIT_REACHED'],'admins have no personal limit');
   const setting=await db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:company.id}});
   const rjob={...job(employeeId),mode:'RESEND',relay:{...sender.relay,perMinute:1000,perDay:100000,maxConnections:5}};
   assert.equal(await db.$transaction(tx=>sending.reserve(tx,rjob,{id:randomUUID(),destinationDomain:'one.example'},{...setting,perMinute:1000,perDay:100000})),true);
   for(const key of ['company-day:'+company.id,'company-month:'+company.id,`company-member-day:${company.id}:${employeeId}`])assert.equal((await db.sendRateBucket.findUniqueOrThrow({where:{key:'delivery:'+key}})).count,1,key);
   assert.deepEqual(await rules.companyRoom(db,job(employeeId)),{room:1,code:'EMPLOYEE_DAILY_LIMIT_REACHED'});
   await db.sendRateBucket.update({where:{key:`delivery:company-member-day:${company.id}:${employeeId}`},data:{count:2}});
   assert.ok((await codes(employeeId)).includes('EMPLOYEE_DAILY_LIMIT_REACHED'),'a full personal limit pauses the next dispatch step');
   assert.ok(!(await codes(ownerId)).includes('EMPLOYEE_DAILY_LIMIT_REACHED'));
   assert.equal(await db.$transaction(tx=>sending.reserve(tx,{...rjob},{id:randomUUID(),destinationDomain:'two.example'},{...setting,perMinute:1000,perDay:100000})),false);
   await db.sendRateBucket.update({where:{key:'delivery:company-day:'+company.id},data:{count:500}});
   assert.ok((await codes(ownerId)).includes('COMPANY_DAILY_LIMIT_REACHED'));
   await resetLimits();await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{dailyQuota:null}});
   // Sharing with the company: visible to everyone, editable only by the owner, collaborators and admins.
   d=await good('employee',cp+'/campaigns/'+d.id+'/collaborators/remove','POST',{userId:adminId});assert.deepEqual(d.collaborators,[]);
   d=await good('employee',cp+'/campaigns/'+d.id+'/visibility','POST',{visibility:'COMPANY'});
   const viewer=await good('admin',cp+'/campaigns/'+d.id);assert.equal(viewer.rights.canEdit,false);
   const ro=await request('admin',cp+'/campaigns/'+d.id,'PATCH',{subject:'x',version:d.version});assert.equal(ro.status,403);assert.equal(ro.data.code,'CAMPAIGN_READ_ONLY');
   assert.equal((await request('admin',cp+'/campaigns/'+d.id+'/cancel','POST',{version:d.version})).status,403);
   assert.equal((await request('employee',cp+'/campaigns/'+d.id+'/explode','POST',{})).status,404);
   // Activity and audit.
   const feed=(await good('owner',cp+'/activity')).items.map(i=>i.text);
   assert.ok(feed.includes('Company employee asked for approval of the campaign “Winter news”.'),feed.slice(0,12).join('\n'));
   assert.ok(feed.includes('Company owner approved the campaign “Winter news”.'));
   assert.ok(feed.includes('Company employee created the recipient list “Winter list”.'));
   for(const action of ['company.campaign.created','company.campaign.request_approval','company.campaign.approve','company.campaign.reject','company.campaign.collaborator_added','company.campaign.visibility_changed','company.list.created'])assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action}}),action);
  });

  await t.test('A6: admin overview, reports and the audit log',async()=>{
   const cp='/company/'+company.id;
   await resetLimits();
   for(const r of ['/overview','/audit'])assert.equal((await request('employee',cp+r)).status,403,r);
   assert.equal((await good('employee',cp+'/reports')).scope,'mine','Phase C: every role has reports, scoped to their own campaigns');
   assert.equal((await request('outsider',cp+'/overview')).status,404);
   let o=await good('owner',cp+'/overview');
   assert.deepEqual(o.checklist.map(x=>[x.key,x.done]),[['company',true],['domain',true],['allowed',true],['approved',true],['address',true],['people',true]]);
   assert.ok(o.counts.people>=3&&o.counts.readyAddresses>=1&&o.counts.connectedDomains===1);
   assert.equal(o.sending.today.limit,500);assert.equal(o.sending.period.limit,10000);assert.equal(o.sending.today.used,0);
   assert.ok(o.sending.people.some(p=>p.userId===employeeId&&p.canSend===true));
   assert.ok(o.campaigns.some(x=>x.status==='APPROVED'&&x.statusText==='Approved, ready to send'));
   // A recorded delivery (seeded directly; nothing is sent in this suite).
   const camp=await db.campaign.findFirstOrThrow({where:{workspaceId:company.id,name:'Winter news'}});
   const revision=await db.campaignRevision.findUniqueOrThrow({where:{campaignId_version:{campaignId:camp.id,version:camp.version}}}),approval=await db.campaignApproval.findFirstOrThrow({where:{campaignId:camp.id,status:'APPROVED'}});
   const sender=await db.senderAddress.findFirstOrThrow({where:{workspaceId:company.id,email:'jane@mail.acme.example.test'}});
   const job=await db.campaignSendJob.create({data:{workspaceId:company.id,campaignId:camp.id,revisionId:revision.id,approvalId:approval.id,senderId:sender.id,relayId:sender.relayId,relayVersion:1,actorUserId:employeeId,mode:'CAPTURE',snapshot:{},idempotencyKey:'a6-report',state:'COMPLETED',total:3}});
   const now=new Date();
   for(const [i,extra] of [[1,{acceptedAt:now,deliveredAt:now}],[2,{acceptedAt:now,bouncedAt:now}],[3,{acceptedAt:now,deliveredAt:now,unsubscribedAt:now}]])await db.campaignRecipient.create({data:{workspaceId:company.id,jobId:job.id,email:`r${i}@example.test`,normalizedEmail:`r${i}@example.test`,destinationDomain:'example.test',messageId:randomUUID()+'@x',state:'SENT',...extra}});
   await db.sendRateBucket.create({data:{key:'delivery:company-day:'+company.id,count:3,resetAt:new Date(Date.now()+3600000),nextAt:now}});
   o=await good('owner',cp+'/overview');assert.equal(o.sending.today.used,3);
   const rep=await good('owner',cp+'/reports');
   assert.equal(rep.days,30);assert.deepEqual(rep.totals,{campaigns:1,recipients:3,accepted:3,delivered:2,bounced:1,unsubscribed:1});
   assert.deepEqual(rep.campaigns.map(r=>[r.name,r.sentBy,r.delivered]),[['Winter news','Company employee',2]]);
   assert.deepEqual(rep.people.map(p=>[p.name,p.campaigns,p.recipients]),[['Company employee',1,3]]);
   const grant=await db.companyEntitlementGrant.findFirstOrThrow({where:{workspaceId:company.id,revokedAt:null}});
   await db.companyEntitlementGrant.update({where:{id:grant.id},data:{features:grant.features.filter(f=>f!=='company.reports')}});
   const locked=await request('owner',cp+'/reports');assert.equal(locked.status,403);assert.equal(locked.data.code,'COMPANY_PLAN_REQUIRED');
   await db.companyEntitlementGrant.update({where:{id:grant.id},data:{features:grant.features}});
   // Audit log: every event, plain where possible, filterable, paginated.
   const all=await good('owner',cp+'/audit');assert.equal(all.pageSize,50);assert.ok(all.total>50,'the suite produced a long history');assert.equal(all.items.length,50);
   const p2=await good('owner',cp+'/audit?page=2');assert.notEqual(p2.items[0].id,all.items[0].id);
   const companyOnly=await good('owner',cp+'/audit?kind=company');assert.ok(companyOnly.items.every(i=>!i.technical));
   assert.ok(all.items.concat(p2.items).some(i=>i.technical&&/^[A-Z]/.test(i.text)&&!/_/.test(i.text)),'engine events get a readable name');
   const mine=await good('owner',cp+'/audit?person='+employeeId);assert.ok(mine.items.length&&mine.items.every(i=>i.actor==='Company employee'));
   assert.equal((await request('owner',cp+'/audit?person=nope')).status,400);
   await db.campaignRecipient.deleteMany({where:{jobId:job.id}});await db.campaignSendJob.delete({where:{id:job.id}});await resetLimits();
  });

  await t.test('A7: employee dashboard and plain language on every company refusal',async()=>{
   const cp='/company/'+company.id;
   await resetLimits();
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{dailyQuota:50}});
   const me=await good('employee',cp+'/me');
   assert.equal(me.role,'CAMPAIGN_MANAGER');assert.deepEqual([me.permissions.canSend,me.permissions.requiresApproval,me.permissions.dailyQuota],[true,true,50]);
   assert.ok(me.addresses.ready>=1);assert.ok(me.campaigns.total>=2,'own campaigns, including reassigned ones');assert.ok(me.campaigns.approved.some(x=>x.name==='Winter news'&&x.statusText));
   assert.equal(me.usage.dailyLimit,50);assert.equal(me.usage.companyDailyLimit,500);assert.equal(me.sendingIncluded,true);
   const ownerMe=await good('owner',cp+'/me');assert.equal(ownerMe.permissions.requiresApproval,false);assert.equal(ownerMe.usage.dailyLimit,null);
   assert.equal((await request('outsider',cp+'/me')).status,404);
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:employeeId}},data:{dailyQuota:null}});
   // Engine refusals reach company users in plain words.
   let d=await good('employee',cp+'/campaigns','POST',{name:'Copy review'});
   const notReady=await request('employee',cp+'/campaigns/'+d.id+'/request-approval','POST',{version:d.version});assert.equal(notReady.status,400);assert.doesNotMatch(notReady.data.message,/workspace|revision|SUBJECT_REQUIRED/,notReady.data.message);
   d=await good('employee',cp+'/campaigns/'+d.id,'PATCH',{subject:'Copy review',message:'Hello.',version:d.version});
   d=await good('employee',cp+'/campaigns/'+d.id+'/request-approval','POST',{version:d.version});
   const noComment=await request('owner',cp+'/campaigns/'+d.id+'/reject','POST',{version:d.version});
   assert.ok([400,409].includes(noComment.status));assert.doesNotMatch(noComment.data.message,/workspace|revision|dispatch|review$/i);
   const again=await request('employee',cp+'/campaigns/'+d.id+'/request-approval','POST',{version:d.version});
   assert.equal(again.status,409);assert.doesNotMatch(again.data.message,/enter review|revision|workspace/i,again.data.message);
   const unscheduled=await request('owner',cp+'/campaigns/'+d.id+'/unschedule','POST',{version:d.version});assert.equal(unscheduled.status,409);assert.equal(unscheduled.data.message,'This campaign is not scheduled.');
   const dupList=await request('employee',cp+'/lists','POST',{name:'Winter list'});assert.equal(dupList.status,409);assert.equal(dupList.data.code,'LIST_NAME_TAKEN');
   const longList=await request('employee',cp+'/lists','POST',{name:'x'.repeat(101)});assert.equal(longList.status,400);assert.equal(longList.data.message,'Enter a list name of up to 100 characters.');
  });

  await t.test('Contacts: private per member, file import, manual lists, the company do-not-email list and the engine privacy rule',async()=>{
   const cp='/company/'+company.id,secondId=await userId('co-admin@example.test');
   const {compileRules}=require('../dist/audience/rules'),{consentWhere}=require('../dist/audience/audience.service'),rules=require('../dist/sending/company-rules');
   await resetLimits();
   const set=(u,data)=>db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:u}},data});
   const ok={consentConfirmed:true,consentSource:'Signed up in our shop'};
   const csv=text=>({filename:'people.csv',file:Buffer.from(text).toString('base64')});
   // Permission: "Can add and import contacts".
   await set(secondId,{canImportRecipients:false});
   let r=await request('admin',cp+'/contacts','POST',{email:'x@example.test',...ok});assert.equal(r.status,403);assert.equal(r.data.code,'NO_CONTACT_PERMISSION');
   assert.equal((await request('admin',cp+'/contacts/import/preview','POST',csv('Email\na@example.test\n'))).status,403);
   assert.equal((await good('admin',cp+'/contacts')).canAdd,false);
   await set(secondId,{canImportRecipients:true});
   // Agreement is required and recorded.
   r=await request('employee',cp+'/contacts','POST',{email:'shared@example.test'});assert.equal(r.status,400);assert.equal(r.data.code,'CONSENT_REQUIRED');
   assert.equal((await request('employee',cp+'/contacts','POST',{email:'shared@example.test',consentConfirmed:true,consentSource:'x'})).status,400);
   assert.equal((await request('employee',cp+'/contacts','POST',{email:'not-an-email',...ok})).status,400);
   const added=await good('employee',cp+'/contacts','POST',{email:'Shared@Example.test',firstName:'Sam',...ok});assert.equal(added.doNotEmail,false);assert.equal(added.message,'Contact added.');
   const row=await db.contact.findUniqueOrThrow({where:{id:added.id},include:{consentEvents:true}});
   assert.deepEqual([row.ownerKey,row.normalizedEmail,row.status,row.consentSource],[employeeId,'shared@example.test','SUBSCRIBED','Signed up in our shop']);assert.equal(row.consentEvents[0].status,'SUBSCRIBED');
   const dup=await request('employee',cp+'/contacts','POST',{email:'shared@example.test',...ok});assert.equal(dup.status,409);assert.equal(dup.data.code,'CONTACT_EXISTS');
   // Another employee keeps the same address independently and privately.
   const theirs=await good('admin',cp+'/contacts','POST',{email:'shared@example.test',firstName:'Other',...ok});assert.notEqual(theirs.id,added.id);
   assert.deepEqual((await good('employee',cp+'/contacts')).contacts.map(c=>[c.email,c.firstName,c.mine]),[['shared@example.test','Sam',true]]);
   assert.deepEqual((await good('admin',cp+'/contacts')).contacts.map(c=>[c.email,c.firstName]),[['shared@example.test','Other']]);
   r=await request('employee',cp+'/contacts?owner='+secondId);assert.equal(r.status,403,'employees cannot look at anyone else’s contacts');
   assert.equal((await request('employee',cp+'/contacts?owner=all')).status,403);
   assert.equal((await request('employee',cp+'/contacts/'+theirs.id,'PATCH',{firstName:'Hacked'})).status,404);
   assert.equal((await request('employee',cp+'/contacts/'+theirs.id+'/remove','POST')).status,404);
   assert.equal((await request('outsider',cp+'/contacts')).status,404);
   // Owner and admin oversight (R-14, D-C2): their own contacts by default; other people's only when those people share them, read-only.
   let view=await good('owner',cp+'/contacts');assert.equal(view.total,0);assert.equal(view.viewing,ownerId);
   view=await good('owner',cp+'/contacts?owner=all');assert.equal(view.total,0,'nobody shares yet');assert.deepEqual(view.people,[]);
   assert.equal((await request('owner',cp+'/contacts?owner='+employeeId)).status,403);
   await good('employee',cp+'/contacts/sharing','POST',{shared:true});
   view=await good('owner',cp+'/contacts?owner=all');assert.equal(view.total,1);assert.ok(view.contacts.every(c=>!c.mine));
   assert.deepEqual(view.people.map(p=>[p.userId,p.contacts]),[[employeeId,1]]);
   assert.deepEqual((await good('owner',cp+'/contacts?owner='+employeeId)).contacts.map(c=>c.firstName),['Sam']);
   assert.equal((await request('owner',cp+'/contacts?owner='+secondId)).status,403,'a member who does not share stays private');
   assert.equal((await request('owner',cp+'/contacts/'+added.id,'PATCH',{firstName:'X'})).status,404,'admins cannot change an employee’s contacts');
   // Manual list + file import into it.
   const spring=await good('employee',cp+'/lists','POST',{name:'May list'});assert.equal(spring.kind,'MANUAL');assert.equal(spring.canAddContacts,true);assert.equal(spring.canReceive,0);
   const file=csv('Email,First name,Last name\nalice@example.test,Alice,A\nbad-email,X,Y\nALICE@example.test,Dup,Dup\nbob@example.test,Bob,B\nshared@example.test,S,S\n,No,Email\n');
   const pv=await good('employee',cp+'/contacts/import/preview','POST',file);
   assert.deepEqual(pv.mapping,{email:'Email',firstName:'First name',lastName:'Last name'});assert.equal(pv.total,6);assert.equal(pv.sample.length,5);
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:employeeId}}),1,'a preview saves nothing');
   assert.equal((await request('employee',cp+'/contacts/import','POST',{...file,mapping:pv.mapping})).status,400,'agreement is required to import');
   assert.equal((await request('employee',cp+'/contacts/import','POST',{...file,mapping:{email:'Nope'},...ok})).status,400);
   assert.equal((await request('employee',cp+'/contacts/import','POST',{...file,mapping:pv.mapping,listId:theirs.id,...ok})).status,404);
   const badFile=await request('employee',cp+'/contacts/import/preview','POST',{filename:'people.txt',file:'aGk='});assert.equal(badFile.status,400);assert.equal(badFile.data.message,'Choose a CSV file or an Excel (.xlsx) file.');
   const imp=await good('employee',cp+'/contacts/import','POST',{...file,mapping:pv.mapping,listId:spring.id,...ok});
   assert.deepEqual([imp.added,imp.alreadyThere,imp.invalid,imp.repeated,imp.total,imp.doNotEmail],[2,1,2,1,6,0]);
   assert.deepEqual(imp.problems.map(p=>[p.row,p.problem]),[[3,'This is not a valid email address.'],[4,'This email address appears earlier in the file.'],[7,'This row has no email address.']]);
   let mine=await good('employee',cp+'/contacts?list='+spring.id);assert.deepEqual(mine.contacts.map(c=>c.email).sort(),['alice@example.test','bob@example.test','shared@example.test'],'imported and existing contacts are on the list');
   assert.ok(mine.contacts.every(c=>c.lists.some(l=>l.id===spring.id)&&c.canReceive));
   assert.equal((await good('employee',cp+'/lists')).lists.find(l=>l.id===spring.id).canReceive,3);
   assert.equal((await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:employeeId,normalizedEmail:'alice@example.test'}})).firstName,'Alice');
   // List membership: only your own contacts on your own lists; nobody else sees the list.
   assert.ok(!(await good('admin',cp+'/lists')).lists.some(l=>l.id===spring.id));
   assert.equal((await request('admin',cp+'/lists/'+spring.id+'/contacts','POST',{contactIds:[theirs.id]})).status,404);
   assert.equal((await request('employee',cp+'/lists/'+spring.id+'/contacts','POST',{contactIds:[theirs.id]})).status,404,'another person’s contact cannot be added');
   const bob=mine.contacts.find(c=>c.email==='bob@example.test');
   assert.equal((await good('employee',cp+'/lists/'+spring.id+'/contacts/remove','POST',{contactIds:[bob.id]})).changed,1);
   assert.equal((await good('employee',cp+'/contacts?list='+spring.id)).total,2);
   assert.equal((await good('employee',cp+'/lists/'+spring.id+'/contacts','POST',{contactIds:[bob.id]})).changed,1);
   const everything=await good('employee',cp+'/lists','POST',{name:'All my contacts',kind:'ALL'});assert.equal(everything.canReceive,3);assert.equal(everything.canAddContacts,false);
   // The engine privacy rule: a list only ever reaches its owner's contacts.
   const seg=await db.segment.findUniqueOrThrow({where:{id:spring.id}});
   const reach=await db.contact.findMany({where:{AND:[compileRules(seg.filterJson,company.id),consentWhere(company.id)]}});
   assert.equal(reach.length,3);assert.ok(reach.every(c=>c.ownerKey===employeeId),'the other employee’s copy of shared@ is never reached');
   assert.equal(rules.companyListOwner(seg.filterJson),employeeId);
   const ruleJob=f=>({workspaceId:company.id,actorUserId:employeeId,snapshot:{audienceFilter:f}});
   assert.ok(!(await rules.companyDispatchRule(db,ruleJob(seg.filterJson),false)).errors.includes('COMPANY_LIST_UNSCOPED'));
   assert.ok((await rules.companyDispatchRule(db,ruleJob({field:'status',operator:'equals',value:'SUBSCRIBED'}),false)).errors.includes('COMPANY_LIST_UNSCOPED'),'a whole-company audience is refused at every dispatch step');
   // A campaign on the private list: approved revision freezes the owner rule; nobody else can pick the list.
   const jane=(await good('employee',cp+'/campaign-options')).addresses[0];
   let d=await good('employee',cp+'/campaigns','POST',{name:'Spring news'});
   d=await good('employee',cp+'/campaigns/'+d.id,'PATCH',{subject:'Spring',message:'Hello.',senderAddressId:jane.id,segmentId:spring.id,version:d.version});
   const other=await good('admin',cp+'/campaigns','POST',{name:'Nosy'});
   const nosy=await request('admin',cp+'/campaigns/'+other.id,'PATCH',{segmentId:spring.id,version:other.version});assert.equal(nosy.status,403);assert.equal(nosy.data.code,'LIST_NOT_VISIBLE');
   d=await good('employee',cp+'/campaigns/'+d.id+'/request-approval','POST',{version:d.version});
   d=await good('owner',cp+'/campaigns/'+d.id+'/approve','POST',{version:d.version});
   const rev=await db.campaignRevision.findUniqueOrThrow({where:{campaignId_version:{campaignId:d.id,version:d.version}}});
   assert.equal(rules.companyListOwner(rev.snapshot.audienceFilter),employeeId,'the approved revision keeps the owner rule');
   const blocked=await request('employee',cp+'/campaigns/'+d.id+'/send','POST',{version:d.version});assert.equal(blocked.status,400);assert.equal(blocked.data.code,'SEND_BLOCKED');
   assert.match(blocked.data.message,/EmailGenZ has paused all sending/);assert.doesNotMatch(blocked.data.message,/recipient list cannot be used/,'the private list passes the engine privacy rule');
   assert.equal(await db.campaignSendJob.count({where:{workspaceId:company.id,campaignId:d.id}}),0,'the platform hold stays on: nothing is sent');
   // Company-wide do-not-email list.
   await good('admin',cp+'/contacts','POST',{email:'bob@example.test',...ok});
   const sup=await good('employee',cp+'/do-not-email','POST',{email:'Bob@Example.test'});assert.equal(sup.message,'This address will not receive any email from your company.');
   for(const owner of [employeeId,secondId]){const c=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:owner,normalizedEmail:'bob@example.test'}});assert.equal(c.status,'UNSUBSCRIBED',owner);}
   const bobView=(await good('admin',cp+'/contacts')).contacts.find(c=>c.email==='bob@example.test');assert.equal(bobView.status,'DO_NOT_EMAIL');assert.equal(bobView.canReceive,false);
   assert.equal((await good('employee',cp+'/lists')).lists.find(l=>l.id===spring.id).canReceive,2,'a suppressed contact leaves every list');
   // D-C7 (2026-12-13, replaces "admins see every entry, employees none"): entries are shown only to the person who
   // typed them and to people who can see a contact with that address; everyone sees the count.
   let dne=await good('employee',cp+'/do-not-email');assert.deepEqual([dne.canView,dne.entries.map(e=>e.email)],[true,['bob@example.test']],'the employee typed it and holds the contact');assert.ok(dne.total>=1);
   dne=await good('admin',cp+'/do-not-email');assert.ok(dne.entries.some(e=>e.email==='bob@example.test'&&e.reason==='manual'),'this member (demoted earlier) holds a contact with this address');
   // The Owner sees it only if bob is among contacts they can see (theirs, or of members who share theirs).
   const ownerScope=[ownerId,...(await db.companyMemberSettings.findMany({where:{workspaceId:company.id,contactsShared:true,membership:{status:'ACTIVE'}},select:{userId:true}})).map(x=>x.userId)];
   const ownerShouldSee=await db.contact.count({where:{workspaceId:company.id,normalizedEmail:'bob@example.test',ownerKey:{in:ownerScope}}})>0;
   dne=await good('owner',cp+'/do-not-email');assert.equal(dne.entries.some(e=>e.email==='bob@example.test'),ownerShouldSee,'the Owner sees it exactly when it is in their scope');assert.ok(dne.total>=1);
   const late=await good('owner',cp+'/contacts','POST',{email:'bob@example.test',...ok});assert.equal(late.doNotEmail,true);assert.match(late.message,/do-not-email list/);
   assert.ok((await good('owner',cp+'/do-not-email')).entries.some(e=>e.email==='bob@example.test'&&e.canRemove),'now the Owner holds it too');
   assert.equal((await db.contact.findUniqueOrThrow({where:{id:late.id}})).status,'UNSUBSCRIBED','a new contact on the list never becomes sendable');
   await db.$transaction(tx=>app.get(SendingService).suppress(tx,company.id,'alice@example.test','unsubscribed','test'));
   // D-C7: outside the Owner's scope it is answered like an unknown address (404); inside it, it must stay (409).
   const aliceInScope=await db.contact.count({where:{workspaceId:company.id,normalizedEmail:'alice@example.test',ownerKey:{in:ownerScope}}})>0;
   r=await request('owner',cp+'/do-not-email/remove','POST',{email:'alice@example.test'});assert.equal(r.status,aliceInScope?409:404);
   if(aliceInScope){await good('employee',cp+'/contacts/sharing','POST',{shared:false});const status404=(await request('owner',cp+'/do-not-email/remove','POST',{email:'alice@example.test'})).status;assert.equal(status404,404,'not shared any more: out of scope');await good('employee',cp+'/contacts/sharing','POST',{shared:true});}
   await good('owner',cp+'/contacts','POST',{email:'alice@example.test',...ok});
   r=await request('owner',cp+'/do-not-email/remove','POST',{email:'alice@example.test'});assert.equal(r.status,409);assert.equal(r.data.code,'SUPPRESSION_PERMANENT');
   assert.equal((await request('employee',cp+'/do-not-email/remove','POST',{email:'bob@example.test'})).status,403);
   await good('owner',cp+'/do-not-email/remove','POST',{email:'bob@example.test'});
   assert.equal((await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:employeeId,normalizedEmail:'bob@example.test'}})).status,'UNSUBSCRIBED','contacts stay unsubscribed until they agree again');
   // Contact limit per employee (admins are not limited by the company setting).
   const pol=await good('owner',cp+'/policy');
   await good('owner',cp+'/policy','PATCH',{personContactLimit:4,version:pol.policy.version});
   assert.equal((await good('employee',cp+'/contacts')).contactLimit,4);
   r=await request('employee',cp+'/contacts/import','POST',{...csv('Email\nc1@example.test\nc2@example.test\n'),mapping:{email:'Email'},...ok});assert.equal(r.status,409);assert.equal(r.data.code,'CONTACT_LIMIT_REACHED');assert.match(r.data.message,/You can add 1 more\./);
   await good('employee',cp+'/contacts','POST',{email:'c1@example.test',...ok});
   r=await request('employee',cp+'/contacts','POST',{email:'c2@example.test',...ok});assert.equal(r.status,409);assert.equal(r.data.code,'CONTACT_LIMIT_REACHED');
   assert.equal((await request('owner',cp+'/policy','PATCH',{personContactLimit:0,version:pol.policy.version+1})).status,400);
   await good('owner',cp+'/policy','PATCH',{personContactLimit:null,version:pol.policy.version+1});
   const c1=(await good('employee',cp+'/contacts?q=c1')).contacts;assert.equal(c1.length,1);
   await good('employee',cp+'/contacts/'+c1[0].id,'PATCH',{firstName:'Cee'});
   await good('employee',cp+'/contacts/'+c1[0].id+'/remove','POST');assert.equal((await good('employee',cp+'/contacts?q=c1')).total,0);
   // Removal hands contacts and lists to the person taking over; an address they already have stays with the former member.
   const inv=await good('owner',cp+'/invitations','POST',{email:'co-temp@example.test'});
   await register(app,good,'temp',{email:'co-temp@example.test',password:pw,name:'Temp'});const tempId=await userId('co-temp@example.test');
   await good('temp','/invitations/accept','POST',{token:inv.developmentInviteToken});
   await good('temp',cp+'/contacts','POST',{email:'temp1@example.test',...ok});await good('temp',cp+'/contacts','POST',{email:'shared@example.test',...ok});
   const tempList=await good('temp',cp+'/lists','POST',{name:'Temp list',kind:'ALL'});
   // D-C6: this person shares their contacts, so removal moves them (the locked path is C16 in company-phase-c).
   await good('temp',cp+'/contacts/sharing','POST',{shared:true});
   const removed=await good('owner',cp+'/employees/'+tempId+'/remove','POST',{confirm:true,reassignTo:employeeId});assert.equal(removed.contacts,1);
   assert.ok(await db.contact.findFirst({where:{workspaceId:company.id,ownerKey:employeeId,normalizedEmail:'temp1@example.test'}}));
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:employeeId,normalizedEmail:'shared@example.test'}}),1,'no duplicate is created');
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:tempId}}),1);
   const moved=await db.segment.findUniqueOrThrow({where:{id:tempList.id}});assert.equal(moved.ownerUserId,employeeId);assert.equal(rules.companyListOwner(moved.filterJson),employeeId);
   // The database refuses a duplicate for the same owner; individual workspaces keep one shared contact base.
   await assert.rejects(db.contact.create({data:{workspaceId:company.id,ownerKey:employeeId,email:'alice@example.test',normalizedEmail:'alice@example.test'}}),e=>e.code==='P2002');
   // Dashboards, activity and audit.
   // D-C6: the dashboard counts contacts of current members only (a former member's leftover duplicate is not theirs to count).
   const memberIds=(await db.membership.findMany({where:{workspaceId:company.id},select:{userId:true}})).map(m=>m.userId);
   const o=await good('owner',cp+'/overview');assert.equal(o.counts.contacts,await db.contact.count({where:{workspaceId:company.id,ownerKey:{in:memberIds}}}));assert.ok(o.counts.contacts>=7);
   assert.ok(await db.contact.count({where:{workspaceId:company.id,ownerKey:tempId}}),'the former member’s duplicate still exists, uncounted');assert.ok(o.counts.doNotEmail>=1);
   const me=await good('employee',cp+'/me');assert.ok(me.contacts.total>=4);assert.ok(me.contacts.canReceive>=2&&me.contacts.canReceive<me.contacts.total);
   const feed=(await good('owner',cp+'/activity')).items.map(i=>i.text);
   for(const line of ['Company employee imported a file and added 2 contacts.','Company employee added an address to the company do-not-email list.','Company owner took an address off the company do-not-email list.','Company employee added 1 contact to the recipient list “May list”.','Company employee deleted a contact.'])assert.ok(feed.includes(line),line+'\n'+feed.slice(0,20).join('\n'));
   assert.ok(feed.filter(x=>/contact|do-not-email/.test(x)).every(x=>!/@|company[.][a-z]|undefined|null/.test(x)),'contact activity never shows anyone’s addresses');
   for(const action of ['company.contact.added','company.contact.imported','company.contact.removed','company.list.contacts_added','company.list.contacts_removed','company.suppression.added','company.suppression.removed'])assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action}}),action);
   await resetLimits();
  });

  await t.test('A1: an owner can create at most five companies',async()=>{
   await resetLimits();
   for(let i=0;i<4;i++)await good('owner','/company','POST',{name:'Extra '+i});
   const r=await request('owner','/company','POST',{name:'One too many'});assert.equal(r.status,409);assert.equal(r.data.code,'COMPANY_LIMIT_REACHED');
  });
 }finally{await app.close();}
});
