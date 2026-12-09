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
   assert.equal(p.permissions.canSend,false,'company defaults apply: no sending until an admin allows it');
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

  await t.test('C4 contacts and lists: Owner company-wide, Administrator and Campaign Manager their own, never Editors or Analysts',async()=>{
   await resetLimits();
   const mine=await good('cm',cp+'/contacts','POST',{email:'cleo-customer@example.test',firstName:'Kim',...ok});
   await good('cm',cp+'/lists','POST',{name:'Cleo everyone',kind:'ALL'});
   for(const a of ['editor','analyst']){
    for(const [route,method,body] of [[cp+'/contacts'],[cp+'/lists'],[cp+'/contacts','POST',{email:'nope@example.test',...ok}],[cp+'/contacts/import/preview','POST',csv('Email\na@example.test\n')],[cp+'/contacts/import','POST',{...csv('Email\na@example.test\n'),mapping:{email:'Email'},...ok}],[cp+'/lists','POST',{name:'X',kind:'ALL'}],[cp+'/contacts/'+mine.id,'PATCH',{firstName:'X'}],[cp+'/contacts/'+mine.id+'/remove','POST'],[cp+'/contacts/sharing','POST',{shared:true}],[cp+'/contacts?owner='+ids.cm]]){
     await resetLimits();const r=await request(a,route,method,body);assert.equal(r.status,403,a+' '+(method||'GET')+' '+route+' '+JSON.stringify(r.data));assert.equal(r.data.code,'COMPANY_ROLE_NOT_ALLOWED');
    }
   }
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:{in:[ids.editor,ids.analyst]}}}),0);
   // Owner: every member's contacts without sharing, can correct them; recorded in the history.
   const ownerView=await good('owner',cp+'/contacts?owner='+ids.cm);assert.equal(ownerView.companyWide,true);assert.ok(ownerView.contacts.some(x=>x.id===mine.id));
   assert.ok((await good('owner',cp+'/contacts?owner=all')).people.some(p=>p.userId===ids.cm),'the Owner sees everyone in the people picker');
   const fixed=await good('owner',cp+'/contacts/'+mine.id,'PATCH',{firstName:'Kimberly'});assert.equal(fixed.firstName??(await db.contact.findUniqueOrThrow({where:{id:mine.id}})).firstName,'Kimberly');
   assert.equal((await db.contact.findUniqueOrThrow({where:{id:mine.id}})).ownerKey,ids.cm,'the contact stays with its member');
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contact.member_contact_updated',actorUserId:ids.owner}}),1);
   assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contact.private_viewed',actorUserId:ids.owner}})>=1,'the Owner looking is recorded');
   // Administrator: R-14 unchanged — nothing until the member shares, then read only.
   status(await request('admin',cp+'/contacts?owner='+ids.cm),403,'PRIVATE_CONTACTS_NOT_SHARED');
   status(await request('admin',cp+'/contacts/'+mine.id,'PATCH',{firstName:'X'}),404);
   assert.equal((await good('admin',cp+'/contacts')).companyWide,false);
   // Campaign Manager: own contacts only.
   status(await request('cm',cp+'/contacts?owner='+ids.owner),403);
   const other=await good('admin',cp+'/contacts','POST',{email:'ada-own@example.test',...ok});status(await request('cm',cp+'/contacts/'+other.id,'PATCH',{firstName:'X'}),404);
   assert.equal((await good('cm',cp+'/contacts')).companyWide,false);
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
   await set(ids.cm,{canSend:true,requiresApproval:false,canSchedule:true});
   const list=(await good('cm',cp+'/lists')).lists.find(l=>l.name==='Cleo everyone');
   let c=await good('cm',cp+'/campaigns','POST',{name:'Cleo spring'});
   assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.campaign.created',metadata:{path:['campaignId'],equals:c.id}}}),'created with its record');
   c=await good('cm',cp+'/campaigns/'+c.id,'PATCH',{subject:'Spring',heading:'Hello',message:'Our spring news.',senderAddressId:address.id,segmentId:list.id,version:c.version});
   assert.deepEqual(c.rights,{canEdit:true,canManage:true,canDelete:true,canChooseAudience:true,canRequestApproval:true,canApprove:true,canSend:true,canSchedule:true,needsAdminApproval:false});
   const pv=await good('cm',cp+'/campaigns/'+c.id+'/preview');assert.equal(pv.subject,'Spring');
   c=await good('cm',cp+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});
   if(c.status!=='APPROVED')c=await good('cm',cp+'/campaigns/'+c.id+'/approve','POST',{version:c.version});
   assert.equal(c.status,'APPROVED','approved by the Campaign Manager alone');
   const when=new Date(Date.now()+3*86400000).toISOString().slice(0,16);
   c=await good('cm',cp+'/campaigns/'+c.id+'/schedule','POST',{version:c.version,localDateTime:when,timezone:'UTC'});assert.equal(c.status,'SCHEDULED');
   c=await good('cm',cp+'/campaigns/'+c.id+'/cancel','POST',{version:c.version});assert.equal(c.status,'CANCELLED');
   assert.equal(await db.campaignSendJob.count({where:{campaignId:c.id}}),0,'no delivery is ever created (sending is suspended in tests)');
   const acts=(await db.auditEvent.findMany({where:{workspaceId:company.id,metadata:{path:['campaignId'],equals:c.id}}})).map(e=>[e.action,e.actorUserId]);
   assert.ok(acts.every(([,u])=>u===ids.cm),'every step was the Campaign Manager: '+JSON.stringify(acts));
   // The engine agrees: a Campaign Manager whose settings allow sending may dispatch.
   const job={workspace:{kind:'COMPANY'}};void job;
   assert.equal(rules.companyMayDispatch('CAMPAIGN_MANAGER',true),true);assert.equal(rules.companyMayDispatch('CAMPAIGN_MANAGER',false),false);
   for(const r of ['EDITOR','ANALYST',null,'VIEWER'])assert.equal(rules.companyMayDispatch(r,true),false,'never dispatches: '+r);
   for(const r of ['OWNER','ADMIN'])assert.equal(rules.companyMayDispatch(r,false),true);
   // Settings still govern: with approval required, the Campaign Manager cannot approve their own campaign.
   await set(ids.cm,{requiresApproval:true});
   let c2=await good('cm',cp+'/campaigns','POST',{name:'Cleo needs approval'});
   c2=await good('cm',cp+'/campaigns/'+c2.id,'PATCH',{subject:'S',heading:'H',message:'M',senderAddressId:address.id,segmentId:list.id,version:c2.version});
   assert.equal(c2.rights.needsAdminApproval,true);
   c2=await good('cm',cp+'/campaigns/'+c2.id+'/request-approval','POST',{version:c2.version});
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
   assert.deepEqual(e.rights,{canEdit:true,canManage:true,canDelete:true,canChooseAudience:false,canRequestApproval:false,canApprove:false,canSend:false,canSchedule:false,needsAdminApproval:false});
   e=await good('editor',cp+'/campaigns/'+e.id,'PATCH',{subject:'Edited',heading:'Hi',message:'Content by the Editor.',version:e.version});assert.equal(e.message,'Content by the Editor.');
   const ownerList=await good('owner',cp+'/lists','POST',{name:'Owner list',kind:'ALL'});
   status(await request('editor',cp+'/campaigns/'+e.id,'PATCH',{segmentId:ownerList.id,version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','no recipients');
   status(await request('editor',cp+'/campaigns/'+e.id,'PATCH',{senderAddressId:address.id,version:e.version}),403,'COMPANY_ROLE_NOT_ALLOWED','no sender');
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

  await t.test('C7 a company works with no Editors or Analysts (optional roles never block)',async()=>{
   await resetLimits();
   const roles=(await db.membership.findMany({where:{workspaceId:other.id}})).map(m=>m.role).sort();assert.deepEqual(roles,['CAMPAIGN_MANAGER','OWNER']);
   const ov=await good('outsider',op+'/overview');assert.ok(ov,'dashboard works');
   const ppl=await good('outsider',op+'/employees');assert.equal(ppl.people.length,2);
   await set(ids.cm2,{canSend:true,requiresApproval:false},other.id);
   await good('cm2',op+'/contacts','POST',{email:'solo-customer@example.test',...ok});await good('cm2',op+'/lists','POST',{name:'All mine',kind:'ALL'});
   const c=await good('cm2',op+'/campaigns','POST',{name:'Solo'});assert.equal(c.rights.canSend,true);assert.equal(c.rights.needsAdminApproval,false);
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
   status(await request('owner',cp+'/contacts?owner='+ids.cm2),404,undefined,'not a member here');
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
 }finally{await app.close();}
});
