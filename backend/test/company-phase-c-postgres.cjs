require('./local-qa-only.cjs');require('reflect-metadata');
// Company Campaign Sending Phase C (roles and O2) isolated database suite. Disposable PostgreSQL schema only;
// no provider, DNS or email traffic. Five-role matrix, Owner protection, IDOR, transactional removal and creation, role migration.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('Company Campaign Sending Phase C uses an isolated database only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='company_phase_c_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{COMPANY_MODULE_ENABLED:'true',ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_platform_management_key',CAMPAIGN_SENDING_SUSPENDED:'true',SENDER_CONFIRMATION_DURING_SUSPENSION:'true',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false'});
 for(const k of ['SENDER_GRANTS_ENFORCED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS','AUTH_TRUST_PROXY_HOPS'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service');
 // Same body parsers as production (main.ts): 8 MB JSON, so a full 5 MB / 10,000-row file is tested end to end.
 const app=await NestFactory.create(AppModule,{logger:false,bodyParser:false});app.use(require('../dist/http-parsers').bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database);app.get(SendingService).stopPolling();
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
 const pw='CompanyPhaseC!123',ok={consentConfirmed:true,consentSource:'Signed up in our shop'};
 const csv=(text,filename='people.csv')=>({filename,file:Buffer.from(text).toString('base64')});
 const status=(r,s,code,msg)=>{assert.equal(r.status,s,(msg||'')+' '+JSON.stringify(r.data));if(code)assert.equal(r.data.code,code,msg);};
 try{
  const names={owner:'Olive Owner',admin:'Ada Admin',admin2:'Abe Admin',cm:'Cleo Manager',editor:'Edna Editor',analyst:'Ann Analyst',outsider:'Otto Outsider',cm2:'Carl Solo',staff:'Platform staff'};
  for(const a of Object.keys(names))await register(app,good,a,{email:'pc-'+a+'@example.test',password:pw,name:names[a]});
  const ids={};for(const a of Object.keys(names))ids[a]=await userId('pc-'+a+'@example.test');
  process.env.PLATFORM_ADMIN_USER_IDS=ids.staff;
  const company=(await good('owner','/company','POST',{name:'Phase C Ltd',postalAddress:'1 Main Street, Springfield'})).company,cp='/company/'+company.id;
  const other=(await good('outsider','/company','POST',{name:'Solo Co',postalAddress:'2 Side Street, Springfield'})).company,op='/company/'+other.id;
  for(const c of [company,other]){await resetLimits();await good('staff','/platform/company-grants','POST',{companyId:c.id,reason:'Phase C testing',days:30});}
  const join=async(inviter,path,a,role)=>{await resetLimits();const inv=await good(inviter,path+'/invitations','POST',{email:'pc-'+a+'@example.test',...(role?{role}:{})});await good(a,'/invitations/accept','POST',{token:inv.developmentInviteToken});return inv;};
  for(const [a,role] of [['admin','ADMIN'],['admin2','ADMIN']])await join('owner',cp,a,role);
  // Day-to-day staff are invited by an Administrator, not the Owner.
  const cmInv=await join('admin',cp,'cm');assert.equal(cmInv.role,'CAMPAIGN_MANAGER','a new person is a Campaign Manager by default');
  assert.equal((await join('admin',cp,'editor','EDITOR')).role,'EDITOR');assert.equal((await join('admin',cp,'analyst','ANALYST')).role,'ANALYST');
  await join('outsider',op,'cm2');
  const individual=(await good('owner','/workspaces','POST',{name:'Personal'})).workspace;
  const set=(u,data,w=company.id)=>db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:w,userId:u}},data});
  const rules=require('../dist/sending/company-rules');
  const roleOf=async u=>(await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:u}}})).role;

  await t.test('C1 five roles are stored as such; only Campaign Managers have per-person sending settings',async()=>{
   assert.deepEqual(await Promise.all(['owner','admin','cm','editor','analyst'].map(a=>roleOf(ids[a]))),['OWNER','ADMIN','CAMPAIGN_MANAGER','EDITOR','ANALYST']);
   for(const a of ['editor','analyst'])assert.equal(await db.companyMemberSettings.count({where:{workspaceId:company.id,userId:ids[a]}}),0,'no sending settings for '+a);
   assert.equal(await db.companyMemberSettings.count({where:{workspaceId:company.id,userId:ids.cm}}),1);
   const people=(await good('owner',cp+'/employees')).people;
   assert.deepEqual(Object.fromEntries(people.map(p=>[p.userId,p.role]))[ids.editor],'EDITOR');
   assert.equal(people.find(p=>p.userId===ids.editor).permissions,undefined,'Editors show no sending settings');
   assert.ok(people.find(p=>p.userId===ids.cm).permissions,'Campaign Managers do');
   status(await request('admin',cp+'/employees/'+ids.editor+'/permissions','PATCH',{canSend:true}),409,'EMPLOYEE_ONLY','settings only for Campaign Managers');
   await resetLimits();status(await request('admin',cp+'/invitations','POST',{email:'pc-x1@example.test',role:'EDITOR',canSend:true}),400,'SETTINGS_ROLE_ONLY','no sending flags for an Editor');
   await resetLimits();status(await request('admin',cp+'/invitations','POST',{email:'pc-x2@example.test',role:'ANALYST',dailyQuota:5}),400,'SETTINGS_ROLE_ONLY');
   for(const role of ['OWNER','SUPERUSER','owner',7]){await resetLimits();status(await request('owner',cp+'/invitations','POST',{email:'pc-x3@example.test',role}),400,undefined,'role refused: '+role);}
   const people2=await good('analyst',cp+'/me').catch(()=>null);assert.ok(people2,'every role can open its own page');
  });

  await t.test('C2 the Owner is protected; Administrators manage Campaign Managers, Editors and Analysts but not Administrators',async()=>{
   for(const [route,body] of [['/suspend'],['/remove',{confirm:true}],['/role',{role:'CAMPAIGN_MANAGER'}],['/role',{role:'ANALYST'}],['/permissions',{canSend:true}]])
    status(await request('admin',cp+'/employees/'+ids.owner+route,route==='/permissions'?'PATCH':'POST',body||{}),403,'OWNER_PROTECTED','admin cannot touch the Owner: '+route);
   for(const a of ['cm','editor','analyst'])status(await request(a,cp+'/employees/'+ids.owner+'/suspend','POST'),403,'COMPANY_ADMIN_REQUIRED');
   status(await request('owner',cp+'/employees/'+ids.owner+'/role','POST',{role:'ADMIN'}),403,'CANNOT_CHANGE_SELF','the Owner cannot demote themself');
   status(await request('owner',cp+'/employees/'+ids.admin+'/role','POST',{role:'OWNER'}),400,undefined,'ownership transfer is not offered');
   assert.equal(await roleOf(ids.owner),'OWNER');assert.equal((await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.owner}}})).status,'ACTIVE');
   // Administrators and other Administrators.
   for(const [route,body] of [['/suspend'],['/role',{role:'CAMPAIGN_MANAGER'}],['/remove',{confirm:true}]])status(await request('admin',cp+'/employees/'+ids.admin2+route,'POST',body||{}),403,'OWNER_REQUIRED','only the Owner manages Administrators: '+route);
   status(await request('admin',cp+'/employees/'+ids.cm+'/role','POST',{role:'ADMIN'}),403,'OWNER_REQUIRED','only the Owner promotes to Administrator');
   await resetLimits();status(await request('admin',cp+'/invitations','POST',{email:'pc-x4@example.test',role:'ADMIN'}),403,'OWNER_REQUIRED');
   // Day-to-day changes by an Administrator.
   let p=await good('admin',cp+'/employees/'+ids.analyst+'/role','POST',{role:'EDITOR'});assert.equal(p.role,'EDITOR');
   p=await good('admin',cp+'/employees/'+ids.analyst+'/role','POST',{role:'CAMPAIGN_MANAGER'});assert.equal(p.role,'CAMPAIGN_MANAGER');assert.ok(p.permissions,'settings are created for a new Campaign Manager');
   assert.equal(p.permissions.canSend,true,'D-C3 company defaults: a Campaign Manager sends on their own');assert.equal(p.permissions.requiresApproval,false);
   p=await good('admin',cp+'/employees/'+ids.analyst+'/role','POST',{role:'ANALYST'});assert.equal(p.role,'ANALYST');
   await good('admin',cp+'/employees/'+ids.analyst+'/suspend','POST');await good('admin',cp+'/employees/'+ids.analyst+'/reactivate','POST');
   const roleEvents=await db.auditEvent.findMany({where:{workspaceId:company.id,action:'company.employee.role_changed',actorUserId:ids.admin}});assert.deepEqual(roleEvents.map(e=>e.metadata.to),['EDITOR','CAMPAIGN_MANAGER','ANALYST']);
   // The Owner can do all of it, including Administrators.
   p=await good('owner',cp+'/employees/'+ids.admin2+'/role','POST',{role:'CAMPAIGN_MANAGER'});assert.equal(p.role,'CAMPAIGN_MANAGER');
   p=await good('owner',cp+'/employees/'+ids.admin2+'/role','POST',{role:'ADMIN'});assert.equal(p.role,'ADMIN');
   const list=(await good('admin',cp+'/employees')).people;
   assert.equal(list.find(x=>x.userId===ids.owner).manageable,false);assert.equal(list.find(x=>x.userId===ids.admin2).manageable,false);assert.equal(list.find(x=>x.userId===ids.cm).manageable,true);
  });

  await t.test('C3 company configuration is for the Owner and Administrators only',async()=>{
   const config=[[cp+'/employees'],[cp+'/policy'],[cp+'/audit'],[cp+'/activity'],[cp+'/domains'],[cp+'/overview'],[cp+'/domains','POST',{domain:'x.example.test'}],[cp+'/profile','PATCH',{legalName:'X'}],[cp+'/invitations','POST',{email:'pc-x5@example.test'}],[cp+'/sending-permission','POST',{confirm:true}]];
   for(const a of ['cm','editor','analyst'])for(const [route,method,body] of config){await resetLimits();const r=await request(a,route,method,body);assert.equal(r.status,403,a+' '+(method||'GET')+' '+route+' '+JSON.stringify(r.data));}
   for(const a of ['owner','admin'])for(const route of ['/employees','/policy','/audit','/activity','/domains','/addresses','/overview'])await good(a,cp+route);
   // Members see only the sender addresses given to them (none yet).
   for(const a of ['cm','editor','analyst'])assert.deepEqual((await good(a,cp+'/addresses')).addresses,[],a);
  });

  await t.test('C4 D-C2 contacts and lists are private to each member: not even the Owner sees them unless shared',async()=>{
   await resetLimits();
   const mine=await good('cm',cp+'/contacts','POST',{email:'cleo-customer@example.test',firstName:'Kim',...ok});
   const cleoList=await good('cm',cp+'/lists','POST',{name:'Cleo everyone',kind:'ALL'});
   for(const a of ['editor','analyst']){
    for(const [route,method,body] of [[cp+'/contacts'],[cp+'/lists'],[cp+'/contacts','POST',{email:'nope@example.test',...ok}],[cp+'/contacts/import/preview','POST',csv('Email\na@example.test\n')],[cp+'/contacts/import','POST',{...csv('Email\na@example.test\n'),mapping:{email:'Email'},...ok}],[cp+'/lists','POST',{name:'X',kind:'ALL'}],[cp+'/contacts/'+mine.id,'PATCH',{firstName:'X'}],[cp+'/contacts/'+mine.id+'/remove','POST'],[cp+'/contacts/sharing','POST',{shared:true}],[cp+'/contacts?owner='+ids.cm]]){
     await resetLimits();const r=await request(a,route,method,body);assert.equal(r.status,403,a+' '+(method||'GET')+' '+route+' '+JSON.stringify(r.data));assert.equal(r.data.code,'COMPANY_ROLE_NOT_ALLOWED');
    }
   }
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:{in:[ids.editor,ids.analyst]}}}),0);
   const viewed=()=>db.auditEvent.count({where:{workspaceId:company.id,action:'company.contact.private_viewed'}});
   const before=await viewed();
   // Not shared: the Owner and Administrators get nothing, by any route.
   for(const a of ['owner','admin']){
    status(await request(a,cp+'/contacts?owner='+ids.cm),403,'PRIVATE_CONTACTS_NOT_SHARED',a+' cannot open an unshared member');
    const all=await good(a,cp+'/contacts?owner=all');assert.ok(!all.contacts.some(x=>x.id===mine.id),a+' owner=all hides private contacts');
    const own=await good(a,cp+'/contacts');assert.ok(!own.contacts.some(x=>x.id===mine.id),a+' own list');assert.equal(own.companyWide,undefined,'no company-wide flag exists any more');
    assert.equal((await good(a,cp+'/contacts?q=cleo-customer')).contacts.length,0,a+' search finds nothing private');
    assert.equal((await good(a,cp+'/contacts?q=cleo-customer')).total,0,a+' counts exclude private contacts');
    status(await request(a,cp+'/contacts/'+mine.id,'PATCH',{firstName:'X'}),404,undefined,a+' cannot edit');
    status(await request(a,cp+'/contacts/'+mine.id+'/remove','POST'),404,undefined,a+' cannot delete');
    assert.ok(!(await good(a,cp+'/lists')).lists.some(l=>l.id===cleoList.id),a+' does not see the member list');
    assert.ok(!(await good(a,cp+'/campaign-options')).lists.some(l=>l.id===cleoList.id),a+' cannot pick the member list as recipients');
    const raw=JSON.stringify(await good(a,cp+'/contacts?owner=all'));assert.ok(!raw.includes('cleo-customer'),a+' no private address in any response');
   }
   assert.equal((await db.contact.findUniqueOrThrow({where:{id:mine.id}})).firstName,'Kim','nothing changed');
   assert.equal(await viewed(),before,'nothing was viewed');
   // Shared (R-14): read only for the Owner and Administrators, every look recorded.
   await good('cm',cp+'/contacts/sharing','POST',{shared:true});
   for(const a of ['owner','admin']){
    const v=await good(a,cp+'/contacts?owner='+ids.cm);assert.ok(v.contacts.some(x=>x.id===mine.id),a+' sees shared contacts');
    status(await request(a,cp+'/contacts/'+mine.id,'PATCH',{firstName:'X'}),404,undefined,a+' still cannot edit a shared contact');
    status(await request(a,cp+'/contacts/'+mine.id+'/remove','POST'),404,undefined,a+' still cannot delete');
   }
   const listLooks=()=>db.auditEvent.count({where:{workspaceId:company.id,action:'company.contact.private_viewed',actorUserId:ids.owner,metadata:{path:['lists'],equals:true}}});
   const l0=await listLooks();assert.ok((await good('owner',cp+'/lists')).lists.some(l=>l.id===cleoList.id),'shared lists are visible while shared');assert.equal(await listLooks(),l0+1,'security review M1: viewing shared lists is recorded too');
   const looks=await db.auditEvent.findMany({where:{workspaceId:company.id,action:'company.contact.private_viewed'}});
   assert.ok(looks.length>=before+2,'each look is recorded');assert.ok([ids.owner,ids.admin].every(u=>looks.some(e=>e.actorUserId===u)));
   status(await request('cm',cp+'/contacts?owner='+ids.owner),403,undefined,'a Campaign Manager never views others');
   // Revoked: access stops at once.
   await good('cm',cp+'/contacts/sharing','POST',{shared:false});
   for(const a of ['owner','admin'])status(await request(a,cp+'/contacts?owner='+ids.cm),403,'PRIVATE_CONTACTS_NOT_SHARED',a+' after revoke');
   assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contacts.sharing_changed',actorUserId:ids.cm}})>=2);
   // Campaign Manager: own contacts only; another member's contact is invisible.
   const adas=await good('admin',cp+'/contacts','POST',{email:'ada-own@example.test',...ok});status(await request('cm',cp+'/contacts/'+adas.id,'PATCH',{firstName:'X'}),404);
   // Cross-company: never, shared or not.
   await good('cm',cp+'/contacts/sharing','POST',{shared:true});
   status(await request('outsider',cp+'/contacts?owner='+ids.cm),404,undefined,'another company');
   status(await request('outsider',op+'/contacts?owner='+ids.cm),403,'PRIVATE_CONTACTS_NOT_SHARED','not a member of this company');
   status(await request('outsider',op+'/contacts/'+mine.id,'PATCH',{firstName:'X'}),404);
   await good('cm',cp+'/contacts/sharing','POST',{shared:false});
  });

  let address;
  await t.test('C5 Campaign Manager runs the whole campaign lifecycle with no Administrator involved',async()=>{
   await resetLimits();
   await good('owner',cp+'/sending-permission','POST',{confirm:true});
   owned=true;providerVerified=true;
   let d=await good('admin',cp+'/domains','POST',{domain:'mail.pc.example.test'});
   for(let i=0;i<6&&!d.usable;i++){await resetLimits();d=await good('admin',cp+'/domains/'+d.id+'/check','POST');}
   assert.equal(d.usable,true,'Administrators run the domain workflow: '+JSON.stringify(d.technical));
   address=await good('admin',cp+'/addresses','POST',{localPart:'hello',domainId:d.id,displayName:'Phase C',kind:'SHARED',sharedReason:'Marketing team inbox for tests'});
   process.env.COMPANY_STAFF_SENDER_CONFIRMATION='true';try{await good('staff','/platform/company-addresses/'+address.id+'/confirm','POST',{reason:'Phase C local test, no email'});}finally{delete process.env.COMPANY_STAFF_SENDER_CONFIRMATION;}
   for(const a of ['editor','analyst'])status(await request('admin',cp+'/addresses/'+address.id+'/assign','POST',{userId:ids[a]}),409,'ROLE_CANNOT_SEND','no sender address for '+a);
   await good('admin',cp+'/addresses/'+address.id+'/assign','POST',{userId:ids.cm});
   const cmSettings=await db.companyMemberSettings.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}}});
   assert.deepEqual([cmSettings.canSend,cmSettings.requiresApproval],[true,false],'D-C3: a new Campaign Manager sends on their own by default, nobody set anything');
   const list=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   let c=await good('cm',cp+'/campaigns','POST',{name:'Cleo spring'});
   assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.campaign.created',metadata:{path:['campaignId'],equals:c.id}}}),'created with its record');
   c=await good('cm',cp+'/campaigns/'+c.id,'PATCH',{subject:'Spring',heading:'Hello',message:'Our spring news.',senderAddressId:address.id,segmentId:list.id,version:c.version});
   assert.deepEqual(c.rights,{canEdit:true,canManage:true,canDelete:true,canChooseAudience:true,canChangeSender:true,canRequestApproval:true,canApprove:true,canSend:true,canSchedule:true,needsAdminApproval:false});
   const pv=await good('cm',cp+'/campaigns/'+c.id+'/preview');assert.equal(pv.subject,'Spring');
   c=await good('cm',cp+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});
   assert.equal(c.status,'APPROVED','D-C3: getting ready approves it at once, no second step and no Administrator');
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.campaign.approve',actorUserId:ids.cm,metadata:{path:['selfApproved'],equals:true}}}),1,'recorded as their own approval');
   const when=new Date(Date.now()+3*86400000).toISOString().slice(0,16);
   c=await good('cm',cp+'/campaigns/'+c.id+'/schedule','POST',{version:c.version,localDateTime:when,timezone:'UTC'});assert.equal(c.status,'SCHEDULED');
   c=await good('cm',cp+'/campaigns/'+c.id+'/unschedule','POST',{version:c.version});
   // Safety controls still apply to an independent sender: while sending is suspended nothing is created.
   const held=await request('cm',cp+'/campaigns/'+c.id+'/send','POST',{version:c.version});
   assert.ok(held.status>=400&&held.status<500,'suspension holds: '+held.status+' '+JSON.stringify(held.data));assert.ok(!['NO_SEND_PERMISSION','COMPANY_ROLE_NOT_ALLOWED','ADMIN_APPROVAL_REQUIRED'].includes(held.data.code),'refused by the safety control, not by role: '+held.data.code);
   assert.equal(await db.campaignSendJob.count({where:{campaignId:c.id}}),0,'no delivery while suspended');
   // With the suspension lifted for this local process only (the provider fetcher still refuses every campaign email),
   // the Campaign Manager's own send is accepted by the engine: a delivery job exists with the Campaign Manager as actor.
   // Platform approval of the company is a staff precondition (K-S3), not an approval of this campaign; without it
   // an independent sender is refused even with the suspension lifted.
   // Approval is automatic once the domain is verified (owner decision 2026-12-22); a platform revocation still refuses.
   assert.ok((await db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:company.id}})).platformApprovedAt,'approved automatically');
   await db.workspaceSendingSetting.update({where:{workspaceId:company.id},data:{platformApprovedAt:null,platformApprovedBy:null,platformApprovalRevokedAt:new Date()}});
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{status(await request('cm',cp+'/campaigns/'+c.id+'/send','POST',{version:c.version}),400,'SEND_BLOCKED','approval revoked by the platform');}finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';}
   assert.equal(await db.campaignSendJob.count({where:{campaignId:c.id}}),0);
   await require('./phase7c-fixtures.cjs').platformApproved(db,company.id);
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{c=await good('cm',cp+'/campaigns/'+c.id);const sent=await request('cm',cp+'/campaigns/'+c.id+'/send','POST',{version:c.version});
    assert.ok(sent.status<300,'Campaign Manager sends without anyone else: '+sent.status+' '+JSON.stringify(sent.data));
    const job=await db.campaignSendJob.findFirstOrThrow({where:{campaignId:c.id}});assert.equal(job.actorUserId,ids.cm);
    c=await good('cm',cp+'/campaigns/'+c.id+'/cancel','POST',{version:sent.data.version});
   }finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';}
   assert.equal(await db.campaignRecipient.count({where:{workspaceId:company.id,state:{in:['ACCEPTED','DELIVERED']}}}),0,'nothing ever left the process');
   const acts=(await db.auditEvent.findMany({where:{workspaceId:company.id,metadata:{path:['campaignId'],equals:c.id}}})).map(e=>[e.action,e.actorUserId]);
   assert.ok(acts.every(([,u])=>u===ids.cm),'every step was the Campaign Manager: '+JSON.stringify(acts));
   // The engine agrees: a Campaign Manager whose settings allow sending may dispatch.
   assert.equal(rules.companyMayDispatch('CAMPAIGN_MANAGER',true),true);assert.equal(rules.companyMayDispatch('CAMPAIGN_MANAGER',false),false);
   for(const r of ['EDITOR','ANALYST',null,'VIEWER'])assert.equal(rules.companyMayDispatch(r,true),false,'never dispatches: '+r);
   for(const r of ['OWNER','ADMIN'])assert.equal(rules.companyMayDispatch(r,false),true);
   // Security review L1: with separation of duties on, asking never approves one's own campaign.
   await db.workspace.update({where:{id:company.id},data:{campaignSeparationOfDuties:true}});
   try{let c3=await good('cm',cp+'/campaigns','POST',{name:'Cleo separated'});
    c3=await good('cm',cp+'/campaigns/'+c3.id,'PATCH',{subject:'S',heading:'H',message:'M',senderAddressId:address.id,segmentId:list.id,version:c3.version});
    c3=await good('cm',cp+'/campaigns/'+c3.id+'/request-approval','POST',{version:c3.version});assert.notEqual(c3.status,'APPROVED','waits for a second person, no error');
   }finally{await db.workspace.update({where:{id:company.id},data:{campaignSeparationOfDuties:false}});}
   // Administrators can still require approval for a person: then the Campaign Manager cannot approve their own campaign.
   await set(ids.cm,{requiresApproval:true});
   let c2=await good('cm',cp+'/campaigns','POST',{name:'Cleo needs approval'});
   c2=await good('cm',cp+'/campaigns/'+c2.id,'PATCH',{subject:'S',heading:'H',message:'M',senderAddressId:address.id,segmentId:list.id,version:c2.version});
   assert.equal(c2.rights.needsAdminApproval,true);
   c2=await good('cm',cp+'/campaigns/'+c2.id+'/request-approval','POST',{version:c2.version});assert.notEqual(c2.status,'APPROVED','waits for an Administrator');
   status(await request('cm',cp+'/campaigns/'+c2.id+'/approve','POST',{version:c2.version}),403,'ADMIN_APPROVAL_REQUIRED');
   c2=await good('admin',cp+'/campaigns/'+c2.id+'/approve','POST',{version:c2.version});assert.equal(c2.status,'APPROVED','an Administrator approves');
   await set(ids.cm,{requiresApproval:false});
   // Deleting: never-sent campaigns only.
   const draft=await good('cm',cp+'/campaigns','POST',{name:'Throwaway'});
   status(await request('editor',cp+'/campaigns/'+draft.id+'/delete','POST',{version:draft.version}),404,undefined,'not visible to an Editor');
   assert.deepEqual(await good('cm',cp+'/campaigns/'+draft.id+'/delete','POST',{version:draft.version}),{ok:true,deleted:true});
   status(await request('cm',cp+'/campaigns/'+draft.id),404,undefined,'gone from the company screens');
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.campaign.deleted',actorUserId:ids.cm}}),1);
  });

  await t.test('C6 Editors prepare content only; Analysts only read',async()=>{
   await resetLimits();
   const opts=await good('editor',cp+'/campaign-options');assert.deepEqual([opts.addresses,opts.lists],[[],[]],'no recipients or sender for an Editor');
   let e=await good('editor',cp+'/campaigns','POST',{name:'Edna draft'});
   assert.deepEqual(e.rights,{canEdit:true,canManage:true,canDelete:true,canChooseAudience:false,canChangeSender:false,canRequestApproval:false,canApprove:false,canSend:false,canSchedule:false,needsAdminApproval:false});
   e=await good('editor',cp+'/campaigns/'+e.id,'PATCH',{subject:'Edited',heading:'Hi',message:'Content by the Editor.',version:e.version});assert.equal(e.message,'Content by the Editor.');
   const ownerList=await good('owner',cp+'/lists','POST',{name:'Owner list',kind:'ALL'});
   status(await request('editor',cp+'/campaigns/'+e.id,'PATCH',{segmentId:ownerList.id,version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','no recipients');
   status(await request('editor',cp+'/campaigns/'+e.id,'PATCH',{senderAddressId:address.id,version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','no sender');
   // Security review M3: the sender name and reply-to address are sender settings too. Sending the unchanged name back is fine.
   status(await request('editor',cp+'/campaigns/'+e.id,'PATCH',{replyTo:'outside@example.test',version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','no reply-to');
   status(await request('editor',cp+'/campaigns/'+e.id,'PATCH',{senderName:'Someone else',version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','no sender name');
   e=await good('editor',cp+'/campaigns/'+e.id,'PATCH',{senderName:e.senderName,subject:'Edited',version:e.version});assert.equal(e.subject,'Edited','unchanged sender name is accepted');
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:e.id}})).replyTo,'','reply-to never changed');
   for(const a of ['request-approval','approve','send','schedule','pause','resume','cancel'])status(await request('editor',cp+'/campaigns/'+e.id+'/'+a,'POST',{version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','Editor cannot '+a);
   // The Editor hands the campaign to a Campaign Manager, who adds recipients and sends it.
   await good('editor',cp+'/campaigns/'+e.id+'/collaborators','POST',{userId:ids.cm});
   const list=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   const asCm=await good('cm',cp+'/campaigns/'+e.id);assert.equal(asCm.rights.canChooseAudience,true);
   status(await request('cm',cp+'/campaigns/'+e.id,'PATCH',{segmentId:list.id,version:asCm.version}),403,'LIST_NOT_VISIBLE','the campaign owner’s lists only (Phase B rule is unchanged)');
   e=await good('admin',cp+'/campaigns/'+e.id,'PATCH',{senderAddressId:address.id,version:asCm.version});assert.equal(e.senderAddressId,address.id,'an Administrator can finish an Editor’s campaign');
   // Analyst: reads, never changes.
   const visibleToAnalyst=await good('analyst',cp+'/campaigns');assert.ok(Array.isArray(visibleToAnalyst.campaigns));
   status(await request('analyst',cp+'/campaigns','POST',{name:'nope'}),403,'COMPANY_ROLE_NOT_ALLOWED');
   status(await request('analyst',cp+'/campaigns/'+e.id),404,undefined,'private campaigns stay private');
   e=await good('admin',cp+'/campaigns/'+e.id+'/visibility','POST',{visibility:'COMPANY'});
   const ro=await good('analyst',cp+'/campaigns/'+e.id);assert.equal(ro.rights.canEdit,false);assert.equal(ro.rights.canSend,false);
   status(await request('analyst',cp+'/campaigns/'+e.id,'PATCH',{subject:'x',version:ro.version}),403,'CAMPAIGN_READ_ONLY');
   for(const a of ['delete','send','request-approval'])status(await request('analyst',cp+'/campaigns/'+e.id+'/'+a,'POST',{version:ro.version}),403,undefined,'Analyst cannot '+a);
   const opts2=await good('analyst',cp+'/campaign-options');assert.deepEqual([opts2.addresses,opts2.lists,opts2.people],[[],[],[]]);
   // Reports: company-wide for Owner, Administrator and Analyst; own campaigns for the others.
   for(const [a,scope] of [['owner','company'],['admin','company'],['analyst','company'],['cm','mine'],['editor','mine']])assert.equal((await good(a,cp+'/reports')).scope,scope,a);
   // Approvals inbox: an Analyst has nothing waiting.
   assert.deepEqual((await good('analyst',cp+'/approvals')).items,[]);
  });

  await t.test('C7 a new company with only an Owner and a Campaign Manager: the Campaign Manager creates, schedules and sends alone',async()=>{
   await resetLimits();
   const roles=(await db.membership.findMany({where:{workspaceId:other.id}})).map(m=>m.role).sort();assert.deepEqual(roles,['CAMPAIGN_MANAGER','OWNER']);
   const ov=await good('outsider',op+'/overview');assert.ok(ov,'dashboard works');
   const ppl=await good('outsider',op+'/employees');assert.equal(ppl.people.length,2);
   const st=await db.companyMemberSettings.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:other.id,userId:ids.cm2}}});
   assert.deepEqual([st.canSend,st.requiresApproval],[true,false],'defaults, nobody changed anything');
   // The Owner sets up sending once (permission, domain, address) and gives the address to the Campaign Manager.
   await good('outsider',op+'/sending-permission','POST',{confirm:true});
   let d=await good('outsider',op+'/domains','POST',{domain:'mail.solo.example.test'});
   for(let i=0;i<6&&!d.usable;i++){await resetLimits();d=await good('outsider',op+'/domains/'+d.id+'/check','POST');}
   assert.equal(d.usable,true);
   const addr=await good('outsider',op+'/addresses','POST',{localPart:'news',domainId:d.id,displayName:'Solo',kind:'SHARED',sharedReason:'Shop newsletter for tests'});
   process.env.COMPANY_STAFF_SENDER_CONFIRMATION='true';try{await good('staff','/platform/company-addresses/'+addr.id+'/confirm','POST',{reason:'Phase C local test, no email'});}finally{delete process.env.COMPANY_STAFF_SENDER_CONFIRMATION;}
   await good('outsider',op+'/addresses/'+addr.id+'/assign','POST',{userId:ids.cm2});
   await good('cm2',op+'/contacts','POST',{email:'solo-customer@example.test',...ok});const list=await good('cm2',op+'/lists','POST',{name:'All mine',kind:'ALL'});
   let c=await good('cm2',op+'/campaigns','POST',{name:'Solo'});assert.equal(c.rights.canSend,true);assert.equal(c.rights.needsAdminApproval,false);
   c=await good('cm2',op+'/campaigns/'+c.id,'PATCH',{subject:'Solo news',heading:'Hello',message:'News from the shop.',senderAddressId:addr.id,segmentId:list.id,version:c.version});
   assert.equal((await good('cm2',op+'/campaigns/'+c.id+'/preview')).subject,'Solo news');
   c=await good('cm2',op+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});assert.equal(c.status,'APPROVED');
   const when=new Date(Date.now()+2*86400000).toISOString().slice(0,16);
   c=await good('cm2',op+'/campaigns/'+c.id+'/schedule','POST',{version:c.version,localDateTime:when,timezone:'UTC'});assert.equal(c.status,'SCHEDULED');
   c=await good('cm2',op+'/campaigns/'+c.id+'/unschedule','POST',{version:c.version});
   await require('./phase7c-fixtures.cjs').platformApproved(db,other.id);
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{const sent=await request('cm2',op+'/campaigns/'+c.id+'/send','POST',{version:c.version});assert.ok(sent.status<300,'sent by the Campaign Manager alone: '+sent.status+' '+JSON.stringify(sent.data));
    const job=await db.campaignSendJob.findFirstOrThrow({where:{campaignId:c.id}});assert.equal(job.actorUserId,ids.cm2);assert.equal(job.workspaceId,other.id);
   }finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';}
   const acts=(await db.auditEvent.findMany({where:{workspaceId:other.id,metadata:{path:['campaignId'],equals:c.id}}})).map(e=>e.actorUserId);
   assert.ok(acts.length&&acts.every(u=>u===ids.cm2),'no Owner or Administrator step: '+JSON.stringify(acts));
   assert.equal((await good('cm2',op+'/reports')).scope,'mine');
  });

  await t.test('C8 IDOR and cross-company: every route checks the company and the person',async()=>{
   await resetLimits();
   const cmCampaign=await good('cm',cp+'/campaigns','POST',{name:'Private to Cleo'});
   const soloCampaign=(await good('cm2',op+'/campaigns')).campaigns[0];
   // People outside the company.
   for(const [route,method,body] of [[cp+'/campaigns/'+cmCampaign.id],[cp+'/contacts'],[cp+'/employees'],[cp+'/reports'],[cp+'/employees/'+ids.cm+'/role','POST',{role:'EDITOR'}],[cp+'/employees/'+ids.owner+'/remove','POST',{confirm:true}]]){
    const r=await request('cm2',route,method,body);assert.equal(r.status,404,'outsider '+route+' '+JSON.stringify(r.data));
   }
   // Another company's objects through your own company.
   for(const a of ['owner','admin','cm'])for(const route of [cp+'/campaigns/'+soloCampaign.id,cp+'/campaigns/'+soloCampaign.id+'/preview'])status(await request(a,route),404,undefined,a+' '+route);
   status(await request('owner',cp+'/campaigns/'+soloCampaign.id+'/delete','POST',{version:1}),404);
   status(await request('owner',cp+'/employees/'+ids.cm2+'/role','POST',{role:'EDITOR'}),404,undefined,'a member of another company');
   status(await request('owner',cp+'/employees/'+ids.cm2+'/remove','POST',{confirm:true}),404);
   const soloContact=(await db.contact.findFirstOrThrow({where:{workspaceId:other.id}}));
   status(await request('owner',cp+'/contacts/'+soloContact.id,'PATCH',{firstName:'X'}),404,undefined,'company-wide means this company only');
   status(await request('owner',cp+'/contacts?owner='+ids.cm2),403,'PRIVATE_CONTACTS_NOT_SHARED','someone from another company looks exactly like an unshared member: nothing shown, membership not revealed');
   // Inside the company, across people.
   for(const a of ['editor','analyst'])status(await request(a,cp+'/campaigns/'+cmCampaign.id),404,undefined,a);
   status(await request('editor',cp+'/campaigns/'+cmCampaign.id,'PATCH',{subject:'x',version:cmCampaign.version}),404);
   status(await request('editor',cp+'/campaigns/'+cmCampaign.id+'/collaborators','POST',{userId:ids.editor}),404);
   status(await request('cm',cp+'/campaigns/'+(await good('editor',cp+'/campaigns','POST',{name:'E2'})).id),404,undefined,'an Editor’s private campaign');
   for(const a of ['cm','editor','analyst'])status(await request(a,cp+'/employees/'+ids.cm+'/role','POST',{role:'ADMIN'}),403,'COMPANY_ADMIN_REQUIRED','no self-promotion: '+a);
   status(await request('cm',cp+'/employees/'+ids.cm+'/permissions','PATCH',{canSend:true,requiresApproval:false}),403,'COMPANY_ADMIN_REQUIRED','no changing your own settings');
   status(await request('admin',cp+'/employees/'+ids.admin+'/role','POST',{role:'CAMPAIGN_MANAGER'}),403,'CANNOT_CHANGE_SELF');
   // The generic workspace member routes refuse company workspaces (existing COMPANY_WORKSPACE_ROUTE guard), so nobody bypasses Owner protection, O2 or the audit trail.
   const ownerMember=await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.owner}}}),cmMember=await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}}});
   for(const [actor,route,body] of [['admin','/members/'+ownerMember.id+'/suspend'],['admin','/members/'+cmMember.id+'/remove',{confirm:true}],['owner','/members/'+cmMember.id+'/role',{role:'OWNER'}],['admin','/member-admin']]){
    await resetLimits();status(await request(actor,'/workspaces/'+company.id+route,...(route==='/member-admin'?['GET']:['POST',body||{}])),404,'COMPANY_WORKSPACE_ROUTE','generic route refused: '+actor+' '+route);
   }
   assert.equal(await roleOf(ids.owner),'OWNER');assert.equal(await roleOf(ids.cm),'CAMPAIGN_MANAGER');
   // Body fields cannot smuggle an owner or company.
   status(await request('cm',cp+'/campaigns','POST',{name:'x',ownerUserId:ids.owner}),400);
   status(await request('cm',cp+'/campaigns','POST',{name:'x',workspaceId:other.id}),400);
   status(await request('cm',cp+'/campaigns/'+cmCampaign.id,'PATCH',{ownerUserId:ids.owner,version:cmCampaign.version}),400);
  });

  await t.test('C9 O2: removing a person is one transaction — a failure part-way changes nothing',async()=>{
   await resetLimits();
   const work=await good('analyst',cp+'/me');void work;
   // Give the Editor some work that must move.
   const ed=await good('editor',cp+'/campaigns','POST',{name:'Edna keeps this'});
   await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION pc_fail_removed() RETURNS trigger AS $$ BEGIN IF NEW."action"='company.employee.removed' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
   await db.$executeRawUnsafe(`CREATE TRIGGER pc_fail_removed BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION pc_fail_removed()`);
   try{
    const r=await request('owner',cp+'/employees/'+ids.editor+'/remove','POST',{confirm:true,reassignTo:ids.cm});
    assert.ok(r.status>=500,'the injected failure surfaces: '+r.status+' '+JSON.stringify(r.data));
    assert.doesNotMatch(JSON.stringify(r.data),/injected failure|prisma|stack/i,'no internals leak');
   }finally{await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS pc_fail_removed ON "AuditEvent"`);await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS pc_fail_removed()`);}
   const still=await db.membership.findUnique({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.editor}}});assert.ok(still,'membership kept');assert.equal(still.role,'EDITOR');
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:ed.id}})).ownerUserId,ids.editor,'campaigns not moved');
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.employee.removed',metadata:{path:['userId'],equals:ids.editor}}}),0);
   // Heir checks.
   status(await request('owner',cp+'/employees/'+ids.editor+'/remove','POST',{confirm:true,reassignTo:ids.cm2}),400,undefined,'the heir must be a member here');
   status(await request('owner',cp+'/employees/'+ids.editor+'/remove','POST',{confirm:true,reassignTo:ids.editor}),400);
   // Retry works and moves everything at once.
   const ok2=await good('admin',cp+'/employees/'+ids.editor+'/remove','POST',{confirm:true,reassignTo:ids.cm});assert.equal(ok2.removed,true);assert.ok(ok2.campaigns>=1);
   assert.equal(await db.membership.count({where:{workspaceId:company.id,userId:ids.editor}}),0);
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:ed.id}})).ownerUserId,ids.cm);
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.employee.removed',metadata:{path:['userId'],equals:ids.editor}}}),1);
  });

  await t.test('C10 O2: creating a campaign is one transaction — no campaign without its owner and record',async()=>{
   await resetLimits();
   const before=await db.campaign.count({where:{workspaceId:company.id}});
   await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION pc_fail_created() RETURNS trigger AS $$ BEGIN IF NEW."action"='company.campaign.created' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
   await db.$executeRawUnsafe(`CREATE TRIGGER pc_fail_created BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION pc_fail_created()`);
   try{const r=await request('cm',cp+'/campaigns','POST',{name:'Never half made'});assert.ok(r.status>=500,'refused: '+r.status);}
   finally{await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS pc_fail_created ON "AuditEvent"`);await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS pc_fail_created()`);}
   assert.equal(await db.campaign.count({where:{workspaceId:company.id}}),before,'no orphan campaign');
   assert.equal(await db.campaign.count({where:{workspaceId:company.id,name:'Never half made'}}),0);
   const made=await good('cm',cp+'/campaigns','POST',{name:'Made whole'});
   const row=await db.campaign.findUniqueOrThrow({where:{id:made.id}});assert.equal(row.ownerUserId,ids.cm);assert.equal(row.visibility,'PRIVATE');
   assert.equal(await db.campaign.count({where:{workspaceId:company.id,ownerUserId:null}}),0,'every company campaign has an owner');
  });

  await t.test('C11 role migration: company Employees (stored as EDITOR) become Campaign Managers; idempotent; company-only',async()=>{
   const sql=require('node:fs').readFileSync(path.join(__dirname,'..','prisma','migrations','20261212120000_company_roles','migration.sql'),'utf8');
   for(const a of ['m1','m2'])await register(app,good,a,{email:'pc-'+a+'@example.test',password:pw,name:'Migr '+a});
   const m1=await userId('pc-m1@example.test'),m2=await userId('pc-m2@example.test');
   await db.membership.create({data:{workspaceId:company.id,userId:m1,role:'EDITOR'}});
   await db.membership.create({data:{workspaceId:individual.id,userId:m2,role:'EDITOR'}});
   const inv=await db.invitation.create({data:{workspaceId:company.id,email:'pc-legacy@example.test',role:'EDITOR',tokenHash:randomBytes(32).toString('hex'),expiresAt:new Date(Date.now()+86400000)}});
   const used=await db.invitation.create({data:{workspaceId:company.id,email:'pc-used@example.test',role:'EDITOR',tokenHash:randomBytes(32).toString('hex'),expiresAt:new Date(Date.now()+86400000),acceptedAt:new Date()}});
   const indInv=await db.invitation.create({data:{workspaceId:individual.id,email:'pc-ind@example.test',role:'EDITOR',tokenHash:randomBytes(32).toString('hex'),expiresAt:new Date(Date.now()+86400000)}});
   const snapshot=async()=>JSON.stringify(await db.membership.findMany({orderBy:[{workspaceId:'asc'},{userId:'asc'}],select:{workspaceId:true,userId:true,role:true,status:true}}));
   await db.$executeRawUnsafe(sql);
   assert.equal((await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:company.id,userId:m1}}})).role,'CAMPAIGN_MANAGER');
   assert.equal((await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:individual.id,userId:m2}}})).role,'EDITOR','individual workspaces are untouched');
   assert.equal((await db.invitation.findUniqueOrThrow({where:{id:inv.id}})).role,'CAMPAIGN_MANAGER');
   assert.equal((await db.invitation.findUniqueOrThrow({where:{id:used.id}})).role,'EDITOR','accepted invitations are history and stay');
   assert.equal((await db.invitation.findUniqueOrThrow({where:{id:indInv.id}})).role,'EDITOR');
   for(const [a,r] of [['owner','OWNER'],['admin','ADMIN'],['cm','CAMPAIGN_MANAGER'],['analyst','ANALYST']])assert.equal(await roleOf(ids[a]),r,'other roles unchanged: '+a);
   const after=await snapshot();await db.$executeRawUnsafe(sql);assert.equal(await snapshot(),after,'running it again changes nothing');
   assert.equal(await db.membership.count({where:{workspace:{kind:'COMPANY'},role:'EDITOR'}}),0);
  });

  await t.test('C12 D-C5 CSV report export: scoped, escaped, no contact data, audited',async()=>{
   await resetLimits();
   // A completed delivery in the company with real recipient rows. The campaign name tries formula and CSV injection.
   const evil='=HYPERLINK("http://x.test","a"),b\nline';
   const job=await db.campaignSendJob.findFirstOrThrow({where:{workspaceId:company.id,actorUserId:ids.cm},include:{campaign:true}});
   await db.campaign.update({where:{id:job.campaignId},data:{name:evil}});
   await db.campaignSendJob.update({where:{id:job.id},data:{state:'COMPLETED',completedAt:new Date()}});
   await db.campaignRecipient.deleteMany({where:{jobId:job.id}});
   const rec=(n,extra)=>({workspaceId:company.id,jobId:job.id,email:'secret'+n+'@customer.example.test',normalizedEmail:'secret'+n+'@customer.example.test',destinationDomain:'customer.example.test',messageId:'pc-export-'+n+'-'+Date.now(),...extra});
   await db.campaignRecipient.createMany({data:[rec(1,{state:'DELIVERED',acceptedAt:new Date(),deliveredAt:new Date()}),rec(2,{state:'DELIVERED',acceptedAt:new Date(),deliveredAt:new Date(),unsubscribedAt:new Date()}),rec(3,{state:'BOUNCED',acceptedAt:new Date(),bouncedAt:new Date()}),rec(4,{state:'FAILED'})]});
   const ex=async(actor,query,companyPath=cp,extra={})=>{const r=await fetch(base+'/api'+companyPath+'/reports/export?'+query,{headers:{Origin:'http://localhost:3000',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...extra}});const buf=Buffer.from(await r.arrayBuffer());return {status:r.status,headers:r.headers,buf,text:buf.toString('utf8'),data:(r.headers.get('content-type')||'').includes('json')?JSON.parse(buf.toString('utf8')):null};};
   const audits=()=>db.auditEvent.count({where:{workspaceId:company.id,action:'company.report.exported'}});
   const a0=await audits();
   const r=await ex('owner','type=campaigns&days=30');
   assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'text/csv; charset=utf-8');assert.match(r.headers.get('content-disposition'),/^attachment; filename="company-report-campaigns-\d{4}-\d{2}-\d{2}\.csv"$/);
   assert.match(r.headers.get('cache-control'),/no-store/);assert.equal(r.headers.get('x-content-type-options'),'nosniff');
   assert.deepEqual([...r.buf.subarray(0,3)],[0xef,0xbb,0xbf],'UTF-8 BOM for spreadsheet apps');
   const lines=r.text.slice(1).split('\r\n');assert.ok(lines[0].startsWith('"Campaign","Campaign ID"'));
   assert.ok(r.text.includes('"\'=HYPERLINK(""http://x.test"",""a""),b\nline"'),'formula neutralised, quotes doubled, comma and newline kept inside one field');
   assert.ok(!/secret\d@/.test(r.text)&&!r.text.includes('customer.example.test'),'no recipient address or domain in a report');
   assert.ok(!r.text.includes('cleo-customer'),'no contact data');
   const row=r.text.split('\r\n').find(l=>l.includes(job.campaignId));assert.ok(row,'the delivery is listed');
   assert.ok(row.includes('"COMPLETED","4","3","2","1","0","1","50.0","0","0"'),'recipients 4, accepted 3, delivered 2, bounced 1, complaints 0, unsubscribed 1, rate 50%: '+row);
   assert.equal(await audits(),a0+1,'every export is recorded');
   const ev=await db.auditEvent.findFirstOrThrow({where:{workspaceId:company.id,action:'company.report.exported',actorUserId:ids.owner},orderBy:{createdAt:'desc'}});assert.deepEqual(ev.metadata,{type:'campaigns',scope:'company',days:30});
   // Scope: Owner, Administrator and Analyst company-wide; Campaign Manager own; Editor never.
   for(const a of ['admin','analyst'])assert.ok((await ex(a,'type=campaigns')).text.includes(job.campaignId),a+' sees company deliveries');
   assert.ok((await ex('cm','type=campaigns')).text.includes(job.campaignId),'the Campaign Manager sees their own');
   const adminOnly=await ex('admin2','type=campaigns');assert.equal(adminOnly.status,200);
   // The Editor was removed in C9, so the Analyst is an Editor for a moment.
   await good('admin',cp+'/employees/'+ids.analyst+'/role','POST',{role:'EDITOR'});
   try{status(await ex('analyst','type=campaigns'),403,'COMPANY_ROLE_NOT_ALLOWED','Editors cannot export');status(await ex('analyst','type=people'),403,'COMPANY_ROLE_NOT_ALLOWED');}
   finally{await good('admin',cp+'/employees/'+ids.analyst+'/role','POST',{role:'ANALYST'});}
   const people=await ex('analyst','type=people');assert.equal(people.status,200);assert.ok(people.text.includes('Cleo Manager'),'per-person totals by name');assert.ok(!people.text.includes('@'),'no email addresses at all');
   const one=await ex('cm','type=campaign&campaignId='+job.campaignId);assert.equal(one.status,200);assert.match(one.headers.get('content-disposition'),/company-report-campaign-/);
   // An Analyst's report never includes another company's deliveries; a campaign from another company is not found.
   const otherJob=await db.campaignSendJob.findFirst({where:{workspaceId:other.id}});
   if(otherJob){await db.campaignSendJob.update({where:{id:otherJob.id},data:{state:'COMPLETED'}});assert.ok(!(await ex('owner','type=campaigns')).text.includes(otherJob.campaignId),'no cross-company rows');
    status(await ex('owner','type=campaign&campaignId='+otherJob.campaignId),404,undefined,'another company campaign');}
   status(await ex('owner','type=campaigns',op),404,undefined,'not a member of the other company');
   status(await ex('outsider','type=campaigns'),404,undefined,'outsider cannot export this company');
   // A Campaign Manager cannot export someone else's campaign.
   const adminCampaign=await good('admin',cp+'/campaigns','POST',{name:'Admin own'});
   status(await ex('cm','type=campaign&campaignId='+adminCampaign.id),404,undefined,'outside the Campaign Manager scope');
   status(await ex('owner','type=contacts'),400,'EXPORT_TYPE_INVALID');status(await ex('owner','type=campaign&campaignId=nope'),404);
   const anon=await fetch(base+'/api'+cp+'/reports/export?type=campaigns',{headers:{Origin:'http://localhost:3000'}});assert.equal(anon.status,401);
   // Security review L2: a download started by another site is refused and not recorded.
   const a1=await audits();status(await ex('owner','type=campaigns',cp,{'Sec-Fetch-Site':'cross-site'}),403,'CROSS_SITE_REFUSED');status(await ex('owner','type=campaigns',cp,{'Sec-Fetch-Site':'same-site'}),403,'CROSS_SITE_REFUSED');assert.equal(await audits(),a1);
   assert.equal((await ex('owner','type=campaigns',cp,{'Sec-Fetch-Site':'same-origin'})).status,200);
   // A member without a display name appears without their email address; people are counted per account.
   await db.user.update({where:{id:ids.cm},data:{displayName:null}});
   try{const anonymous=await ex('owner','type=people');assert.ok(anonymous.text.includes('Member without a name'));assert.ok(!anonymous.text.includes('@'),'no account email either');}finally{await db.user.update({where:{id:ids.cm},data:{displayName:'Cleo Manager'}});}
   // Days other than 7/30/90/365 fall back to 30.
   assert.equal((await ex('owner','type=campaigns&days=99999')).status,200);
   const ev2=await db.auditEvent.findFirstOrThrow({where:{workspaceId:company.id,action:'company.report.exported',actorUserId:ids.owner},orderBy:{createdAt:'desc'}});assert.equal(ev2.metadata.days,30);
   // Refused exports are not recorded as downloads.
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.report.exported',metadata:{path:['type'],equals:'contacts'}}}),0,'refused exports are not recorded as downloads');
  });

  await t.test('C13 D-C3 migration: only the six column defaults change; stored settings and safety controls are untouched; idempotent',async()=>{
   const sql=require('node:fs').readFileSync(path.join(__dirname,'..','prisma','migrations','20261213120000_company_independent_sending','migration.sql'),'utf8');
   const TABLES=['CompanySendingPolicy','CompanyMemberSettings','CompanyInvitationTerms'];
   const SIX=[['CompanySendingPolicy','defaultCanSend'],['CompanySendingPolicy','defaultRequiresApproval'],['CompanyMemberSettings','canSend'],['CompanyMemberSettings','requiresApproval'],['CompanyInvitationTerms','canSend'],['CompanyInvitationTerms','requiresApproval']];
   const defaults=async()=>Object.fromEntries((await db.$queryRawUnsafe(`SELECT table_name, column_name, column_default FROM information_schema.columns WHERE table_schema=current_schema() AND table_name = ANY($1::text[]) ORDER BY 1,2`,TABLES)).map(r=>[r.table_name+'.'+r.column_name,r.column_default]));
   const rows=async()=>JSON.stringify(await Promise.all([db.companySendingPolicy.findMany({orderBy:{workspaceId:'asc'}}),db.companyMemberSettings.findMany({orderBy:[{workspaceId:'asc'},{userId:'asc'}]}),db.companyInvitationTerms.findMany({orderBy:{invitationId:'asc'}}).catch(()=>db.companyInvitationTerms.findMany()),db.platformSendingControl.findMany(),db.workspaceSendingSetting.findMany({orderBy:{workspaceId:'asc'}}),db.workspace.findMany({select:{id:true,campaignSeparationOfDuties:true},orderBy:{id:'asc'}})]));
   const after=await defaults();
   for(const [t2,c] of SIX)assert.match(String(after[t2+'.'+c]),/^(true|false)$/,'default present for '+t2+'.'+c);
   assert.deepEqual(SIX.map(([t2,c])=>after[t2+'.'+c]),['true','false','true','false','true','false']);
   // An existing company whose admin chose the old, stricter values, and a platform-wide suspension, as they would be before the migration.
   await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{defaultCanSend:false,defaultRequiresApproval:true}});
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{canSend:false,requiresApproval:true}});
   await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true,reason:'C13'},update:{suspended:true}});
   try{
    // Put the database back to the pre-migration defaults, then run the migration again.
    await db.$executeRawUnsafe(`ALTER TABLE "CompanySendingPolicy" ALTER COLUMN "defaultCanSend" SET DEFAULT false, ALTER COLUMN "defaultRequiresApproval" SET DEFAULT true`);
    await db.$executeRawUnsafe(`ALTER TABLE "CompanyMemberSettings" ALTER COLUMN "canSend" SET DEFAULT false, ALTER COLUMN "requiresApproval" SET DEFAULT true`);
    await db.$executeRawUnsafe(`ALTER TABLE "CompanyInvitationTerms" ALTER COLUMN "canSend" SET DEFAULT false, ALTER COLUMN "requiresApproval" SET DEFAULT true`);
    const before=await defaults(),data=await rows();
    await db.$executeRawUnsafe(sql);
    const now=await defaults();
    const changed=Object.keys(now).filter(k=>now[k]!==before[k]).sort();
    assert.deepEqual(changed,SIX.map(([t2,c])=>t2+'.'+c).sort(),'exactly the six defaults change, nothing else in the three tables');
    assert.deepEqual(now,after,'the result equals a fresh migration chain');
    assert.equal(await rows(),data,'no stored row changes: policies, member settings, invitation terms, suspension switches, separation of duties');
    assert.equal((await db.companySendingPolicy.findUniqueOrThrow({where:{workspaceId:company.id}})).defaultCanSend,false,'the existing company keeps its stricter choice');
    assert.equal((await db.platformSendingControl.findUniqueOrThrow({where:{id:'global'}})).suspended,true,'global suspension untouched');
    await db.$executeRawUnsafe(sql);assert.deepEqual(await defaults(),after,'running it again changes nothing');assert.equal(await rows(),data);
    // A company created after the migration gets independent Campaign Managers.
    await register(app,good,'fresh',{email:'pc-fresh@example.test',password:pw,name:'Fresh Owner'});
    const fresh=(await good('fresh','/company','POST',{name:'Fresh Co',postalAddress:'3 New Street, Springfield'})).company;
    const pol=await db.companySendingPolicy.findUniqueOrThrow({where:{workspaceId:fresh.id}});assert.deepEqual([pol.defaultCanSend,pol.defaultRequiresApproval],[true,false]);
   }finally{
    await db.platformSendingControl.deleteMany({where:{id:'global'}});
    await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{defaultCanSend:true,defaultRequiresApproval:false}});
    await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{canSend:true,requiresApproval:false}});
   }
  });

  await t.test('C14 security review M1: the Owner sends a member’s private-list campaign only as the member saved it',async()=>{
   await resetLimits();
   await db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{contactsShared:false,contactsSharedAt:null}});
   const list=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   const filter={logic:'AND',conditions:[{field:'owner',operator:'equals',value:ids.cm}]};
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.owner,ids.cm),'OK','saved by the member: the Owner may send');
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.owner,ids.owner),'EDITED_BY_OTHER','saved by the Owner: refused');
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.admin,ids.cm),'NOT_SHARED','an Administrator never may');
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.cm,ids.owner),'OK','the member themselves may send what others edited');
   // The engine wires it at every dispatch step, from the revision on the job.
   const job=(author,actor=ids.owner)=>({workspaceId:company.id,snapshot:{audienceFilter:filter,segmentId:list.id},campaign:{ownerUserId:ids.cm,status:'APPROVED'},actorUserId:actor,revision:{actorUserId:author},preparedAt:new Date()});
   assert.ok((await rules.companyDispatchRule(db,job(ids.owner),false)).errors.includes('COMPANY_PRIVATE_SEND_EDITED'));
   assert.ok(!(await rules.companyDispatchRule(db,job(ids.cm),false)).errors.some(x=>x.startsWith('COMPANY_PRIVATE')),'member’s own version goes');
   // End to end: the Owner changes the member's campaign; the readiness check now names the problem.
   let c=await good('cm',cp+'/campaigns','POST',{name:'Cleo owner-sent'});
   c=await good('cm',cp+'/campaigns/'+c.id,'PATCH',{subject:'S',heading:'H',message:'M',senderAddressId:address.id,segmentId:list.id,version:c.version});
   c=await good('owner',cp+'/campaigns/'+c.id,'PATCH',{message:'Changed by the Owner',version:c.version});
   const rev=await db.campaignRevision.findFirstOrThrow({where:{campaignId:c.id},orderBy:{version:'desc'}});assert.equal(rev.actorUserId,ids.owner);
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.owner,rev.actorUserId),'EDITED_BY_OTHER');
   assert.match(require('../dist/company/copy').DISPATCH_TEXT.COMPANY_PRIVATE_SEND_EDITED,/last saved by someone else/,'plain message for the person sending');
  });

  await t.test('C15 security review L3: a missing settings row is created from the company policy, not permissive defaults',async()=>{
   await resetLimits();
   const key={workspaceId_userId:{workspaceId:company.id,userId:ids.admin2}};
   const before=await db.companyMemberSettings.findUnique({where:key});
   const policy=await db.companySendingPolicy.findUniqueOrThrow({where:{workspaceId:company.id}});
   await db.companyMemberSettings.deleteMany({where:{workspaceId:company.id,userId:ids.admin2}});
   await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{defaultCanSend:false,defaultRequiresApproval:true,defaultCanSchedule:false,defaultCanImport:false}});
   try{
    assert.deepEqual(await good('admin2',cp+'/contacts/sharing','POST',{shared:false}),{shared:false,since:null});
    const row=await db.companyMemberSettings.findUniqueOrThrow({where:key});
    assert.deepEqual([row.canSend,row.requiresApproval,row.canSchedule,row.canImportRecipients],[false,true,false,false],'follows the company policy');
   }finally{
    await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{defaultCanSend:policy.defaultCanSend,defaultRequiresApproval:policy.defaultRequiresApproval,defaultCanSchedule:policy.defaultCanSchedule,defaultCanImport:policy.defaultCanImport}});
    await db.companyMemberSettings.deleteMany({where:{workspaceId:company.id,userId:ids.admin2}});
    if(before){const {createdAt:_c,updatedAt:_u,...rest}=before;await db.companyMemberSettings.create({data:rest});}
   }
  });

  await t.test('C16 D-C6 Option A: removing a member who does not share locks their contacts; only the Owner releases them',async()=>{
   await resetLimits();
   // The successor (cm) owns a lee-dup@ contact of their own; the locked copies are lee-a@, lee-b@ and the leaver's lee-dup@.
   const L='lee-';const leakFree=(x,where,own=false)=>{const t=JSON.stringify(x);assert.doesNotMatch(t,own?/lee-[ab]@/:/lee-[a-z]+@/,'no locked address in '+where);};
   await register(app,good,'leaver',{email:'pc-leaver@example.test',password:pw,name:'Lee Leaver'});ids.leaver=await userId('pc-leaver@example.test');
   await join('admin',cp,'leaver');
   await good('admin',cp+'/addresses/'+address.id+'/assign','POST',{userId:ids.leaver});
   // The successor already has one of the addresses: on release it stays locked (kept), never merged.
   await resetLimits();await good('cm',cp+'/contacts','POST',{email:'lee-dup@example.test',...ok});
   const mine=[];for(const e of ['lee-a@example.test','lee-b@example.test','lee-dup@example.test']){await resetLimits();mine.push(await good('leaver',cp+'/contacts','POST',{email:e,firstName:'Lee',...ok}));}
   const leeList=await good('leaver',cp+'/lists','POST',{name:'Lee VIP',kind:'ALL'});
   // Campaign 1: approved and scheduled. Campaign 2: being delivered (suspension lifted for this process only).
   let c1=await good('leaver',cp+'/campaigns','POST',{name:'Lee scheduled'});
   c1=await good('leaver',cp+'/campaigns/'+c1.id,'PATCH',{subject:'S',heading:'H',message:'M',senderAddressId:address.id,segmentId:leeList.id,version:c1.version});
   c1=await good('leaver',cp+'/campaigns/'+c1.id+'/request-approval','POST',{version:c1.version});assert.equal(c1.status,'APPROVED');
   c1=await good('leaver',cp+'/campaigns/'+c1.id+'/schedule','POST',{version:c1.version,localDateTime:new Date(Date.now()+3*86400000).toISOString().slice(0,16),timezone:'UTC'});assert.equal(c1.status,'SCHEDULED');
   let c2=await good('leaver',cp+'/campaigns','POST',{name:'Lee sending'});
   c2=await good('leaver',cp+'/campaigns/'+c2.id,'PATCH',{subject:'S',heading:'H',message:'M',senderAddressId:address.id,segmentId:leeList.id,version:c2.version});
   c2=await good('leaver',cp+'/campaigns/'+c2.id+'/request-approval','POST',{version:c2.version});
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';try{await good('leaver',cp+'/campaigns/'+c2.id+'/send','POST',{version:c2.version});}finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';}
   const job=await db.campaignSendJob.findFirstOrThrow({where:{campaignId:c2.id}});assert.ok(['PREPARING','QUEUED','RUNNING'].includes(job.state));
   const totalBefore=(await good('owner',cp+'/overview')).counts.contacts;
   // H1 scenario: an Administrator removes the member and (by default) takes over their work.
   await resetLimits();
   const removed=await good('admin',cp+'/employees/'+ids.leaver+'/remove','POST',{confirm:true});
   assert.equal(removed.reassignedTo,ids.admin);assert.equal(removed.contactsShared,false);
   assert.deepEqual([removed.contacts,removed.lists,removed.contactsLocked,removed.listsLocked,removed.campaigns],[0,0,3,1,2],JSON.stringify(removed));
   leakFree(removed,'the removal response');
   const lock=await db.companyContactLock.findFirstOrThrow({where:{workspaceId:company.id,formerUserId:ids.leaver}});
   assert.deepEqual([lock.status,lock.removedBy,lock.formerName,lock.contacts,lock.lists],['LOCKED',ids.admin,'Lee Leaver',3,1]);
   const items=await db.companyContactLockItem.findMany({where:{lockId:lock.id}});assert.deepEqual(items.map(i=>i.contactId).sort(),mine.map(m=>m.id).sort(),'every affected contact record is recorded');
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:ids.leaver}}),0);assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:lock.id}}),3,'nothing deleted');
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:ids.admin,normalizedEmail:{startsWith:L}}}),0,'the removing admin gained nothing');
   const seg=await db.segment.findUniqueOrThrow({where:{id:leeList.id}});assert.deepEqual([seg.ownerUserId,seg.ownerKey,seg.visibility],[null,lock.id,'PRIVATE']);
   // Sending stops: the scheduled campaign goes back to draft without the list; the delivery is cancelled.
   const r1=await db.campaign.findUniqueOrThrow({where:{id:c1.id}});assert.deepEqual([r1.status,r1.segmentId,r1.ownerUserId],['DRAFT',null,ids.admin]);
   assert.equal(await db.campaignSchedule.count({where:{campaignId:c1.id,status:'SCHEDULED'}}),0);assert.equal(await db.campaignApproval.count({where:{campaignId:{in:[c1.id,c2.id]},status:{in:['REQUESTED','APPROVED']}}}),0);
   const j=await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}});assert.deepEqual([j.state,j.reason],['CANCELLED','CONTACTS_LOCKED']);
   assert.equal(await db.campaignRecipient.count({where:{jobId:job.id,state:{in:['QUEUED','DEFERRED']}}}),0,'no queued recipient is left for a background worker');
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:c2.id}})).status,'CANCELLED');
   // The engine refuses the locked list whoever asks, at every dispatch step.
   const filter={logic:'AND',conditions:[{field:'owner',operator:'equals',value:lock.id}]};
   for(const actor of [ids.owner,ids.admin])assert.equal(await rules.companyListAccess(db,company.id,leeList.id,lock.id,ids.admin,actor,ids.admin),'NOT_ALLOWED');
   assert.ok((await rules.companyDispatchRule(db,{workspaceId:company.id,snapshot:{audienceFilter:filter,segmentId:leeList.id},campaign:{ownerUserId:ids.admin,status:'APPROVED'},actorUserId:ids.owner,revision:{actorUserId:ids.admin},preparedAt:new Date()},false)).errors.includes('COMPANY_LIST_NOT_ALLOWED'));
   // Records.
   const audit=async(action,extra={})=>db.auditEvent.findMany({where:{workspaceId:company.id,action:'company.'+action,metadata:{path:['lockId'],equals:lock.id},...extra}});
   assert.equal((await audit('contacts.locked')).length,1);assert.equal((await audit('contacts.locked'))[0].actorUserId,ids.admin);
   assert.equal((await audit('employee.removed'))[0].metadata.contactsLocked,3);
   assert.ok((await db.auditEvent.count({where:{workspaceId:company.id,action:'company.campaign.approval_cancelled',metadata:{path:['reason'],equals:'contacts_locked'}}}))>=2);
   const activity=JSON.stringify(await good('owner',cp+'/activity'));assert.match(activity,/Their private contacts were locked\./);assert.match(activity,/3 contacts of theirs were locked/);leakFree(activity,'the activity log');
   // Nobody sees, counts, exports or picks them: Owner, Administrators, the successor, Analysts, Editors.
   for(const a of ['owner','admin','admin2','cm']){
    for(const q of a==='cm'?['','?q=lee-']:['','?owner=all','?q=lee-'])leakFree(await good(a,cp+'/contacts'+q),a+' contacts'+q,a==='cm');
    if(a==='cm')status(await request(a,cp+'/contacts?owner=all'),403,'COMPANY_ADMIN_REQUIRED','a Campaign Manager never looks at others');
    for(const o of [ids.leaver,lock.id])assert.ok([403,404].includes((await request(a,cp+'/contacts?owner='+o)).status),a+' cannot open '+o);
    for(const m of mine)status(await request(a,cp+'/contacts/'+m.id,'PATCH',{firstName:'X'}),404,undefined,a+' cannot edit a locked contact');
    assert.ok(!(await good(a,cp+'/lists')).lists.some(l=>l.id===leeList.id),a+' lists');
    assert.ok(!(await good(a,cp+'/campaign-options')).lists.some(l=>l.id===leeList.id),a+' campaign options');
   }
   status(await request('admin',cp+'/campaigns/'+c1.id,'PATCH',{segmentId:leeList.id,version:r1.version}),403,'LIST_NOT_VISIBLE','the locked list cannot be put back on a campaign');
   assert.equal((await good('owner',cp+'/overview')).counts.contacts,totalBefore-3,'locked contacts are not counted');
   for(const type of ['campaigns','people']){const r=await fetch(base+'/api'+cp+'/reports/export?type='+type,{headers:{Cookie:cookies.owner,Origin:'http://localhost:3000'}});assert.equal(r.status,200);leakFree(await r.text(),'the '+type+' export');}
   // The lock list itself: counts only, for the Owner and Administrators.
   for(const a of ['owner','admin']){const v=await good(a,cp+'/contact-locks');leakFree(v,a+' lock list');assert.deepEqual(v.locks.map(x=>[x.id,x.contacts,x.lists,x.status,x.removedBy]),[[lock.id,3,1,'LOCKED',names.admin]]);assert.equal(v.canRelease,a==='owner');}
   for(const a of ['cm','editor','analyst'].filter(a=>ids[a]))if(a!=='editor')status(await request(a,cp+'/contact-locks'),403,undefined,a+' cannot list locks');
   // The former member, invited back, does not get them back either.
   await resetLimits();await join('admin',cp,'leaver');
   const back=await good('leaver',cp+'/contacts');assert.equal(back.total,0);leakFree(back,'the returning member');assert.ok(!(await good('leaver',cp+'/lists')).lists.some(l=>l.id===leeList.id));
   // Release: Owner only, explicit, to an active member who works with contacts; one company only.
   const rel=(a,body,path=cp)=>request(a,path+'/contact-locks/'+lock.id+'/release','POST',body);
   for(const a of ['admin','admin2','cm','analyst'])status(await rel(a,{toUserId:ids[a],confirm:true}),403,undefined,a+' cannot release');
   status(await rel('owner',{toUserId:ids.cm}),400,undefined,'confirmation required');
   status(await rel('owner',{toUserId:ids.analyst,confirm:true}),400,'LOCK_RECIPIENT_INVALID','an Analyst cannot receive contacts');
   status(await rel('owner',{toUserId:ids.outsider,confirm:true}),400,'LOCK_RECIPIENT_INVALID','only a member of this company');
   status(await rel('outsider',{toUserId:ids.outsider,confirm:true},op),404,'LOCK_NOT_FOUND','another company cannot reach this lock');
   status(await request('outsider',cp+'/contact-locks'),404,undefined,'nor list it');
   assert.equal((await db.companyContactLock.findUniqueOrThrow({where:{id:lock.id}})).status,'LOCKED','refusals changed nothing');
   // Two releases at the same moment: exactly one wins.
   const [x,y]=await Promise.all([rel('owner',{toUserId:ids.cm,confirm:true}),rel('owner',{toUserId:ids.cm,confirm:true})]);
   const statuses=[x.status,y.status].sort();assert.equal(statuses[0]<300,true,JSON.stringify([x.data,y.data]));assert.equal(statuses[1],409);
   const won=x.status<300?x.data:y.data;assert.deepEqual([won.contacts,won.kept,won.lists],[2,1,1]);
   const done=await db.companyContactLock.findUniqueOrThrow({where:{id:lock.id}});
   assert.deepEqual([done.status,done.releasedBy,done.releasedTo,done.releasedContacts,done.keptContacts],['RELEASED',ids.owner,ids.cm,2,1]);assert.ok(done.releasedAt);
   status(await rel('owner',{toUserId:ids.cm,confirm:true}),409,'LOCK_ALREADY_RELEASED','repeating changes nothing');
   const rec=await audit('contacts.lock_released');assert.equal(rec.length,1,'one release record');
   assert.equal(rec[0].actorUserId,ids.owner);assert.deepEqual([rec[0].metadata.userId,rec[0].metadata.removedBy,rec[0].metadata.releasedTo,rec[0].metadata.contacts,rec[0].metadata.kept],[ids.leaver,ids.admin,ids.cm,2,1]);
   assert.equal(await db.companyContactLockItem.count({where:{lockId:lock.id}}),3,'the record of affected contacts is kept');
   // The successor now has them as their own private contacts; the duplicate stays locked; admins still see nothing.
   const cmView=JSON.stringify(await good('cm',cp+'/contacts?q=lee-'));assert.match(cmView,/lee-a@example\.test/);assert.match(cmView,/lee-b@example\.test/);
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:lock.id}}),1);
   const moved=await db.segment.findUniqueOrThrow({where:{id:leeList.id}});assert.deepEqual([moved.ownerUserId,moved.ownerKey,moved.visibility],[ids.cm,ids.cm,'PRIVATE']);
   assert.deepEqual(moved.filterJson.conditions.find(x=>x.field==='owner').value,ids.cm);
   for(const a of ['owner','admin'])leakFree(await good(a,cp+'/contacts?owner=all'),a+' after release (the successor does not share)');
   assert.ok((await good('cm',cp+'/lists')).lists.some(l=>l.id===leeList.id),'the successor can use the list');
   assert.match(JSON.stringify(await good('owner',cp+'/activity')),/released the locked contacts of Lee Leaver to Cleo Manager \(2 contacts moved\)/);
  });

  await t.test('C17 D-C6 review: an import in flight during removal is locked too; finished campaigns keep their status; a removed person writes nothing',async()=>{
   await resetLimits();
   await register(app,good,'leaver2',{email:'pc-leaver2@example.test',password:pw,name:'Lou Late'});ids.leaver2=await userId('pc-leaver2@example.test');
   await join('admin',cp,'leaver2');
   await resetLimits();await good('leaver2',cp+'/contacts','POST',{email:'lou-a@example.test',...ok});
   const l2=await good('leaver2',cp+'/lists','POST',{name:'Lou list',kind:'ALL'});
   // Review L3: a completed campaign and one marked as sending with no active delivery (it just finished) keep their status.
   const completed=await db.campaign.create({data:{workspaceId:company.id,name:'Lou done',subject:'S',ownerUserId:ids.leaver2,segmentId:l2.id,status:'COMPLETED'}});
   const finishing=await db.campaign.create({data:{workspaceId:company.id,name:'Lou finishing',subject:'S',ownerUserId:ids.leaver2,segmentId:l2.id,status:'SENDING'}});
   // Review M1: an import of theirs holds their contact lock and has written a row it has not committed yet.
   let finish;const gate=new Promise(r=>{finish=r;});
   const inflight=db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-contacts:'+company.id+':'+ids.leaver2}))`;
    await tx.contact.create({data:{workspaceId:company.id,ownerKey:ids.leaver2,email:'lou-late@example.test',normalizedEmail:'lou-late@example.test'}});
    await gate;
   },{timeout:60000,maxWait:15000});
   const waiting=async()=>Number((await db.$queryRaw`SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted`)[0].n);
   await new Promise(r=>setTimeout(r,300));assert.equal(await db.contact.count({where:{workspaceId:company.id,normalizedEmail:'lou-late@example.test'}}),0,'not committed yet');
   const removing=request('admin',cp+'/employees/'+ids.leaver2+'/remove','POST',{confirm:true});
   let blocked=false;for(let i=0;i<100&&!blocked;i++){await new Promise(r=>setTimeout(r,100));blocked=await waiting()>0;}
   assert.ok(blocked,'the removal waits for the import of the person being removed');
   finish();await inflight;
   const removed=await removing;assert.ok(removed.status<300,JSON.stringify(removed.data));
   assert.equal(removed.data.contactsLocked,2,'the late contact is locked as well');
   const lock=await db.companyContactLock.findFirstOrThrow({where:{workspaceId:company.id,formerUserId:ids.leaver2}});
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:ids.leaver2}}),0,'nothing left unlocked under the former member');
   const late=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,normalizedEmail:'lou-late@example.test'}});
   assert.equal(late.ownerKey,lock.id);assert.ok(await db.companyContactLockItem.findUnique({where:{lockId_contactId:{lockId:lock.id,contactId:late.id}}}),'and recorded');
   const [c1,c2]=await Promise.all([completed,finishing].map(x=>db.campaign.findUniqueOrThrow({where:{id:x.id}})));
   assert.deepEqual([c1.status,c1.segmentId],['COMPLETED',l2.id]);assert.deepEqual([c2.status,c2.segmentId],['SENDING',l2.id],'a campaign that just finished is not turned into a draft');
   // After removal the former member can write nothing: the route refuses, and so does the check inside every contact or list write.
   await resetLimits();status(await request('leaver2',cp+'/contacts','POST',{email:'lou-b@example.test',...ok}),404);
   await assert.rejects(require('../dist/company/contact-lists').activeMemberOrGone(db,company.id,ids.leaver2),e=>e.getStatus()===404);
   await require('../dist/company/contact-lists').activeMemberOrGone(db,company.id,ids.cm);
  });

  await t.test('C18 D-C6-A/B/C/D: eligible successors, contact limits on every move, duplicate resolution, shared-list campaigns, sender owner',async()=>{
   await resetLimits();
   const member=async(a,name,role)=>{await register(app,good,a,{email:'pc-'+a+'@example.test',password:pw,name});ids[a]=await userId('pc-'+a+'@example.test');await join(role==='ADMIN'?'owner':'admin',cp,a,role);};
   await member('heir','Hal Heir');await member('ed2','Eve Editor','EDITOR');await member('x3','Xia Three');await member('x4','Xan Four');await member('adm3','Ari Admin','ADMIN');
   const add=async(a,email,extra={})=>{await resetLimits();return good(a,cp+'/contacts','POST',{email,...ok,...extra});};
   // ---- D-C6-D: Editors and Analysts never take over, on either path, whatever the request says.
   for(const who of ['ed2','analyst']){
    status(await request('admin',cp+'/employees/'+ids.x4+'/remove','POST',{confirm:true,reassignTo:ids[who]}),400,'REASSIGN_ROLE_INVALID',who+' (not sharing)');
   }
   await good('x4',cp+'/contacts/sharing','POST',{shared:true});
   status(await request('admin',cp+'/employees/'+ids.x4+'/remove','POST',{confirm:true,reassignTo:ids.ed2}),400,'REASSIGN_ROLE_INVALID','editor on the sharing path');
   await good('x4',cp+'/contacts/sharing','POST',{shared:false});
   assert.equal(await roleOf(ids.x4),'CAMPAIGN_MANAGER','refusals changed nothing');
   // Removal preview: counts only, for admins only.
   const xs=[];for(const e of ['xr-a@example.test','xr-b@example.test','xr-dup@example.test','xr-stop@example.test'])xs.push(await add('x3',e,{firstName:'Secret'}));
   const manual=await good('x3',cp+'/lists','POST',{name:'X manual',kind:'MANUAL'});
   await good('x3',cp+'/lists/'+manual.id+'/contacts','POST',{contactIds:[xs[2].id]});
   const impact=await good('admin',cp+'/employees/'+ids.x3+'/removal-impact');
   assert.deepEqual([impact.contactsShared,impact.contacts,impact.lists,impact.sharedLists],[false,4,1,0]);assert.doesNotMatch(JSON.stringify(impact),/xr-[a-z]+@/);
   for(const a of ['cm','ed2','analyst'])status(await request(a,cp+'/employees/'+ids.x3+'/removal-impact'),403,undefined,a+' cannot preview');
   status(await request('outsider',cp+'/employees/'+ids.x3+'/removal-impact'),404,undefined,'other company');
   // The heir already has xr-dup@ (their own name and consent); the leaver's copy had unsubscribed (stricter).
   const heirDup=await add('heir','xr-dup@example.test',{firstName:'Mine'});
   await db.contact.update({where:{id:xs[2].id},data:{status:'UNSUBSCRIBED'}});
   // xr-stop@ is on the do-not-email list (it must stay so through every move).
   await good('x3',cp+'/do-not-email','POST',{email:'xr-stop@example.test'});
   const removed=await good('admin',cp+'/employees/'+ids.x3+'/remove','POST',{confirm:true});assert.equal(removed.contactsLocked,4);
   const lock=await db.companyContactLock.findFirstOrThrow({where:{workspaceId:company.id,formerUserId:ids.x3}});
   const rel=(id,body)=>request('owner',cp+'/contact-locks/'+id+'/release','POST',body);
   const resolve=(a,id,body={confirm:true},path=cp)=>request(a,path+'/contact-locks/'+id+'/resolve-duplicates','POST',body);
   status(await resolve('owner',lock.id),409,'LOCK_NOT_RELEASED','nothing to resolve before a release');
   // ---- D-C6-B: the heir's contact limit holds for a release, as a whole (nothing partial).
   const heirCount=()=>db.contact.count({where:{workspaceId:company.id,ownerKey:ids.heir}});
   const before=await heirCount();
   const policy=await db.companySendingPolicy.findUniqueOrThrow({where:{workspaceId:company.id}});
   try{
    await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{personContactLimit:before+2}});
    const over=await rel(lock.id,{toUserId:ids.heir,confirm:true});status(over,409,'LOCK_RECIPIENT_LIMIT','3 new contacts do not fit in 2');
    assert.match(over.data.message,/only 2 more contacts/);assert.doesNotMatch(JSON.stringify(over.data),/xr-[a-z]+@/);
    assert.equal(await heirCount(),before,'nothing moved');assert.equal((await db.companyContactLock.findUniqueOrThrow({where:{id:lock.id}})).status,'LOCKED');
    assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:lock.id}}),4);
    // Two locks released to the same person at once, each fitting alone but not together: exactly one goes.
    await add('x4','xq-a@example.test');
    await good('admin',cp+'/employees/'+ids.x4+'/remove','POST',{confirm:true});
    const lock4=await db.companyContactLock.findFirstOrThrow({where:{workspaceId:company.id,formerUserId:ids.x4}});
    await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{personContactLimit:before+3}});
    const pair=await Promise.all([rel(lock.id,{toUserId:ids.heir,confirm:true}),rel(lock4.id,{toUserId:ids.heir,confirm:true})]);
    const codes=pair.map(r=>r.status<300?'ok':r.data.code).sort();
    assert.ok(await heirCount()<=before+3,'never over the limit');
    if(codes.join()!=='LOCK_RECIPIENT_LIMIT,ok'){
     // Lock 4 (1 contact) went first and lock 3 (3 contacts) no longer fits, or the reverse: one refusal either way.
     assert.fail('expected exactly one refusal: '+JSON.stringify(pair.map(r=>r.data)));
    }
    // The shared-contacts transfer path honours the heir's limit too.
    await member('x5','Xo Five');await add('x5','xs-a@example.test');await add('x5','xs-b@example.test');await good('x5',cp+'/contacts/sharing','POST',{shared:true});
    await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{personContactLimit:(await heirCount())+1}});
    status(await request('admin',cp+'/employees/'+ids.x5+'/remove','POST',{confirm:true,reassignTo:ids.heir}),409,'SUCCESSOR_CONTACT_LIMIT','2 shared contacts do not fit in 1');
    assert.equal((await db.membership.findUnique({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.x5}}})).status,'ACTIVE','the removal did not happen');
    await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{personContactLimit:null}});
    for(const l of [lock,lock4])if((await db.companyContactLock.findUniqueOrThrow({where:{id:l.id}})).status==='LOCKED')await good('owner',cp+'/contact-locks/'+l.id+'/release','POST',{toUserId:ids.heir,confirm:true});
   }finally{await db.companySendingPolicy.update({where:{workspaceId:company.id},data:{personContactLimit:policy.personContactLimit}});}
   // Security audit F7: on the shared-contacts transfer path, a campaign still marked as sending whose delivery has
   // finished (a crash left the campaign row behind its job) keeps its status; one with no delivery at all is reset.
   {
    const x5List=await good('x5',cp+'/lists','POST',{name:'Xo all',kind:'ALL'});
    const mk=async(name,status)=>{const c=await good('x5',cp+'/campaigns','POST',{name});await db.campaign.update({where:{id:c.id},data:{segmentId:x5List.id,status}});return c;};
    const finished=await mk('Xo finished','SENDING'),fresh=await mk('Xo never prepared','SENDING');
    const src=await db.campaignSendJob.findFirstOrThrow({where:{workspaceId:company.id}});const rev=await db.campaignRevision.findFirstOrThrow({where:{campaignId:finished.id},orderBy:{version:'desc'}});
    const {id:_i,createdAt:_c,updatedAt:_u,...rest}=src;
    await db.campaignSendJob.create({data:{...rest,campaignId:finished.id,revisionId:rev.id,idempotencyKey:'f7-'+finished.id,state:'COMPLETED',completedAt:new Date(),preparedAt:new Date()}});
    await good('admin',cp+'/employees/'+ids.x5+'/remove','POST',{confirm:true,reassignTo:ids.heir});
    assert.equal((await db.campaign.findUniqueOrThrow({where:{id:finished.id}})).status,'SENDING','a finished delivery is never turned back into a draft');
    assert.equal((await db.campaign.findUniqueOrThrow({where:{id:fresh.id}})).status,'DRAFT','no delivery yet: reset as before');
    await join('admin',cp,'x5');
   }
   const released=await db.companyContactLock.findUniqueOrThrow({where:{id:lock.id}});
   assert.deepEqual([released.status,released.releasedTo,released.releasedContacts,released.keptContacts],['RELEASED',ids.heir,3,1]);
   const items=await db.companyContactLockItem.findMany({where:{lockId:lock.id}});
   assert.deepEqual(items.filter(i=>i.outcome==='RELEASED').length,3);assert.equal(items.find(i=>i.contactId===xs[2].id).outcome,null,'the duplicate is still locked');
   // The do-not-email entry survived the lock and the release; the moved contact still cannot receive.
   assert.ok(await db.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId:company.id,normalizedEmail:'xr-stop@example.test'}}}));
   const heirView=await good('heir',cp+'/contacts?q=xr-stop');assert.deepEqual([heirView.contacts[0].status,heirView.contacts[0].canReceive],['DO_NOT_EMAIL',false]);
   // ---- D-C6-A: explicit, Owner-only, confirmed, one company, one time.
   const lv=(await good('owner',cp+'/contact-locks')).locks.find(l=>l.id===lock.id);assert.equal(lv.canResolve,true);
   assert.equal((await good('admin',cp+'/contact-locks')).locks.find(l=>l.id===lock.id).canResolve,false);
   for(const a of ['admin','adm3','heir','analyst'])status(await resolve(a,lock.id),403,undefined,a+' cannot resolve');
   status(await resolve('owner',lock.id,{}),400,undefined,'confirmation required');
   status(await resolve('outsider',lock.id,{confirm:true},op),404,'LOCK_NOT_FOUND','another company');
   const suppBefore=await db.suppression.count({where:{workspaceId:company.id}});
   const two=await Promise.all([resolve('owner',lock.id),resolve('owner',lock.id)]);
   assert.deepEqual(two.map(r=>r.status<300?'ok':r.data.code).sort(),['LOCK_DUPLICATES_RESOLVED','ok'],'exactly one resolution');
   const res=two.find(r=>r.status<300).data;assert.deepEqual([res.moved,res.merged],[0,1]);
   status(await resolve('owner',lock.id),409,'LOCK_DUPLICATES_RESOLVED','repeating changes nothing');
   const mine=await db.contact.findUniqueOrThrow({where:{id:heirDup.id},include:{tags:{include:{tag:true}}}});
   assert.equal(mine.firstName,'Mine','the heir keeps their own details: nothing private of the original is copied');
   assert.equal(mine.status,'UNSUBSCRIBED','the stricter consent state carries over');
   assert.ok(mine.tags.some(x=>x.tag.normalizedName.startsWith('list:')),'and it joins the released manual list');
   assert.equal(await db.consentEvent.count({where:{contactId:heirDup.id,source:'company-contact-merge',status:'UNSUBSCRIBED'}}),1);
   const orig=await db.contact.findUniqueOrThrow({where:{id:xs[2].id}});assert.equal(orig.ownerKey,lock.id,'the original stays locked, never deleted');
   const item=await db.companyContactLockItem.findUniqueOrThrow({where:{lockId_contactId:{lockId:lock.id,contactId:xs[2].id}}});
   assert.deepEqual([item.outcome,item.mergedInto],['MERGED',heirDup.id]);assert.ok(item.resolvedAt);
   const fin=await db.companyContactLock.findUniqueOrThrow({where:{id:lock.id}});
   assert.deepEqual([fin.duplicatesResolvedBy,fin.resolvedContacts,fin.mergedContacts],[ids.owner,0,1]);assert.ok(fin.duplicatesResolvedAt);
   assert.equal(await db.suppression.count({where:{workspaceId:company.id}}),suppBefore,'suppression entries untouched');
   const rec=await db.auditEvent.findMany({where:{workspaceId:company.id,action:'company.contacts.lock_duplicates_resolved',metadata:{path:['lockId'],equals:lock.id}}});
   assert.equal(rec.length,1);assert.deepEqual([rec[0].actorUserId,rec[0].metadata.releasedTo,rec[0].metadata.merged],[ids.owner,ids.heir,1]);
   assert.doesNotMatch(JSON.stringify(await good('owner',cp+'/activity')),/xr-[a-z]+@/);
   // The C16 lock: the successor has since deleted their own copy, so resolution moves the original to them.
   const c16=await db.companyContactLock.findFirstOrThrow({where:{workspaceId:company.id,formerUserId:ids.leaver}});
   const cmDup=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:ids.cm,normalizedEmail:'lee-dup@example.test'}});
   await good('cm',cp+'/contacts/'+cmDup.id+'/remove','POST');
   const r16=await good('owner',cp+'/contact-locks/'+c16.id+'/resolve-duplicates','POST',{confirm:true});assert.deepEqual([r16.moved,r16.merged],[1,0]);
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:c16.id}}),0);
   // ---- D-C6-C: an Administrator shared a list with the company without sharing their contacts.
   await add('adm3','ad-a@example.test');
   const shared=await good('adm3',cp+'/lists','POST',{name:'Ari company list',kind:'ALL',visibility:'COMPANY'});assert.equal(shared.visibility,'COMPANY');
   const cmOwnList=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   let onShared=await good('cm',cp+'/campaigns','POST',{name:'Cleo on Ari list'});
   onShared=await good('cm',cp+'/campaigns/'+onShared.id,'PATCH',{subject:'S',heading:'H',message:'M',segmentId:shared.id,version:onShared.version});
   let onOwn=await good('cm',cp+'/campaigns','POST',{name:'Cleo on own list'});
   onOwn=await good('cm',cp+'/campaigns/'+onOwn.id,'PATCH',{subject:'S',heading:'H',message:'M',segmentId:cmOwnList.id,version:onOwn.version});
   const imp=await good('owner',cp+'/employees/'+ids.adm3+'/removal-impact');assert.deepEqual([imp.sharedLists,imp.othersCampaignsOnSharedLists],[1,1]);
   await good('owner',cp+'/employees/'+ids.adm3+'/remove','POST',{confirm:true});
   const s1=await good('cm',cp+'/campaigns/'+onShared.id);assert.deepEqual([s1.status,s1.segmentId],['DRAFT',null]);assert.match(s1.notice,/belonged to someone who left/);
   const s2=await good('cm',cp+'/campaigns/'+onOwn.id);assert.equal(s2.segmentId,cmOwnList.id,'a campaign on another list is untouched');assert.equal(s2.notice,null);
   assert.ok(!(await good('cm',cp+'/campaign-options')).lists.some(l=>l.id===shared.id),'the locked list is no longer offered');
   status(await request('cm',cp+'/campaigns/'+onShared.id,'PATCH',{segmentId:shared.id,version:s1.version}),403,'LIST_NOT_VISIBLE','nor accepted directly');
   assert.doesNotMatch(JSON.stringify(await good('cm',cp+'/contacts?q=ad-')),/ad-a@/,'no contact exposed through the list');
   // ---- Security audit F1/F2: only the campaign's owner changes its sender address, sender name or reply-to.
   for(const a of ['owner','admin'])status(await request(a,cp+'/campaigns/'+onOwn.id,'PATCH',{replyTo:a+'@example.test',version:s2.version}),403,'COMPANY_SENDER_OWNER_ONLY',a);
   status(await request('owner',cp+'/campaigns/'+onOwn.id,'PATCH',{senderName:'Someone else',version:s2.version}),403,'COMPANY_SENDER_OWNER_ONLY');
   await good('owner',cp+'/campaigns/'+onOwn.id,'PATCH',{message:'Content edits stay possible',senderName:s2.senderName,replyTo:s2.replyTo,version:s2.version});
   const s3=await good('cm',cp+'/campaigns/'+onOwn.id);assert.equal(s3.rights.canChangeSender,true);
   assert.equal((await good('owner',cp+'/campaigns/'+onOwn.id)).rights.canChangeSender,false);
   await good('cm',cp+'/campaigns/'+onOwn.id,'PATCH',{replyTo:'cleo-replies@example.test',version:s3.version});
   // An Editor's campaign (Editors hold no contacts) can still be finished by an Administrator (Phase C workflow).
   let ec=await good('ed2',cp+'/campaigns','POST',{name:'Eve draft'});
   ec=await good('admin',cp+'/campaigns/'+ec.id,'PATCH',{senderAddressId:address.id,version:ec.version});assert.equal(ec.senderAddressId,address.id);assert.equal(ec.rights.canChangeSender,true);
   // ---- Security audit F6: the Owner's path to a member's list needs the member active.
   const cmList=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   assert.equal(await rules.companyListAccess(db,company.id,cmList.id,ids.cm,ids.cm,ids.owner,ids.cm),'OK');
   await db.membership.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{status:'SUSPENDED'}});
   try{assert.equal(await rules.companyListAccess(db,company.id,cmList.id,ids.cm,ids.cm,ids.owner,ids.cm),'NOT_SHARED','not while the member is suspended');}
   finally{await db.membership.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{status:'ACTIVE'}});}
  });

  await t.test('C19 D-C7: do-not-email addresses are visible only within each person’s scope; suppression always applies',async()=>{
   await resetLimits();
   const dne=(a,q='',path=cp)=>good(a,path+'/do-not-email'+q);
   const has=(v,email)=>v.entries.some(e=>e.email===email);
   const S=app.get(SendingService);
   // A private contact of the Campaign Manager unsubscribes from one of their campaigns (engine path, no author).
   await good('cm',cp+'/contacts/sharing','POST',{shared:false});
   const priv=await (async()=>{await resetLimits();return good('cm',cp+'/contacts','POST',{email:'dc7-private@example.test',...ok});})();
   await db.$transaction(tx=>S.suppress(tx,company.id,'dc7-private@example.test','unsubscribed','public-unsubscribe',priv.id));
   const row=await db.suppression.findUniqueOrThrow({where:{workspaceId_normalizedEmail:{workspaceId:company.id,normalizedEmail:'dc7-private@example.test'}}});assert.equal(row.addedBy,null);
   // Owner and Administrators: counts (by reason) only; never the address, by listing or by search.
   for(const a of ['owner','admin','admin2']){
    const v=await dne(a);assert.ok(v.total>=1);assert.ok(v.byReason.unsubscribed>=1,a+' sees counts by reason');assert.ok(!has(v,'dc7-private@example.test'),a+' list');
    const s=await dne(a,'?q=dc7-private');assert.equal(s.matching,0,a+' search');assert.ok(!has(s,'dc7-private@example.test'));
   }
   // Removing it (an unsubscribe must stay anyway) answers like an unknown address; probing reveals nothing.
   const probe=await request('admin',cp+'/do-not-email/remove','POST',{email:'dc7-private@example.test'});
   const unknown=await request('admin',cp+'/do-not-email/remove','POST',{email:'dc7-nobody@example.test'});
   assert.deepEqual([probe.status,probe.data.message],[unknown.status,unknown.data.message]);
   // The member who holds the contact sees the entry.
   assert.ok(has(await dne('cm'),'dc7-private@example.test'));assert.ok(has(await dne('cm','?q=dc7-priv'),'dc7-private@example.test'));
   // Editors and Analysts: the count only, and they cannot add entries (security audit F4).
   for(const a of ['ed2','analyst']){const v=await dne(a);assert.deepEqual([v.canView,v.entries.length,v.byReason],[false,0,undefined],a);status(await request(a,cp+'/do-not-email','POST',{email:'dc7-x@example.test'}),403,undefined,a+' cannot add');}
   assert.equal(await db.suppression.count({where:{workspaceId:company.id,normalizedEmail:'dc7-x@example.test'}}),0);
   // A manual entry is visible to the person who typed it (and to holders of the address), not to everyone.
   await resetLimits();await good('cm',cp+'/do-not-email','POST',{email:'dc7-manual@example.test'});
   assert.ok(has(await dne('cm'),'dc7-manual@example.test'));assert.ok(!has(await dne('owner'),'dc7-manual@example.test'));
   status(await request('admin',cp+'/do-not-email/remove','POST',{email:'dc7-manual@example.test'}),404,undefined,'outside the admin’s scope: answered as unknown');
   assert.ok(await db.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId:company.id,normalizedEmail:'dc7-manual@example.test'}}}),'and still there');
   await resetLimits();await good('admin',cp+'/do-not-email','POST',{email:'dc7-admin@example.test'});
   const av=await dne('admin');assert.ok(av.entries.find(e=>e.email==='dc7-admin@example.test').canRemove);
   assert.equal((await good('admin',cp+'/do-not-email/remove','POST',{email:'dc7-admin@example.test'})).ok,true);
   // Sharing widens the scope for Owners and Administrators, read only; stopping sharing narrows it again.
   await good('cm',cp+'/contacts/sharing','POST',{shared:true});
   assert.ok(has(await dne('admin'),'dc7-private@example.test'),'shared contacts: visible');
   await good('cm',cp+'/contacts/sharing','POST',{shared:false});
   assert.ok(!has(await dne('admin'),'dc7-private@example.test'),'unshared again: hidden');
   // Other companies see neither entries nor counts of this one.
   status(await request('outsider',cp+'/do-not-email'),404);
   const ov=await dne('outsider','',op);assert.ok(!has(ov,'dc7-private@example.test'));assert.doesNotMatch(JSON.stringify(ov),/dc7-[a-z]+@/);
   // Exports, activity and the overview never carry the address.
   for(const type of ['campaigns','people']){const r=await fetch(base+'/api'+cp+'/reports/export?type='+type,{headers:{Cookie:cookies.owner,Origin:'http://localhost:3000'}});assert.doesNotMatch(await r.text(),/dc7-[a-z]+@/);}
   assert.doesNotMatch(JSON.stringify(await good('owner',cp+'/activity')),/dc7-[a-z]+@/);
   // Suppression at dispatch: the engine refuses the address whoever owns the contact, even with fresh consent.
   const snap={audienceFilter:{logic:'AND',conditions:[{field:'owner',operator:'equals',value:ids.cm}]}};
   const contact=await db.contact.findUniqueOrThrow({where:{id:priv.id}});
   await db.contact.update({where:{id:priv.id},data:{status:'SUBSCRIBED'}});
   try{assert.equal(await S['eligible'](db,company.id,snap,{contactId:priv.id,email:contact.email,normalizedEmail:contact.normalizedEmail}),null,'suppressed at send time');}
   finally{await db.contact.update({where:{id:priv.id},data:{status:contact.status}});}
   // Removal, re-invitation and re-adding never restore the address.
   // x5 (from C18, still a member) plays the person who leaves and comes back.
   await good('x5',cp+'/contacts/sharing','POST',{shared:false});
   await resetLimits();const own=await good('x5',cp+'/contacts','POST',{email:'dc7-private@example.test',...ok});assert.equal(own.doNotEmail,true,'blocked on adding');
   await good('admin',cp+'/employees/'+ids.x5+'/remove','POST',{confirm:true});
   assert.ok(await db.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId:company.id,normalizedEmail:'dc7-private@example.test'}}}),'still suppressed after the removal');
   await join('admin',cp,'x5');
   await resetLimits();const again=await good('x5',cp+'/contacts','POST',{email:'dc7-private@example.test',...ok});assert.equal(again.doNotEmail,true,'still blocked after re-invitation');
   assert.ok(!has(await dne('x5','?q=dc7'),'dc7-manual@example.test'),'the returning member sees only their own scope');
   // Monitoring: the readiness check proves the database answers, without signing in and without details.
   const ready=await request('outsider','/health/ready');assert.deepEqual([ready.status,ready.data],[200,{ok:true,service:'email-saas-api',database:'ok'}]);
  });

  await t.test('C20 F3: sending to a member’s list needs the member’s explicit, revocable permission; sharing is view only',async()=>{
   await resetLimits();
   const use=cp+'/contacts/campaign-use';
   const list=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   const filter={logic:'AND',conditions:[{field:'owner',operator:'equals',value:ids.cm}]};
   const access=actor=>rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,actor,ids.cm);
   const job=actor=>({workspaceId:company.id,snapshot:{audienceFilter:filter,segmentId:list.id},campaign:{ownerUserId:ids.cm,status:'APPROVED'},actorUserId:actor,revision:{actorUserId:ids.cm},preparedAt:new Date()});
   const refused=async actor=>(await rules.companyDispatchRule(db,job(actor),false)).errors.includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED');
   // Sharing alone is view only: an Administrator (and a fellow Campaign Manager) still may not send.
   await good('cm',cp+'/contacts/sharing','POST',{shared:true});
   try{
    assert.equal(await access(ids.admin),'NOT_SHARED','sharing never lets an Administrator send');
    assert.ok(await refused(ids.admin),'the engine refuses too');
   }finally{await good('cm',cp+'/contacts/sharing','POST',{shared:false});}
   // Refusals: confirmation, someone else's list, oneself, Editors and Analysts, other companies, unknown fields.
   status(await request('cm',use,'POST',{listId:list.id,userId:ids.admin}),400,'CONFIRMATION_REQUIRED');
   status(await request('admin',use,'POST',{listId:list.id,userId:ids.admin2,confirm:true}),404,'LIST_NOT_FOUND','only the list owner can give permission');
   status(await request('cm',use,'POST',{listId:list.id,userId:ids.cm,confirm:true}),400,'CAMPAIGN_USE_PERSON_INVALID');
   for(const who of ['ed2','analyst'])status(await request('cm',use,'POST',{listId:list.id,userId:ids[who],confirm:true}),400,'CAMPAIGN_USE_PERSON_INVALID',who+' cannot send, so cannot be authorized');
   status(await request('cm',use,'POST',{listId:list.id,userId:ids.outsider,confirm:true}),400,'CAMPAIGN_USE_PERSON_INVALID','not a member of this company');
   status(await request('cm',use,'POST',{listId:list.id,userId:ids.admin,confirm:true,scope:'all'}),400,undefined,'unknown fields are refused');
   for(const who of ['ed2','analyst'])status(await request(who,use),403,undefined,who+' has no contacts');
   // Grant: list-scoped and person-scoped, audited, listed for both sides.
   const g=await good('cm',use,'POST',{listId:list.id,userId:ids.admin,confirm:true});assert.equal(g.active,true);
   status(await request('cm',use,'POST',{listId:list.id,userId:ids.admin,confirm:true}),409,'CAMPAIGN_USE_EXISTS','one active permission per list and person');
   assert.equal(await access(ids.admin),'OK','the named person may send the member’s own campaign to this list');
   assert.ok(!await refused(ids.admin),'the engine agrees');
   assert.equal(await access(ids.admin2),'NOT_SHARED','nobody else gains anything');
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.admin,ids.admin),'EDITED_BY_OTHER','only the version the member saved (M1 applies to permissions too)');
   const otherList=await good('cm',cp+'/lists','POST',{name:'F3 other '+Date.now(),kind:'ALL'});
   assert.equal(await rules.companyListAccess(db,company.id,otherList.id,ids.cm,ids.cm,ids.admin,ids.cm),'NOT_SHARED','another list of the member is not covered');
   assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.admin,ids.admin,ids.cm),'NOT_ALLOWED','never in the grantee’s own campaigns');
   const mine=await good('cm',use);assert.deepEqual(mine.given.filter(x=>x.active).map(x=>[x.list.id,x.person.userId]),[[list.id,ids.admin]]);
   assert.ok((await good('admin',use)).received.some(x=>x.list.id===list.id&&x.from.userId===ids.cm),'the grantee sees what they may send to');
   assert.ok(!JSON.stringify(await good('admin',use)).includes('cleo-customer'),'a permission shows no contact');
   status(await request('admin',cp+'/contacts?owner='+ids.cm),403,'PRIVATE_CONTACTS_NOT_SHARED','permission to send is not permission to look');
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contacts.campaign_use_granted',actorUserId:ids.cm,metadata:{path:['grantId'],equals:g.id}}}),1);
   // Revocation: only by the owner, once, effective at the next dispatch step (scheduled and running sends included).
   status(await request('admin',use+'/'+g.id+'/revoke','POST'),404,'CAMPAIGN_USE_NOT_FOUND','the grantee cannot touch it');
   status(await request('owner',use+'/'+g.id+'/revoke','POST'),404,'CAMPAIGN_USE_NOT_FOUND','nor can the Owner');
   status(await request('outsider',op+'/contacts/campaign-use/'+g.id+'/revoke','POST'),404,undefined,'nor another company');
   const [r1,r2]=await Promise.all([request('cm',use+'/'+g.id+'/revoke','POST'),request('cm',use+'/'+g.id+'/revoke','POST')]);
   assert.deepEqual([r1.status,r2.status].sort(),[201,409],'a simultaneous second revoke changes nothing');
   assert.equal(await access(ids.admin),'NOT_SHARED','revoked: refused at once');
   assert.ok(await refused(ids.admin),'the engine refuses a scheduled or running send at its next step');
   const after=await good('cm',use);assert.deepEqual(after.given.filter(x=>x.id===g.id).map(x=>[x.active,!!x.revokedAt,x.revokeReason]),[[false,true,'REVOKED']],'the revocation status is shown');
   assert.ok(!(await good('admin',use)).received.some(x=>x.id===g.id));
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contacts.campaign_use_revoked',actorUserId:ids.cm,metadata:{path:['grantId'],equals:g.id}}}),1);
   // A grantee who stops being able to send, or leaves, loses it; a removal also ends the person's permissions on record.
   const g2=await good('cm',use,'POST',{listId:list.id,userId:ids.admin2,confirm:true});
   await good('owner',cp+'/employees/'+ids.admin2+'/suspend','POST');
   try{assert.equal(await access(ids.admin2),'NOT_SHARED','a suspended grantee loses it while suspended');}
   finally{await good('owner',cp+'/employees/'+ids.admin2+'/reactivate','POST');}
   assert.equal(await access(ids.admin2),'OK');
   await good('x5',cp+'/contacts/sharing','POST',{shared:false});
   const x5list=await good('x5',cp+'/lists','POST',{name:'F3 x5 '+Date.now(),kind:'ALL'});
   const g3=await good('x5',use,'POST',{listId:x5list.id,userId:ids.cm,confirm:true});
   await good('admin',cp+'/employees/'+ids.x5+'/remove','POST',{confirm:true});
   assert.deepEqual((await db.companyContactUseGrant.findUniqueOrThrow({where:{id:g3.id}})).revokeReason,'MEMBER_REMOVED','the leaver’s permissions end with the membership');
   assert.equal((await db.companyContactUseGrant.findUniqueOrThrow({where:{id:g2.id}})).revokedAt,null,'unrelated permissions stay');
   await good('cm',use+'/'+g2.id+'/revoke','POST');
   // Activity: plain sentences, no addresses.
   const acts=JSON.stringify(await good('owner',cp+'/activity'));assert.ok(!acts.includes('cleo-customer'),'activity names people, never contact addresses');assert.match(acts,/withdrew .*permission to send to one of their recipient lists/);
  });

  await t.test('C21 activation review: invitations need the module (D1), edits are audited (D2), Admins do not unshare each other’s lists (D3), losing a sending role ends campaign-use permissions (D4)',async()=>{
   await resetLimits();
   // The test mail capture keeps only the last 20 messages, and this run has registered 20 people already: empty it so
   // the signup fixture can find the new verification email.
   const drainMail=async()=>{app.get(require('../dist/auth/transactional-email').TransactionalEmail).captures.splice(0);};
   const member=async(a,name,role)=>{await resetLimits();await drainMail();await register(app,good,a,{email:'pc-'+a+'@example.test',password:pw,name});ids[a]=await userId('pc-'+a+'@example.test');await join(role==='ADMIN'?'owner':'admin',cp,a,role);};
   // ---- D1: a company invitation cannot be used while the module is off; it is not used up; individual workspaces are unaffected.
   await resetLimits();await drainMail();await register(app,good,'late',{email:'pc-late@example.test',password:pw,name:'Lee Late'});ids.late=await userId('pc-late@example.test');
   await resetLimits();await drainMail();await register(app,good,'solo',{email:'pc-solo@example.test',password:pw,name:'Sol Solo'});
   await resetLimits();const inv=await good('admin',cp+'/invitations','POST',{email:'pc-late@example.test'});
   await resetLimits();const soloInv=await good('owner','/workspaces/'+individual.id+'/invitations','POST',{email:'pc-solo@example.test',role:'EDITOR'});
   process.env.COMPANY_MODULE_ENABLED='false';
   try{
    status(await request('late','/invitations/accept','POST',{token:inv.developmentInviteToken}),503,'COMPANY_MODULE_DISABLED','a company invitation waits while the module is off');
    assert.equal((await good('solo','/invitations/accept','POST',{token:soloInv.developmentInviteToken})).kind,'INDIVIDUAL','an ordinary workspace invitation still works');
   }finally{process.env.COMPANY_MODULE_ENABLED='true';}
   assert.equal(await db.membership.count({where:{workspaceId:company.id,userId:ids.late}}),0,'nobody joined');
   assert.equal(await db.companyMemberSettings.count({where:{workspaceId:company.id,userId:ids.late}}),0,'no settings were applied');
   assert.equal((await good('late','/invitations/accept','POST',{token:inv.developmentInviteToken})).kind,'COMPANY','the same invitation works once the module is on');
   // ---- D2: campaign and contact edits are audited with field names only.
   const audits=async action=>db.auditEvent.findMany({where:{workspaceId:company.id,action},orderBy:{createdAt:'asc'}});
   const before=(await audits('company.campaign.updated')).length;
   const camp=await good('cm',cp+'/campaigns','POST',{name:'Audit me '+Date.now()});
   await good('cm',cp+'/campaigns/'+camp.id,'PATCH',{subject:'Secret launch',heading:'Hi',message:'Body text',version:camp.version});
   let ev=(await audits('company.campaign.updated')).slice(before);
   assert.equal(ev.length,1);assert.deepEqual(ev[0].metadata.fields,['subject','content']);assert.equal(ev[0].metadata.ownerUserId,undefined,'own campaign');
   assert.ok(!JSON.stringify(ev[0].metadata).includes('Secret launch')&&!JSON.stringify(ev[0].metadata).includes('Body text'),'values are never recorded');
   let cur=await good('cm',cp+'/campaigns/'+camp.id);
   await good('cm',cp+'/campaigns/'+camp.id,'PATCH',{subject:'Secret launch',heading:'Hi',message:'Body text',version:cur.version});
   assert.equal((await audits('company.campaign.updated')).length-before,1,'saving unchanged values records nothing');
   cur=await good('cm',cp+'/campaigns/'+camp.id);
   await good('admin',cp+'/campaigns/'+camp.id,'PATCH',{subject:'Changed by Ada',version:cur.version});
   ev=(await audits('company.campaign.updated')).slice(before);
   assert.equal(ev.length,2);assert.equal(ev[1].actorUserId,ids.admin);assert.equal(ev[1].metadata.ownerUserId,ids.cm,'editing someone else’s campaign names its owner');assert.deepEqual(ev[1].metadata.fields,['subject']);
   const acts=JSON.stringify(await good('owner',cp+'/activity'));
   assert.match(acts,/changed the subject and the message of the campaign “Audit me/);assert.match(acts,/changed the subject of Cleo Manager’s campaign/);
   await resetLimits();const contact=await good('cm',cp+'/contacts','POST',{email:'d2-contact@example.test',firstName:'Old',...ok});
   await good('cm',cp+'/contacts/'+contact.id,'PATCH',{firstName:'New',lastName:null});
   const cev=(await audits('company.contact.updated')).filter(e=>e.metadata.contactId===contact.id);
   assert.equal(cev.length,1);assert.deepEqual(cev[0].metadata.fields,['firstName'],'only what really changed');assert.ok(!JSON.stringify(cev[0].metadata).includes('d2-contact'),'no address recorded');
   // ---- D3: only the list's owner or the company Owner stops sharing a list.
   const name='D3 shared '+Date.now();
   const shared=await good('admin2',cp+'/lists','POST',{name,kind:'ALL',visibility:'COMPANY'});
   const flag=async a=>(await good(a,cp+'/lists')).lists.find(l=>l.id===shared.id);
   assert.deepEqual([(await flag('admin')).canUnshare,(await flag('owner')).canUnshare,(await flag('admin2')).canUnshare],[false,true,true]);
   status(await request('admin',cp+'/lists/'+shared.id+'/visibility','POST',{visibility:'PRIVATE'}),403,'LIST_UNSHARE_OWNER_ONLY','an Administrator cannot unshare another Administrator’s list');
   assert.equal((await db.segment.findUniqueOrThrow({where:{id:shared.id}})).visibility,'COMPANY');
   await good('owner',cp+'/lists/'+shared.id+'/visibility','POST',{visibility:'PRIVATE'});
   await good('admin2',cp+'/lists/'+shared.id+'/visibility','POST',{visibility:'COMPANY'});
   await good('admin2',cp+'/lists/'+shared.id+'/visibility','POST',{visibility:'PRIVATE'});
   // ---- D4: the engine needs both people to hold a sending role, and a role change revokes the permissions on record.
   const use=cp+'/contacts/campaign-use';
   const list=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   const g=await good('cm',use,'POST',{listId:list.id,userId:ids.admin2,confirm:true});
   assert.ok(await rules.contactUseGranted(db,company.id,ids.cm,ids.admin2,list.id));
   await db.membership.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{role:'EDITOR'}});
   try{
    assert.equal(await rules.contactUseGranted(db,company.id,ids.cm,ids.admin2,list.id),null,'a list owner without a sending role authorizes nobody');
    assert.equal(await rules.companyListAccess(db,company.id,list.id,ids.cm,ids.cm,ids.admin2,ids.cm),'NOT_SHARED');
   }finally{await db.membership.update({where:{workspaceId_userId:{workspaceId:company.id,userId:ids.cm}},data:{role:'CAMPAIGN_MANAGER'}});}
   await good('cm',use+'/'+g.id+'/revoke','POST');
   await member('lm','Lia Lister');await member('gm','Gus Granted');
   const lmList=await good('lm',cp+'/lists','POST',{name:'D4 '+Date.now(),kind:'ALL'});
   const fromLm=await good('lm',use,'POST',{listId:lmList.id,userId:ids.admin,confirm:true});
   const toGm=await good('cm',use,'POST',{listId:list.id,userId:ids.gm,confirm:true});
   const keep=await good('cm',use,'POST',{listId:list.id,userId:ids.admin,confirm:true});
   await good('admin',cp+'/employees/'+ids.lm+'/role','POST',{role:'ANALYST'});
   await good('admin',cp+'/employees/'+ids.gm+'/role','POST',{role:'EDITOR'});
   const grant=id=>db.companyContactUseGrant.findUniqueOrThrow({where:{id}});
   assert.equal((await grant(fromLm.id)).revokeReason,'MEMBER_ROLE_CHANGED','a demoted list owner’s permissions end');
   assert.equal((await grant(toGm.id)).revokeReason,'MEMBER_ROLE_CHANGED','a demoted grantee’s permissions end');
   assert.equal((await grant(keep.id)).revokedAt,null,'unrelated permissions stay');
   const roleEv=(await audits('company.employee.role_changed')).filter(e=>e.metadata.userId===ids.lm);
   assert.equal(roleEv.at(-1).metadata.campaignUseRevoked,1,'the role change records how many permissions ended');
   await good('admin',cp+'/employees/'+ids.lm+'/role','POST',{role:'CAMPAIGN_MANAGER'});
   assert.equal(await rules.contactUseGranted(db,company.id,ids.lm,ids.admin,lmList.id),null,'promotion again does not bring a permission back');
   await good('cm',use+'/'+keep.id+'/revoke','POST');
  });
 }finally{await app.close();}
});
