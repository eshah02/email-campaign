// Real PostgreSQL tests restricted to the disposable launch database.
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {PrismaClient}=require('@prisma/client'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{AuthService}=require('../dist/auth/auth.service');
const c=require('../dist/auth/crypto');
test('auth completion persistence in isolated PostgreSQL',{timeout:180000},async t=>{
  const url=new URL(process.env.DATABASE_URL);
  assert.match(url.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);assert.equal(url.hostname,'127.0.0.1');
  assert.match(url.searchParams.get('schema')||'',/^(?:campaignos_auth75|rehearsal_completion)_\d+$/,'Persistence fixtures require a separate QA schema; public is protected');
  const db=new PrismaClient(),req={headers:{},ip:'127.0.0.1'},res={clearCookie(){},cookie(){}};
  Object.assign(process.env,{AUTH_EMAIL_MODE:'resend',AUTH_EMAIL_DELIVERY_ENABLED:'true',AUTH_EMAIL_API_KEY:'synthetic-mocked-provider',AUTH_EMAIL_FROM:'security@example.test'});
  async function fixture(kind='RESET'){
    await db.authMail.updateMany({where:{state:{in:['PENDING','RUNNING']}},data:{state:'DONE'}});
    const user=await db.user.create({data:{email:crypto.randomUUID()+'@example.test',passwordHash:await c.hashPassword('Original isolated passphrase'),emailVerifiedAt:new Date()}});
    const mail=new TransactionalEmail(db),auth=new AuthService(db,mail),job=await mail.enqueue(db,user.id,kind);
    // These cases exercise delivery/retries after a job is due. Do not depend
    // on database/client clock rounding when ticking immediately after enqueue.
    await db.authMail.update({where:{id:job.id},data:{nextAttemptAt:new Date(0)}});
    return{user,mail,auth,job};
  }
  const due=job=>db.authMail.update({where:{id:job.id},data:{nextAttemptAt:new Date(0)}});
  try{
    assert.equal((await db.$queryRawUnsafe('SELECT current_database() AS name'))[0].name,process.env.CAMPAIGNOS_ISOLATED_DATABASE);
    await t.test('future jobs wait until due without creating a token or provider request',async()=>{
      const {mail,job,user}=await fixture();let calls=0;
      mail.fetcher=async()=>{calls++;return Response.json({id:'mock-scheduled'});};
      await db.authMail.update({where:{id:job.id},data:{nextAttemptAt:new Date(Date.now()+60000)}});
      await mail.tick();assert.equal(calls,0);assert.equal(await db.authToken.count({where:{userId:user.id}}),0);
      assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'PENDING');
      await due(job);await mail.tick();assert.equal(calls,1);assert.equal(await db.authToken.count({where:{userId:user.id}}),1);
      assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'DONE');
    });
    await t.test('accepted timeout restart uses one encrypted payload, token and provider key',async()=>{
      const {user,mail,job}=await fixture();const accepted=new Map();let count=0;
      const provider=async(_url,options)=>{const key=options.headers['Idempotency-Key'];if(!accepted.has(key)){accepted.set(key,options.body);count++;throw Error('accepted but response lost');}assert.equal(options.body,accepted.get(key));return Response.json({id:'mock-provider'});};
      mail.fetcher=provider;await mail.tick();const token=await db.authToken.findFirstOrThrow({where:{userId:user.id}}),envelope=await db.authMailEnvelope.findUniqueOrThrow({where:{jobId:job.id}});
      assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'PENDING');assert.doesNotMatch(envelope.payloadCiphertext,/#token=|example.test/);
      await due(job);const restarted=new TransactionalEmail(db);restarted.fetcher=provider;await restarted.tick();assert.equal(count,1);assert.equal(await db.authToken.count({where:{userId:user.id}}),1);
      const payload=JSON.parse(accepted.get('campaignos-auth/'+job.id));assert.equal(c.digest(payload.text.match(/#token=([\w-]{43})/)[1]),token.tokenHash);assert.equal((await db.authToken.findUniqueOrThrow({where:{id:token.id}})).consumedAt,null);assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'DONE');
    });
    await t.test('concurrent workers and reclaimed lease share one persisted envelope',async()=>{
      const {user,mail,job}=await fixture('VERIFY');await db.user.update({where:{id:user.id},data:{emailVerifiedAt:null}});
      let enter,release,body,key;const entered=new Promise(r=>enter=r),waiting=new Promise(r=>release=r);
      mail.fetcher=async(_url,options)=>{body=options.body;key=options.headers['Idempotency-Key'];enter();await waiting;return Response.json({id:'mock-once'});};
      const running=mail.tick();await entered;
      const other=new TransactionalEmail(db);let calls=0;other.fetcher=async(_url,options)=>{calls++;assert.equal(options.body,body);assert.equal(options.headers['Idempotency-Key'],key);return Response.json({id:'mock-once'});};
      await other.tick();assert.equal(calls,0);await db.authMail.update({where:{id:job.id},data:{leaseUntil:new Date(0)}});await other.tick();release();await running;
      assert.equal(calls,1);assert.equal(await db.authMailEnvelope.count({where:{jobId:job.id}}),1);assert.equal(await db.authToken.count({where:{userId:user.id}}),1);assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).attempts,2);
      const resend=await mail.enqueue(db,user.id,'VERIFY');await due(resend);mail.fetcher=async()=>Response.json({id:'mock-resend'});await mail.tick();assert.equal(await db.authToken.count({where:{userId:user.id,consumedAt:null}}),2);
    });
    await t.test('permanent provider failure and exhausted ambiguity persist terminal states',async()=>{
      for(const status of [400,409,429]){const {mail,job}=await fixture();mail.fetcher=async()=>new Response(null,{status,headers:{'Retry-After':'120'}});await mail.tick();const row=await db.authMail.findUniqueOrThrow({where:{id:job.id}});assert.equal(row.state,status===400?'FAILED':status===409?'UNCERTAIN':'PENDING');if(status===429)assert.ok(row.nextAttemptAt>Date.now()+110000);}
      const {mail,job,user}=await fixture();mail.fetcher=async()=>{throw Error('mock timeout');};for(let n=0;n<3;n++){await due(job);await mail.tick();}assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'UNCERTAIN');assert.equal(await db.authToken.count({where:{userId:user.id}}),1);
    });
    await t.test('envelope preparation failure rolls back the token before submission',async()=>{
      const {mail,job,user}=await fixture();const failing=new Proxy(db,{get(target,key){if(key==='$transaction')return action=>db.$transaction(tx=>action(new Proxy(tx,{get(model,k){if(k==='authMailEnvelope')return{create:async()=>{throw Error('injected storage failure');}};return model[k];}})));return target[key];}});
      const worker=new TransactionalEmail(failing);let calls=0;worker.fetcher=async()=>{calls++;return Response.json({id:'never'});};await worker.tick();assert.equal(calls,0);assert.equal(await db.authToken.count({where:{userId:user.id}}),0);assert.equal(await db.authMailEnvelope.count({where:{jobId:job.id}}),0);
    });
    await t.test('password change verifies current password, rejects reuse, revokes sessions and keeps hashed history',async()=>{
      const {auth,user}=await fixture(),actor={sub:user.id,sid:'synthetic'};
      await db.authSession.create({data:{userId:user.id,tokenHash:c.digest(crypto.randomUUID()),authVersion:0,expiresAt:new Date(Date.now()+3600000),userAgent:'isolated-test'}});
      const body={currentPassword:'Original isolated passphrase',newPassword:'Next isolated security passphrase',confirmPassword:'Next isolated security passphrase'};
      await assert.rejects(auth.changePassword(req,actor,{...body,currentPassword:'wrong'},res));await assert.rejects(auth.changePassword(req,actor,{...body,confirmPassword:'mismatch'},res));
      await auth.changePassword(req,actor,body,res);assert.equal(await db.authSession.count({where:{userId:user.id,revokedAt:null}}),0);
      const current=await db.user.findUniqueOrThrow({where:{id:user.id}}),history=await db.authPasswordHistory.findFirstOrThrow({where:{userId:user.id}});assert.notEqual(history.passwordHash,body.currentPassword);assert.ok(await c.checkPassword(body.currentPassword,history.passwordHash));await assert.rejects(auth.assertNewPassword(db,current,body.newPassword));await assert.rejects(auth.assertNewPassword(db,current,body.currentPassword));
    });
    await t.test('login activity is scoped, bounded and redacts identity fields',async()=>{
      const {auth,user}=await fixture();await db.authSecurityEvent.createMany({data:[{userId:user.id,kind:'LOGIN_SUCCEEDED'},{subjectHash:c.digest(user.email),kind:'LOGIN_FAILED'},{subjectHash:c.digest('different@example.test'),kind:'LOGIN_FAILED'}]});
      const activity=await auth.activity({sub:user.id});assert.equal(activity.events.length,2);for(const row of activity.events)assert.deepEqual(Object.keys(row).sort(),['createdAt','id','kind']);
    });
    await t.test('workspace MFA owner policy grace, tenant scope and recovery safeguards persist',async()=>{
      const {auth,user}=await fixture(),actor={sub:user.id,sid:'synthetic'},secret=c.base32(crypto.randomBytes(20));
      const workspace=await db.workspace.create({data:{name:'Isolated policy',slug:crypto.randomUUID()}});await db.membership.create({data:{workspaceId:workspace.id,userId:user.id,role:'OWNER'}});
      await db.user.update({where:{id:user.id},data:{mfaEnabledAt:new Date(),mfaSecret:c.encryptMfa(user.id,secret)}});
      const codes=Array.from({length:4},()=>crypto.randomBytes(10).toString('hex'));await db.authRecoveryCode.createMany({data:codes.map(code=>({userId:user.id,codeHash:c.recoveryHash(user.id,code)}))});
      await assert.rejects(auth.workspacePolicy({sub:'outsider'},workspace.id));
      const policy=await auth.setWorkspacePolicy(req,actor,workspace.id,{requireMfa:true,password:'Original isolated passphrase',code:codes[0]});assert.ok(policy.enforceAfter>Date.now()+6*86400000);
      await assert.rejects(auth.mfaChange(req,actor,{password:'Original isolated passphrase',code:codes[1]},'disable',res));assert.equal((await db.authRecoveryCode.findUniqueOrThrow({where:{codeHash:c.recoveryHash(user.id,codes[1])}})).consumedAt,null);
      const member=await db.user.create({data:{email:crypto.randomUUID()+'@example.test',passwordHash:user.passwordHash}});await db.membership.create({data:{workspaceId:workspace.id,userId:member.id,role:'ANALYST'}});
      await auth.enforceWorkspace({sub:member.id},workspace.id);await db.workspaceAuthPolicy.update({where:{workspaceId:workspace.id},data:{enforceAfter:new Date(0)}});await assert.rejects(auth.enforceWorkspace({sub:member.id},workspace.id));
      await auth.setWorkspacePolicy(req,actor,workspace.id,{requireMfa:false,password:'Original isolated passphrase',code:codes[1]});await auth.enforceWorkspace({sub:member.id},workspace.id);await auth.mfaChange(req,actor,{password:'Original isolated passphrase',code:codes[2]},'disable',res);
    });
    await t.test('new foreign keys and unique envelope constraints are enforced',async()=>{
      await assert.rejects(db.authMailEnvelope.create({data:{jobId:'absent-job',payloadCiphertext:'synthetic',expiresAt:new Date()}}),e=>e.code==='P2003');
      await assert.rejects(db.authPasswordHistory.create({data:{userId:'absent-user',passwordHash:'synthetic'}}),e=>e.code==='P2003');
      await assert.rejects(db.workspaceAuthPolicy.create({data:{workspaceId:'absent-workspace'}}),e=>e.code==='P2003');
      const {mail,job}=await fixture();mail.fetcher=async()=>Response.json({id:'mock'});await mail.tick();const envelope=await db.authMailEnvelope.findUniqueOrThrow({where:{jobId:job.id}});await assert.rejects(db.authMailEnvelope.create({data:{jobId:job.id,payloadCiphertext:envelope.payloadCiphertext,expiresAt:new Date()}}),e=>e.code==='P2002');await assert.rejects(db.authMail.delete({where:{id:job.id}}),e=>e.code==='P2003'||/23001/.test(e.message));
    });
  }finally{await db.$disconnect();}
});
