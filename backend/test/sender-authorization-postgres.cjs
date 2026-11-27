require('./local-qa-only.cjs');
require('reflect-metadata');
// Sender authorization against a disposable PostgreSQL schema only: mock DNS, mock SMTP
// adapter and captured sender confirmation. Nothing leaves the process.
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process'),{randomUUID}=require('node:crypto'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('sender authorization grants, shadow mode and enforcement in an isolated database',{timeout:300000},async t=>{
  const u=new URL(process.env.DATABASE_URL);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.match(u.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
  const schema='sender_grants_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();u.searchParams.set('schema',schema);process.env.DATABASE_URL=u.href;
  const migrated=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migrated.status,0,'Isolated sender-grant migration failed');
  delete process.env.SENDER_GRANTS_ENFORCED;
  Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'false',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000'});
  const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{starterDocument}=require('../dist/campaigns/email-document'),{senderAuthorizationTelemetry,senderAuthorizationIssues,shadowEvaluation,settleShadowEvaluations,SenderGrants}=require('../dist/sending/sender-authorization');
  const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
  const cookies={},shadow=[],originalWrite=senderAuthorizationTelemetry.write;senderAuthorizationTelemetry.write=e=>shadow.push(e);senderAuthorizationTelemetry.seen.clear();
  let confirmation,submissions=0,ws,wsOut,prefix,sp,relay,domain,shared,personal,ids={};
  const accept=async(_r,message,gate)=>{await gate();submissions++;if(/^Confirm your .* sender identity$/.test(message.subject))confirmation=new URL(message.text.match(/https:\/\/\S+/)[0]).searchParams.get('token');return{state:'ACCEPTED_BY_RELAY',code:250};};
  setup.adapter={test:async()=>({status:'CONNECTED',duration:0}),deliver:accept};setup.inspect=async()=>({owned:true,spfStatus:'PUBLISHED_NOT_EVALUATED',dkimStatus:'KEY_PUBLISHED',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
  async function req(actor,route,method='GET',body){const r=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});if(r.headers.get('set-cookie'))cookies[actor]=r.headers.get('set-cookie').split(';')[0];return{status:r.status,data:(r.headers.get('content-type')||'').includes('json')?await r.json():await r.text()};}
  async function good(...args){const r=await req(...args);assert.ok(r.status<300,JSON.stringify(r.data));return r.data;}
  async function status(expected,...args){const r=await req(...args);assert.equal(r.status,expected,JSON.stringify(r.data));return r.data;}
  async function confirmedIdentity(email){let identity=await good('owner',sp+'/identities','POST',{email,sendingDomainId:domain.id,relayId:relay.id,displayName:'QA',postalAddress:'123 Isolated QA Street'});confirmation=undefined;await good('owner',sp+`/identities/${identity.id}/verify`,'POST');assert.ok(confirmation);await good('','/public/sender-confirmation','POST',{token:confirmation});identity=(await good('owner',sp+'/identities')).items.find(x=>x.id===identity.id);assert.equal(identity.verificationStatus,'MAILBOX_CONFIRMED');return identity;}
  async function approvedCampaign(name,sender){const company='Grant '+name+' '+randomUUID().slice(0,8),email=randomUUID()+'@example.test';await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated grant opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated grant opt-in'}}}});const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Grant QA',senderName:'EmailGenZ QA',senderAddressId:sender.id,segmentId:segment.id,document:starterDocument()});c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});c=await good('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});return {c,email};}
  const dispatch=(actor,c)=>req(actor,prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});
  async function drain(job){for(let i=0;i<400;i++){await sending.tick();await Promise.all([...sending.active.values()]);await sending.finalize();const current=await db.campaignSendJob.findUnique({where:{id:job.id}});if(['COMPLETED','PAUSED'].includes(current.state))return current;await new Promise(r=>setTimeout(r,50));}throw Error('Mock queue did not settle');}
  const grantShared=(senderId,userId)=>good('owner',sp+`/identities/${senderId}/grants`,'POST',{userId,kind:'SHARED',confirmShared:true});
  try{
    await register(app,good,'owner',{email:'owner@example.test',password:'IsolatedGrants!123',name:'QA owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated grants'})).workspace.id;prefix='/workspaces/'+ws;sp=prefix+'/sending';
    domain=await good('owner',sp+'/domains','POST',{domain:'news.example.test',dkimSelector:'qa'});await good('owner',sp+`/domains/${domain.id}/verify`,'POST');
    relay=await good('owner',sp+'/relays','POST',{label:'Mock SMTP only',mode:'SMTP',host:'smtp.example.test',port:587,tlsMode:'STARTTLS',username:'synthetic',password:'synthetic-only',allowedDomains:[domain.domain],providerReference:'Isolated mock provider authorization',dkimAttested:true,webhookSecret:'isolated-grant-bridge-'.repeat(3),perMinute:120,perDay:10000});await good('owner',sp+`/relays/${relay.id}/test`,'POST');
    await good('owner',sp+'/settings','PATCH',{smtpEnabled:true,authorized:true,perMinute:120,perDay:10000});process.env.ENABLE_CAMPAIGN_SENDING='true';
    for(const [actor,email,role] of [['manager','manager@news.example.test','CAMPAIGN_MANAGER'],['colleague','colleague@example.test','CAMPAIGN_MANAGER'],['editor','editor@example.test','EDITOR'],['outsider','outsider@example.test',null]]){await register(app,good,actor,{email,password:'IsolatedGrants!123',name:'QA '+actor});ids[actor]=(await db.user.findUnique({where:{email}})).id;if(role)await db.membership.create({data:{workspaceId:ws,userId:ids[actor],role}});}
    ids.owner=(await db.user.findUnique({where:{email:'owner@example.test'}})).id;wsOut=(await good('outsider','/workspaces','POST',{name:'Other tenant'})).workspace.id;
    shared=await confirmedIdentity('sales@news.example.test');personal=await confirmedIdentity('manager@news.example.test');submissions=0;

    await t.test('only workspace Owners and Admins can list, grant, revoke or read diagnostics',async()=>{
      for(const actor of ['manager','editor']){await status(403,actor,sp+'/sender-grants');await status(403,actor,sp+'/sender-grants/diagnostics');await status(403,actor,sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});}
      await status(403,'outsider',sp+'/sender-grants');await status(403,'outsider',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.outsider,kind:'SHARED',confirmShared:true});
      const list=await good('owner',sp+'/sender-grants');assert.equal(list.enforced,false);assert.deepEqual(list.items,[]);
    });

    await t.test('personal and shared mailbox policies',async()=>{
      await status(400,'owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED'});
      await status(400,'owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.manager,kind:'ROOT'});
      await status(409,'owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.manager,kind:'PERSONAL'});
      const own=await status(201,'owner',sp+`/identities/${personal.id}/grants`,'POST',{userId:ids.manager,kind:'PERSONAL'});assert.equal(own.kind,'PERSONAL');assert.equal(own.membership.user.id,ids.manager);
      await status(409,'owner',sp+`/identities/${personal.id}/grants`,'POST',{userId:ids.manager,kind:'PERSONAL'});
      await status(409,'owner',sp+`/identities/${personal.id}/grants`,'POST',{userId:ids.owner,kind:'SHARED',confirmShared:true});
      await status(409,'owner',sp+`/identities/${personal.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});
      await status(409,'owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.editor,kind:'SHARED',confirmShared:true});
      await status(404,'owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.outsider,kind:'SHARED',confirmShared:true});
      const pending=await good('owner',sp+'/identities','POST',{email:'pending@news.example.test',sendingDomainId:domain.id,relayId:relay.id,displayName:'QA',postalAddress:'123 Isolated QA Street'});
      await status(409,'owner',sp+`/identities/${pending.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});
      const list=await good('owner',sp+'/sender-grants');assert.equal(list.items.length,1);
    });

    await t.test('cross-workspace grants and revocations are impossible',async()=>{
      await status(404,'outsider',`/workspaces/${wsOut}/sending/identities/${shared.id}/grants`,'POST',{userId:ids.outsider,kind:'SHARED',confirmShared:true});
      const g=(await good('owner',sp+'/sender-grants')).items[0];
      await status(404,'outsider',`/workspaces/${wsOut}/sending/sender-grants/${g.id}/revoke`,'POST',{});
      assert.equal((await good('outsider',`/workspaces/${wsOut}/sending/sender-grants`)).items.length,0);
      await assert.rejects(db.senderGrant.create({data:{workspaceId:wsOut,senderAddressId:shared.id,userId:ids.outsider,kind:'SHARED',senderEmail:'sales@news.example.test',grantedByUserId:ids.outsider}}),'sender from another workspace is rejected by the database');
      await assert.rejects(db.senderGrant.create({data:{workspaceId:ws,senderAddressId:shared.id,userId:ids.outsider,kind:'SHARED',senderEmail:'sales@news.example.test',grantedByUserId:ids.owner}}),'non-member grantee is rejected by the database');
      await assert.rejects(db.senderGrant.create({data:{workspaceId:ws,senderAddressId:shared.id,userId:ids.manager,kind:'ROOT',senderEmail:'sales@news.example.test',grantedByUserId:ids.owner}}),'unknown kind is rejected by the database');
    });

    await t.test('revocation, re-grant and audit trail',async()=>{
      const g=(await good('owner',sp+'/sender-grants')).items[0];
      const revoked=await good('owner',sp+`/sender-grants/${g.id}/revoke`,'POST',{reason:'Offboarding test'});assert.ok(revoked.revokedAt);assert.equal(revoked.revokedByUserId,ids.owner);assert.equal(revoked.revokeReason,'Offboarding test');
      await status(409,'owner',sp+`/sender-grants/${g.id}/revoke`,'POST',{});
      assert.equal((await good('owner',sp+'/sender-grants')).items.length,0);assert.equal((await good('owner',sp+'/sender-grants?includeRevoked=true')).items.length,1);
      const again=await good('owner',sp+`/identities/${personal.id}/grants`,'POST',{userId:ids.manager,kind:'PERSONAL'});assert.equal(again.id,g.id);assert.equal(again.revokedAt,null);
      const audit=await db.auditEvent.findMany({where:{workspaceId:ws,action:{startsWith:'sending.sender_grant.'}},orderBy:{createdAt:'asc'}});
      assert.deepEqual(audit.map(a=>a.action),['sending.sender_grant.granted','sending.sender_grant.revoked','sending.sender_grant.granted']);assert.doesNotMatch(JSON.stringify(audit.map(a=>a.metadata)),/@/);
    });

    await t.test('shadow mode (default) leaves dispatch unchanged and reports secret-free diagnostics',async()=>{
      shadow.length=0;senderAuthorizationTelemetry.seen.clear();shadowEvaluation.evaluatedAt.clear();
      const {c}=await approvedCampaign('Shadow manager',shared),r=await dispatch('manager',c);assert.ok(r.status<300,JSON.stringify(r.data));
      const diag=await good('owner',sp+'/sender-grants/diagnostics');assert.equal(diag.enforced,false);const item=diag.items.find(i=>i.jobId===r.data.id);assert.ok(item);assert.equal(item.authorized,false);assert.deepEqual(item.issues,['SENDER_NOT_AUTHORIZED_FOR_ACTOR']);assert.doesNotMatch(JSON.stringify(diag),/example\.test/);
      const before=submissions,done=await drain(r.data);assert.equal(done.state,'COMPLETED');assert.equal(submissions,before+1);await settleShadowEvaluations();
      assert.ok(shadow.some(e=>e.event==='SENDER_AUTHORIZATION_SHADOW'&&e.jobId===r.data.id&&e.outcome==='WOULD_BLOCK'));assert.doesNotMatch(JSON.stringify(shadow),/@/);
      const o=await approvedCampaign('Shadow owner',shared),ro=await dispatch('owner',o.c);assert.ok(ro.status<300);assert.equal((await drain(ro.data)).state,'COMPLETED');
      const p=await approvedCampaign('Shadow personal',personal),rp=await dispatch('manager',p.c);assert.ok(rp.status<300);await settleShadowEvaluations();const n=shadow.length;assert.equal((await drain(rp.data)).state,'COMPLETED');await settleShadowEvaluations();assert.equal(shadow.filter(e=>e.jobId===rp.data.id).length,0,'an authorized job produces no shadow report');assert.equal(shadow.length,n);
    });

    await t.test('enforced: no grant blocks dispatch for every role, a grant allows it, revocation pauses background work',async()=>{
      process.env.SENDER_GRANTS_ENFORCED='true';
      try{
        const a=await approvedCampaign('Enforced no grant',shared);
        for(const actor of ['manager','owner']){const r=await dispatch(actor,a.c);assert.equal(r.status,400);assert.equal(r.data.code,'DISPATCH_BLOCKED');assert.ok(r.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'),JSON.stringify(r.data));}
        assert.equal(await db.campaignSendJob.count({where:{campaignId:a.c.id}}),0);
        const grant=await grantShared(shared.id,ids.manager);
        const r=await dispatch('manager',a.c);assert.ok(r.status<300,JSON.stringify(r.data));const before=submissions;assert.equal((await drain(r.data)).state,'COMPLETED');assert.equal(submissions,before+1);
        const b=await approvedCampaign('Enforced revoke',shared),rb=await dispatch('manager',b.c);assert.ok(rb.status<300);
        await good('owner',sp+`/sender-grants/${grant.id}/revoke`,'POST',{reason:'Background revocation test'});
        const sent=submissions,paused=await drain(rb.data);assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'SENDER_NOT_AUTHORIZED_FOR_ACTOR');assert.equal(submissions,sent,'no submission after revocation');
        const resume=await req('manager',prefix+`/campaigns/${b.c.id}/resume`,'POST',{});assert.equal(resume.status,400);assert.ok(resume.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'));
        await grantShared(shared.id,ids.manager);await good('manager',prefix+`/campaigns/${b.c.id}/resume`,'POST',{});assert.equal((await drain(rb.data)).state,'COMPLETED');assert.equal(submissions,sent+1);
        const p=await approvedCampaign('Enforced personal',personal),rp=await dispatch('manager',p.c);assert.ok(rp.status<300);assert.equal((await drain(rp.data)).state,'COMPLETED');
        const po=await dispatch('owner',(await approvedCampaign('Owner cannot use personal',personal)).c);assert.equal(po.status,400);assert.ok(po.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'));
      }finally{delete process.env.SENDER_GRANTS_ENFORCED;}
    });

    await t.test('enforced and authorized: suppression, consent and suspension gates still apply',async()=>{
      process.env.SENDER_GRANTS_ENFORCED='true';
      try{
        const s=await approvedCampaign('Suppressed',shared);const rs=await dispatch('manager',s.c);assert.ok(rs.status<300,JSON.stringify(rs.data));await good('owner',prefix+'/suppressions','POST',{email:s.email,reason:'manual'});const before=submissions,done=await drain(rs.data);assert.equal(done.state,'COMPLETED');assert.equal(done.total,0);assert.equal(submissions,before);
        const u=await approvedCampaign('Unsubscribed',shared);const ru=await dispatch('manager',u.c);assert.ok(ru.status<300,JSON.stringify(ru.data));await db.contact.updateMany({where:{workspaceId:ws,email:u.email},data:{status:'UNSUBSCRIBED'}});const du=await drain(ru.data);assert.equal(du.total,0);assert.equal(submissions,before);
        const w=await approvedCampaign('Suspended',shared);await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{suspended:true}});
        try{const rw=await dispatch('manager',w.c);assert.equal(rw.status,400);assert.ok(rw.data.errors.some(e=>e.code==='WORKSPACE_SUSPENDED'));}finally{await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{suspended:false}});}
        const x=await approvedCampaign('Platform suspended',shared);process.env.CAMPAIGN_SENDING_SUSPENDED='true';
        try{const rx=await dispatch('manager',x.c);assert.equal(rx.status,400);assert.ok(rx.data.errors.some(e=>e.code==='PLATFORM_SUSPENDED'));}finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED;}
        assert.equal(submissions,before);
      }finally{delete process.env.SENDER_GRANTS_ENFORCED;}
    });

    const activeGrant=async(senderId,userId)=>(await good('owner',sp+'/sender-grants?senderId='+senderId)).items.find(g=>g.userId===userId);
    const ensureShared=async(senderId,userId)=>(await activeGrant(senderId,userId))||grantShared(senderId,userId);
    const pausedJob=async(name)=>{const {c}=await approvedCampaign(name,shared),r=await dispatch('manager',c);assert.ok(r.status<300,JSON.stringify(r.data));await good('manager',prefix+`/campaigns/${c.id}/pause`,'POST',{});assert.equal((await db.campaignSendJob.findUnique({where:{id:r.data.id}})).state,'PAUSED');return {c,job:r.data};};
    // The API write limit (30/min per user) is production behaviour; this suite resets its own isolated buckets between scenarios.
    const resetApiLimits=()=>db.sendRateBucket.deleteMany({where:{key:{startsWith:'sending-api:'}}});
    const lastResumeAudit=async(jobId)=>(await db.auditEvent.findMany({where:{workspaceId:ws,action:'sending.resume'},orderBy:{createdAt:'desc'}})).find(a=>a.metadata?.jobId===jobId);

    await t.test('M1: shadow mode keeps sending through a missing SenderGrant table; enforcement fails closed',async()=>{
      await db.$executeRawUnsafe('ALTER TABLE "SenderGrant" RENAME TO "SenderGrant_hidden"');
      try{
        shadow.length=0;senderAuthorizationTelemetry.seen.clear();shadowEvaluation.evaluatedAt.clear();
        const a=await approvedCampaign('Missing table shadow',shared),r=await dispatch('manager',a.c);assert.ok(r.status<300,JSON.stringify(r.data));
        const before=submissions;assert.equal((await drain(r.data)).state,'COMPLETED');assert.equal(submissions,before+1,'dispatch transaction was not poisoned');await settleShadowEvaluations();
        const failed=shadow.filter(e=>e.outcome==='SHADOW_EVALUATION_FAILED');assert.ok(failed.length>=1);assert.ok(failed.every(e=>e.errorClass==='P2021'));assert.doesNotMatch(JSON.stringify(shadow),/@|SenderGrant|does not exist/);
        const pending=await dispatch('manager',(await approvedCampaign('Missing table backlog',shared)).c);assert.ok(pending.status<300);
        process.env.SENDER_GRANTS_ENFORCED='true';
        try{
          const blocked=await dispatch('manager',(await approvedCampaign('Missing table enforced',shared)).c);assert.ok(blocked.status>=400,'enforced dispatch fails closed');
          const sent=submissions;let failures=0;for(let i=0;i<3;i++){await sending.tick().catch(()=>failures++);await Promise.all([...sending.active.values()]);}assert.ok(failures>=1,'the enforced lookup error fails the worker step closed');
          assert.equal((await db.campaignSendJob.findUnique({where:{id:pending.data.id}})).state,'PREPARING','enforced background work does not proceed');assert.equal(submissions,sent);
        }finally{delete process.env.SENDER_GRANTS_ENFORCED;}
        await db.$executeRawUnsafe('ALTER TABLE "SenderGrant_hidden" RENAME TO "SenderGrant"');
        assert.equal((await drain(pending.data)).state,'COMPLETED','shadow backlog resumes once the table is back');
      }finally{await db.$executeRawUnsafe('ALTER TABLE IF EXISTS "SenderGrant_hidden" RENAME TO "SenderGrant"');}
    });

    await t.test('L1: grant and revoke audit events commit atomically with the grant change',async()=>{
      const failing=new Proxy(db,{get:(target,prop)=>prop==='$transaction'?(fn=>target.$transaction(tx=>fn(new Proxy(tx,{get:(x,p)=>{if(p==='auditEvent')return {create:async()=>{throw new Error('audit store unavailable');}};const v=x[p];return typeof v==='function'?v.bind(x):v;}})))):target[prop]});
      await resetApiLimits();const auditCount=()=>db.auditEvent.count({where:{workspaceId:ws,action:{startsWith:'sending.sender_grant.'}}});
      const audits=await auditCount();
      await assert.rejects(new SenderGrants(failing).grant(ws,ids.owner,shared.id,{userId:ids.colleague,kind:'SHARED',confirmShared:true}),/audit store unavailable/);
      assert.equal(await db.senderGrant.count({where:{senderAddressId:shared.id,userId:ids.colleague}}),0,'no grant without its audit record');assert.equal(await auditCount(),audits);
      const g=await grantShared(shared.id,ids.colleague);assert.equal(await auditCount(),audits+1);
      await assert.rejects(new SenderGrants(failing).revoke(ws,ids.owner,g.id,{}),/audit store unavailable/);
      assert.equal((await db.senderGrant.findUnique({where:{id:g.id}})).revokedAt,null,'revocation rolled back with its audit record');assert.equal(await auditCount(),audits+1);
      await resetApiLimits();const revokes=await Promise.all([1,2].map(()=>req('owner',sp+`/sender-grants/${g.id}/revoke`,'POST',{})));
      assert.deepEqual(revokes.map(r=>r.status).sort(),[201,409]);assert.equal(await auditCount(),audits+2);
      const grants=await Promise.all([1,2].map(()=>req('owner',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.colleague,kind:'SHARED',confirmShared:true})));
      assert.deepEqual(grants.map(r=>r.status).sort(),[201,409]);assert.equal(await auditCount(),audits+3);
      assert.equal(await db.senderGrant.count({where:{senderAddressId:shared.id,userId:ids.colleague,revokedAt:null}}),1);
      await good('owner',sp+`/sender-grants/${(await activeGrant(shared.id,ids.colleague)).id}/revoke`,'POST',{reason:'Leave colleague without access'});
    });

    await t.test('M2 enforced: resume is limited to the original dispatcher or an Owner/Admin, as the original dispatcher',async()=>{
      process.env.SENDER_GRANTS_ENFORCED='true';
      try{
        await resetApiLimits();const leftover=await activeGrant(shared.id,ids.colleague);if(leftover)await good('owner',sp+`/sender-grants/${leftover.id}/revoke`,'POST',{});
        await ensureShared(shared.id,ids.manager);assert.equal(await activeGrant(shared.id,ids.colleague),undefined);
        // Original dispatcher resumes their own job.
        let {c,job}=await pausedJob('Resume own');await good('manager',prefix+`/campaigns/${c.id}/resume`,'POST',{});
        assert.deepEqual((await lastResumeAudit(job.id)).metadata,{jobId:job.id,version:c.version,originalDispatcherUserId:ids.manager,administrative:false});assert.equal((await drain(job)).state,'COMPLETED');
        // Colleague: emergency pause still works; resume is refused; nothing is recorded as resumed.
        ({c,job}=await pausedJob('Colleague resume'));await good('manager',prefix+`/campaigns/${c.id}/resume`,'POST',{});await good('colleague',prefix+`/campaigns/${c.id}/pause`,'POST',{});
        const denied=await req('colleague',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal(denied.status,403,JSON.stringify(denied.data));
        assert.equal((await db.campaignSendJob.findUnique({where:{id:job.id}})).state,'PAUSED');assert.equal((await db.auditEvent.findMany({where:{workspaceId:ws,action:'sending.resume',actorUserId:ids.colleague}})).length,0);
        // Administrative resume by the Owner: allowed, audited, still evaluated as the original dispatcher.
        const audit=await good('owner',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal(audit.state,'PREPARING');
        const entry=await lastResumeAudit(job.id);assert.equal(entry.actorUserId,ids.owner);assert.equal(entry.metadata.administrative,true);assert.equal(entry.metadata.originalDispatcherUserId,ids.manager);assert.equal((await drain(job)).state,'COMPLETED');
        // Original dispatcher loses the grant: neither they nor an administrator can resume.
        ({c,job}=await pausedJob('Revoked before resume'));await good('owner',sp+`/sender-grants/${(await activeGrant(shared.id,ids.manager)).id}/revoke`,'POST',{reason:'Revoked before resume'});
        for(const actor of ['owner','manager']){const r=await req(actor,prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal(r.status,400);assert.ok(r.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'),JSON.stringify(r.data));}
        assert.equal((await db.campaignSendJob.findUnique({where:{id:job.id}})).state,'PAUSED');
        await grantShared(shared.id,ids.colleague);const sub=await req('owner',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal(sub.status,400,'an administrator cannot substitute another authorized identity');
        await good('owner',sp+`/sender-grants/${(await activeGrant(shared.id,ids.colleague)).id}/revoke`,'POST',{});await good('owner',prefix+`/campaigns/${c.id}/cancel`,'POST',{});
        // Suspended original dispatcher: administrative resume is blocked.
        await grantShared(shared.id,ids.manager);({c,job}=await pausedJob('Suspended before resume'));
        await db.membership.update({where:{workspaceId_userId:{workspaceId:ws,userId:ids.manager}},data:{status:'SUSPENDED'}});
        try{const r=await req('owner',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.equal(r.status,400);assert.ok(r.data.errors.some(e=>e.code==='DISPATCH_AUTHORIZATION_REVOKED'),JSON.stringify(r.data));assert.equal((await db.campaignSendJob.findUnique({where:{id:job.id}})).state,'PAUSED');}
        finally{await db.membership.update({where:{workspaceId_userId:{workspaceId:ws,userId:ids.manager}},data:{status:'ACTIVE'}});}
        await good('owner',prefix+`/campaigns/${c.id}/cancel`,'POST',{});
      }finally{delete process.env.SENDER_GRANTS_ENFORCED;}
    });

    await t.test('M2 shadow: a colleague resume still works but is reported; behaviour is unchanged',async()=>{
      shadow.length=0;senderAuthorizationTelemetry.seen.clear();await resetApiLimits();
      await ensureShared(shared.id,ids.manager);const {c,job}=await pausedJob('Shadow colleague resume');
      const r=await req('colleague',prefix+`/campaigns/${c.id}/resume`,'POST',{});assert.ok(r.status<300,JSON.stringify(r.data));
      assert.ok(shadow.some(e=>e.context==='RESUME'&&e.jobId===job.id&&e.resumingUserId===ids.colleague&&e.issues[0]==='RESUME_NOT_AUTHORIZED'));
      assert.equal((await lastResumeAudit(job.id)).metadata.administrative,true);assert.equal((await drain(job)).state,'COMPLETED');
    });

    await t.test('Gmail: only the connecting user is authorized; a sender grant does not override it',async()=>{
      const gRelay=await db.smtpRelayConnection.create({data:{workspaceId:ws,label:'Isolated Gmail',host:'gmail.googleapis.com',port:443,tlsMode:'HTTPS',mode:'GMAIL',status:'CONNECTED'}});
      await db.googleEmailConnection.create({data:{workspaceId:ws,connectedByUserId:ids.owner,relayId:gRelay.id,googleSubject:'isolated-subject',accountKey:'isolated-account',email:'owner.gmail@example.test',displayName:'QA Gmail',status:'CONNECTED'}});
      const gSender=await db.senderAddress.create({data:{workspaceId:ws,email:'owner.gmail@example.test',relayId:gRelay.id,verificationStatus:'GOOGLE_AUTHORIZED',verifiedAt:new Date(),displayName:'QA Gmail',postalAddress:'123 Isolated QA Street'}});
      await grantShared(gSender.id,ids.manager);
      const job=actor=>({workspaceId:ws,senderId:gSender.id,relayId:gRelay.id,actorUserId:actor,mode:'GMAIL',sender:{email:gSender.email}});
      assert.deepEqual(await senderAuthorizationIssues(db,job(ids.owner)),[]);
      assert.deepEqual(await senderAuthorizationIssues(db,job(ids.manager)),['GOOGLE_CONNECTION_NOT_OWNED']);
      const other=await db.smtpRelayConnection.create({data:{workspaceId:wsOut,label:'Other Gmail',host:'gmail.googleapis.com',port:443,tlsMode:'HTTPS',mode:'GMAIL',status:'CONNECTED'}});
      await db.googleEmailConnection.create({data:{workspaceId:wsOut,connectedByUserId:ids.outsider,relayId:other.id,googleSubject:'other-subject',accountKey:'other-account',email:'outsider@example.test',displayName:'Other',status:'CONNECTED'}});
      assert.ok((await senderAuthorizationIssues(db,{...job(ids.outsider),relayId:other.id})).includes('GOOGLE_CONNECTION_NOT_OWNED'),'a connection in another workspace never authorizes');
    });
  }finally{senderAuthorizationTelemetry.write=originalWrite;delete process.env.SENDER_GRANTS_ENFORCED;await sending.onModuleDestroy();await app.close();}
});
