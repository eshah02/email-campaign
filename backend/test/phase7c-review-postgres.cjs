require('./local-qa-only.cjs');require('reflect-metadata');
// Phase 7C review isolated database suite: legacy-suspension classification (M5) and the
// reservation-expiry correction (L9) replayed on crafted rows, fail-closed lifting of legacy
// suspensions, transactional platform audits (L5) and the global-switch audit (L6), tenant settings
// hiding the approver (L4), threshold ceilings (L7), and webhook isolation / proxy trust over real
// HTTP (M3). Disposable PostgreSQL schema only; no provider, DNS or email traffic.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHmac,randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
const MIGRATION='20261206120000_phase7c_review_fixes';
test('Phase 7C review fixes use an isolated database only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');assert.match(target.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 const schema='phase7c_review_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 Object.assign(process.env,{ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false'});
 for(const k of ['SENDER_GRANTS_ENFORCED','CAMPAIGN_SENDING_SUSPENDED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS','AUTH_TRUST_PROXY_HOPS','SENDING_MAX_COMPLAINT_LIMIT','SENDING_MAX_BOUNCE_PERCENT','SENDING_MAX_BOUNCE_MINIMUM'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{SendingController}=require('../dist/sending/sending.controller'),{WebhookRateLimiter}=require('../dist/sending/webhook-rate-limit'),{recordSharedWebhook}=require('../dist/sending/managed-webhook-secret'),{resetManagedSecretCache}=require('../dist/sending/managed-events'),{platformSuspend}=require('../dist/sending/sending-policy'),{configureProxyTrust}=require('../dist/http-proxy');
 const app=await NestFactory.create(AppModule,{logger:false,rawBody:true});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),controller=app.get(SendingController),express=app.getHttpAdapter().getInstance();app.get(SendingService).stopPolling();
 const cookies={};let ws,sp,adminId;
 async function request(actor,route,method='GET',body,headers={}){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,headers:response.headers,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 const resetLimits=()=>db.sendRateBucket.deleteMany({});
 const slug=()=>'ws-'+randomBytes(9).toString('hex');
 const workspace=async(setting,name='Crafted')=>{const w=await db.workspace.create({data:{name,slug:slug()}});if(setting)await db.workspaceSendingSetting.create({data:{workspaceId:w.id,...setting}});return w.id};
 // The reviewed data statements of the new migration, exactly as shipped (DDL excluded).
 const sqlFile=fs.readFileSync(path.join(__dirname,'../prisma/migrations',MIGRATION,'migration.sql'),'utf8');
 const statements=sqlFile.slice(sqlFile.indexOf('-- M5: classify')).split(/;\s*(?:\r?\n|$)/).map(s=>s.split(/\r?\n/).filter(l=>!/^\s*--/.test(l)).join('\n').trim()).filter(Boolean);
 const replay=async()=>{for(const s of statements)await db.$executeRawUnsafe(s)};
 try{
  assert.equal(statements.length,3,'two M5 classifications and one L9 correction');
  await register(app,good,'owner',{email:'review-owner@example.test',password:'IsolatedReview!123',name:'Isolated owner'});ws=(await good('owner','/workspaces','POST',{name:'Isolated review'})).workspace.id;sp='/workspaces/'+ws+'/sending';
  await register(app,good,'admin',{email:'review-admin@example.test',password:'IsolatedReview!123',name:'Platform administrator'});adminId=(await db.user.findUniqueOrThrow({where:{email:'review-admin@example.test'}})).id;process.env.PLATFORM_ADMIN_USER_IDS=adminId;
  await good('owner',sp+'/settings');

  await t.test('M5: legacy suspensions are classified, audited, never lifted, and the migration is idempotent',async()=>{
   // The tenant's own workspace becomes a legacy row: suspended before Phase 7C, no reason, no actor.
   await db.workspaceSendingSetting.update({where:{workspaceId:ws},data:{suspended:true,suspensionReason:null,suspendedBy:null,suspendedAt:new Date('2026-10-01T00:00:00Z')}});
   const rows={
    legacyNull:ws,
    legacyComplaint:await workspace({suspended:true,suspensionReason:'COMPLAINT_THRESHOLD',suspendedBy:null}),
    legacyUnhealthy:await workspace({suspended:true,suspensionReason:'UNHEALTHY_LIST',suspendedBy:null}),
    tenantOwn:await workspace({suspended:true,suspensionReason:'WORKSPACE_REQUEST',suspendedBy:'WORKSPACE'}),
    platformClassified:await workspace({suspended:true,suspensionReason:'COMPLAINT_THRESHOLD',suspendedBy:'PLATFORM'}),
    platformManual:await workspace({suspended:true,suspensionReason:'PLATFORM_REVIEW',suspendedBy:'PLATFORM'}),
    legacyUnknownReason:await workspace({suspended:true,suspensionReason:'SOMETHING_ELSE',suspendedBy:null}),
    notSuspended:await workspace({suspended:false,suspensionReason:null,suspendedBy:null}),
    providerOnly:await workspace({suspended:false}),
   };
   // Provider-level holds are separate tables and must be untouched.
   const disabledDomain=await db.sendingDomain.create({data:{workspaceId:rows.providerOnly,domain:'disabled-'+Date.now()+'.example.test',disabledAt:new Date(),status:'SUSPENDED'}});
   await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:false},update:{suspended:false}});
   const snapshot=async()=>Object.fromEntries(await Promise.all(Object.entries(rows).map(async([k,id])=>[k,await db.workspaceSendingSetting.findUnique({where:{workspaceId:id},select:{suspended:true,suspensionReason:true,suspendedBy:true,suspendedAt:true}})])));
   const before=await snapshot();
   // Fail closed even before the migration runs: a reason-less legacy suspension is not tenant-liftable.
   await resetLimits();assert.equal((await request('owner',sp+'/settings','PATCH',{suspended:false,acknowledgeRisk:true})).status,403);
   await replay();
   const after=await snapshot(),classified=await db.auditEvent.findMany({where:{action:'sending.platform.legacy_suspension_classified'}});
   assert.equal(after.legacyNull.suspensionReason,'LEGACY_UNRECORDED');assert.equal(after.legacyNull.suspendedBy,null);
   assert.equal(after.legacyComplaint.suspendedBy,'PLATFORM');assert.equal(after.legacyComplaint.suspensionReason,'COMPLAINT_THRESHOLD');
   assert.equal(after.legacyUnhealthy.suspendedBy,'PLATFORM');assert.equal(after.legacyUnhealthy.suspensionReason,'UNHEALTHY_LIST');
   for(const k of ['tenantOwn','platformClassified','platformManual','legacyUnknownReason','notSuspended','providerOnly'])assert.deepEqual(after[k],before[k],k+' unchanged');
   for(const k of Object.keys(rows)){assert.equal(after[k].suspended,before[k].suspended,k+': no suspension lifted or imposed');assert.deepEqual(after[k].suspendedAt,before[k].suspendedAt,k+': suspendedAt kept')}
   assert.equal(classified.length,3,'one audit per classified row');
   const byWs=Object.fromEntries(classified.map(a=>[a.workspaceId,a.metadata]));
   assert.deepEqual(byWs[rows.legacyNull],{previousReason:null,previousSuspendedBy:null,reason:'LEGACY_UNRECORDED',suspendedBy:null,stillSuspended:true,requiresPlatformReview:true,migration:MIGRATION});
   assert.equal(byWs[rows.legacyComplaint].suspendedBy,'PLATFORM');assert.equal(byWs[rows.legacyComplaint].previousSuspendedBy,null);assert.equal(byWs[rows.legacyUnhealthy].reason,'UNHEALTHY_LIST');
   assert.ok((await db.sendingDomain.findUnique({where:{id:disabledDomain.id}})).disabledAt,'domain disable untouched');assert.equal((await db.platformSendingControl.findUnique({where:{id:'global'}})).suspended,false,'global switch untouched');
   // Idempotent: a second run changes nothing and writes no audit.
   await replay();assert.deepEqual(await snapshot(),after);assert.equal(await db.auditEvent.count({where:{action:'sending.platform.legacy_suspension_classified'}}),3);
   // The tenant still cannot lift it; the platform sees it as platform-reviewed and can.
   await resetLimits();const tenant=await request('owner',sp+'/settings','PATCH',{suspended:false,acknowledgeRisk:true});assert.equal(tenant.status,403);assert.match(tenant.data.message,/Only EmailGenZ support/);
   const review=await good('admin','/platform/sending/workspaces/'+ws);assert.equal(review.platformImposedSuspension,true);assert.equal(review.suspensionReason,'LEGACY_UNRECORDED');
   await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Legacy suspension reviewed (QA)',acknowledgeRisk:true});
   const lifted=await db.auditEvent.findFirstOrThrow({where:{workspaceId:ws,action:'sending.platform.suspension_lifted'}});assert.equal(lifted.metadata.previousReason,'LEGACY_UNRECORDED');assert.equal(lifted.actorUserId,adminId);
   // A complaint on a classified legacy row converts it to a recorded platform suspension (null-safe update).
   assert.equal(await platformSuspend(db,rows.legacyUnknownReason,'COMPLAINT_THRESHOLD',{source:'qa'}),true);
   const converted=await db.workspaceSendingSetting.findUnique({where:{workspaceId:rows.legacyUnknownReason}});assert.equal(converted.suspendedBy,'PLATFORM');assert.equal(converted.suspensionReason,'COMPLAINT_THRESHOLD');
   const audit=await db.auditEvent.findFirstOrThrow({where:{workspaceId:rows.legacyUnknownReason,action:'sending.platform.suspended'}});assert.equal(audit.metadata.previousReason,'SOMETHING_ELSE');assert.equal(audit.metadata.previousSuspendedBy,null);
   assert.equal(await platformSuspend(db,rows.legacyUnknownReason,'COMPLAINT_THRESHOLD'),false,'already recorded: no second audit');
   // Reason NULL and actor NULL together (a legacy row the migration has not seen) also converts.
   const unseen=await workspace({suspended:true,suspensionReason:null,suspendedBy:null});assert.equal(await platformSuspend(db,unseen,'UNHEALTHY_LIST'),true);assert.equal((await db.workspaceSendingSetting.findUnique({where:{workspaceId:unseen}})).suspendedBy,'PLATFORM');
  });

  await t.test('L9: the reservation-expiry correction clears only domains with evidence of past verification, idempotently',async()=>{
   const expiry=new Date(Date.now()+3*86400000),owner=await workspace(null,'Domains'),name=k=>k+'-'+Date.now()+'.example.test';
   const d=async(k,extra={})=>db.sendingDomain.create({data:{workspaceId:owner,domain:name(k),reservationExpiresAt:expiry,...extra}});
   const none=await d('none'),owned=await d('owned'),notOwned=await d('notowned'),disabled=await d('disabled',{disabledAt:new Date(),status:'SUSPENDED'}),otherTenantEvidence=await d('othertenant');
   await db.auditEvent.create({data:{workspaceId:owner,action:'sending.domain-checked',metadata:{domainId:owned.id,owned:true}}});
   await db.auditEvent.create({data:{workspaceId:owner,action:'sending.domain-checked',metadata:{domainId:notOwned.id,owned:false}}});
   await db.auditEvent.create({data:{workspaceId:await workspace(null,'Other'),action:'sending.domain-checked',metadata:{domainId:otherTenantEvidence.id,owned:true}}});
   await replay();await replay();
   const exp=async x=>(await db.sendingDomain.findUnique({where:{id:x.id}})).reservationExpiresAt;
   assert.equal(await exp(owned),null,'evidence of a past owned check clears the expiry');
   for(const [label,x] of [['no evidence',none],['owned=false only',notOwned],['disabled without evidence',disabled],['evidence from another workspace',otherTenantEvidence]])assert.deepEqual(await exp(x),expiry,label+' keeps its expiry');
  });

  await t.test('L4/L7: tenant settings hide the approver and enforce platform ceilings',async()=>{
   await good('admin',`/platform/sending/workspaces/${ws}/approval`,'POST',{approved:true,reason:'Reviewed (QA)'});
   const settings=await good('owner',sp+'/settings');assert.ok(!('platformApprovedBy' in settings),'approver user ID is not shown to tenants');assert.ok(settings.platformApprovedAt);
   assert.deepEqual(settings.thresholdCeilings,{complaintLimit:1,bouncePercent:5,bounceMinimum:20});
   assert.equal((await good('admin','/platform/sending/workspaces/'+ws)).platformApprovedBy,adminId,'platform administrators still see it');
   await resetLimits();const saved=await good('owner',sp+'/settings','PATCH',{complaintLimit:5,bouncePercent:10,bounceMinimum:1000});
   assert.equal(saved.complaintLimit,1);assert.equal(saved.bouncePercent,5);assert.equal(saved.bounceMinimum,20);assert.ok(!('platformApprovedBy' in saved));
   const row=await db.workspaceSendingSetting.findUnique({where:{workspaceId:ws}});assert.equal(row.complaintLimit,1);assert.equal(row.bouncePercent,5);assert.equal(row.bounceMinimum,20);
   await resetLimits();const stricter=await good('owner',sp+'/settings','PATCH',{bouncePercent:2,bounceMinimum:10});assert.equal(stricter.bouncePercent,2);assert.equal(stricter.bounceMinimum,10);assert.deepEqual(stricter.effectiveThresholds,{complaintLimit:1,bouncePercent:2,bounceMinimum:10});
  });

  await t.test('L5/L6: platform actions and their audit records commit together or not at all',async()=>{
   await db.$executeRawUnsafe(`CREATE FUNCTION "${schema}".qa_block_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."metadata"->>'reason' = 'FAIL-AUDIT-QA' THEN RAISE EXCEPTION 'audit insert blocked for QA'; END IF; RETURN NEW; END $$`);
   await db.$executeRawUnsafe(`CREATE TRIGGER qa_block_audit BEFORE INSERT ON "${schema}"."AuditEvent" FOR EACH ROW EXECUTE FUNCTION "${schema}".qa_block_audit()`);
   await db.$executeRawUnsafe(`CREATE TRIGGER qa_block_platform_audit BEFORE INSERT ON "${schema}"."PlatformAuditEvent" FOR EACH ROW EXECUTE FUNCTION "${schema}".qa_block_audit()`);
   try{
    const row=()=>db.workspaceSendingSetting.findUniqueOrThrow({where:{workspaceId:ws}});const start=await row();assert.equal(start.suspended,false);
    assert.ok((await request('admin',`/platform/sending/workspaces/${ws}/suspend`,'POST',{reason:'FAIL-AUDIT-QA'})).status>=500);
    assert.equal((await row()).suspended,false,'suspension rolled back with its failed audit');
    assert.ok((await request('admin',`/platform/sending/workspaces/${ws}/approval`,'POST',{approved:false,reason:'FAIL-AUDIT-QA'})).status>=500);
    assert.ok((await row()).platformApprovedAt,'approval change rolled back with its failed audit');
    await good('admin',`/platform/sending/workspaces/${ws}/suspend`,'POST',{reason:'Review (QA)'});
    const suspendedAudit=await db.auditEvent.findFirstOrThrow({where:{workspaceId:ws,action:'sending.platform.suspended',metadata:{path:['reason'],equals:'Review (QA)'}}});
    assert.equal(suspendedAudit.metadata.previousSuspended,false);assert.equal(suspendedAudit.metadata.previousSuspendedBy,null);assert.ok('previousSuspendedAt' in suspendedAudit.metadata);
    assert.ok((await request('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'FAIL-AUDIT-QA',acknowledgeRisk:true})).status>=500);
    const still=await row();assert.equal(still.suspended,true,'reactivation rolled back with its failed audit');assert.equal(still.suspensionReason,'PLATFORM_REVIEW');
    await good('admin',`/platform/sending/workspaces/${ws}/reactivate`,'POST',{reason:'Review closed (QA)',acknowledgeRisk:true});
    // L6: the global kill switch is audited in the platform log, atomically, with the previous state.
    assert.equal((await request('owner','/platform/sending/suspension','POST',{suspended:true,reason:'tenant attempt'})).status,403);
    assert.ok((await request('admin','/platform/sending/suspension','POST',{suspended:true,reason:'FAIL-AUDIT-QA'})).status>=500);
    assert.notEqual((await db.platformSendingControl.findUnique({where:{id:'global'}}))?.suspended,true,'global switch unchanged when its audit fails');
    assert.equal(await db.platformAuditEvent.count(),0);
    await good('admin','/platform/sending/suspension','POST',{suspended:true,reason:'Incident drill (QA)'});
    // Final review: lifting the global switch needs a written reason too.
    for(const body of [{suspended:false},{suspended:false,reason:'   '}])assert.equal((await request('admin','/platform/sending/suspension','POST',body)).status,400);
    assert.equal((await db.platformSendingControl.findUnique({where:{id:'global'}})).suspended,true,'still on after refused lifts');
    await good('admin','/platform/sending/suspension','POST',{suspended:false,reason:'Drill complete (QA)'});
    const events=await db.platformAuditEvent.findMany({orderBy:{createdAt:'asc'}});assert.equal(events.length,2);
    assert.ok(events.every(e=>e.action==='sending.platform.global_suspension_changed'&&e.actorUserId===adminId));
    assert.equal(events[0].metadata.suspended,true);assert.equal(events[0].metadata.previousSuspended,false);assert.equal(events[0].metadata.reason,'Incident drill (QA)');
    assert.equal(events[1].metadata.suspended,false);assert.equal(events[1].metadata.previousSuspended,true);assert.equal(events[1].metadata.reason,'Drill complete (QA)');
    assert.equal((await db.platformSendingControl.findUnique({where:{id:'global'}})).suspended,false);
   }finally{
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS qa_block_audit ON "${schema}"."AuditEvent"`);await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS qa_block_platform_audit ON "${schema}"."PlatformAuditEvent"`);await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${schema}".qa_block_audit()`);
   }
  });

  await t.test('Final review: managed-webhook recovery needs a database-backed approval from a platform administrator',async()=>{
   const {loadRecoveryApproval,verifyReviewedRecoveryScope,RECOVERY_APPROVAL_ACTION}=require('../dist/sending/managed-webhook-recovery-scope');
   const name='Recovery tenant',w=await workspace(null,name),domain='recover-'+Date.now()+'.example.test',provider=randomUUID();
   const sd=await db.sendingDomain.create({data:{workspaceId:w,domain,status:'VERIFIED',dnsVerifiedAt:new Date()}});
   await db.managedSendingDomain.create({data:{domain,workspaceId:w,sendingDomainId:sd.id,providerDomainId:provider}});
   const body={workspaceId:w,domain,providerDomainId:provider,ticket:'OPS-QA-1',reason:'Reviewed recovery (QA)'};
   assert.equal((await request('owner','/platform/sending/recovery-approvals','POST',body)).status,403,'tenants cannot approve');
   assert.equal((await request('','/platform/sending/recovery-approvals','POST',body)).status,401);
   assert.equal((await request('admin','/platform/sending/recovery-approvals','POST',{...body,providerDomainId:randomUUID()})).status,409,'binding must match');
   assert.equal((await request('admin','/platform/sending/recovery-approvals','POST',{...body,workspaceId:ws})).status,409,'another workspace does not own the binding');
   assert.equal((await request('admin','/platform/sending/recovery-approvals','POST',{...body,ticket:'has spaces'})).status,400);
   assert.equal((await request('admin','/platform/sending/recovery-approvals','POST',{...body,reason:''})).status,400,'a reason is required');
   const created=await good('admin','/platform/sending/recovery-approvals','POST',body);
   const row=await db.platformAuditEvent.findUniqueOrThrow({where:{id:created.approvalId}});assert.equal(row.action,RECOVERY_APPROVAL_ACTION);assert.equal(row.actorUserId,adminId);assert.equal(row.metadata.workspaceName,name);
   const scope=await loadRecoveryApproval(db,created.approvalId,[adminId]);assert.equal(scope.workspaceId,w);assert.equal(scope.approvedBy,adminId);
   assert.deepEqual(await verifyReviewedRecoveryScope(db,scope),{id:w});
   await assert.rejects(()=>loadRecoveryApproval(db,created.approvalId,['someoneelse01']),e=>e.code==='RECOVERY_APPROVER_NOT_PLATFORM_ADMIN');
   await assert.rejects(()=>loadRecoveryApproval(db,randomUUID(),[adminId]),e=>e.code==='RECOVERY_APPROVAL_NOT_FOUND');
   await db.platformAuditEvent.update({where:{id:created.approvalId},data:{createdAt:new Date(Date.now()-8*86400000)}});
   await assert.rejects(()=>loadRecoveryApproval(db,created.approvalId,[adminId]),e=>e.code==='RECOVERY_SCOPE_APPROVAL_EXPIRED');
   // A tenant renaming its workspace after approval invalidates the scope check.
   await db.platformAuditEvent.update({where:{id:created.approvalId},data:{createdAt:new Date()}});await db.workspace.update({where:{id:w},data:{name:'Renamed'}});
   await assert.rejects(async()=>verifyReviewedRecoveryScope(db,await loadRecoveryApproval(db,created.approvalId,[adminId])),e=>e.code==='REVIEWED_WORKSPACE_NAME_REQUIRED');
  });

  await t.test('Automatic approval: a verified managed domain approves an eligible workspace once, audited; revocation and suspension are respected',async()=>{
   const {autoApproveWorkspace,autoApprovalEligibility,autoApproveEligibleWorkspaces,AUTOMATIC_APPROVER}=require('../dist/sending/auto-approval');
   const ownerId=(await db.user.findUniqueOrThrow({where:{email:'review-owner@example.test'}})).id;
   const tenant=async(name,{verified=true,phase='ACTIVE',setting={}}={})=>{
    const w=await workspace(setting,name);await db.membership.create({data:{workspaceId:w,userId:ownerId,role:'OWNER'}});
    const domain='auto-'+randomBytes(5).toString('hex')+'.example.test';
    const sd=await db.sendingDomain.create({data:{workspaceId:w,domain,status:verified?'VERIFIED':'PENDING',dnsVerifiedAt:verified?new Date():null,dkimSelector:'resend'}});
    const relay=await db.smtpRelayConnection.create({data:{workspaceId:w,label:'managed',host:'api.resend.com',port:443,tlsMode:'HTTPS',mode:'RESEND',allowedDomains:[domain],providerReference:randomUUID()}});
    await db.managedSendingDomain.create({data:{domain,workspaceId:w,sendingDomainId:sd.id,providerDomainId:randomUUID(),relayId:relay.id,phase}});return w};
   const setting=w=>db.workspaceSendingSetting.findUnique({where:{workspaceId:w}});
   await db.user.update({where:{id:ownerId},data:{emailVerifiedAt:new Date()}});
   const ok=await tenant('Auto ok');
   assert.equal((await autoApprovalEligibility(db,ok)).eligible,true);
   assert.equal(await autoApproveWorkspace(db,ok),true);assert.equal(await autoApproveWorkspace(db,ok),false,'idempotent');
   const row=await setting(ok);assert.ok(row.platformApprovedAt);assert.equal(row.platformApprovedBy,AUTOMATIC_APPROVER);
   const audits=await db.auditEvent.findMany({where:{workspaceId:ok,action:'sending.platform.approved'}});assert.equal(audits.length,1);assert.equal(audits[0].metadata.automatic,true);assert.equal(audits[0].actorUserId,null);
   const view=await good('owner','/workspaces/'+ws+'/sending/settings');assert.equal(view.platformApprovedBy,undefined,'approver stays hidden');
   // Not eligible: domain not verified in Resend yet, ownership not verified, workspace suspended, revoked by a platform administrator.
   assert.equal((await autoApprovalEligibility(db,await tenant('Auto dns',{phase:'DNS_REQUIRED'}))).reason,'NO_VERIFIED_MANAGED_DOMAIN');
   assert.equal((await autoApprovalEligibility(db,await tenant('Auto pending',{verified:false}))).reason,'NO_VERIFIED_MANAGED_DOMAIN');
   const suspended=await tenant('Auto suspended',{setting:{suspended:true,suspendedBy:'PLATFORM',suspensionReason:'COMPLAINT_THRESHOLD'}});
   assert.equal(await autoApproveWorkspace(db,suspended),false);assert.equal((await setting(suspended)).platformApprovedAt,null);
   const revoked=await tenant('Auto revoked');
   await good('admin',`/platform/sending/workspaces/${revoked}/approval`,'POST',{approved:false,reason:'Revoked before approval (QA)'});
   assert.ok((await setting(revoked)).platformApprovalRevokedAt,'revocation recorded even without an earlier approval');
   assert.equal(await autoApproveWorkspace(db,revoked),false,'automatic approval never overrides a revocation');
   await good('admin',`/platform/sending/workspaces/${revoked}/approval`,'POST',{approved:true,reason:'Re-approved (QA)'});
   const back=await setting(revoked);assert.ok(back.platformApprovedAt);assert.equal(back.platformApprovalRevokedAt,null);assert.equal(back.platformApprovedBy,adminId);
   // The owner's email must be verified.
   await db.user.update({where:{id:ownerId},data:{emailVerifiedAt:null}});
   const unverified=await tenant('Auto unverified');assert.equal((await autoApprovalEligibility(db,unverified)).reason,'OWNER_EMAIL_NOT_VERIFIED');
   await db.user.update({where:{id:ownerId},data:{emailVerifiedAt:new Date()}});
   // The background pass approves it once eligible; the global kill switch is never touched.
   await db.platformSendingControl.upsert({where:{id:'global'},create:{id:'global',suspended:true,reason:'QA hold'},update:{suspended:true,reason:'QA hold'}});
   assert.ok(await autoApproveEligibleWorkspaces(db)>=1);assert.ok((await setting(unverified)).platformApprovedAt);
   assert.equal((await db.platformSendingControl.findUnique({where:{id:'global'}})).suspended,true,'automatic approval never lifts the global kill switch');
   await db.platformSendingControl.update({where:{id:'global'},data:{suspended:false,reason:''}});
  });

  await t.test('Shared Resend account allowance: concurrent reservations never exceed the account-wide daily and monthly limits',async()=>{
   const {reserveResendAccountUnit,resendAccountProblems,resendAccountUsage,countResendAccountUnit,accountWindows}=require('../dist/sending/resend-account-limits');
   const env={RESEND_ACCOUNT_DAILY_LIMIT:'5',RESEND_ACCOUNT_MONTHLY_LIMIT:'7'},now=new Date('2026-12-23T12:00:00Z');
   await resetLimits();
   const results=await Promise.all(Array.from({length:12},()=>db.$transaction(tx=>reserveResendAccountUnit(tx,true,now,env))));
   assert.equal(results.filter(Boolean).length,5,'exactly the daily allowance, across concurrent workers');
   const used=await resendAccountUsage(db,now,env);assert.deepEqual(used.used,{day:5,month:5});assert.equal(used.remaining,0);
   assert.deepEqual(await resendAccountProblems(db,true,now,env),['RESEND_ACCOUNT_DAILY_LIMIT_REACHED']);
   // The next UTC day starts at zero, but the month allowance (7) still caps it.
   const tomorrow=new Date('2026-12-24T00:00:01Z');
   const next=await Promise.all(Array.from({length:6},()=>db.$transaction(tx=>reserveResendAccountUnit(tx,true,tomorrow,env))));
   assert.equal(next.filter(Boolean).length,2,'month allowance shared across days');
   assert.deepEqual(await resendAccountProblems(db,true,tomorrow,env),['RESEND_ACCOUNT_MONTHLY_LIMIT_REACHED']);
   const w=accountWindows(tomorrow);assert.equal((await db.sendRateBucket.findUnique({where:{key:w.day.key}})).count,2,'a refused month reservation gives its day unit back');
   // Account emails are counted (never refused); limits unset fail closed only when billing is enforced.
   await countResendAccountUnit(db,tomorrow);assert.equal((await db.sendRateBucket.findUnique({where:{key:w.month.key}})).count,8);
   assert.deepEqual(await resendAccountProblems(db,true,now,{}),['RESEND_ACCOUNT_LIMITS_NOT_CONFIGURED']);
   assert.deepEqual(await resendAccountProblems(db,false,now,{}),[]);
   assert.equal(await db.$transaction(tx=>reserveResendAccountUnit(tx,true,now,{})),false);
   await resetLimits();
  });

  await t.test('M3: webhook limits are isolated per provider route and cannot be bypassed with forwarded headers',async()=>{
   const hook=(provider,headers={},body='[]')=>request('',`/webhooks/email-provider/${provider}?relayId=${randomUUID()}`,'POST',body,headers);
   const xff=(...hops)=>({'X-Forwarded-For':hops.join(', ')});
   try{
    // One trusted proxy: the client key is the address that proxy appended; entries further left are ignored.
    configureProxyTrust(express,{AUTH_TRUST_PROXY_HOPS:'1'});controller.webhookLimiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'20'});
    for(let i=0;i<10;i++){const r=await hook('sendgrid',xff('203.0.113.'+i,'198.51.100.7'));assert.notEqual(r.status,429,'request '+i);assert.ok([400,403].includes(r.status),String(r.status))}
    const spoofed=await hook('sendgrid',xff('192.0.2.200','198.51.100.7'));assert.equal(spoofed.status,429,'changing the spoofable left-hand entry does not create a new client');assert.ok(Number(spoofed.headers.get('retry-after'))>=1);
    // Distinct real clients share the provider budget (20): 10 more are admitted, then the provider is closed.
    for(let i=0;i<10;i++)assert.notEqual((await hook('sendgrid',xff('198.51.100.'+(20+i)))).status,429);
    assert.equal((await hook('sendgrid',xff('198.51.100.99'))).status,429,'shared per-provider limit');
    // Other providers keep their own budgets, including the real "signed" route; junk route names cannot drain them.
    for(const p of ['resend','signed','resend-managed'])assert.notEqual((await hook(p,xff('198.51.100.50'))).status,429,p);
    for(let i=0;i<20;i++)await hook('made-up-'+i,xff('198.51.100.'+(60+i)));
    assert.equal((await hook('another-made-up',xff('198.51.100.90'))).status,429,'unknown names share one bucket');
    assert.notEqual((await hook('signed',xff('198.51.100.91'))).status,429,'the real signed route is unaffected');

    // No trusted proxy (the default): forwarded headers are ignored entirely; every request keys on the socket.
    configureProxyTrust(express,{});controller.webhookLimiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'100'});
    for(let i=0;i<10;i++)assert.notEqual((await hook('resend',xff('198.51.100.'+i))).status,429);
    assert.equal((await hook('resend',xff('198.51.100.200'))).status,429,'a spoofed X-Forwarded-For cannot pick a new key when no proxy is trusted');

    // Managed route: once junk has used up the unauthenticated budget, a validly signed event is still admitted.
    const secret='whsec_'+Buffer.alloc(32,4).toString('base64');await recordSharedWebhook(db,randomUUID(),secret);resetManagedSecretCache();
    controller.webhookLimiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'1000',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'10'});
    const raw=JSON.stringify({type:'email.sent',created_at:new Date().toISOString(),data:{tags:{campaignos_purpose:'sender_confirmation'}}});
    const signed=()=>{const id='msg_'+randomUUID(),ts=String(Math.floor(Date.now()/1000));return {'svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+ts+'.'+raw).digest('base64')}};
    for(let i=0;i<10;i++)assert.notEqual((await hook('resend-managed',{'svix-id':'x','svix-timestamp':'1','svix-signature':'v1,junk'},raw)).status,429);
    assert.equal((await hook('resend-managed',{'svix-id':'x','svix-timestamp':'1','svix-signature':'v1,junk'},raw)).status,429,'junk is limited');
    for(let i=0;i<3;i++){const r=await hook('resend-managed',signed(),raw);assert.notEqual(r.status,429,'a genuine signed event is never starved by junk');assert.ok(r.status<500,JSON.stringify(r.data))}
    assert.equal(controller.webhookLimiter.pending('resend-managed'),10,'signed events never consumed the unauthenticated budget');
   }finally{configureProxyTrust(express,{});controller.webhookLimiter=new WebhookRateLimiter();resetManagedSecretCache();}
  });
 }finally{await app.close();}
});
