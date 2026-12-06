require('./local-qa-only.cjs');require('reflect-metadata');
// Company Campaign Sending (Phase A) isolated database suite. Disposable PostgreSQL schema only;
// no provider, DNS or email traffic. Extended by every Phase A part.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('Company Campaign Sending uses an isolated database only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='company_module_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{COMPANY_MODULE_ENABLED:'true',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false'});
 for(const k of ['SENDER_GRANTS_ENFORCED','CAMPAIGN_SENDING_SUSPENDED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS','AUTH_TRUST_PROXY_HOPS'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database);app.get(SendingService).stopPolling();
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
   assert.deepEqual(await good('owner','/company/context'),{enabled:false,isPlatformStaff:false,companies:[]});
   const off=await request('owner','/company','POST',{name:'Acme'});assert.equal(off.status,503);assert.equal(off.data.code,'COMPANY_MODULE_DISABLED');
   process.env.COMPANY_MODULE_ENABLED='true';
   assert.equal((await request('owner','/company','POST',{name:'Acme',plan:'free'})).status,400,'unknown fields are rejected');
   assert.equal((await request('owner','/company','POST',{name:'  '})).status,400);
   assert.equal((await request('owner','/company','POST',{name:'Acme',website:'javascript:alert(1)'})).status,400);
   const foreign=await request('owner','/company','POST',{name:'Acme'},{Origin:'https://evil.example'});assert.equal(foreign.status,403,'writes from another site are refused');
   const created=await good('owner','/company','POST',{name:'Acme Ltd',website:'https://acme.example',postalAddress:'1 Main Street, Springfield',defaultReplyTo:'Hello@Acme.example'});
   company=created.company;assert.equal(company.role,'OWNER');assert.equal(company.access.active,false);
   const row=await db.workspace.findUniqueOrThrow({where:{id:company.id},include:{companyProfile:true,companyPolicy:true,members:true}});
   assert.equal(row.kind,'COMPANY');assert.equal(row.companyProfile.defaultReplyTo,'hello@acme.example');assert.equal(row.companyPolicy.defaultCanSend,false);assert.equal(row.companyPolicy.defaultRequiresApproval,true);assert.deepEqual(row.members.map(m=>[m.userId,m.role]),[[ownerId,'OWNER']]);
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
   await db.membership.create({data:{workspaceId:company.id,userId:employeeId,role:'EDITOR'}});
   const emp=await good('employee','/company/'+company.id);assert.equal(emp.me.role,'EMPLOYEE');assert.equal(emp.counts,undefined);assert.equal(emp.profile.postalAddress,undefined,'employees see only the public profile');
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

  await t.test('A1: an owner can create at most five companies',async()=>{
   await resetLimits();
   for(let i=0;i<4;i++)await good('owner','/company','POST',{name:'Extra '+i});
   const r=await request('owner','/company','POST',{name:'One too many'});assert.equal(r.status,409);assert.equal(r.data.code,'COMPANY_LIMIT_REACHED');
  });
 }finally{await app.close();}
});
