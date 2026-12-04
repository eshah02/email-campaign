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
  process.env.SENDER_GRANTS_ENFORCED='false'; // Phase 7C: shadow is now an explicit non-production opt-out; enforced sections set 'true'.
  Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'false',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000'});
  const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingSetupService}=require('../dist/sending/sending-setup.service'),{starterDocument}=require('../dist/campaigns/email-document'),{senderAuthorizationTelemetry,senderAuthorizationIssues,shadowEvaluation,settleShadowEvaluations,SenderGrants}=require('../dist/sending/sender-authorization');
  const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),sending=app.get(SendingService),setup=app.get(SendingSetupService);sending.stopPolling();
  const cookies={},shadow=[],originalWrite=senderAuthorizationTelemetry.write;senderAuthorizationTelemetry.write=e=>shadow.push(e);senderAuthorizationTelemetry.seen.clear();
  let confirmation,confirmationText,confirmationLink,afterSubmit=null,submissions=0,ws,wsOut,prefix,sp,relay,domain,shared,personal,ids={};
  const accept=async(_r,message,gate)=>{await gate();submissions++;if(/^Confirm your .* sender identity$/.test(message.subject)){confirmationLink=message.text.match(/https:\/\/\S+/)[0];confirmation=new URL(confirmationLink).searchParams.get('token');confirmationText=message.text;}else if(afterSubmit){const hook=afterSubmit;afterSubmit=null;await hook();}return{state:'ACCEPTED_BY_RELAY',code:250};};
  setup.adapter={test:async()=>({status:'CONNECTED',duration:0}),deliver:accept};setup.inspect=async()=>({owned:true,spfStatus:'PUBLISHED_NOT_EVALUATED',dkimStatus:'KEY_PUBLISHED',dmarcStatus:'POLICY_PUBLISHED',checkedAt:new Date().toISOString()});
  async function req(actor,route,method='GET',body){const r=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});if(r.headers.get('set-cookie'))cookies[actor]=r.headers.get('set-cookie').split(';')[0];return{status:r.status,data:(r.headers.get('content-type')||'').includes('json')?await r.json():await r.text()};}
  async function good(...args){const r=await req(...args);assert.ok(r.status<300,JSON.stringify(r.data));return r.data;}
  async function status(expected,...args){const r=await req(...args);assert.equal(r.status,expected,JSON.stringify(r.data));return r.data;}
  async function confirmedIdentity(email){let identity=await good('owner',sp+'/identities','POST',{email,sendingDomainId:domain.id,relayId:relay.id,displayName:'QA',postalAddress:'123 Isolated QA Street'});confirmation=undefined;await good('owner',sp+`/identities/${identity.id}/verify`,'POST');assert.ok(confirmation);await good('','/public/sender-confirmation','POST',{token:confirmation});identity=(await good('owner',sp+'/identities')).items.find(x=>x.id===identity.id);assert.equal(identity.verificationStatus,'MAILBOX_CONFIRMED');return identity;}
  async function approvedCampaign(name,sender,count=1){const company='Grant '+name+' '+randomUUID().slice(0,8),email=randomUUID()+'@example.test';for(let i=0;i<count;i++){const address=i?randomUUID()+'@example.test':email;await db.contact.create({data:{workspaceId:ws,email:address,normalizedEmail:address,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated grant opt-in',consentEvents:{create:{status:'SUBSCRIBED',source:'Isolated grant opt-in'}}}});}const segment=await good('owner',prefix+'/segments','POST',{name,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});let c=await good('owner',prefix+'/campaigns','POST',{name,subject:'Grant QA',senderName:'EmailGenZ QA',senderAddressId:sender.id,segmentId:segment.id,document:starterDocument()});c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});c=await good('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});return {c,email};}
  const dispatch=(actor,c)=>req(actor,prefix+`/campaigns/${c.id}/send`,'POST',{version:c.version,idempotencyKey:randomUUID(),scheduled:false});
  async function drain(job){for(let i=0;i<400;i++){await sending.tick();await Promise.all([...sending.active.values()]);await sending.finalize();const current=await db.campaignSendJob.findUnique({where:{id:job.id}});if(['COMPLETED','PAUSED'].includes(current.state))return current;await new Promise(r=>setTimeout(r,50));}throw Error('Mock queue did not settle');}
  const grantShared=(senderId,userId)=>good('owner',sp+`/identities/${senderId}/grants`,'POST',{userId,kind:'SHARED',confirmShared:true});
  // ---- Phase 3A helpers: classification and member-bound confirmation (captured, never delivered) ----
  const SHARED_NOTE='Company sales inbox; shared use approved in writing by the CEO.';
  const resetLimits=()=>db.sendRateBucket.deleteMany({where:{OR:[{key:{startsWith:'sending-api:'}},{key:{startsWith:'sender-confirm:'}},{key:{startsWith:'personal-confirm:'}}]}});
  const jsonPost=async(actor,route,body,extra={})=>{const r=await fetch(base+'/api'+route,{method:'POST',headers:{Origin:'http://localhost:3000','Content-Type':'application/json',Accept:'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...extra},body:JSON.stringify(body)});return{status:r.status,data:await r.json()};};
  const confirmPersonal=(actor,token,extra)=>jsonPost(actor,'/sending/personal-mailbox-confirmation',{token},extra);
  const classify=(senderId,body,actor='owner')=>req(actor,sp+`/identities/${senderId}/classification`,'POST',body);
  async function requestToken(senderId){await db.sendRateBucket.deleteMany({where:{key:'sender-confirm:'+senderId}});confirmation=undefined;await good('owner',sp+`/identities/${senderId}/verify`,'POST');assert.ok(confirmation);return confirmation;}
  async function sharedConfirmed(email){const identity=await confirmedIdentity(email);await status(201,'owner',sp+`/identities/${identity.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});const token=await requestToken(identity.id);assert.match(confirmationText,/shared company mailbox/);await good('','/public/sender-confirmation','POST',{token});return identity;}
  async function personalConfirmed(email,actor){const identity=await confirmedIdentity(email);await status(201,'owner',sp+`/identities/${identity.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids[actor]});const token=await requestToken(identity.id);const r=await confirmPersonal(actor,token);assert.ok(r.status<300,JSON.stringify(r.data));return identity;}
  try{
    await register(app,good,'owner',{email:'owner@example.test',password:'IsolatedGrants!123',name:'QA owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated grants'})).workspace.id;prefix='/workspaces/'+ws;sp=prefix+'/sending';
    domain=await good('owner',sp+'/domains','POST',{domain:'news.example.test',dkimSelector:'qa'});await good('owner',sp+`/domains/${domain.id}/verify`,'POST');
    relay=await good('owner',sp+'/relays','POST',{label:'Mock SMTP only',mode:'SMTP',host:'smtp.example.test',port:587,tlsMode:'STARTTLS',username:'synthetic',password:'synthetic-only',allowedDomains:[domain.domain],providerReference:'Isolated mock provider authorization',dkimAttested:true,webhookSecret:'isolated-grant-bridge-'.repeat(3),perMinute:120,perDay:10000});await good('owner',sp+`/relays/${relay.id}/test`,'POST');
    await good('owner',sp+'/settings','PATCH',{smtpEnabled:true,authorized:true,perMinute:120,perDay:10000});process.env.ENABLE_CAMPAIGN_SENDING='true';
    // manager's login email differs from the personal mailbox assigned to them (manager.sales@news.example.test).
    for(const [actor,email,role] of [['manager','manager@example.test','CAMPAIGN_MANAGER'],['colleague','colleague@example.test','CAMPAIGN_MANAGER'],['editor','editor@example.test','EDITOR'],['outsider','outsider@example.test',null],['dana','dana@example.test','CAMPAIGN_MANAGER'],['erin','erin@news.example.test','CAMPAIGN_MANAGER'],['gina','gina@example.test','CAMPAIGN_MANAGER']]){await register(app,good,actor,{email,password:'IsolatedGrants!123',name:'QA '+actor});ids[actor]=(await db.user.findUnique({where:{email}})).id;if(role)await db.membership.create({data:{workspaceId:ws,userId:ids[actor],role}});}
    ids.owner=(await db.user.findUnique({where:{email:'owner@example.test'}})).id;wsOut=(await good('outsider','/workspaces','POST',{name:'Other tenant'})).workspace.id;
    shared=await sharedConfirmed('sales@news.example.test');personal=await personalConfirmed('manager.sales@news.example.test','manager');submissions=0;await resetLimits();

    await t.test('only workspace Owners and Admins can list, grant, revoke or read diagnostics',async()=>{
      for(const actor of ['manager','editor']){await status(403,actor,sp+'/sender-grants');await status(403,actor,sp+'/sender-grants/diagnostics');await status(403,actor,sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});}
      await status(403,'outsider',sp+'/sender-grants');await status(403,'outsider',sp+`/identities/${shared.id}/grants`,'POST',{userId:ids.outsider,kind:'SHARED',confirmShared:true});
      for(const actor of ['manager','editor','outsider'])await status(403,actor,sp+`/identities/${shared.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});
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
      await status(409,'owner',sp+`/identities/${personal.id}/grants`,'POST',{userId:ids.owner,kind:'PERSONAL'});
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
      }finally{process.env.SENDER_GRANTS_ENFORCED='false';}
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
      }finally{process.env.SENDER_GRANTS_ENFORCED='false';}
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
        }finally{process.env.SENDER_GRANTS_ENFORCED='false';}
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
      }finally{process.env.SENDER_GRANTS_ENFORCED='false';}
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
      await resetLimits();
      await status(409,'owner',sp+`/identities/${gSender.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});
      await status(409,'owner',sp+`/identities/${gSender.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});
      await db.senderGrant.create({data:{workspaceId:ws,senderAddressId:gSender.id,userId:ids.manager,kind:'SHARED',senderEmail:gSender.email,grantedByUserId:ids.owner}});
      const job=actor=>({workspaceId:ws,senderId:gSender.id,relayId:gRelay.id,actorUserId:actor,mode:'GMAIL',sender:{email:gSender.email}});
      assert.deepEqual(await senderAuthorizationIssues(db,job(ids.owner)),[]);
      assert.deepEqual(await senderAuthorizationIssues(db,job(ids.manager)),['GOOGLE_CONNECTION_NOT_OWNED']);
      const other=await db.smtpRelayConnection.create({data:{workspaceId:wsOut,label:'Other Gmail',host:'gmail.googleapis.com',port:443,tlsMode:'HTTPS',mode:'GMAIL',status:'CONNECTED'}});
      await db.googleEmailConnection.create({data:{workspaceId:wsOut,connectedByUserId:ids.outsider,relayId:other.id,googleSubject:'other-subject',accountKey:'other-account',email:'outsider@example.test',displayName:'Other',status:'CONNECTED'}});
      assert.ok((await senderAuthorizationIssues(db,{...job(ids.outsider),relayId:other.id})).includes('GOOGLE_CONNECTION_NOT_OWNED'),'a connection in another workspace never authorizes');
    });
    // ======================= Phase 3A: personal & shared mailbox authorization =======================
    const enforced=async fn=>{process.env.SENDER_GRANTS_ENFORCED='true';try{return await fn();}finally{process.env.SENDER_GRANTS_ENFORCED='false';}};
    const authCodes=['SENDER_CLASSIFICATION_REQUIRED','SENDER_NOT_AUTHORIZED_FOR_ACTOR','GOOGLE_CONNECTION_NOT_OWNED','RESUME_NOT_AUTHORIZED'];

    await t.test('P3A legacy: unclassified senders keep sending in shadow mode, are reported, and are refused under enforcement',async()=>{
      await resetLimits();shadow.length=0;senderAuthorizationTelemetry.seen.clear();shadowEvaluation.evaluatedAt.clear();
      const legacy=await confirmedIdentity('legacy@news.example.test');
      const row=await db.senderAddress.findUnique({where:{id:legacy.id}});for(const k of ['mailboxType','assignedUserId','classifiedEmail','classifiedByUserId','classifiedAt','classificationNote','ownerConfirmedByUserId','ownerConfirmedEmail','ownerConfirmedAt','confirmationUserId'])assert.equal(row[k],null,k);
      await status(409,'owner',sp+`/identities/${legacy.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});
      const {c}=await approvedCampaign('Legacy shadow',legacy),r=await dispatch('owner',c);assert.ok(r.status<300,JSON.stringify(r.data));
      const diag=await good('owner',sp+'/sender-grants/diagnostics');assert.deepEqual(diag.items.find(i=>i.jobId===r.data.id).issues,['SENDER_CLASSIFICATION_REQUIRED','SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
      const before=submissions;assert.equal((await drain(r.data)).state,'COMPLETED');assert.equal(submissions,before+1,'legacy sending is unchanged while enforcement is off');await settleShadowEvaluations();
      assert.ok(shadow.some(e=>e.jobId===r.data.id&&e.issues?.includes('SENDER_CLASSIFICATION_REQUIRED')));assert.doesNotMatch(JSON.stringify(shadow),/@/);
      await enforced(async()=>{const e=await dispatch('owner',(await approvedCampaign('Legacy enforced',legacy)).c);assert.equal(e.status,400);assert.ok(e.data.errors.some(x=>x.code==='SENDER_CLASSIFICATION_REQUIRED'),JSON.stringify(e.data));});
      // The existing public confirmation flow is unchanged for unclassified senders.
      const token=await requestToken(legacy.id);assert.match(confirmationLink,/\/api\/public\/sender-confirmation\?token=/);assert.doesNotMatch(confirmationText,/personal mailbox|shared company mailbox/);
      assert.match(await good('','/public/sender-confirmation','POST',{token}),/Mailbox control confirmed/);
      const after=await db.senderAddress.findUnique({where:{id:legacy.id}});assert.equal(after.verificationStatus,'MAILBOX_CONFIRMED');assert.equal(after.mailboxType,null);assert.equal(after.ownerConfirmedEmail,null);
    });

    await t.test('P3A personal: confirmation is bound to the signed-in, active, assigned member',async()=>{
      await resetLimits();
      const p=await confirmedIdentity('dana.sales@news.example.test');
      await status(403,'manager',sp+`/identities/${p.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.dana});
      await status(404,'owner',sp+`/identities/${p.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.outsider});
      await status(400,'owner',sp+`/identities/${p.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.dana,confirmShared:true});
      await status(400,'owner',sp+`/identities/${p.id}/classification`,'POST',{mailboxType:'ROOT'});
      const cls=await status(201,'owner',sp+`/identities/${p.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.dana});
      assert.deepEqual({type:cls.mailboxType,assigned:cls.assignedUserId,email:cls.classifiedEmail,by:cls.classifiedByUserId,changed:cls.changed},{type:'PERSONAL',assigned:ids.dana,email:'dana.sales@news.example.test',by:ids.owner,changed:true});
      await status(409,'owner',sp+`/identities/${p.id}/grants`,'POST',{userId:ids.dana,kind:'PERSONAL'});
      const token=await requestToken(p.id);assert.match(confirmationLink,/\/api\/public\/personal-mailbox-confirmation\?token=/);assert.match(confirmationText,/personal mailbox/);
      const page=await req('','/public/personal-mailbox-confirmation?token='+token);assert.equal(page.status,200);assert.match(page.data,/signed in/);assert.match(page.data,/action="\/api\/sending\/personal-mailbox-confirmation"/);
      // The public endpoint refuses a member-bound token and does not consume it.
      await status(403,'','/public/sender-confirmation','POST',{token});
      // Signed out, cross-site origin, other employees, another tenant's owner: refused, token kept.
      assert.equal((await confirmPersonal('',token)).status,401);
      assert.equal((await confirmPersonal('dana',token,{Origin:'https://attacker.example.test'})).status,403);
      for(const actor of ['colleague','manager','owner','outsider']){const r=await confirmPersonal(actor,token);assert.equal(r.status,403,actor+' '+JSON.stringify(r.data));assert.doesNotMatch(JSON.stringify(r.data),/@/);}
      const pending=await db.senderAddress.findUnique({where:{id:p.id}});assert.ok(pending.confirmationHash);assert.equal(pending.confirmationUserId,ids.dana);assert.equal(pending.ownerConfirmedByUserId,null);assert.equal(pending.verificationStatus,'PENDING');
      // The assigned member confirms while signed in; the token is single use.
      const ok=await confirmPersonal('dana',token);assert.ok(ok.status<300,JSON.stringify(ok.data));assert.equal(ok.data.confirmed,true);
      const row=await db.senderAddress.findUnique({where:{id:p.id}});assert.deepEqual({by:row.ownerConfirmedByUserId,email:row.ownerConfirmedEmail,status:row.verificationStatus,hash:row.confirmationHash,user:row.confirmationUserId},{by:ids.dana,email:'dana.sales@news.example.test',status:'MAILBOX_CONFIRMED',hash:null,user:null});
      assert.equal((await confirmPersonal('dana',token)).status,400,'replay');await status(400,'','/public/sender-confirmation','POST',{token});
      const audit=await db.auditEvent.findMany({where:{workspaceId:ws,action:'sending.sender.owner_confirmed'}});assert.ok(audit.some(a=>a.actorUserId===ids.dana&&a.metadata.senderId===p.id));assert.doesNotMatch(JSON.stringify(audit.map(a=>a.metadata)),/@/);
      // Only the assigned member, only as PERSONAL.
      for(const [userId,kind] of [[ids.colleague,'PERSONAL'],[ids.manager,'PERSONAL'],[ids.colleague,'SHARED']])await status(409,'owner',sp+`/identities/${p.id}/grants`,'POST',{userId,kind,...(kind==='SHARED'?{confirmShared:true}:{})});
      await status(201,'owner',sp+`/identities/${p.id}/grants`,'POST',{userId:ids.dana,kind:'PERSONAL'});
      await enforced(async()=>{
        const r=await dispatch('dana',(await approvedCampaign('Dana personal',p)).c);assert.ok(r.status<300,JSON.stringify(r.data));const before=submissions;assert.equal((await drain(r.data)).state,'COMPLETED');assert.equal(submissions,before+1);
        for(const actor of ['owner','colleague']){const x=await dispatch(actor,(await approvedCampaign('Not dana '+actor,p)).c);assert.equal(x.status,400);assert.ok(x.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'),JSON.stringify(x.data));}
      });
      ids.danaSender=p.id;
    });

    await t.test('P3A personal: expired tokens, suspended and removed members cannot confirm',async()=>{
      await resetLimits();const id=ids.danaSender,m={workspaceId_userId:{workspaceId:ws,userId:ids.dana}};
      let token=await requestToken(id);
      let row=await db.senderAddress.findUnique({where:{id}});assert.equal(row.ownerConfirmedByUserId,null,'a new confirmation request clears the previous owner confirmation');assert.equal(row.confirmationUserId,ids.dana);
      await db.senderAddress.update({where:{id},data:{confirmationExpiresAt:new Date(Date.now()-1000)}});assert.equal((await confirmPersonal('dana',token)).status,400,'expired');
      token=await requestToken(id);
      await db.membership.update({where:m,data:{status:'SUSPENDED'}});
      try{
        assert.equal((await confirmPersonal('dana',token)).status,403,'suspended member');assert.ok((await db.senderAddress.findUnique({where:{id}})).confirmationHash,'a refused attempt does not consume the token');
        await db.sendRateBucket.deleteMany({where:{key:'sender-confirm:'+id}});await status(409,'owner',sp+`/identities/${id}/verify`,'POST');
      }finally{await db.membership.update({where:m,data:{status:'ACTIVE'}});}
      assert.ok((await confirmPersonal('dana',token)).status<300,'the pending token works once the member is active again');
      // Removed member: a fresh member with no other records, so removal has no side effects on the suite.
      const g=await confirmedIdentity('gina.sales@news.example.test');await status(201,'owner',sp+`/identities/${g.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.gina});
      const gt=await requestToken(g.id),gm={workspaceId_userId:{workspaceId:ws,userId:ids.gina}},gRole=(await db.membership.findUnique({where:gm})).role;
      await db.membership.delete({where:gm});
      try{assert.equal((await confirmPersonal('gina',gt)).status,403,'removed member');}finally{await db.membership.create({data:{workspaceId:ws,userId:ids.gina,role:gRole}});}
      assert.equal((await db.senderAddress.findUnique({where:{id:g.id}})).ownerConfirmedByUserId,null);
    });

    await t.test('P3A shared: explicit classification, explained confirmation, several grants',async()=>{
      await resetLimits();
      const s=await confirmedIdentity('team@news.example.test');
      await status(400,'owner',sp+`/identities/${s.id}/classification`,'POST',{mailboxType:'SHARED',note:SHARED_NOTE});
      await status(400,'owner',sp+`/identities/${s.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:'short'});
      await status(400,'owner',sp+`/identities/${s.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE,assignedUserId:ids.manager});
      const cls=await status(201,'owner',sp+`/identities/${s.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});assert.equal(cls.classificationNote,SHARED_NOTE);assert.equal(cls.assignedUserId,null);
      await status(409,'owner',sp+`/identities/${s.id}/grants`,'POST',{userId:ids.manager,kind:'SHARED',confirmShared:true});
      const token=await requestToken(s.id);assert.match(confirmationText,/shared company mailbox/);assert.match(confirmationLink,/\/api\/public\/sender-confirmation\?token=/);
      assert.match((await req('','/public/sender-confirmation?token='+token)).data,/shared company mailbox, workspace members authorized by an Owner or Admin may send campaigns/);
      assert.equal((await confirmPersonal('manager',token)).status,400,'a shared token is not a personal token');
      assert.match(await good('','/public/sender-confirmation','POST',{token}),/Shared mailbox confirmed/);
      const row=await db.senderAddress.findUnique({where:{id:s.id}});assert.equal(row.ownerConfirmedEmail,'team@news.example.test');assert.equal(row.ownerConfirmedByUserId,null);assert.ok(row.ownerConfirmedAt);
      await grantShared(s.id,ids.manager);await grantShared(s.id,ids.colleague);assert.equal((await good('owner',sp+'/sender-grants?senderId='+s.id)).items.length,2);
      await enforced(async()=>{
        for(const actor of ['manager','colleague']){const r=await dispatch(actor,(await approvedCampaign('Team '+actor,s)).c);assert.ok(r.status<300,JSON.stringify(r.data));assert.equal((await drain(r.data)).state,'COMPLETED');}
        const o=await dispatch('owner',(await approvedCampaign('Team owner',s)).c);assert.equal(o.status,400);assert.ok(o.data.errors.some(e=>e.code==='SENDER_NOT_AUTHORIZED_FOR_ACTOR'));
      });
      ids.teamSender=s.id;
    });

    await t.test('P3A: a member account address can only be that member\'s personal mailbox',async()=>{
      await resetLimits();const e=await confirmedIdentity('erin@news.example.test');
      await status(409,'owner',sp+`/identities/${e.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});
      await status(409,'owner',sp+`/identities/${e.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.dana});
      await status(201,'owner',sp+`/identities/${e.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.erin});
    });

    await t.test('P3A reclassification: personal to shared revokes access and needs the mailbox holder; queued and running work stops',async()=>{
      await resetLimits();const id=ids.danaSender;
      assert.ok(await activeGrant(id,ids.dana),'dana holds the personal grant');
      const r=await status(201,'owner',sp+`/identities/${id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});assert.equal(r.changed,true);assert.equal(r.revokedGrants,1);assert.equal(r.ownerConfirmedByUserId,null);
      assert.equal(await activeGrant(id,ids.dana),undefined);assert.equal((await db.senderGrant.findFirst({where:{senderAddressId:id,userId:ids.dana}})).revokeReason,'SENDER_RECLASSIFIED');
      // Not silent: nobody can be granted the former personal mailbox until its holder confirms it as shared.
      await status(409,'owner',sp+`/identities/${id}/grants`,'POST',{userId:ids.colleague,kind:'SHARED',confirmShared:true});
      const audit=(await db.auditEvent.findMany({where:{workspaceId:ws,action:'sending.sender.classified'},orderBy:{createdAt:'desc'},take:1}))[0];assert.deepEqual({from:audit.metadata.from,to:audit.metadata.to,revoked:audit.metadata.revokedGrants,actor:audit.actorUserId},{from:'PERSONAL',to:'SHARED',revoked:1,actor:ids.owner});assert.doesNotMatch(JSON.stringify(audit.metadata),/@/);
      const token=await requestToken(id);assert.match(confirmationText,/If this is your own mailbox, do not confirm/);await good('','/public/sender-confirmation','POST',{token});
      await grantShared(id,ids.colleague);
      // Re-submitting the same classification keeps grants and confirmation.
      const same=await status(201,'owner',sp+`/identities/${id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE+' Renewed.'});assert.equal(same.changed,false);assert.equal(same.revokedGrants,0);assert.ok(await activeGrant(id,ids.colleague));
      await enforced(async()=>{
        // Queued: reclassified after dispatch, before any submission.
        const team=ids.teamSender,q=await dispatch('manager',(await approvedCampaign('Queued reclassified',{id:team})).c);assert.ok(q.status<300,JSON.stringify(q.data));
        const res=await status(201,'owner',sp+`/identities/${team}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.manager});assert.equal(res.revokedGrants,2);
        let sent=submissions,paused=await drain(q.data);assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'SENDER_NOT_AUTHORIZED_FOR_ACTOR');assert.equal(submissions,sent,'nothing submitted after reclassification');
        // Running: reclassified right after the first of two recipients was submitted (one worker, deterministic order).
        process.env.SENDING_WORKERS='1';
        try{
          const run=await dispatch('colleague',(await approvedCampaign('Running reclassified',{id},2)).c);assert.ok(run.status<300,JSON.stringify(run.data));
          let revokedInFlight;afterSubmit=async()=>{revokedInFlight=(await new SenderGrants(db).classify(ws,ids.owner,id,{mailboxType:'PERSONAL',assignedUserId:ids.dana})).revokedGrants;};
          sent=submissions;paused=await drain(run.data);assert.equal(afterSubmit,null,'the reclassification ran mid-job');assert.equal(revokedInFlight,1);
          assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'SENDER_NOT_AUTHORIZED_FOR_ACTOR');assert.equal(submissions,sent+1,'only the recipient submitted before reclassification');
        }finally{delete process.env.SENDING_WORKERS;afterSubmit=null;}
      });
      // Shadow mode: the same situation is reported but dispatch behaviour is unchanged.
      shadow.length=0;senderAuthorizationTelemetry.seen.clear();shadowEvaluation.evaluatedAt.clear();
      const sh=await dispatch('colleague',(await approvedCampaign('Shadow reclassified',{id})).c);assert.ok(sh.status<300,JSON.stringify(sh.data));
      const before=submissions;assert.equal((await drain(sh.data)).state,'COMPLETED');assert.equal(submissions,before+1);await settleShadowEvaluations();
      assert.ok(shadow.some(e=>e.jobId===sh.data.id&&e.outcome==='WOULD_BLOCK'&&e.issues?.includes('SENDER_NOT_AUTHORIZED_FOR_ACTOR')));
    });

    await t.test('P3A cross-workspace: classification and authorization never cross tenants',async()=>{
      await resetLimits();
      await status(403,'outsider',sp+`/identities/${shared.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});
      await status(404,'outsider',`/workspaces/${wsOut}/sending/identities/${shared.id}/classification`,'POST',{mailboxType:'SHARED',confirmShared:true,note:SHARED_NOTE});
      await status(404,'outsider',`/workspaces/${wsOut}/sending/identities/${personal.id}/classification`,'POST',{mailboxType:'PERSONAL',assignedUserId:ids.outsider});
      assert.deepEqual(await senderAuthorizationIssues(db,{workspaceId:wsOut,senderId:shared.id,relayId:relay.id,actorUserId:ids.outsider,mode:'SMTP',sender:{email:'sales@news.example.test'}}),['SENDER_CLASSIFICATION_REQUIRED','SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
      const row=await db.senderAddress.findUnique({where:{id:personal.id}});assert.equal(row.assignedUserId,ids.manager);assert.equal(row.ownerConfirmedByUserId,ids.manager);
    });

    await t.test('P3A enforced and authorized: domain and approval gates still apply',async()=>{
      await resetLimits();await ensureShared(shared.id,ids.manager);
      await enforced(async()=>{
        const unapproved=async()=>{const company='Unapproved '+randomUUID().slice(0,8),email=randomUUID()+'@example.test';await db.contact.create({data:{workspaceId:ws,email,normalizedEmail:email,company,status:'SUBSCRIBED',consentAt:new Date(Date.now()-1000),consentSource:'Isolated grant opt-in'}});const segment=await good('owner',prefix+'/segments','POST',{name:company,filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:company}]}});return good('owner',prefix+'/campaigns','POST',{name:company,subject:'Grant QA',senderName:'EmailGenZ QA',senderAddressId:shared.id,segmentId:segment.id,document:starterDocument()});};
        const draft=await unapproved(),d=await dispatch('manager',draft);assert.ok(d.status>=400,'an unapproved campaign cannot be dispatched by an authorized sender');assert.equal(await db.campaignSendJob.count({where:{campaignId:draft.id}}),0);
        const a=await approvedCampaign('Domain disabled',shared);await db.sendingDomain.update({where:{id:domain.id},data:{status:'FAILED'}});
        try{const r=await dispatch('manager',a.c);assert.equal(r.status,400,JSON.stringify(r.data));assert.ok(r.data.errors.length&&r.data.errors.every(e=>!authCodes.includes(e.code)),JSON.stringify(r.data));}
        finally{await db.sendingDomain.update({where:{id:domain.id},data:{status:'VERIFIED'}});}
      });
    });

    await t.test('P3A migration: additive nullable columns, PostgreSQL constraints, legacy rows unchanged',async()=>{
      const fs=require('node:fs'),os=require('node:os');
      const NEW=['mailboxType','assignedUserId','classifiedEmail','classifiedByUserId','classifiedAt','classificationNote','confirmationUserId','ownerConfirmedByUserId','ownerConfirmedEmail','ownerConfirmedAt'];
      const cols=await db.$queryRawUnsafe(`SELECT column_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='SenderAddress' AND column_name = ANY($1::text[])`,NEW);
      assert.equal(cols.length,NEW.length);assert.ok(cols.every(c=>c.is_nullable==='YES'&&c.column_default===null),JSON.stringify(cols));
      const checks=(await db.$queryRawUnsafe(`SELECT conname FROM pg_constraint WHERE conrelid='"SenderAddress"'::regclass AND contype='c'`)).map(r=>r.conname);
      for(const name of ['SenderAddress_mailboxType_check','SenderAddress_mailbox_assignment_check','SenderAddress_mailbox_classified_check','SenderAddress_owner_confirmation_check','SenderAddress_confirmation_user_check'])assert.ok(checks.includes(name),name);
      const probe=await db.senderAddress.create({data:{workspaceId:ws,email:'constraint-probe@news.example.test'}}),E='constraint-probe@news.example.test',now=new Date();
      try{
        const invalid={unknownType:{mailboxType:'ROOT',classifiedEmail:E},personalWithoutAssignee:{mailboxType:'PERSONAL',classifiedEmail:E},sharedWithAssignee:{mailboxType:'SHARED',classifiedEmail:E,assignedUserId:ids.manager},classifiedWithoutType:{classifiedEmail:E},typeWithoutAddress:{mailboxType:'SHARED'},assigneeWithoutType:{assignedUserId:ids.manager},
          sharedNamedConfirmer:{mailboxType:'SHARED',classifiedEmail:E,ownerConfirmedByUserId:ids.manager,ownerConfirmedEmail:E,ownerConfirmedAt:now},personalWrongConfirmer:{mailboxType:'PERSONAL',classifiedEmail:E,assignedUserId:ids.manager,ownerConfirmedByUserId:ids.colleague,ownerConfirmedEmail:E,ownerConfirmedAt:now},
          confirmerWithoutAddress:{mailboxType:'PERSONAL',classifiedEmail:E,assignedUserId:ids.manager,ownerConfirmedByUserId:ids.manager},confirmedEmailWithoutTime:{ownerConfirmedEmail:E},memberBoundWithoutToken:{confirmationUserId:ids.manager}};
        for(const [name,data] of Object.entries(invalid))await assert.rejects(db.senderAddress.update({where:{id:probe.id},data}),name);
        await db.senderAddress.update({where:{id:probe.id},data:{mailboxType:'PERSONAL',classifiedEmail:E,assignedUserId:ids.manager,ownerConfirmedByUserId:ids.manager,ownerConfirmedEmail:E,ownerConfirmedAt:now}});
        await db.senderAddress.update({where:{id:probe.id},data:{mailboxType:'SHARED',assignedUserId:null,ownerConfirmedByUserId:null}});
      }finally{await db.senderAddress.delete({where:{id:probe.id}});}
      // Apply the chain up to the previous migration to a fresh schema, write legacy rows, then apply this migration.
      const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'p3a-migration-')),src=path.join(__dirname,'../prisma'),THIS='20261127180000_sender_mailbox_classification';
      const legacySchema='sender_grants_'+String(Date.now()+17),lu=new URL(process.env.DATABASE_URL);lu.searchParams.set('schema',legacySchema);
      const deploy=()=>spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy','--schema',path.join(tmp,'schema.prisma')],{cwd:path.join(__dirname,'..'),env:{...process.env,DATABASE_URL:lu.href},encoding:'utf8',windowsHide:true});
      await db.$executeRawUnsafe(`CREATE SCHEMA "${legacySchema}"`);
      try{
        fs.copyFileSync(path.join(src,'schema.prisma'),path.join(tmp,'schema.prisma'));fs.mkdirSync(path.join(tmp,'migrations'));
        for(const m of fs.readdirSync(path.join(src,'migrations')))if(m!==THIS)fs.cpSync(path.join(src,'migrations',m),path.join(tmp,'migrations',m),{recursive:true});
        assert.equal(deploy().status,0,'pre-Phase 3A chain applies');
        const q=`"${legacySchema}"`,wid=randomUUID();
        await db.$executeRawUnsafe(`INSERT INTO ${q}."Workspace" (id,name,slug) VALUES ($1,'Legacy','legacy-${Date.now()}')`,wid);
        await db.$executeRawUnsafe(`INSERT INTO ${q}."SenderAddress" (id,"workspaceId",email,"verifiedAt","verificationStatus","displayName") VALUES ($1,$2,'confirmed@legacy.example.test',now(),'MAILBOX_CONFIRMED','Legacy confirmed')`,randomUUID(),wid);
        await db.$executeRawUnsafe(`INSERT INTO ${q}."SenderAddress" (id,"workspaceId",email,"confirmationHash","confirmationExpiresAt","verificationStatus") VALUES ($1,$2,'pending@legacy.example.test','legacy-pending-hash',now()+interval '1 day','PENDING')`,randomUUID(),wid);
        const snapshot=async()=>(await db.$queryRawUnsafe(`SELECT row_to_json(s)::text AS j FROM ${q}."SenderAddress" s ORDER BY email`)).map(r=>JSON.parse(r.j));
        const before=await snapshot();assert.equal(before.length,2);assert.ok(!('mailboxType' in before[0]));
        fs.cpSync(path.join(src,'migrations',THIS),path.join(tmp,'migrations',THIS),{recursive:true});assert.equal(deploy().status,0,'Phase 3A migration applies to existing rows');
        const after=await snapshot();
        for(let i=0;i<before.length;i++){for(const [k,v] of Object.entries(before[i]))assert.deepEqual(after[i][k],v,'unchanged '+k);for(const k of NEW)assert.equal(after[i][k],null,'new column '+k+' is NULL');}
      }finally{await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${legacySchema}" CASCADE`);fs.rmSync(tmp,{recursive:true,force:true});}
    });
  }finally{senderAuthorizationTelemetry.write=originalWrite;process.env.SENDER_GRANTS_ENFORCED='false';await sending.onModuleDestroy();await app.close();}
});
