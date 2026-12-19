require('./local-qa-only.cjs');require('reflect-metadata');
// Company Campaign Sending Phase B (comprehensive testing) isolated database suite. Disposable PostgreSQL schema only;
// no provider, DNS or email traffic. Concurrency, suppression, isolation, CSV and engine-rule scenarios.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('Company Campaign Sending Phase B uses an isolated database only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='company_phase_b_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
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
 const pw='CompanyPhaseB!123',ok={consentConfirmed:true,consentSource:'Signed up in our shop'};
 const csv=(text,filename='people.csv')=>({filename,file:Buffer.from(text).toString('base64')});
 const status=(r,s,code,msg)=>{assert.equal(r.status,s,(msg||'')+' '+JSON.stringify(r.data));if(code)assert.equal(r.data.code,code,msg);};
 try{
  const names={owner:'Olive Owner',admin:'Ada Admin',emp1:'Eve One',emp2:'Ed Two',outsider:'Otto Outsider',staff:'Platform staff'};
  for(const a of Object.keys(names))await register(app,good,a,{email:'pb-'+a+'@example.test',password:pw,name:names[a]});
  const ids={};for(const a of Object.keys(names))ids[a]=await userId('pb-'+a+'@example.test');
  process.env.PLATFORM_ADMIN_USER_IDS=ids.staff;
  const company=(await good('owner','/company','POST',{name:'Phase B Ltd',postalAddress:'1 Main Street, Springfield'})).company,cp='/company/'+company.id;
  const other=(await good('outsider','/company','POST',{name:'Other Co',postalAddress:'2 Side Street, Springfield'})).company,op='/company/'+other.id;
  for(const c of [company,other]){await resetLimits();await good('staff','/platform/company-grants','POST',{companyId:c.id,reason:'Phase B testing',days:30});}
  for(const [a,role] of [['admin','ADMIN'],['emp1',undefined],['emp2',undefined]]){await resetLimits();const inv=await good('owner',cp+'/invitations','POST',{email:'pb-'+a+'@example.test',...(role?{role}:{})});await good(a,'/invitations/accept','POST',{token:inv.developmentInviteToken});}
  const individual=(await good('owner','/workspaces','POST',{name:'Personal'})).workspace;
  const set=(u,data)=>db.companyMemberSettings.update({where:{workspaceId_userId:{workspaceId:company.id,userId:u}},data});
  const policyLimit=async n=>{const p=await good('owner',cp+'/policy');await good('owner',cp+'/policy','PATCH',{personContactLimit:n,version:p.policy.version});};
  const rules=require('../dist/sending/company-rules'),sending=app.get(SendingService);

  await t.test('B1 contacts: concurrent adds and imports never exceed the contact limit; concurrent duplicates give 409, never 500',async()=>{
   await resetLimits();await policyLimit(5);
   const adds=await Promise.all(Array.from({length:8},(_,i)=>request('emp1',cp+'/contacts','POST',{email:'race'+i+'@example.test',...ok})));
   assert.equal(adds.filter(r=>r.status===201).length,5,JSON.stringify(adds.map(r=>r.status)));assert.ok(adds.filter(r=>r.status!==201).every(r=>r.status===409&&r.data.code==='CONTACT_LIMIT_REACHED'));
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:ids.emp1}}),5);
   const dups=await Promise.all(Array.from({length:6},()=>request('emp2',cp+'/contacts','POST',{email:'Same@Example.test',...ok})));
   assert.equal(dups.filter(r=>r.status===201).length,1);assert.ok(dups.filter(r=>r.status!==201).every(r=>r.status===409&&r.data.code==='CONTACT_EXISTS'),JSON.stringify(dups.map(r=>r.status)));
   const imports=await Promise.all([0,1,2].map(n=>request('emp2',cp+'/contacts/import','POST',{...csv('Email\n'+[1,2,3].map(i=>'imp'+n+'-'+i+'@example.test').join('\n')+'\n'),mapping:{email:'Email'},...ok})));
   assert.equal(imports.filter(r=>r.status===201).length,1,'1 + 3 fits in 5; a second file of 3 does not: '+JSON.stringify(imports.map(r=>r.status)));assert.ok(imports.filter(r=>r.status!==201).every(r=>r.status===409&&r.data.code==='CONTACT_LIMIT_REACHED'));
   assert.equal(await db.contact.count({where:{workspaceId:company.id,ownerKey:ids.emp2}}),4);
   const big=await good('admin',cp+'/contacts/import','POST',{...csv('Email\n'+Array.from({length:20},(_,i)=>'adm'+i+'@example.test').join('\n')+'\n'),mapping:{email:'Email'},...ok});assert.equal(big.added,20,'admins are not limited by the company setting');
   await policyLimit(null);
  });

  await t.test('B2 CSV and Excel import: encoding, quoting, duplicates, formulas, limits and other members',async()=>{
   await resetLimits();
   const imp=(file,mapping={email:'Email'})=>request('emp1',cp+'/contacts/import','POST',{...file,mapping,...ok});
   const text='﻿Email,First name,Last name\r\n"  zoe@Example.test ",Zoë,"O\'Brien, Jr."\r\nZOE@example.TEST,Dup,Dup\r\n\r\n"quote@example.test","Say ""hi""",X\r\nnot-an-email,Bad,Row\r\n,Missing,Email\r\neq.cmd@example.test,"=HYPERLINK(""x"")",+1\r\n';
   const prev=await good('emp1',cp+'/contacts/import/preview','POST',csv(text));assert.deepEqual(prev.headers,['Email','First name','Last name'],'the byte-order mark is removed from the first heading');assert.deepEqual(prev.mapping,{email:'Email',firstName:'First name',lastName:'Last name'});
   const map={email:'Email',firstName:'First name',lastName:'Last name'};
   const r=await imp(csv(text),map);status(r,201);
   assert.deepEqual([r.data.added,r.data.repeated,r.data.invalid],[3,1,2],JSON.stringify(r.data));
   const zoe=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:ids.emp1,normalizedEmail:'zoe@example.test'}});assert.equal(zoe.lastName,"O'Brien, Jr.");assert.equal(zoe.firstName,'Zoë');
   const q=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:ids.emp1,normalizedEmail:'quote@example.test'}});assert.equal(q.firstName,'Say "hi"');
   const f=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:ids.emp1,normalizedEmail:'eq.cmd@example.test'}});assert.equal(f.firstName,'=HYPERLINK("x")','formula-like text is stored as plain text; company contacts have no export');
   const again=await imp(csv(text),map);status(again,201);assert.equal(again.data.added,0);assert.equal(again.data.alreadyThere,3,'re-importing duplicates nothing');
   await good('emp2',cp+'/contacts','POST',{email:'only-emp2@example.test',...ok});
   const mine=await imp(csv('Email\nonly-emp2@example.test\n'));assert.equal(mine.data.added,1,'the same address held by another member is new for this member');
   const refusals=[[csv('Email\n'),'headings only'],[csv('Email,email\na@example.test,b@example.test\n'),'duplicate headings'],[csv('Email\n"unterminated\n'),'broken quoting'],[{filename:'people.csv',file:Buffer.from([0x45,0x6d,0xff,0xfe,0x0a,0x41]).toString('base64')},'not UTF-8'],[csv('Email\n'+Array.from({length:10001},(_,i)=>'r'+i+'@example.test').join('\n')+'\n'),'over 10,000 rows'],[csv('Email\na@example.test\n','people.exe'),'wrong file type'],[{filename:'people.csv',file:'%%%'},'bad encoding'],[{filename:'people.csv',file:''},'empty file'],[{filename:'people.xlsx',file:Buffer.from('PK not a workbook').toString('base64')},'fake workbook']];
   for(const [file,why] of refusals){const x=await imp(file);assert.equal(x.status,400,why+' '+JSON.stringify(x.data));assert.doesNotMatch(String(x.data.message),/exception|stack|prisma/i,why);}
   // Load: the largest file allowed (10,000 rows) imports in one request, well inside the 60-second transaction.
   const rows=Array.from({length:10000},(_,i)=>'load'+i+'@example.test,Person '+i+',Number '+i).join('\n');
   const t0=Date.now(),load=await request('admin',cp+'/contacts/import','POST',{...csv('Email,First name,Last name\n'+rows+'\n'),mapping:{email:'Email',firstName:'First name',lastName:'Last name'},...ok});
   status(load,201);assert.equal(load.data.added,10000);const loadMs=Date.now()-t0;assert.ok(loadMs<60000,'10,000 rows took '+loadMs+' ms');console.log('# phase-b load: 10,000-row import '+loadMs+' ms');
   assert.equal(await db.consentEvent.count({where:{workspaceId:company.id,contact:{ownerKey:ids.admin,normalizedEmail:{startsWith:'load'}}}}),10000,'every imported contact has its agreement record');
   assert.equal((await imp(csv('Email\na@example.test\n'),{email:'Nope'})).status,400,'mapping to a missing column');
   assert.equal((await imp(csv('Email\na@example.test\n'),{email:'Email',phone:'Email'})).status,400,'unknown mapping key');
   assert.equal((await request('emp1',cp+'/contacts/import','POST',{...csv('Email\na@example.test\n'),mapping:{email:'Email'},consentConfirmed:true})).status,400,'how people agreed is required');
   const ExcelJS=require('exceljs');const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet('People');ws.addRow(['Email','First name']);ws.addRow(['xl1@example.test','Excel']);ws.addRow(['xl2@example.test','Sheet']);
   const xl=await imp({filename:'people.xlsx',file:Buffer.from(await wb.xlsx.writeBuffer()).toString('base64')},{email:'Email',firstName:'First name'});status(xl,201);assert.equal(xl.data.added,2);
   const wb2=new ExcelJS.Workbook(),ws2=wb2.addWorksheet('People');ws2.addRow(['Email']);ws2.addRow([{formula:'"a"&"@example.test"',result:'a@example.test'}]);
   assert.equal((await imp({filename:'f.xlsx',file:Buffer.from(await wb2.xlsx.writeBuffer()).toString('base64')})).status,400,'formula cells are refused');
   const ev=await db.consentEvent.findFirstOrThrow({where:{contactId:q.id}});assert.equal(ev.status,'SUBSCRIBED');assert.equal(ev.source,'Signed up in our shop');assert.match(ev.proof,/company member when importing a file/);
   assert.equal(q.consentSource,'Signed up in our shop');assert.ok(q.consentAt);assert.equal(q.source,'import');assert.equal(q.status,'SUBSCRIBED');
  });

  await t.test('B3 isolation: no member reaches another member’s contacts, lists or campaigns; other companies get 404',async()=>{
   await resetLimits();
   const l1=await good('emp1',cp+'/lists','POST',{name:'Eve list',kind:'MANUAL'});const l2=await good('emp2',cp+'/lists','POST',{name:'Ed list',kind:'ALL'});
   const e1=(await good('emp1',cp+'/contacts')).contacts[0],e2=(await good('emp2',cp+'/contacts')).contacts[0];
   await good('emp1',cp+'/lists/'+l1.id+'/contacts','POST',{contactIds:[e1.id]});
   status(await request('emp2',cp+'/contacts?list='+l1.id),404,'LIST_NOT_MANUAL','another member’s list');
   status(await request('emp2',cp+'/lists/'+l1.id+'/contacts','POST',{contactIds:[e2.id]}),404);
   status(await request('emp1',cp+'/lists/'+l1.id+'/contacts','POST',{contactIds:[e2.id]}),404,undefined,'someone else’s contact on my list');
   status(await request('emp2',cp+'/contacts?owner='+ids.emp1),403);status(await request('emp2',cp+'/contacts?owner=all'),403);
   assert.ok(!(await good('emp2',cp+'/lists')).lists.some(l=>l.id===l1.id));
   const c1=await good('emp1',cp+'/campaigns','POST',{name:'Eve private'});
   status(await request('emp2',cp+'/campaigns/'+c1.id),404);status(await request('emp2',cp+'/campaigns/'+c1.id,'PATCH',{name:'x',version:c1.version}),404);
   assert.ok(!(await good('emp2',cp+'/campaigns')).campaigns.some(c=>c.id===c1.id));
   const c2=await good('emp2',cp+'/campaigns','POST',{name:'Ed campaign'});
   status(await request('emp2',cp+'/campaigns/'+c2.id,'PATCH',{segmentId:l1.id,version:c2.version}),403,'LIST_NOT_VISIBLE');
   // Audit finding 4: an admin cannot attach an employee's private list to any campaign.
   const ca=await good('admin',cp+'/campaigns','POST',{name:'Admin campaign'});
   status(await request('admin',cp+'/campaigns/'+ca.id,'PATCH',{segmentId:l1.id,version:ca.version}),403,'LIST_NOT_VISIBLE');
   status(await request('admin',cp+'/campaigns/'+c2.id,'PATCH',{segmentId:l1.id,version:c2.version}),403,'LIST_NOT_VISIBLE','not even on another employee’s campaign');
   assert.ok(!(await good('admin',cp+'/campaign-options')).lists.some(l=>l.id===l1.id||l.id===l2.id),'admins only pick their own or shared lists');
   let d=await good('emp2',cp+'/campaigns/'+c2.id,'PATCH',{segmentId:l2.id,version:c2.version});
   d=await good('admin',cp+'/campaigns/'+c2.id,'PATCH',{name:'Renamed by admin',segmentId:l2.id,version:d.version});assert.equal(d.segmentId,l2.id,'an admin can still edit an employee campaign that uses the employee’s own list');
   for(const route of ['/overview','/audit','/employees','/policy'])status(await request('emp1',cp+route),403,undefined,route);
   assert.equal((await good('emp1',cp+'/reports')).scope,'mine','Phase C: reports cover only the person’s own campaigns');
   const act=await request('emp1',cp+'/activity');if(act.status===200)assert.ok(act.data.items.every(i=>!/@/.test(i.text)));else assert.equal(act.status,403);
   const theirs=await good('outsider',op+'/contacts','POST',{email:'theirs@example.test',...ok});const theirList=await good('outsider',op+'/lists','POST',{name:'Their list',kind:'MANUAL'});const theirCampaign=await good('outsider',op+'/campaigns','POST',{name:'Theirs'});
   for(const [m,route,body] of [['GET',op+'/contacts'],['GET',op+'/do-not-email'],['POST',op+'/contacts',{email:'x@example.test',...ok}],['GET',op+'/campaigns/'+theirCampaign.id]])status(await request('emp1',route,m,body),404,undefined,route);
   status(await request('emp1',cp+'/contacts/'+theirs.id,'PATCH',{firstName:'x'}),404);status(await request('emp1',cp+'/contacts/'+theirs.id+'/remove','POST'),404);
   status(await request('emp1',cp+'/lists/'+theirList.id+'/contacts','POST',{contactIds:[e1.id]}),404);
   status(await request('owner',cp+'/campaigns/'+theirCampaign.id),404);status(await request('owner',cp+'/campaigns/'+c1.id,'PATCH',{segmentId:theirList.id,version:c1.version}),403);
   status(await request('owner',cp+'/contacts?owner='+ids.outsider),403,'PRIVATE_CONTACTS_NOT_SHARED','admin oversight never crosses companies');
   for(const [m,s] of [['GET','/suppressions'],['POST','/suppressions'],['GET','/contacts'],['POST','/contacts/import'],['GET','/segments']])status(await request('owner','/workspaces/'+company.id+s,m,m==='POST'?{}:undefined),404,'COMPANY_WORKSPACE_ROUTE',s);
   await good('owner','/workspaces/'+individual.id+'/contacts','POST',{email:'legacy@example.test'});
   const legacy=await db.contact.findFirstOrThrow({where:{workspaceId:individual.id,normalizedEmail:'legacy@example.test'}});assert.equal(legacy.ownerKey,'','individual workspaces keep one shared contact base');
   status(await request('owner','/workspaces/'+individual.id+'/contacts','POST',{email:'LEGACY@example.test'}),409);
  });

  await t.test('B4 engine list rule: own lists, admin-shared lists, unsharing, demotion, removal and schedules',async()=>{
   await resetLimits();
   const job=(seg,campaignOwner,actor=campaignOwner,extra={})=>({workspaceId:company.id,actorUserId:actor,campaign:{ownerUserId:campaignOwner,status:'APPROVED',...extra},snapshot:{audienceFilter:seg.filterJson,segmentId:seg.id}});
   const errs=async j=>(await rules.companyDispatchRule(db,j,false)).errors;
   const own=await db.segment.findFirstOrThrow({where:{workspaceId:company.id,name:'Eve list'}});
   assert.ok(!(await errs(job(own,ids.emp1))).some(e=>/COMPANY_LIST/.test(e)),'own list');
   assert.ok((await errs(job(own,ids.admin))).includes('COMPANY_LIST_NOT_ALLOWED'),'an admin campaign cannot use an employee’s private list');
   assert.ok((await errs(job(own,ids.emp2))).includes('COMPANY_LIST_NOT_ALLOWED'));
   assert.ok((await errs({...job(own,ids.emp1),snapshot:{audienceFilter:own.filterJson,segmentId:null}})).includes('COMPANY_LIST_NOT_ALLOWED'),'a frozen audience without its list is refused');
   const shared=await good('admin',cp+'/lists','POST',{name:'Admin shared',kind:'ALL',visibility:'COMPANY'});let seg=await db.segment.findUniqueOrThrow({where:{id:shared.id}});
   assert.ok(!(await errs(job(seg,ids.emp1))).includes('COMPANY_LIST_NOT_ALLOWED'),'employees may send to a list an admin shares');
   assert.ok((await good('emp1',cp+'/campaign-options')).lists.some(l=>l.id===shared.id));
   await good('admin',cp+'/lists/'+shared.id+'/visibility','POST',{visibility:'PRIVATE'});
   assert.ok((await errs(job(seg,ids.emp1))).includes('COMPANY_LIST_NOT_ALLOWED'),'audit finding 8: unsharing stops campaigns approved earlier');
   await good('admin',cp+'/lists/'+shared.id+'/visibility','POST',{visibility:'COMPANY'});
   await resetLimits();await good('owner',cp+'/employees/'+ids.admin+'/role','POST',{role:'EMPLOYEE'});
   seg=await db.segment.findUniqueOrThrow({where:{id:shared.id}});assert.equal(seg.visibility,'PRIVATE','audit finding 2: demotion makes shared lists private');
   assert.ok((await errs(job(seg,ids.emp1))).includes('COMPANY_LIST_NOT_ALLOWED'));
   await db.segment.update({where:{id:shared.id},data:{visibility:'COMPANY'}});
   assert.ok((await errs(job(seg,ids.emp1))).includes('COMPANY_LIST_NOT_ALLOWED'),'a stale shared flag on a non-admin’s list is still refused');
   assert.ok(!(await good('emp1',cp+'/campaign-options')).lists.some(l=>l.id===shared.id));
   await resetLimits();await good('owner',cp+'/employees/'+ids.admin+'/role','POST',{role:'ADMIN'});await db.segment.update({where:{id:shared.id},data:{visibility:'COMPANY'}});
   assert.ok(!(await errs(job(own,ids.emp1,ids.emp1,{status:'SCHEDULED'}))).includes('COMPANY_SCHEDULE_NOT_ALLOWED'));
   await set(ids.emp1,{canSchedule:false});
   assert.ok((await errs(job(own,ids.emp1,ids.emp1,{status:'SCHEDULED'}))).includes('COMPANY_SCHEDULE_NOT_ALLOWED'),'audit finding 7: an armed schedule stops when scheduling is taken away');
   assert.ok(!(await errs(job(own,ids.emp1))).includes('COMPANY_SCHEDULE_NOT_ALLOWED'),'sending now is not scheduling');
   assert.ok(!(await errs(job(seg,ids.admin,ids.admin,{status:'SCHEDULED'}))).includes('COMPANY_SCHEDULE_NOT_ALLOWED'),'admins always may schedule');
   await set(ids.emp1,{canSchedule:true});
   await resetLimits();const inv=await good('owner',cp+'/invitations','POST',{email:'pb-temp@example.test',role:'ADMIN'});await register(app,good,'temp',{email:'pb-temp@example.test',password:pw,name:'Tia Temp'});const tempId=await userId('pb-temp@example.test');await good('temp','/invitations/accept','POST',{token:inv.developmentInviteToken});
   const tl=await good('temp',cp+'/lists','POST',{name:'Temp shared',kind:'MANUAL',visibility:'COMPANY'});
   const tc=await good('temp',cp+'/contacts','POST',{email:'moved@example.test',listIds:[tl.id],...ok});
   const before=await db.segment.findUniqueOrThrow({where:{id:tl.id}});
   assert.ok(!(await errs(job(before,ids.emp2))).includes('COMPANY_LIST_NOT_ALLOWED'));
   // D-C6: this person shares their contacts, so removal moves them (the locked path is C16 in company-phase-c).
   await good('temp',cp+'/contacts/sharing','POST',{shared:true});
   await resetLimits();const removed=await good('owner',cp+'/employees/'+tempId+'/remove','POST',{confirm:true,reassignTo:ids.emp2});assert.equal(removed.lists,1);assert.equal(removed.contacts,1);
   const after=await db.segment.findUniqueOrThrow({where:{id:tl.id}});assert.equal(after.visibility,'PRIVATE','audit finding 3: the new owner’s contacts are never shared without their choice');assert.equal(after.ownerUserId,ids.emp2);assert.equal(rules.companyListOwner(after.filterJson),ids.emp2);
   assert.ok((await errs(job(before,ids.emp2))).includes('COMPANY_LIST_NOT_ALLOWED'),'a revision frozen before the move must be saved and approved again');
   assert.ok(!(await errs(job(after,ids.emp2))).includes('COMPANY_LIST_NOT_ALLOWED'));
   assert.deepEqual((await good('emp2',cp+'/contacts?list='+tl.id)).contacts.map(c=>c.id),[tc.id],'manual list membership moves with the contact');
   assert.ok(!(await good('emp1',cp+'/campaign-options')).lists.some(l=>l.id===tl.id));
  });

  await t.test('B5 do-not-email: unsubscribes, bounces and spam reports cannot be removed, even in a race; dispatch skips every entry',async()=>{
   await resetLimits();
   const sup=(email,reason)=>db.$transaction(tx=>sending.suppress(tx,company.id,email,reason,'phase-b'));
   const reason=async e=>(await db.suppression.findFirst({where:{workspaceId:company.id,normalizedEmail:e}}))?.reason;
   await good('emp1',cp+'/contacts','POST',{email:'s1@example.test',...ok});
   await good('emp2',cp+'/do-not-email','POST',{email:'s1@example.test'});await sup('s1@example.test','complaint');
   assert.equal(await reason('s1@example.test'),'complaint','manual then spam report: the stronger reason wins');
   // D-C7: the Owner sees (and can act on) an entry only for an address among contacts they can see.
   status(await request('owner',cp+'/do-not-email/remove','POST',{email:'s1@example.test'}),404,undefined,'outside the Owner’s scope');
   for(const e of ['s1@example.test','hard_bounce@example.test','unsubscribed@example.test'])await good('owner',cp+'/contacts','POST',{email:e,...ok});
   status(await request('owner',cp+'/do-not-email/remove','POST',{email:'s1@example.test'}),409,'SUPPRESSION_PERMANENT');
   await good('emp1',cp+'/do-not-email','POST',{email:'s1@example.test'});assert.equal(await reason('s1@example.test'),'complaint','a spam report is never downgraded');
   for(const r of ['hard_bounce','unsubscribed']){const e=r+'@example.test';await sup(e,r);status(await request('owner',cp+'/do-not-email/remove','POST',{email:e}),409,'SUPPRESSION_PERMANENT',r);assert.equal(await reason(e),r);}
   status(await request('admin',cp+'/do-not-email/remove','POST',{email:'nobody@example.test'}),404);
   status(await request('emp1',cp+'/do-not-email/remove','POST',{email:'s1@example.test'}),403);
   for(let i=0;i<8;i++){const e='race-sup'+i+'@example.test';await good('owner',cp+'/do-not-email','POST',{email:e});
    const [rm]=await Promise.all([request('owner',cp+'/do-not-email/remove','POST',{email:e}),sup(e,'complaint')]);assert.ok([201,409].includes(rm.status),JSON.stringify(rm.data));
    assert.equal(await reason(e),'complaint','race '+i+': the spam report always survives');}
   await resetLimits();
   const s1=(await good('emp1',cp+'/contacts?q=s1@')).contacts[0];assert.equal(s1.canReceive,false);
   await good('emp1',cp+'/contacts/'+s1.id+'/remove','POST');const back=await good('emp1',cp+'/contacts','POST',{email:'s1@example.test',...ok});assert.equal(back.doNotEmail,true);
   assert.equal((await db.contact.findUniqueOrThrow({where:{id:back.id}})).status,'COMPLAINED','delete and re-add never makes an address sendable');
   const im=await good('emp2',cp+'/contacts/import','POST',{...csv('Email\nhard_bounce@example.test\n'),mapping:{email:'Email'},...ok});assert.equal(im.doNotEmail,1);
   assert.equal((await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:ids.emp2,normalizedEmail:'hard_bounce@example.test'}})).status,'BOUNCED');
   const target=await db.contact.findUniqueOrThrow({where:{id:(await good('emp1',cp+'/contacts','POST',{email:'late@example.test',...ok})).id}});
   const allList=await good('emp1',cp+'/lists','POST',{name:'Eve all',kind:'ALL'});const allSeg=await db.segment.findUniqueOrThrow({where:{id:allList.id}});
   const snap={audienceFilter:allSeg.filterJson,segmentId:allSeg.id},rcpt={contactId:target.id,email:target.email,normalizedEmail:target.normalizedEmail};
   assert.ok(await sending.eligible(db,company.id,snap,rcpt),'eligible before suppression');
   await db.suppression.create({data:{workspaceId:company.id,normalizedEmail:'late@example.test',email:'late@example.test',reason:'unsubscribed',source:'phase-b'}});
   assert.equal(await sending.eligible(db,company.id,snap,rcpt),null,'the Suppression table is checked before every message, even if the contact row still says subscribed');
   const theirs=await db.contact.findFirstOrThrow({where:{workspaceId:company.id,ownerKey:ids.emp2,status:'SUBSCRIBED'}});
   assert.equal(await sending.eligible(db,company.id,snap,{contactId:theirs.id,email:theirs.email,normalizedEmail:theirs.normalizedEmail}),null,'another member’s contact never matches a member’s list');
   // D-C7: a member sees the entries for their own contacts and the ones they typed, never others'.
   const view=await good('emp1',cp+'/do-not-email');assert.equal(view.canView,true);assert.ok(view.total>=12);
   const own=new Set((await db.contact.findMany({where:{workspaceId:company.id,ownerKey:ids.emp1},select:{normalizedEmail:true}})).map(x=>x.normalizedEmail));
   const typed=new Set((await db.suppression.findMany({where:{workspaceId:company.id,addedBy:ids.emp1},select:{normalizedEmail:true}})).map(x=>x.normalizedEmail));
   assert.ok(view.entries.length>=1&&view.entries.every(e=>own.has(e.email)||typed.has(e.email)),JSON.stringify(view.entries));
   assert.ok(!view.entries.some(e=>e.email==='hard_bounce@example.test'),'emp2’s imported bounce stays private to emp2');
  });

  await t.test('B6 sending limits: concurrent reservations never exceed an employee or company limit',async()=>{
   await resetLimits();await set(ids.emp1,{canSend:true,dailyQuota:3});
   const relay={perMinute:100000,perDay:100000,maxConnections:10},setting={perMinute:100000,perDay:100000};
   const job={mode:'RESEND',workspaceId:company.id,actorUserId:ids.emp1,relayId:randomUUID(),relay};
   const key='delivery:company-member-day:'+company.id+':'+ids.emp1;
   const attempt=(j,i)=>db.$transaction(async tx=>{await tx.$executeRaw`SELECT pg_advisory_xact_lock(718051)`;return sending.reserve(tx,j,{id:randomUUID(),destinationDomain:'d'+i+'.example.test'},setting);},{timeout:30000});
   await db.sendRateBucket.create({data:{key,count:2,resetAt:new Date(Date.now()+86400000),nextAt:new Date(0)}});
   const first=await Promise.all(Array.from({length:15},(_,i)=>attempt(job,i)));
   assert.equal(first.filter(Boolean).length,1,'exactly one more message fits: '+first.filter(Boolean).length);
   assert.equal((await db.sendRateBucket.findUniqueOrThrow({where:{key}})).count,3);
   for(const k of ['delivery:global-minute','delivery:workspace-minute:'+company.id,'delivery:relay-minute:'+job.relayId])await db.sendRateBucket.deleteMany({where:{key:k}});
   const second=await Promise.all(Array.from({length:15},(_,i)=>attempt(job,100+i)));assert.equal(second.filter(Boolean).length,0,'nothing fits once the employee limit is reached');
   assert.equal((await db.sendRateBucket.findUniqueOrThrow({where:{key}})).count,3);
   assert.ok((await rules.companyDispatchRule(db,{workspaceId:company.id,actorUserId:ids.emp1},true)).errors.includes('EMPLOYEE_DAILY_LIMIT_REACHED'));
   assert.deepEqual(await rules.companyRoom(db,{workspaceId:company.id,actorUserId:ids.emp1}),{room:0,code:'EMPLOYEE_DAILY_LIMIT_REACHED'});
   await resetLimits();const pol=await good('owner',cp+'/policy');await good('owner',cp+'/policy','PATCH',{companyDailyLimit:2,version:pol.policy.version});
   const adminJob={...job,actorUserId:ids.admin,relayId:randomUUID()};
   assert.ok(!(await rules.companyBuckets(db,adminJob)).some(x=>x.key.startsWith('company-member')),'admins have no personal limit');
   await db.sendRateBucket.create({data:{key:'delivery:company-day:'+company.id,count:1,resetAt:new Date(Date.now()+86400000),nextAt:new Date(0)}});
   const third=await Promise.all(Array.from({length:10},(_,i)=>attempt(adminJob,200+i)));
   assert.equal(third.filter(Boolean).length,1,'the company limit applies to admins too');assert.equal((await db.sendRateBucket.findUniqueOrThrow({where:{key:'delivery:company-day:'+company.id}})).count,2);
   const p2=await good('owner',cp+'/policy');await good('owner',cp+'/policy','PATCH',{companyDailyLimit:null,version:p2.policy.version});
   await set(ids.emp1,{dailyQuota:null});await resetLimits();
   const c=await good('emp1',cp+'/campaigns','POST',{name:'Race'});
   const edits=await Promise.all(Array.from({length:6},(_,i)=>request('emp1',cp+'/campaigns/'+c.id,'PATCH',{name:'Race '+i,version:c.version})));
   assert.equal(edits.filter(r=>r.status===200).length,1,JSON.stringify(edits.map(r=>r.status)));assert.ok(edits.filter(r=>r.status!==200).every(r=>r.status===409),'concurrent edits of one version: exactly one wins');
  });

  await t.test('B7 access: expired early access, the authenticator policy, origin checks and unknown fields on contact routes',async()=>{
   await resetLimits();
   for(const [route,body] of [['/contacts',{email:'u@example.test',...ok,role:'OWNER'}],['/contacts/import/preview',{...csv('Email\na@example.test\n'),extra:1}],['/contacts/import',{...csv('Email\na@example.test\n'),mapping:{email:'Email'},...ok,ownerKey:ids.emp2}],['/do-not-email',{email:'u@example.test',reason:'complaint'}],['/do-not-email/remove',{email:'u@example.test',force:true}]])status(await request('admin',cp+route,'POST',body),400,undefined,route);
   for(const route of ['/contacts','/contacts/import','/do-not-email','/do-not-email/remove'])status(await request('admin',cp+route,'POST',{email:'u@example.test'},{Origin:'https://evil.example'}),403,undefined,route);
   const someone=(await good('emp1',cp+'/contacts')).contacts[0];
   status(await request('emp1',cp+'/contacts/'+someone.id,'PATCH',{firstName:'x'},{Origin:'https://evil.example'}),403);
   status(await request('emp1',cp+'/contacts/'+someone.id,'PATCH',{firstName:'x',ownerKey:ids.emp2}),400);
   status(await request('emp1',cp+'/contacts/not-a-uuid','PATCH',{firstName:'x'}),404);
   await db.companyEntitlementGrant.updateMany({where:{workspaceId:company.id},data:{expiresAt:new Date(Date.now()-1000)}});
   status(await request('emp1',cp+'/contacts','POST',{email:'late2@example.test',...ok}),403,'COMPANY_PLAN_REQUIRED');
   status(await request('emp1',cp+'/contacts/import','POST',{...csv('Email\nlate3@example.test\n'),mapping:{email:'Email'},...ok}),403,'COMPANY_PLAN_REQUIRED');
   status(await request('emp1',cp+'/lists','POST',{name:'After expiry',kind:'ALL'}),403,'COMPANY_PLAN_REQUIRED');
   await good('emp1',cp+'/do-not-email','POST',{email:'stop-after-expiry@example.test'});
   assert.ok((await rules.companyDispatchRule(db,{workspaceId:company.id,actorUserId:ids.admin},false)).errors.includes('COMPANY_PLAN_REQUIRED'));
   await db.companyEntitlementGrant.updateMany({where:{workspaceId:company.id},data:{expiresAt:new Date(Date.now()+86400000)}});
   const prev=process.env.AUTH_SECURITY_EXTENSIONS_ENABLED;process.env.AUTH_SECURITY_EXTENSIONS_ENABLED='true';
   try{
    const when=new Date(Date.now()-1000);
    await db.workspaceAuthPolicy.upsert({where:{workspaceId:company.id},create:{workspaceId:company.id,requireMfa:true,enforceAfter:when},update:{requireMfa:true,enforceAfter:when}});
    for(const [m,route] of [['GET',cp],['GET',cp+'/contacts'],['POST',cp+'/do-not-email']])assert.equal((await request('emp1',route,m,m==='POST'?{email:'mfa@example.test'}:undefined)).status,403,'audit finding 1: '+route);
    assert.equal((await request('emp1','/company/'+company.id.toUpperCase()+'/contacts')).status,403,'upper-case ids are covered');
    const enc=ch=>'%'+ch.charCodeAt(0).toString(16).padStart(2,'0');
    for(const id of [enc(company.id[0])+company.id.slice(1),company.id.replace(/-/g,enc('-')),[...company.id].map(enc).join('')])
     for(const [m,route] of [['GET','/contacts'],['POST','/do-not-email']])assert.equal((await request('emp1','/company/'+id+route,m,m==='POST'?{email:'mfa2@example.test'}:undefined)).status,403,'review finding: percent-encoded company id '+id+route);
    assert.equal((await request('outsider',op+'/contacts')).status,200,'other companies are unaffected');
    assert.equal((await request('emp1','/company/context')).status,200,'the company list still loads');
   }finally{await db.workspaceAuthPolicy.deleteMany({where:{workspaceId:company.id}});if(prev===undefined)delete process.env.AUTH_SECURITY_EXTENSIONS_ENABLED;else process.env.AUTH_SECURITY_EXTENSIONS_ENABLED=prev;}
   assert.equal((await request('emp1',cp+'/contacts')).status,200);
  });

  await t.test('B8 (O4) list names: unique per owner; shared lists unique among shared lists; no exposure of private names',async()=>{
   await resetLimits();
   const mk=(a,name,extra={})=>request(a,cp+'/lists','POST',{name,kind:'ALL',...extra});
   const n1=await mk('emp1','Newsletter');status(n1,201);const n2=await mk('emp2','Newsletter');status(n2,201,undefined,'another employee may use the same name for a private list');
   const n3=await mk('admin','Newsletter');status(n3,201,undefined,'admin private lists follow the same rule');
   const again=await mk('emp1','newsletter');status(again,409,'LIST_NAME_TAKEN','your own names are unique, ignoring letter case');assert.match(again.data.message,/^You already have/);
   status(await mk('emp2','Eve list'),201,undefined,'a colleague’s private list name is never reported as taken');
   const rows=await db.segment.findMany({where:{workspaceId:company.id,name:'Newsletter'}});assert.equal(rows.length,3);assert.deepEqual(rows.map(r=>r.ownerKey).sort(),[ids.emp1,ids.emp2,ids.admin].sort());assert.ok(rows.every(r=>r.ownerKey===r.ownerUserId));
   await assert.rejects(db.segment.create({data:{workspaceId:company.id,name:'Newsletter',ownerKey:ids.emp1,ownerUserId:ids.emp1}}),e=>e.code==='P2002','the database enforces per-owner uniqueness');
   // Shared names are unique among shared lists.
   const tn=await mk('admin','Team news',{visibility:'COMPANY'});status(tn,201);
   status(await mk('owner','team news',{visibility:'COMPANY'}),409,'SHARED_LIST_NAME_TAKEN');
   const ownerPrivate=await mk('owner','Team news');status(ownerPrivate,201,undefined,'a private list may share a name with a shared list');
   status(await request('owner',cp+'/lists/'+ownerPrivate.data.id+'/visibility','POST',{visibility:'COMPANY'}),409,'SHARED_LIST_NAME_TAKEN');
   await good('admin',cp+'/lists/'+tn.data.id+'/visibility','POST',{visibility:'PRIVATE'});
   await good('owner',cp+'/lists/'+ownerPrivate.data.id+'/visibility','POST',{visibility:'COMPANY'});
   // The picker labels shared lists with their owner so equal names can be told apart.
   const picked=(await good('emp1',cp+'/campaign-options')).lists;const shared=picked.find(l=>l.id===ownerPrivate.data.id);assert.equal(shared.ownerName,'Olive Owner');assert.equal(shared.mine,false);
   assert.ok(!picked.some(l=>l.id===n2.data.id||l.id===n3.data.id),'other people’s private lists are never offered');
   // Concurrent creation of one name by one owner: exactly one list.
   const burst=await Promise.all(Array.from({length:5},()=>mk('emp1','Burst')));assert.equal(burst.filter(r=>r.status===201).length,1,JSON.stringify(burst.map(r=>r.status)));assert.ok(burst.filter(r=>r.status!==201).every(r=>r.status===409));
   // Individual workspaces keep one name per workspace.
   status(await request('owner','/workspaces/'+individual.id+'/segments','POST',{name:'Legacy list',description:'',filter:{logic:'AND',conditions:[{field:'status',operator:'equals',value:'SUBSCRIBED'}]}}),201);
   assert.equal((await request('owner','/workspaces/'+individual.id+'/segments','POST',{name:'Legacy list',description:'',filter:{logic:'AND',conditions:[{field:'status',operator:'equals',value:'SUBSCRIBED'}]}})).status,409);
   assert.equal((await db.segment.findFirstOrThrow({where:{workspaceId:individual.id,name:'Legacy list'}})).ownerKey,'');
   // Removal: a moved list whose name the new owner already uses is renamed, never merged or exposed.
   await resetLimits();const inv=await good('owner',cp+'/invitations','POST',{email:'pb-temp2@example.test'});await register(app,good,'temp2',{email:'pb-temp2@example.test',password:pw,name:'Tom Temp'});const t2=await userId('pb-temp2@example.test');await good('temp2','/invitations/accept','POST',{token:inv.developmentInviteToken});
   const tl=await good('temp2',cp+'/lists','POST',{name:'Newsletter',kind:'ALL'});
   // D-C6: this person shares their contacts, so removal moves them (the locked path is C16 in company-phase-c).
   await good('temp2',cp+'/contacts/sharing','POST',{shared:true});
   await resetLimits();const removed=await good('owner',cp+'/employees/'+t2+'/remove','POST',{confirm:true,reassignTo:ids.emp2});
   assert.deepEqual(removed.renamedLists.map(x=>[x.from,x.to]),[['Newsletter','Newsletter (from Tom Temp)']]);
   const moved=await db.segment.findUniqueOrThrow({where:{id:tl.id}});assert.deepEqual([moved.name,moved.ownerKey,moved.ownerUserId,moved.visibility],['Newsletter (from Tom Temp)',ids.emp2,ids.emp2,'PRIVATE']);
  });

  await t.test('B9 (O1) removal with reassignment cancels affected approvals; the engine refuses older approvals; history is kept',async()=>{
   await resetLimits();
   const rules=require('../dist/sending/company-rules');
   const inv=await good('owner',cp+'/invitations','POST',{email:'pb-leaver@example.test'});await register(app,good,'leaver',{email:'pb-leaver@example.test',password:pw,name:'Lee Leaver'});const leaverId=await userId('pb-leaver@example.test');await good('leaver','/invitations/accept','POST',{token:inv.developmentInviteToken});
   await good('leaver',cp+'/contacts','POST',{email:'transfer-me@example.test',...ok});
   const heirList=await good('emp1',cp+'/lists','POST',{name:'Eve everyone',kind:'ALL'});const otherList=await good('emp2',cp+'/lists','POST',{name:'Ed untouched',kind:'ALL'});
   const leaverList=await good('leaver',cp+'/lists','POST',{name:'Lee list',kind:'ALL'});
   // Approved campaigns, set up directly: the platform hold blocks real dispatch, so approvals are recorded as the engine would.
   const approve=async(actor,ownerId,list,status='APPROVED',extra={})=>{const c=await good(actor,cp+'/campaigns','POST',{name:'O1 '+actor+' '+status+' '+list.name});const rev=await db.campaignRevision.findFirstOrThrow({where:{campaignId:c.id},orderBy:{version:'desc'}});
    await db.campaign.update({where:{id:c.id},data:{segmentId:list.id,status,approvedAt:new Date(Date.now()-60000),approvedBy:ids.owner,...extra}});
    const ap=await db.campaignApproval.create({data:{workspaceId:company.id,campaignId:c.id,revisionId:rev.id,requestedBy:ownerId,reviewedBy:ids.owner,status:'APPROVED',reviewedAt:new Date(Date.now()-60000)}});return {id:c.id,rev,ap};};
   const heirApproved=await approve('emp1',ids.emp1,heirList);
   const heirScheduled=await approve('emp1',ids.emp1,heirList,'SCHEDULED',{scheduledAt:new Date(Date.now()+86400000)});
   await db.campaignSchedule.create({data:{workspaceId:company.id,campaignId:heirScheduled.id,revisionId:heirScheduled.rev.id,scheduledAt:new Date(Date.now()+86400000),timezone:'UTC',localDateTime:'2026-12-09T09:00',scheduledBy:ids.emp1,snapshot:{}}});
   const leaverApproved=await approve('leaver',leaverId,leaverList);
   const untouched=await approve('emp2',ids.emp2,otherList);
   // Marked as sending but with no prepared job: recipients are not fixed yet, so it is affected too.
   const prepared=await approve('emp1',ids.emp1,heirList,'SENDING');
   const before=Date.now();
   // D-C6: this person shares their contacts, so removal moves them (the locked path is C16 in company-phase-c).
   await good('leaver',cp+'/contacts/sharing','POST',{shared:true});
   const removed=await good('owner',cp+'/employees/'+leaverId+'/remove','POST',{confirm:true,reassignTo:ids.emp1});
   assert.equal(removed.contacts,1);assert.ok(removed.approvalsCancelled>=3,JSON.stringify(removed));
   for(const x of [heirApproved,heirScheduled,leaverApproved,prepared]){
    const c=await db.campaign.findUniqueOrThrow({where:{id:x.id}});
    assert.equal(c.status,'DRAFT');assert.equal(c.approvedAt,null);
    assert.equal((await db.campaignApproval.findUniqueOrThrow({where:{id:x.ap.id}})).status,'INVALIDATED','the approval record is kept, marked invalid');
   }
   assert.equal((await db.campaignSchedule.findFirstOrThrow({where:{campaignId:heirScheduled.id}})).status,'CANCELLED');
   assert.equal((await db.campaign.findUniqueOrThrow({where:{id:untouched.id}})).status,'APPROVED','campaigns on other people’s lists keep their approval');
   assert.equal((await db.campaignApproval.findUniqueOrThrow({where:{id:untouched.ap.id}})).status,'APPROVED');
   // Audit, activity and the campaign screen explain what happened.
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.campaign.approval_cancelled',createdAt:{gte:new Date(before)}}}),removed.approvalsCancelled);
   const feed=(await good('owner',cp+'/activity')).items.map(i=>i.text);assert.ok(feed.some(x=>/^Olive Owner moved contacts to Eve One, so the approval of the campaign “O1 emp1 APPROVED Eve everyone” was cancelled\./.test(x)),feed.slice(0,8).join('\n'));
   const detail=await good('emp1',cp+'/campaigns/'+heirApproved.id);assert.match(detail.notice,/approval of this campaign was cancelled because contacts were moved/);
   assert.ok(detail.approvals.some(a=>a.status==='INVALIDATED'),'history is visible');
   // Engine: an approval older than the move is refused until recipients are fixed; a fresh approval passes.
   const seg=await db.segment.findUniqueOrThrow({where:{id:heirList.id}});assert.ok(seg.audienceChangedAt);
   const job=(reviewedAt,extra={})=>({workspaceId:company.id,actorUserId:ids.emp1,campaign:{ownerUserId:ids.emp1,status:'APPROVED'},approval:{reviewedAt,createdAt:reviewedAt},snapshot:{audienceFilter:seg.filterJson,segmentId:seg.id},...extra});
   const errs=async j=>(await rules.companyDispatchRule(db,j,false)).errors;
   assert.ok((await errs(job(new Date(before-60000)))).includes('COMPANY_AUDIENCE_CHANGED'),'an approval from before the move is refused');
   assert.ok(!(await errs(job(new Date(Date.now()+1000)))).includes('COMPANY_AUDIENCE_CHANGED'),'a fresh approval passes');
   assert.ok(!(await errs(job(new Date(before-60000),{preparedAt:new Date()}))).includes('COMPANY_AUDIENCE_CHANGED'),'recipients fixed before the move are not affected');
   const otherSeg=await db.segment.findUniqueOrThrow({where:{id:otherList.id}});assert.equal(otherSeg.audienceChangedAt,null);
   // The owner reviews and asks again; an admin approves the same version afresh. (D-C3: emp1 would approve their own
   // campaign by default, so an admin requires approval for this person to exercise the admin path.)
   await set(ids.emp1,{requiresApproval:true});
   let d=await good('emp1',cp+'/campaigns/'+heirApproved.id);
   d=await good('emp1',cp+'/campaigns/'+heirApproved.id,'PATCH',{subject:'Reviewed',message:'Checked the new recipients.',segmentId:heirList.id,version:d.version});
   const req=await request('emp1',cp+'/campaigns/'+heirApproved.id+'/request-approval','POST',{version:d.version});
   status(req,201,undefined,'the owner can ask for approval again on the same version');
   d=await good('owner',cp+'/campaigns/'+heirApproved.id+'/approve','POST',{version:req.data.version});assert.equal(d.status,'APPROVED','an admin gives a fresh approval');
   assert.equal((await good('emp1',cp+'/campaigns/'+heirApproved.id)).notice,null,'the notice clears after a new request');
   const fresh=await db.campaignApproval.findFirstOrThrow({where:{campaignId:heirApproved.id,status:'APPROVED'},orderBy:{createdAt:'desc'}});
   assert.ok(!(await errs(job(fresh.reviewedAt))).includes('COMPANY_AUDIENCE_CHANGED'),'the fresh approval passes the engine');
   assert.equal(fresh.reviewedBy,ids.owner);await set(ids.emp1,{requiresApproval:false});
  });

  await t.test('B10 usability test files import exactly as the session scripts expect',async()=>{
   await resetLimits();
   const fs=require('node:fs'),dir=path.join(__dirname,'../../docs/company-team/usability-testing/test-data');
   const file=f=>({filename:f,file:fs.readFileSync(path.join(dir,f)).toString('base64')});
   const inv=await good('owner',cp+'/invitations','POST',{email:'pb-usability@example.test'});await register(app,good,'usab',{email:'pb-usability@example.test',password:pw,name:'Usability Tester'});await good('usab','/invitations/accept','POST',{token:inv.developmentInviteToken});
   const go=async f=>{const prev=await good('usab',cp+'/contacts/import/preview','POST',file(f));return {prev,res:await good('usab',cp+'/contacts/import','POST',{...file(f),mapping:prev.mapping,...ok})};};
   const clean=await go('customers-clean.csv');assert.deepEqual(clean.prev.mapping,{email:'Email',firstName:'First name',lastName:'Last name'});assert.equal(clean.res.added,10);
   const messy=await go('customers-messy.csv');assert.deepEqual(messy.prev.mapping,{email:'Customer email',firstName:'Given name',lastName:'Surname'});
   assert.deepEqual([messy.res.added,messy.res.alreadyThere,messy.res.repeated,messy.res.invalid],[3,1,1,2],JSON.stringify(messy.res));
   const xl=await go('market-signups.xlsx');assert.equal(xl.res.added,5);
  });
  await t.test('B11 staging: platform-staff sender confirmation is off by default, staff-only, needs the sending hold, sends no email and is audited',async()=>{
   await resetLimits();
   const dp=cp+'/domains',ap=cp+'/addresses',staffPath=id=>'/platform/company-addresses/'+id+'/confirm',why={reason:'Usability session 1, moderator confirmed'};
   await good('owner',cp+'/sending-permission','POST',{confirm:true});
   let d=await good('owner',dp,'POST',{domain:'mail.pb.example.test'});owned=true;providerVerified=true;
   for(let i=0;i<6&&!d.usable;i++){await resetLimits();d=await good('owner',dp+'/'+d.id+'/check','POST');}
   assert.equal(d.usable,true,JSON.stringify(d.technical));
   const shared=await good('owner',ap,'POST',{localPart:'hello',domainId:d.id,displayName:'Phase B',kind:'SHARED',sharedReason:'Marketing team inbox for tests'});
   const personal=await good('owner',ap,'POST',{localPart:'eve',domainId:d.id,kind:'PERSONAL',ownerUserId:ids.emp1});
   const sentBefore=confirmations.length;
   delete process.env.COMPANY_STAFF_SENDER_CONFIRMATION;
   status(await request('staff',staffPath(shared.id),'POST',why),403,'STAFF_CONFIRMATION_OFF','off unless the server enables it');
   process.env.COMPANY_STAFF_SENDER_CONFIRMATION='true';
   try{
    for(const a of ['owner','admin','emp1','outsider'])status(await request(a,staffPath(shared.id),'POST',why),403,'PLATFORM_ADMIN_REQUIRED','company people cannot use the staff route: '+a);
    {const prevEnv=process.env.RAILWAY_ENVIRONMENT_NAME;process.env.RAILWAY_ENVIRONMENT_NAME='production';
     try{status(await request('staff',staffPath(shared.id),'POST',why),403,'STAFF_CONFIRMATION_PRODUCTION_BLOCKED','R-13: refused in production even with the flag set');}finally{if(prevEnv===undefined)delete process.env.RAILWAY_ENVIRONMENT_NAME;else process.env.RAILWAY_ENVIRONMENT_NAME=prevEnv;}}
    await resetLimits();
    status(await request('staff',staffPath(shared.id),'POST',{reason:'short'}),400,undefined,'a reason is required');
    status(await request('staff',staffPath(shared.id),'POST',{...why,email:'x@example.test'}),400,undefined,'unknown fields are refused');
    status(await request('staff',staffPath('not-a-uuid'),'POST',why),404);
    process.env.CAMPAIGN_SENDING_SUSPENDED='false';
    try{status(await request('staff',staffPath(shared.id),'POST',why),409,'SENDING_SUSPENSION_REQUIRED','only while sending is suspended');}finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';}
    const lone=await db.senderAddress.create({data:{workspaceId:individual.id,email:'solo@example.test'}});
    status(await request('staff',staffPath(lone.id),'POST',why),409,'NOT_A_COMPANY','individual workspaces are never confirmed this way');
    const off=await good('owner',ap,'POST',{localPart:'old',domainId:d.id,kind:'SHARED',sharedReason:'Old team inbox, turned off'});await good('owner',ap+'/'+off.id+'/disable','POST');
    await resetLimits();status(await request('staff',staffPath(off.id),'POST',why),409,'ADDRESS_NOT_READY','a turned-off address is not confirmed');
    // Shared and personal addresses: the same fields as the emailed confirmation, and no email.
    const issues=async(id,actor=ids.emp1)=>{const row=await db.senderAddress.findUniqueOrThrow({where:{id}});return require('../dist/sending/sender-authorization').senderAuthorizationIssues(db,{workspaceId:company.id,senderId:id,relayId:row.relayId,actorUserId:actor,mode:'RESEND',sender:{email:row.email}});};
    assert.notDeepEqual(await issues(shared.id),[],'R-13: sending from an address nobody confirmed is refused by the engine');
    assert.notEqual((await good('owner',ap)).addresses.find(a=>a.id===shared.id).status,'READY','admins see it as not ready before confirmation');
    const r1=await good('staff',staffPath(shared.id),'POST',why);assert.equal(r1.kind,'SHARED');
    const r2=await good('staff',staffPath(personal.id),'POST',why);assert.equal(r2.kind,'PERSONAL');
    assert.equal(confirmations.length,sentBefore,'no confirmation email was sent');
    status(await request('staff',staffPath(shared.id),'POST',why),409,'ALREADY_CONFIRMED');
    const list=(await good('owner',ap)).addresses;for(const id of [shared.id,personal.id])assert.equal(list.find(a=>a.id===id).status,'READY');
    for(const id of [shared.id,personal.id]){const s=await db.senderAddress.findUniqueOrThrow({where:{id},include:{relay:true}});assert.equal(s.verificationStatus,'MAILBOX_CONFIRMED');assert.equal(s.confirmedRelayVersion,s.relay.version,'bound to the current connection version');assert.equal(s.confirmationHash,null);}
    assert.equal((await db.senderAddress.findUniqueOrThrow({where:{id:personal.id}})).ownerConfirmedByUserId,ids.emp1);
    // The engine accepts both for the people they are given to.
    await good('owner',ap+'/'+shared.id+'/assign','POST',{userId:ids.emp1});await good('owner',ap+'/'+shared.id+'/assign','POST',{userId:ids.owner});await good('owner',ap+'/'+personal.id+'/assign','POST',{userId:ids.emp1});
    const {senderAuthorizationIssues}=require('../dist/sending/sender-authorization');
    for(const s of [shared,personal]){const row=await db.senderAddress.findUniqueOrThrow({where:{id:s.id}});assert.deepEqual(await senderAuthorizationIssues(db,{workspaceId:company.id,senderId:s.id,relayId:row.relayId,actorUserId:ids.emp1,mode:'RESEND',sender:{email:s.email}}),[],s.email);}
    // Audited for the company and for EmailGenZ, with the reason.
    assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.address.staff_confirmed',actorUserId:ids.staff}}),2);
    const pa=await db.platformAuditEvent.findMany({where:{action:'company.address.staff_confirmed'}});assert.equal(pa.length,2);assert.ok(pa.every(e=>e.metadata.reason===why.reason&&e.metadata.workspaceId===company.id));
    await good('owner',ap+'/'+personal.id+'/disable','POST');
    assert.notDeepEqual(await issues(personal.id),[],'R-13: a turned-off (revoked) address can no longer send');
    assert.equal((await good('owner',ap)).addresses.find(a=>a.id===personal.id).status,'OFF');
    await good('owner',ap+'/'+personal.id+'/enable','POST');
    assert.notEqual((await good('owner',ap)).addresses.find(a=>a.id===personal.id).status,'READY','turning it back on needs a new confirmation');
    assert.notDeepEqual(await issues(personal.id),[]);
    await resetLimits();await good('staff',staffPath(personal.id),'POST',why);assert.deepEqual(await issues(personal.id),[],'confirmed again by staff');
    assert.equal(await db.platformAuditEvent.count({where:{action:'company.address.staff_confirmed'}}),3,'the re-confirmation is audited too');
    const staffUser=await db.user.findUniqueOrThrow({where:{id:ids.staff}});const audit=await good('owner',cp+'/audit');
    const staffRows=audit.items.filter(i=>i.action==='company.address.staff_confirmed');assert.equal(staffRows.length,3);assert.ok(staffRows.every(i=>i.actor==='EmailGenZ'),'review finding: staff shown as EmailGenZ');
    assert.ok(!JSON.stringify(audit).includes(staffUser.email)&&!(staffUser.displayName&&JSON.stringify(audit).includes(staffUser.displayName)),'no staff identity in the audit log');
    const feed=(await good('owner',cp+'/activity')).items.map(i=>i.text);assert.ok(feed.some(x=>/^EmailGenZ staff confirmed .* for testing, without a confirmation email\.$/.test(x)),feed.slice(0,6).join('\n'));
   }finally{delete process.env.COMPANY_STAFF_SENDER_CONFIRMATION;}
  });

  await t.test('B12 staging: scheduling while sending is paused saves the schedule, creates no delivery, and can be confirmed only after sending resumes',async()=>{
   await resetLimits();
   const addr=(await good('owner',cp+'/addresses')).addresses.find(a=>a.email==='hello@mail.pb.example.test');assert.equal(addr.status,'READY');
   await good('owner',cp+'/contacts','POST',{email:'winter-reader@example.test',...ok});const list=await good('owner',cp+'/lists','POST',{name:'Owner winter',kind:'ALL'});
   let c=await good('owner',cp+'/campaigns','POST',{name:'Paused schedule'});
   c=await good('owner',cp+'/campaigns/'+c.id,'PATCH',{subject:'Winter news',heading:'Hello',message:'Our winter update.',senderAddressId:addr.id,segmentId:list.id,version:c.version});
   c=await good('owner',cp+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});
   if(c.status!=='APPROVED')c=await good('owner',cp+'/campaigns/'+c.id+'/approve','POST',{version:c.version});
   assert.equal(c.status,'APPROVED');assert.equal(c.sendingPaused,true,'the hold is reported to the editor');assert.equal(c.schedule,null);
   const when=new Date(Date.now()+3*86400000).toISOString().slice(0,16);
   c=await good('owner',cp+'/campaigns/'+c.id+'/schedule','POST',{version:c.version,localDateTime:when,timezone:'UTC'});
   assert.equal(c.status,'SCHEDULED','the schedule is saved while sending is paused');assert.deepEqual(c.schedule,{armed:false,overdue:false});assert.equal(c.sendingPaused,true);
   const arm=await request('owner',cp+'/campaigns/'+c.id+'/send','POST',{version:c.version,scheduled:true});
   assert.ok(arm.status>=400&&arm.status<500,'confirming the schedule is refused while paused: '+arm.status+' '+JSON.stringify(arm.data));
   assert.equal(await db.campaignSendJob.count({where:{campaignId:c.id}}),0,'no delivery is created while paused');
   assert.equal(await db.campaignRecipient.count({where:{workspaceId:company.id}}),0,'no recipients are prepared');
   // The platform switch alone also counts as paused.
   process.env.CAMPAIGN_SENDING_SUSPENDED='false';
   try{
    await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true,reason:'Phase B test'},update:{suspended:true}});
    assert.equal((await good('owner',cp+'/campaigns/'+c.id)).sendingPaused,true,'the platform switch also pauses');
    await db.platformSendingControl.update({where:{id:'global'},data:{suspended:false}});
    const ws=await db.workspaceSendingSetting.findUnique({where:{workspaceId:company.id}});
    if(ws)await db.workspaceSendingSetting.update({where:{workspaceId:company.id},data:{suspended:true}});else await db.workspaceSendingSetting.create({data:{workspaceId:company.id,suspended:true}});
    try{assert.equal((await good('owner',cp+'/campaigns/'+c.id)).sendingPaused,true,'review finding: a suspended company also counts as paused');}
    finally{if(ws)await db.workspaceSendingSetting.update({where:{workspaceId:company.id},data:{suspended:ws.suspended}});else await db.workspaceSendingSetting.delete({where:{workspaceId:company.id}});}
    const resumed=await good('owner',cp+'/campaigns/'+c.id);assert.equal(resumed.sendingPaused,false);assert.deepEqual(resumed.schedule,{armed:false,overdue:false},'after resuming, the saved schedule waits for confirmation');
    // Overdue: the time passed before anyone confirmed; nothing was sent and the editor says so.
    await db.campaign.update({where:{id:c.id},data:{scheduledAt:new Date(Date.now()-60000)}});
    assert.deepEqual((await good('owner',cp+'/campaigns/'+c.id)).schedule,{armed:false,overdue:true});
    assert.equal(await db.campaignSendJob.count({where:{campaignId:c.id}}),0);
   }finally{process.env.CAMPAIGN_SENDING_SUSPENDED='true';await db.platformSendingControl.deleteMany({where:{id:'global'}});}
   assert.equal((await good('owner',cp+'/campaigns/'+c.id)).sendingPaused,true);
  });
  await t.test('B13 R-14: private contacts stay private; admins and collaborators need the employee\u2019s explicit sharing, which can be revoked at once',async()=>{
   await resetLimits();
   await good('emp1',cp+'/contacts','POST',{email:'r14-private@example.test',firstName:'Rhea',...ok});
   const list=await good('emp1',cp+'/lists','POST',{name:'R14 everyone',kind:'ALL'});
   let c=await good('emp1',cp+'/campaigns','POST',{name:'R14 private campaign'});
   c=await good('emp1',cp+'/campaigns/'+c.id,'PATCH',{segmentId:list.id,version:c.version});
   await good('owner',cp+'/campaigns/'+c.id+'/collaborators','POST',{userId:ids.emp2});
   const job=actor=>({workspaceId:company.id,actorUserId:actor,campaign:{ownerUserId:ids.emp1},preparedAt:new Date(),snapshot:{segmentId:list.id,audienceFilter:{logic:'AND',conditions:[{field:'owner',operator:'equals',value:ids.emp1}]}}});
   const engine=async actor=>(await rules.companyDispatchRule(db,job(actor),false)).errors;
   const sees=async(who,q)=>request(who,cp+'/contacts'+q);
   const shareState=async()=>(await good('emp1',cp+'/contacts')).sharing.shared;
   assert.equal(await shareState(),false,'private by default');
   // Not shared: admins and collaborators get nothing, directly or indirectly.
   for(const who of ['owner','admin']){
    status(await sees(who,'?owner='+ids.emp1),403,'PRIVATE_CONTACTS_NOT_SHARED','admin without sharing: '+who);
    const all=await good(who,cp+'/contacts?owner=all&q=r14');assert.equal(all.total,0,'search never reaches unshared contacts');
    assert.ok(!all.people.some(p=>p.userId===ids.emp1),'no per-person count for members who do not share');
    assert.ok(!(await good(who,cp+'/lists')).lists.some(l=>l.id===list.id),'unshared private lists are not listed for admins');
   }
   for(const who of ['emp2','outsider'])assert.notEqual((await sees(who,'?owner='+ids.emp1)).status,200,'collaborator / other company: '+who);
   assert.equal((await good('emp2',cp+'/campaigns/'+c.id)).listBlocked,true,'the collaborator is told they cannot send it');
   assert.equal((await good('emp1',cp+'/campaigns/'+c.id)).listBlocked,false,'the owner can');
   for(const actor of [ids.emp2,ids.admin])assert.ok((await engine(actor)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'engine refuses dispatch by '+actor);
   // Final rule: the Owner may send a member's own campaign to that member's own list without sharing, but never sees it (D-C2).
   assert.ok(!(await engine(ids.owner)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'the Owner may dispatch the member’s own campaign to the member’s own list');
   assert.ok(!(await engine(ids.emp1)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'the owner may dispatch');
   // Only the member controls sharing, with exact input.
   status(await request('emp1',cp+'/contacts/sharing','POST',{shared:true,userId:ids.emp2}),400,undefined,'unknown fields are refused');
   status(await request('emp1',cp+'/contacts/sharing','POST',{shared:'yes'}),400);
   status(await request('outsider',cp+'/contacts/sharing','POST',{shared:true}),404,undefined,'not a member');
   await good('emp2',cp+'/contacts/sharing','POST',{shared:false});assert.equal(await shareState(),false,'a colleague cannot change someone else\u2019s sharing');
   // The employee authorizes access.
   const on=await good('emp1',cp+'/contacts/sharing','POST',{shared:true});assert.equal(on.shared,true);assert.ok(on.since);
   assert.ok((await good('owner',cp+'/contacts?owner='+ids.emp1)).contacts.some(x=>x.email==='r14-private@example.test'),'admin can look (read only) once shared');
   assert.ok((await good('owner',cp+'/contacts?owner=all')).people.some(p=>p.userId===ids.emp1&&p.contacts>=1));
   assert.ok((await good('admin',cp+'/lists')).lists.some(l=>l.id===list.id&&!l.canAddContacts));
   status(await request('owner',cp+'/contacts/'+(await good('owner',cp+'/contacts?owner='+ids.emp1)).contacts[0].id,'PATCH',{firstName:'X'}),404,undefined,'still read only');
   // F3 (2026-12-14): this used to assert that sharing let the collaborator dispatch. Sharing is now view only; the
   // collaborator needs the employee's explicit, list-scoped permission, which can be withdrawn at once.
   assert.ok((await engine(ids.emp2)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'F3: sharing alone does not let the collaborator dispatch');
   assert.equal((await good('emp2',cp+'/campaigns/'+c.id)).listBlocked,true);
   const grant=await good('emp1',cp+'/contacts/campaign-use','POST',{listId:list.id,userId:ids.emp2,confirm:true});
   assert.ok(!(await engine(ids.emp2)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'F3: with explicit permission the collaborator may dispatch the owner\u2019s campaign');
   assert.equal((await good('emp2',cp+'/campaigns/'+c.id)).listBlocked,false);
   const ca=await good('admin',cp+'/campaigns','POST',{name:'R14 admin campaign'});
   status(await request('admin',cp+'/campaigns/'+ca.id,'PATCH',{segmentId:list.id,version:ca.version}),403,'LIST_NOT_VISIBLE','sharing never lets an admin use the list in their own campaign');
   status(await request('outsider',op+'/contacts?owner='+ids.emp1),403,'PRIVATE_CONTACTS_NOT_SHARED','sharing never crosses companies');
   assert.ok(!(await good('outsider',op+'/contacts?owner=all')).contacts.some(x=>x.email==='r14-private@example.test'));
   // Audited: the sharing change and each look at someone else's contacts.
   assert.equal(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contacts.sharing_changed',actorUserId:ids.emp1}}),1);
   assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.contact.private_viewed',actorUserId:ids.owner}})>=1);
   const feed=(await good('owner',cp+'/activity')).items.map(i=>i.text);
   assert.ok(feed.some(x=>/^Eve One let the company owner and administrators view their contacts \(view only\)\.$/.test(x))&&feed.some(x=>/^Olive Owner looked at the shared contacts of Eve One\.$/.test(x)),feed.slice(0,8).join('\n'));
   // Revoking applies immediately.
   await good('emp1',cp+'/contacts/sharing','POST',{shared:false});
   status(await sees('owner','?owner='+ids.emp1),403,'PRIVATE_CONTACTS_NOT_SHARED','revoked: no more access');
   assert.ok(!(await good('admin',cp+'/lists')).lists.some(l=>l.id===list.id));
   assert.ok(!(await engine(ids.emp2)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'F3: stopping sharing does not change the separate send permission');
   await good('emp1',cp+'/contacts/campaign-use/'+grant.id+'/revoke','POST');
   assert.ok((await engine(ids.emp2)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'revoked: the next dispatch step refuses');
   assert.equal((await good('owner',cp+'/activity')).items.some(i=>/^Eve One stopped sharing their contacts\.$/.test(i.text)),true);
  });

  await t.test('B14 D1 staging provider simulator: refused in production; no provider key; SPF/DKIM checked in public DNS; Connected; never sends email',async()=>{
   const sim=require('../dist/sending/staging-provider-simulator'),{managementKey}=require('../dist/sending/managed-provider');
   // Production refusal, even with the flag set: nothing is installed and the real key path is kept.
   for(const env of [{STAGING_PROVIDER_SIMULATOR:'true',RAILWAY_ENVIRONMENT_NAME:'production'},{STAGING_PROVIDER_SIMULATOR:'true',RAILWAY_ENVIRONMENT_NAME:'production-eu'},{STAGING_PROVIDER_SIMULATOR:'true',NODE_ENV:'production'}]){
    const client={fetcher:fetch},lines=[];assert.equal(sim.installProviderSimulator(db,[client],env,l=>lines.push(l)),null);assert.equal(client.fetcher,fetch);assert.match(lines.join(),/staging_provider_simulator_refused/);
   }
   {const client={fetcher:fetch};assert.equal(sim.installProviderSimulator(db,[client],{RAILWAY_ENVIRONMENT_NAME:'staging'},()=>{}),null,'off unless the flag is exactly "true"');assert.equal(client.fetcher,fetch);}
   const saved={key:process.env.CAMPAIGN_RESEND_MANAGEMENT_KEY,flag:process.env.STAGING_PROVIDER_SIMULATOR,railway:process.env.RAILWAY_ENVIRONMENT_NAME,provider:setup.onboarding.provider.fetcher,resend:setup.resend.fetcher,spf:setup.onboarding.recordSpfHosts};
   Object.assign(process.env,{STAGING_PROVIDER_SIMULATOR:'true',RAILWAY_ENVIRONMENT_NAME:'production'});
   assert.equal(managementKey(),saved.key,'production: the simulator placeholder key is never used');
   const published=new Map(),lookups=[];let simPlan=null;
   try{
    // Staging: no provider key at all; every provider call is answered in process.
    process.env.RAILWAY_ENVIRONMENT_NAME='staging';delete process.env.CAMPAIGN_RESEND_MANAGEMENT_KEY;
    assert.equal(managementKey(),'re_staging_simulator_no_provider');
    const s=sim.installProviderSimulator(db,[setup.onboarding.provider,setup.resend],process.env,()=>{});
    assert.ok(s&&setup.onboarding.provider.fetcher===s.fetch&&setup.resend.fetcher===s.fetch);
    s.resolveTxt=async name=>{lookups.push(name);return published.get(name)||[]};
    setup.onboarding.recordSpfHosts=async()=>{}; // SPF-merge advice does its own public DNS lookups; not needed here.
    assert.equal((await s.fetch('https://example.com/emails',{method:'POST',body:'{}'})).status,400,'any other host is refused, never forwarded');
    assert.equal((await s.fetch('https://api.resend.com/audiences',{method:'GET'})).status,404,'unknown provider operations are refused');
    // On a Railway host billing is enforced (the development override is refused), so domain setup needs a paid plan:
    // an early-access grant is not one. A paid Company plan row is present for this check only.
    simPlan=await db.subscription.create({data:{workspaceId:company.id,product:'COMPANY_STANDARD',status:'ACTIVE',provider:'PADDLE',livemode:true,billingSubscriptionId:'sub_sim_'+randomUUID().slice(0,8),currentPeriodEnd:new Date(Date.now()+30*86400000)}});
    owned=true;const dp=cp+'/domains',name='sim.pb.example.test';
    let d=await good('owner',dp,'POST',{domain:name});
    const check=async()=>{await resetLimits();d=await good('owner',dp+'/'+d.id+'/check','POST');return d};
    await check();await check();
    const records=sim.simulatedRecords(name),binding=()=>db.managedSendingDomain.findUniqueOrThrow({where:{domain:name}});
    assert.equal(d.usable,false,'records not published yet');
    for(const r of records)assert.ok(JSON.stringify(d.records).includes(r.value),'the domain screen shows the record to publish: '+r.record);
    assert.equal((await binding()).providerDomainId,sim.simulatedDomainId(name));assert.equal((await binding()).relayId,null);
    assert.ok(lookups.includes('resend._domainkey.'+name)&&lookups.includes('send.'+name),'SPF and DKIM are looked up in public DNS: '+lookups.join());
    published.set('resend._domainkey.'+name,[records[1].value]);
    await check();assert.equal(d.usable,false,'DKIM alone is not enough');assert.equal((await binding()).relayId,null);
    published.set('send.'+name,['"'+records[0].value+'"']);
    for(let i=0;i<4&&!d.usable;i++)await check();
    assert.equal(d.usable,true,JSON.stringify(d.technical));assert.equal(d.status,'CONNECTED');
    const b=await binding(),relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:b.relayId}});
    assert.equal(b.phase,'ACTIVE');assert.equal(relay.status,'CONNECTED');assert.equal(relay.mode,'RESEND');
    const {decryptCredentials}=require('../dist/sending/security'),creds=decryptCredentials(relay.workspaceId,relay.id,relay.credentials);
    assert.match(creds.apiKey,/^re_staging_sim_[a-f0-9]{36}$/,'only a simulator placeholder key is stored');
    assert.ok(await db.auditEvent.count({where:{workspaceId:company.id,action:'company.domain.checked'}})>=4,'domain checks stay audited');
    // Never sends: the real adapter gets a definite refusal (no retry), for campaigns and confirmations alike.
    const message={from:{name:'Phase B',address:'hello@'+name},to:'hello@'+name,subject:'Test',text:'Test'};
    // deliver() first needs a real campaign recipient; it then calls the same submit() step used here.
    const campaignBody=JSON.stringify({from:'"Phase B" <hello@'+name+'>',to:['customer@example.test'],subject:'Test',text:'Test',tags:[{name:'campaignos_purpose',value:'campaign'}]});
    for(const send of [()=>setup.resend.submit(relay,campaignBody,'campaign/simulator-test',async()=>{}),()=>setup.resend.confirm(relay,message,async()=>{})]){
     const r=await send();assert.equal(r.state,'FAILED');assert.equal(r.httpStatus,403);assert.equal(r.policy,true);
    }
    assert.equal((await s.fetch('https://api.resend.com/emails',{method:'POST',body:JSON.stringify({to:['x@example.test']})})).status,403);
    // A removed record is noticed on the next check (state is not cached in memory).
    published.delete('send.'+name);assert.equal((await (await s.fetch('https://api.resend.com/domains/'+b.providerDomainId)).json()).status,'pending');
   }finally{
    if(simPlan)await db.subscription.delete({where:{id:simPlan.id}});
    setup.onboarding.provider.fetcher=saved.provider;setup.resend.fetcher=saved.resend;setup.onboarding.recordSpfHosts=saved.spf;
    process.env.CAMPAIGN_RESEND_MANAGEMENT_KEY=saved.key;
    for(const [k,v] of [['STAGING_PROVIDER_SIMULATOR',saved.flag],['RAILWAY_ENVIRONMENT_NAME',saved.railway]])if(v===undefined)delete process.env[k];else process.env[k]=v;
   }
  });
  await t.test('B15 final completion: preview, audit date filter, administrative resume (security review M1) and workflow edge cases',async()=>{
   await resetLimits();
   const addr=(await good('owner',cp+'/addresses')).addresses.find(a=>a.email==='hello@mail.pb.example.test');assert.equal(addr.status,'READY');
   const assigned=await request('owner',cp+'/addresses/'+addr.id+'/assign','POST',{userId:ids.emp1});assert.ok(assigned.status<300||assigned.status===409,JSON.stringify(assigned.data));
   await set(ids.emp1,{canSend:true,requiresApproval:true,canSchedule:true});
   await good('emp1',cp+'/contacts','POST',{email:'m1-private@example.test',firstName:'Mina',...ok});
   const list=await good('emp1',cp+'/lists','POST',{name:'M1 everyone',kind:'ALL'});
   let c=await good('emp1',cp+'/campaigns','POST',{name:'M1 private send'});
   c=await good('emp1',cp+'/campaigns/'+c.id,'PATCH',{subject:'Spring offer',heading:'Hello {{first_name}}',message:'Our spring offer for you.',senderAddressId:addr.id,segmentId:list.id,version:c.version});
   // Preview: anyone who can see the campaign; rendered with no contact, so no contact data appears.
   const pv=await good('emp1',cp+'/campaigns/'+c.id+'/preview');
   assert.equal(pv.subject,'Spring offer');assert.equal(pv.senderEmail,'hello@mail.pb.example.test');assert.ok(pv.html.includes('Our spring offer for you.'));
   assert.ok(pv.personalFields.includes('first_name'),'blank personal fields are listed: '+JSON.stringify(pv.personalFields));
   assert.ok(!JSON.stringify(pv).includes('m1-private@example.test')&&!JSON.stringify(pv).includes('Mina'),'no contact data in a preview');
   for(const who of ['owner','admin'])assert.equal((await good(who,cp+'/campaigns/'+c.id+'/preview')).subject,'Spring offer','admins can preview: '+who);
   status(await request('emp2',cp+'/campaigns/'+c.id+'/preview'),404,undefined,'another employee cannot preview a private campaign');
   status(await request('outsider',cp+'/campaigns/'+c.id+'/preview'),404,undefined,'other companies get 404');
   status(await request('outsider',op+'/campaigns/'+c.id+'/preview'),404,undefined,'not through their own company either');
   // Approval workflow edge cases on the company routes.
   c=await good('emp1',cp+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});assert.equal(c.status,'IN_REVIEW');
   c=await good('owner',cp+'/campaigns/'+c.id+'/approve','POST',{version:c.version});assert.equal(c.status,'APPROVED');
   const again=await request('admin',cp+'/campaigns/'+c.id+'/approve','POST',{version:c.version});assert.ok(again.status>=400&&again.status<500,'a second decision is refused: '+again.status);
   const rejectLate=await request('admin',cp+'/campaigns/'+c.id+'/reject','POST',{version:c.version,comments:'Too late'});assert.ok(rejectLate.status>=400&&rejectLate.status<500,'no rejection after approval: '+rejectLate.status);
   assert.equal(await db.campaignApproval.count({where:{campaignId:c.id,status:'APPROVED'}}),1,'exactly one approval');
   // A paused send of the employee's own campaign to their private list.
   const full=await db.campaign.findUniqueOrThrow({where:{id:c.id}}),approval=await db.campaignApproval.findFirstOrThrow({where:{campaignId:c.id,status:'APPROVED'}});
   const revision=await db.campaignRevision.findFirstOrThrow({where:{campaignId:c.id},orderBy:{version:'desc'}}),sender=await db.senderAddress.findUniqueOrThrow({where:{id:addr.id}});
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:sender.relayId}});
   const job=await db.campaignSendJob.create({data:{workspaceId:company.id,campaignId:c.id,revisionId:revision.id,approvalId:approval.id,senderId:sender.id,relayId:relay.id,relayVersion:relay.version,actorUserId:ids.emp1,mode:'LIVE',state:'PAUSED',reason:'PAUSED_BY_CONTRIBUTOR',idempotencyKey:'b15-'+randomBytes(6).toString('hex'),preparedAt:new Date(),snapshot:{segmentId:list.id,audienceFilter:{logic:'AND',conditions:[{field:'owner',operator:'equals',value:ids.emp1}]},sender:{email:sender.email,version:sender.version,domain:'mail.pb.example.test'}}}});
   await db.campaign.update({where:{id:c.id},data:{status:'PAUSED'}});
   const resumeCodes=async actor=>{try{await sending.control(company.id,c.id,actor,'resume');return ['RESUMED'];}catch(e){return (e.getResponse?.().errors||[]).map(x=>x.code);}};
   try{
    // M1: an admin resuming must pass the private-contacts rule as themselves, not as the employee who started the send.
    assert.ok((await resumeCodes(ids.admin)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'administrative resume refused without sharing (admin)');
    assert.ok(!(await resumeCodes(ids.owner)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'the Owner may resume the member’s own send (dispatch only, no contact access)');
    assert.ok(!(await resumeCodes(ids.emp1)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'the employee may resume their own send');
    // F3 (2026-12-14): sharing is view-only and no longer lets anyone send. Previously this asserted that sharing let the
    // admin resume; the approved policy is that only an explicit, revocable campaign-use grant for this list does.
    await good('emp1',cp+'/contacts/sharing','POST',{shared:true});
    try{assert.ok((await resumeCodes(ids.admin)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'F3: with sharing on, the admin is still refused');}
    finally{await good('emp1',cp+'/contacts/sharing','POST',{shared:false});}
    const grant=await good('emp1',cp+'/contacts/campaign-use','POST',{listId:list.id,userId:ids.admin,confirm:true});
    assert.ok(!(await resumeCodes(ids.admin)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'F3: with an explicit grant for this list, the admin is not refused for privacy');
    await good('emp1',cp+'/contacts/campaign-use/'+grant.id+'/revoke','POST');
    assert.ok((await resumeCodes(ids.admin)).includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED'),'F3: after revocation the admin is refused again');
    assert.equal((await db.campaignSendJob.findUniqueOrThrow({where:{id:job.id}})).state,'PAUSED','nothing resumed while the sending hold is on');
    // A domain that stops being verified blocks the send at the next dispatch step.
    const domainId=(await db.senderAddress.findUniqueOrThrow({where:{id:addr.id}})).sendingDomainId,domain=await db.sendingDomain.findUniqueOrThrow({where:{id:domainId}});
    const live=()=>db.campaignSendJob.findUniqueOrThrow({where:{id:job.id},include:require('../dist/sending/sending.service').LIVE_INCLUDE});
    assert.ok(!(await sending.problems(await live())).errors.includes('DOMAIN_NOT_OWNED'),'verified domain: no domain error');
    await db.sendingDomain.update({where:{id:domainId},data:{status:'FAILED'}});
    try{assert.ok((await sending.problems(await live())).errors.includes('DOMAIN_NOT_OWNED'),'a failed domain blocks dispatch');}
    finally{await db.sendingDomain.update({where:{id:domainId},data:{status:domain.status}});}
   }finally{await db.campaignSendJob.delete({where:{id:job.id}});await db.campaign.update({where:{id:c.id},data:{status:full.status}});}
   // Editing an approved campaign through the company route sends it back for approval.
   c=await good('emp1',cp+'/campaigns/'+c.id);assert.equal(c.status,'APPROVED');
   c=await good('emp1',cp+'/campaigns/'+c.id,'PATCH',{subject:'Spring offer, updated',version:c.version});
   assert.equal(c.status,'DRAFT','an edit after approval needs a new approval');assert.equal(await db.campaignApproval.count({where:{campaignId:c.id,status:'APPROVED'}}),0);
   // The employee can cancel their own campaign; another employee cannot.
   status(await request('emp2',cp+'/campaigns/'+c.id+'/cancel','POST',{version:c.version}),404,undefined,'not visible to another employee');
   c=await good('emp1',cp+'/campaigns/'+c.id+'/request-approval','POST',{version:c.version});c=await good('owner',cp+'/campaigns/'+c.id+'/approve','POST',{version:c.version});
   c=await good('emp1',cp+'/campaigns/'+c.id+'/cancel','POST',{version:c.version});assert.equal(c.status,'CANCELLED');
   // Audit log date range: instants from the screen, from inclusive, to exclusive; bad input is refused.
   const now=Date.now(),iso=ms=>new Date(ms).toISOString();
   const inRange=await good('owner',cp+'/audit?from='+encodeURIComponent(iso(now-3600000))+'&to='+encodeURIComponent(iso(now+3600000)));assert.ok(inRange.total>0,'recent events are in range');
   assert.equal((await good('owner',cp+'/audit?from='+encodeURIComponent(iso(now+3600000)))).total,0,'nothing after a future start');
   assert.equal((await good('owner',cp+'/audit?to='+encodeURIComponent(iso(now-365*86400000)))).total,0,'nothing before a year ago');
   for(const q of ['?from=yesterday','?to=2026-13-40T00:00:00Z','?from='+encodeURIComponent(iso(now))+'&to='+encodeURIComponent(iso(now-1000))])status(await request('owner',cp+'/audit'+q),400,undefined,'refused: '+q);
   status(await request('emp1',cp+'/audit?from='+encodeURIComponent(iso(now-3600000))),403,undefined,'employees still cannot read the audit log');
   // An expired invitation cannot be accepted.
   await resetLimits();const late=await good('owner',cp+'/invitations','POST',{email:'pb-late@example.test'});
   await register(app,good,'late',{email:'pb-late@example.test',password:pw,name:'Lee Late'});
   await db.invitation.updateMany({where:{workspaceId:company.id,email:'pb-late@example.test'},data:{expiresAt:new Date(Date.now()-60000)}});
   const acc=await request('late','/invitations/accept','POST',{token:late.developmentInviteToken});assert.ok(acc.status>=400&&acc.status<500,'expired invitation refused: '+acc.status);
   assert.equal(await db.membership.count({where:{workspaceId:company.id,userId:await userId('pb-late@example.test')}}),0);
  });
 }finally{await app.close();}
});
