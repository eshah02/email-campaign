require('./local-qa-only.cjs');
const {register}=require('./auth-fixtures.cjs');
// All test records are isolated from the public application schema. The schema
// is retained for inspection; this script never deletes existing database data.
require('reflect-metadata');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {PrismaClient}=require('@prisma/client');
const {NestFactory}=require('@nestjs/core');
const ExcelJS=require('exceljs');
const path=require('node:path');

test('CampaignOS Milestone 1–3 HTTP integration against isolated PostgreSQL schema', {timeout:600000}, async t=>{
  process.loadEnvFile(path.join(__dirname,'../.env'));
  const url=new URL(process.env.DATABASE_URL);
  const schema='campaignos_test_'+Date.now();
  const admin=new PrismaClient();
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  await admin.$disconnect();
  url.searchParams.set('schema',schema);process.env.DATABASE_URL=url.toString();
  const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8'});
  assert.equal(migration.status,0,migration.stderr);
  console.log('Isolated test schema:',schema);
  const {AppModule}=require('../dist/module');
  const {Database}=require('../dist/database');
  const {ApiErrors}=require('../dist/api-errors');
  const app=await NestFactory.create(AppModule,{logger:false});
  app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());
  await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();const db=app.get(Database);
  const actors={};let ws,other,contact,tag,segment;
  async function request(actor,route,method='GET',body){
    const res=await fetch(base+'/api'+route,{method,headers:{'Content-Type':'application/json',Origin:'http://localhost:3000',...(actors[actor]?{Cookie:actors[actor]}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const cookie=res.headers.get('set-cookie');if(cookie)actors[actor]=cookie.split(';')[0];
    const data=(res.headers.get('content-type')||'').includes('json')?await res.json():await res.text();
    return {status:res.status,data};
  }
  async function good(actor,route,method='GET',body){const r=await request(actor,route,method,body);assert.ok(r.status<300,JSON.stringify(r));return r.data;}
  const prefix=()=>`/workspaces/${ws}`;
  const evidence={source:'Integration test opt-in',occurredAt:new Date(Date.now()-1000).toISOString(),proof:'isolated fixture'};
  try{
    await t.test('signup, login, session, workspace creation and switching',async()=>{
      for(const actor of ['owner','editor','analyst','manager','admin','stranger'])await register(app,good,actor,{email:`${actor}@example.test`,password:'TestPassword!123',name:actor});
      assert.equal((await request('duplicate','/auth/signup','POST',{email:'owner@example.test',password:'TestPassword!123',acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION})).status,201);
      await good('owner','/auth/logout','POST');assert.equal((await request('owner','/auth/me')).status,401);
      await good('owner','/auth/login','POST',{email:'owner@example.test',password:'TestPassword!123'});
      assert.equal((await request('bad','/auth/login','POST',{email:'owner@example.test',password:'bad'})).status,401);
      ws=(await good('owner','/workspaces','POST',{name:'Isolated audience test'})).workspace.id;
      other=(await good('stranger','/workspaces','POST',{name:'Other isolated workspace'})).workspace.id;
      assert.equal((await good('owner','/workspaces'))[0].workspace.id,ws);
    });
    await t.test('invitations preserve contributor roles and prevent reuse/mismatched accounts',async()=>{
      for(const [actor,role]of [['editor','EDITOR'],['analyst','ANALYST'],['manager','CAMPAIGN_MANAGER'],['admin','ADMIN']]){
        const invite=await good('owner',prefix()+'/invitations','POST',{email:`${actor}@example.test`,role});
        assert.equal((await request('stranger','/invitations/accept','POST',{token:invite.developmentInviteToken})).status,400);
        await good(actor,'/invitations/accept','POST',{token:invite.developmentInviteToken});
        assert.equal((await request(actor,'/invitations/accept','POST',{token:invite.developmentInviteToken})).status,400);
      }
      assert.equal((await good('owner',prefix()+'/members')).length,5);
      assert.equal((await request('admin',prefix()+'/invitations','POST',{email:'admin2@example.test',role:'ADMIN'})).status,403);
      assert.equal((await request('editor',prefix()+'/invitations','POST',{email:'new@example.test',role:'EDITOR'})).status,403);
    });
    await t.test('workspace isolation and server role checks deny unauthorized operations',async()=>{
      for(const route of ['/contacts','/tags','/segments','/suppressions','/contacts/imports','/summary','/members'])assert.equal((await request('stranger',prefix()+route)).status,403);
      for(const [route,body]of [['/contacts',{email:'x@example.test'}],['/tags',{name:'x'}],['/segments',{}],['/suppressions',{email:'x@example.test'}],['/contacts/import',{}]])assert.equal((await request('analyst',prefix()+route,'POST',body)).status,403);
      assert.equal((await request('editor',prefix()+'/contacts/import','POST',{})).status,403);
      assert.equal((await request('editor',prefix()+'/suppressions','POST',{})).status,403);
      const member=await db.membership.findFirst({where:{workspaceId:ws,role:'ANALYST'}});await db.membership.update({where:{id:member.id},data:{status:'SUSPENDED'}});
      assert.equal((await request('analyst',prefix()+'/contacts')).status,403);await db.membership.update({where:{id:member.id},data:{status:'ACTIVE'}});
    });
    await t.test('contacts create/edit, tenant duplicate prevention, pagination and filters',async()=>{
      contact=(await good('editor',prefix()+'/contacts','POST',{email:' Person@Example.test ',firstName:'Ari',company:'Studio'})).contact;
      assert.equal(contact.status,'PENDING');assert.equal(contact.email,'person@example.test');
      assert.equal((await request('owner',prefix()+'/contacts','POST',{email:'PERSON@example.test'})).status,409);
      await good('stranger',`/workspaces/${other}/contacts`,'POST',{email:'person@example.test'});
      assert.equal((await request('stranger',`/workspaces/${other}/contacts/${contact.id}`)).status,404);
      await good('editor',prefix()+`/contacts/${contact.id}`,'PATCH',{company:'New Studio',customFields:{tier:'gold'}});
      assert.equal((await good('analyst',prefix()+'/contacts?pageSize=1&search=Studio')).total,1);
      assert.equal((await good('owner',prefix()+'/contacts?page=2&pageSize=1')).items.length,0);
      assert.equal((await request('editor',prefix()+`/contacts/${contact.id}`,'DELETE')).status,403);
    });
    await t.test('tags support rename, bulk assignment/removal and tenant restrictions',async()=>{
      tag=await good('owner',prefix()+'/tags','POST',{name:'Customers',color:'#3366AA'});
      await good('editor',prefix()+`/tags/${tag.id}`,'PATCH',{name:'Clients'});
      assert.equal((await request('owner',prefix()+'/tags','POST',{name:'clients'})).status,409);
      const foreign=await good('stranger',`/workspaces/${other}/tags`,'POST',{name:'Foreign'});
      assert.equal((await request('editor',prefix()+`/contacts/${contact.id}`,'PATCH',{tagIds:[foreign.id]})).status,404);
      await good('owner',prefix()+'/contacts/bulk-tags','POST',{contactIds:[contact.id],tagIds:[tag.id],operation:'add'});
      assert.equal((await good('owner',prefix()+'/tags'))[0]._count.contacts,1);
      await good('owner',prefix()+'/contacts/bulk-tags','POST',{contactIds:[contact.id],tagIds:[tag.id],operation:'remove'});
      assert.equal((await good('owner',prefix()+'/tags'))[0]._count.contacts,0);
    });
    await t.test('segments validate rules, support custom fields and preview real matches',async()=>{
      const filter={logic:'AND',conditions:[{field:'custom.tier',operator:'equals',value:'gold'},{field:'company',operator:'contains',value:'Studio'}]};
      const preview=await good('analyst',prefix()+'/segments/preview','POST',{filter});assert.equal(preview.estimatedContacts,1);assert.equal(preview.sample[0].id,contact.id);
      segment=await good('editor',prefix()+'/segments','POST',{name:'Gold',filter});
      await good('editor',prefix()+`/segments/${segment.id}`,'PATCH',{name:'Gold clients'});
      assert.equal((await request('owner',prefix()+'/segments','POST',{name:'Bad',filter:{logic:'OR',conditions:[{field:'sql',operator:'equals',value:'DROP'}]}})).status,400);
    });
    await t.test('consent validation and suppression survive status/email edits and deletion/recreation',async()=>{
      assert.equal((await request('owner',prefix()+`/contacts/${contact.id}`,'PATCH',{status:'SUBSCRIBED'})).status,400);
      await good('owner',prefix()+`/contacts/${contact.id}`,'PATCH',{status:'SUBSCRIBED',consent:evidence});
      await good('owner',prefix()+'/suppressions','POST',{email:contact.email,reason:'complaint'});
      for(const body of [{status:'SUBSCRIBED',consent:evidence},{email:'fresh@example.test',status:'PENDING'}])assert.equal((await request('owner',prefix()+`/contacts/${contact.id}`,'PATCH',body)).status,409);
      await good('owner',prefix()+'/suppressions','POST',{email:contact.email,reason:'manual'});
      assert.equal((await good('owner',prefix()+`/contacts/${contact.id}`)).status,'COMPLAINED');
      assert.equal((await good('owner',prefix()+`/contacts/${contact.id}`)).consentEvents.length,2);
    });
    async function importFile(filename,file,mode='skip'){
      const upload=await good('manager',prefix()+'/contacts/import','POST',{filename,file});
      const summary=await good('manager',prefix()+`/contacts/imports/${upload.id}/preview`,'POST',{mapping:{email:'email',company:'company'},mode});
      assert.equal((await request('stranger',`/workspaces/${other}/contacts/imports/${upload.id}`)).status,400);
      await good('manager',prefix()+`/contacts/imports/${upload.id}/confirm`,'POST');
      assert.equal((await request('manager',prefix()+`/contacts/imports/${upload.id}/confirm`,'POST')).status,400);
      let report;
      for(let i=0;i<60;i++){report=await good('manager',prefix()+`/contacts/imports/${upload.id}`);if(report.state!=='processing')break;await new Promise(r=>setTimeout(r,200));}
      assert.equal(report.state,'completed',JSON.stringify(report));assert.equal(report.processed,report.total);
      return {summary,report};
    }
    await t.test('CSV imports preview duplicates/invalid rows, update profiles and preserve suppression',async()=>{
      const csv='email,company\nperson@example.test,Updated\nnew@example.test,New\nNEW@example.test,Duplicate\ninvalid,Oops';
      const {summary,report}=await importFile('contacts.csv',Buffer.from(csv).toString('base64'),'update');
      assert.equal(summary.accepted,1);assert.equal(summary.duplicates,2);assert.equal(summary.invalid,1);assert.equal(report.updated,1);
      assert.equal((await good('owner',prefix()+`/contacts/${contact.id}`)).status,'COMPLAINED');
      assert.equal((await good('owner',prefix()+'/contacts?search=new@example.test')).items[0].status,'PENDING');
      assert.equal('payload' in (await good('owner',prefix()+'/contacts/imports'))[0],false);
      await importFile('skip.csv',Buffer.from('email,company\nperson@example.test,Must not update').toString('base64'));
      assert.equal((await good('owner',prefix()+`/contacts/${contact.id}`)).company,'Updated');
    });
    await t.test('real XLSX import and invalid file API validation',async()=>{
      const workbook=new ExcelJS.Workbook();workbook.addWorksheet('Contacts').addRows([['email','company'],['excel@example.test','Excel']]);
      const {report}=await importFile('contacts.xlsx',Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64'));assert.equal(report.accepted,1);
      assert.equal((await request('manager',prefix()+'/contacts/import','POST',{filename:'fake.xlsx',file:Buffer.from('bad').toString('base64')})).status,400);
    });
    await t.test('multi-batch imports resume from durable progress after worker restart',async()=>{
      const {ContactImportService}=require('../dist/contact-import.service');
      const worker=app.get(ContactImportService);worker.onModuleDestroy();
      const csv='email,company\n'+Array.from({length:251},(_,i)=>`resume${i}@example.test,Resume QA`).join('\n');
      const upload=await good('manager',prefix()+'/contacts/import','POST',{filename:'resume.csv',file:Buffer.from(csv).toString('base64')});
      await good('manager',prefix()+`/contacts/imports/${upload.id}/preview`,'POST',{mapping:{email:'email',company:'company'},mode:'skip'});
      await good('manager',prefix()+`/contacts/imports/${upload.id}/confirm`,'POST');
      await worker.tick();
      assert.equal((await good('manager',prefix()+`/contacts/imports/${upload.id}`)).processed,100);
      const restarted=new ContactImportService(db);await restarted.tick();await restarted.tick();
      const report=await good('manager',prefix()+`/contacts/imports/${upload.id}`);assert.equal(report.processed,251);assert.equal(report.accepted,251);assert.equal(report.state,'completed');
      assert.equal((await db.contactImportJob.findUnique({where:{id:upload.id}})).payload,null);
      worker.onModuleInit();
    });
    await t.test('export neutralizes formulas and cleanup operations retain suppression',async()=>{
      await good('owner',prefix()+`/contacts/${contact.id}`,'PATCH',{company:'=HYPERLINK("bad")'});
      const csv=await good('analyst',prefix()+'/contacts/export');assert.ok(csv.includes("' =HYPERLINK".replace(' ','')));
      await good('owner',prefix()+`/segments/${segment.id}`,'DELETE');await good('owner',prefix()+`/tags/${tag.id}`,'DELETE');
      await good('owner',prefix()+`/contacts/${contact.id}`,'DELETE');
      const recreated=(await good('owner',prefix()+'/contacts','POST',{email:contact.email})).contact;assert.equal(recreated.status,'COMPLAINED');
      assert.equal((await request('owner',prefix()+`/contacts/${recreated.id}`,'PATCH',{status:'SUBSCRIBED',consent:evidence})).status,409);
    });
    const verification=()=>prefix()+'/verification';
    const {VerificationService}=require('../dist/verification/verification.service');
    const verifier=app.get(VerificationService);let verificationJob;
    async function drain(id,timeout=20000){
      const deadline=Date.now()+timeout;
      while(Date.now()<deadline){await verifier.tick();const job=await db.verificationJob.findUnique({where:{id}});if(['completed','cancelled'].includes(job.state))return job;await new Promise(r=>setTimeout(r,15));}
      assert.fail('Verification did not complete before the test deadline');
    }
    await t.test('verification role checks, tenant isolation and disabled SMTP',async()=>{
      for(const actor of ['editor','analyst'])assert.equal((await request(actor,verification()+'/jobs','POST',{depth:'basic',emails:['bad-address']})).status,403);
      assert.equal((await request('stranger',verification()+'/jobs')).status,403);
      assert.equal((await request('owner',verification()+'/jobs','POST',{depth:'deep',emails:['a@example.test']})).status,400);
      assert.equal((await request('manager',verification()+'/settings','PATCH',{smtpEnabled:false})).status,403);
      await good('admin',verification()+'/settings','PATCH',{smtpEnabled:false,catchAllEvidence:{},operatorAuthorized:true});
      verificationJob=await good('manager',verification()+'/jobs','POST',{depth:'basic',emails:['bad-address','bad-address','=formula']});
      assert.equal(verificationJob.duplicates,1);assert.equal(verificationJob.total,2);
      assert.equal((await request('stranger',`/workspaces/${other}/verification/jobs/${verificationJob.id}`)).status,404);
      assert.equal((await request('editor',verification()+`/jobs/${verificationJob.id}/export`)).status,403);
      await drain(verificationJob.id);
      const rows=await good('analyst',verification()+`/jobs/${verificationJob.id}/results?status=INVALID&pageSize=1`);assert.equal(rows.total,2);assert.equal(rows.items.length,1);assert.equal(rows.items[0].syntaxValid,false);
      assert.ok((await good('owner',verification()+`/jobs/${verificationJob.id}/results/${rows.items[0].id}`)).attemptHistory.length);
    });
    await t.test('verification CSV/XLSX uploads, normalized duplicates and safe exports',async()=>{
      const file=Buffer.from('address\n=1+1\nbad syntax').toString('base64');
      const preview=await good('manager',verification()+'/preview','POST',{filename:'verify.csv',file});assert.equal(preview.total,2);
      const job=await good('manager',verification()+'/jobs','POST',{depth:'basic',filename:'verify.csv',file,emailColumn:'address'});await drain(job.id);
      const csv=await good('analyst',verification()+`/jobs/${job.id}/export?format=csv&status=INVALID`);assert.ok(csv.includes("' =1+1".replace(' ','')));
      const response=await fetch(base+'/api'+verification()+`/jobs/${job.id}/export?format=xlsx`,{headers:{Cookie:actors.analyst}});assert.equal(response.status,200);
      const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));assert.equal(workbook.worksheets[0].getCell('A2').type,ExcelJS.ValueType.String);assert.ok(!workbook.worksheets[0].getCell('A2').formula);
      const input=new ExcelJS.Workbook();input.addWorksheet('Input').addRows([['email'],['broken syntax']]);const xlsx=Buffer.from(await input.xlsx.writeBuffer()).toString('base64');
      const excelJob=await good('manager',verification()+'/jobs','POST',{depth:'basic',filename:'verify.xlsx',file:xlsx,emailColumn:'email'});assert.equal((await drain(excelJob.id)).invalid,1);
    });
    await t.test('verification pause/resume/cancel and expired record lease recovery',async()=>{
      await verifier.onModuleDestroy();
      const job=await good('owner',verification()+'/jobs','POST',{depth:'basic',emails:['pause-bad','pause-bad2']});
      await good('owner',verification()+`/jobs/${job.id}/pause`,'POST');await verifier.tick();assert.equal((await db.verificationJob.findUnique({where:{id:job.id}})).processed,0);
      assert.equal((await request('analyst',verification()+`/jobs/${job.id}/cancel`,'POST')).status,403);
      await good('owner',verification()+`/jobs/${job.id}/resume`,'POST');
      await db.emailRecord.updateMany({where:{jobId:job.id},data:{state:'processing',leaseToken:'crashed-worker',leaseUntil:new Date(Date.now()-1)}});
      assert.equal((await drain(job.id)).state,'completed');
      const cancelled=await good('owner',verification()+'/jobs','POST',{depth:'basic',emails:['cancel-bad','cancel-bad2']});
      await good('owner',verification()+`/jobs/${cancelled.id}/cancel`,'POST');await verifier.tick();assert.equal((await db.emailRecord.count({where:{jobId:cancelled.id,state:'cancelled'}})),2);
      assert.equal((await request('owner',verification()+`/jobs/${cancelled.id}/resume`,'POST')).status,400);
    });
    await t.test('verification contact/segment integration preserves consent and suppression',async()=>{
      const current=await db.contact.findFirst({where:{workspaceId:ws,normalizedEmail:'person@example.test'}});
      // A DNS-only fixture cache avoids contacting any outside resolver for this
      // integration case. It never establishes mailbox validity.
      await db.domainVerificationCache.upsert({where:{domain:'example.test'},create:{domain:'example.test',evidence:{domainExists:true,mxFound:true,nullMx:false,mx:[{exchange:'mx.example.test',priority:10}],fallback:false,ttl:300},expiresAt:new Date(Date.now()+60000)},update:{}});
      const job=await good('owner',verification()+'/contacts','POST',{depth:'basic',contactIds:[current.id]});await drain(job.id);
      const updated=await good('owner',prefix()+`/contacts/${current.id}`);assert.equal(updated.status,'COMPLAINED');assert.equal(updated.verificationStatus,'UNKNOWN');assert.ok(updated.verifiedAt);assert.ok(updated.verificationEvidence);
      assert.equal((await good('owner',prefix()+'/contacts?verificationStatus=UNKNOWN')).total,1);
      const foreign=await db.contact.findFirst({where:{workspaceId:other}});assert.equal((await request('owner',verification()+'/contacts','POST',{depth:'basic',contactIds:[foreign.id]})).status,400);
      const segment=await good('owner',prefix()+'/segments','POST',{name:'Verification segment',filter:{logic:'AND',conditions:[{field:'status',operator:'equals',value:'COMPLAINED'}]}});
      const segmentJob=await good('owner',verification()+'/contacts','POST',{depth:'basic',segmentId:segment.id});assert.equal((await drain(segmentJob.id)).total,1);
    });
    await t.test('SMTP connection leases enforce caps, cooldown, policy blocks and cleanup',async()=>{
      const lease=await verifier.capacity.acquire('capacity.test','mx.capacity.test');assert.ok(lease);
      assert.equal(await verifier.capacity.acquire('capacity.test','mx.capacity.test'),null);
      await verifier.capacity.release(lease,'capacity.test','mx.capacity.test',{smtpState:'POLICY_BLOCKED'});assert.equal(await db.smtpLease.count(),0);
      assert.equal(await verifier.capacity.acquire('capacity.test','mx.capacity.test'),null);
      const destination=await db.verificationDestination.findUnique({where:{key:'domain:capacity.test'}});assert.equal(destination.policyBlocked,true);
      await db.smtpLease.create({data:{domain:'expired.test',mxHost:'expired.test',expiresAt:new Date(Date.now()-100)}});
      await verifier.capacity.acquire('another.test','mx.another.test');assert.equal(await db.smtpLease.count({where:{domain:'expired.test'}}),0);
    });
    await t.test('verification transient retries use delayed scheduling and terminate after three attempts',async()=>{
      const original=verifier.verify.bind(verifier);let calls=0;
      verifier.verify=async()=>{calls++;return {status:'UNKNOWN',reason:'Isolated retry fixture',reasonCode:'DNS_TIMEOUT',confidence:10,syntaxValid:true,domainExists:null,mxFound:false,nullMx:false,isDisposable:false,isRoleBased:false,smtpChecked:false,smtpAccepted:null,smtpState:'NOT_CHECKED',catchAllStatus:'NOT_TESTED',retryable:true,evidence:{testFixture:true}};};
      try{const job=await good('admin',verification()+'/jobs','POST',{depth:'basic',emails:['retry@example.test']});
        for(let attempt=1;attempt<=3;attempt++){
          // PostgreSQL default timestamps and the JS clock can differ by a few
          // milliseconds. Wait for the first eligible claim, rather than
          // assuming one immediate tick must already see the new record.
          let record;const deadline=Date.now()+5000;
          do{await verifier.tick();while(verifier.active.size)await new Promise(r=>setTimeout(r,10));record=await db.emailRecord.findFirst({where:{jobId:job.id}});if(record.attempts>=attempt)break;await new Promise(r=>setTimeout(r,10));}while(Date.now()<deadline);
          assert.equal(record.attempts,attempt);if(attempt<3){assert.equal(record.state,'retry');assert.ok(record.nextAttemptAt>new Date());await db.emailRecord.update({where:{id:record.id},data:{nextAttemptAt:new Date(0)}});}
        }
        assert.equal(calls,3);assert.equal((await db.verificationJob.findUnique({where:{id:job.id}})).state,'completed');
      }finally{verifier.verify=original;}
    });
    await require('./campaign-scenarios.cjs')({t,db,request,good,ws,other});
    await t.test('10,000-record synthetic batch completes with bounded workers and consistent counters',{skip:process.env.CAMPAIGNOS_SKIP_LOAD==='true'},async()=>{
      const previous=process.env.VERIFY_WORKERS;process.env.VERIFY_WORKERS='16';
      const begin=Date.now();const created=await verifier.create(ws,(await db.user.findUnique({where:{email:'owner@example.test'}})).id,{depth:'basic',emails:Array.from({length:10000},(_,i)=>`invalid-synthetic-${i}`)});
      const finished=await drain(created.id,420000);assert.equal(finished.processed,10000);assert.equal(finished.invalid,10000);assert.equal(await db.emailRecord.count({where:{jobId:created.id,state:'done'}}),10000);
      assert.equal(finished.valid+finished.invalid+finished.risky+finished.unknown+finished.errors,10000);console.log('10k synthetic verification duration (ms):',Date.now()-begin);
      if(previous===undefined)delete process.env.VERIFY_WORKERS;else process.env.VERIFY_WORKERS=previous;
    });
    await t.test('verification API rate limiting is shared and returns structured 429',async()=>{
      const actor=await db.user.findUnique({where:{email:'analyst@example.test'}});const bucket=Math.floor(Date.now()/60000),key=`api:${ws}:${actor.id}:read:${bucket}`;
      await db.verificationDestination.upsert({where:{key},create:{key,failures:240},update:{failures:240}});
      const response=await request('analyst',verification()+'/summary');assert.equal(response.status,429);assert.ok(response.data.message.includes('limit'));
    });
  }finally{await app.close();}
});
