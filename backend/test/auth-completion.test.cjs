const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {memoryDatabase}=require('./auth-memory.cjs');
const {TransactionalEmail}=require('../dist/auth/transactional-email');
const {AuthService}=require('../dist/auth/auth.service');
const c=require('../dist/auth/crypto'),sealed=require('../dist/auth/security-settings');
async function settings(action){const saved={...process.env};try{Object.assign(process.env,{NODE_ENV:'test',APP_ORIGIN:'https://app.example.test',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_MODE:'resend',AUTH_EMAIL_DELIVERY_ENABLED:'true',AUTH_EMAIL_API_KEY:'synthetic-not-a-provider-key',AUTH_EMAIL_FROM:'security@example.test',AUTH_EMAIL_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'test',AUTH_MFA_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'test',JWT_SECRET:crypto.randomBytes(40).toString('hex')});await action();}finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}}
async function fixture(kind='RESET'){const db=memoryDatabase(),user=await db.user.create({data:{email:'synthetic@example.test',passwordHash:await c.hashPassword('Original fixture passphrase'),emailVerifiedAt:new Date()}});const mail=new TransactionalEmail(db),auth=new AuthService(db,mail);const job=await mail.enqueue(db,user.id,kind);return{db,user,mail,auth,job};}
const due=db=>{for(const row of db.rows('authMail'))row.nextAttemptAt=new Date(0);};
test('accepted timeout retries after process restart keep identical provider key/payload and working link',()=>settings(async()=>{
  const {db,mail,job}=await fixture();let accepted=0;const seen=new Map();
  const provider=async(_url,options)=>{const key=options.headers['Idempotency-Key'];if(!seen.has(key)){seen.set(key,options.body);accepted++;throw Error('ambiguous timeout after accepted');}assert.equal(options.body,seen.get(key));return Response.json({id:'provider-fixture'});};
  mail.fetcher=provider;await mail.tick();assert.equal(db.rows('authMail')[0].state,'PENDING');const token=db.rows('authToken')[0];
  const envelope=db.rows('authMailEnvelope')[0];assert.ok(!envelope.payloadCiphertext.includes('#token='));
  process.env.AUTH_EMAIL_FROM='changed@example.test';due(db);const restarted=new TransactionalEmail(db);restarted.fetcher=provider;await restarted.tick();
  assert.equal(accepted,1);assert.equal(db.rows('authToken').length,1);assert.equal(token.consumedAt,null);assert.equal(db.rows('authMail')[0].state,'DONE');assert.equal(envelope.providerMessageId,'provider-fixture');
  const payload=JSON.parse(seen.get('campaignos-auth/'+job.id)),raw=payload.text.match(/#token=([\w-]{43})/)[1];assert.equal(c.digest(raw),token.tokenHash);assert.equal(payload.from,'security@example.test');
}));
test('concurrent stale lease retries share one envelope/token and cannot overwrite a newer completion',()=>settings(async()=>{
  const {db,mail}=await fixture();let release,entered;const started=new Promise(resolve=>{entered=resolve;}),waiting=new Promise(resolve=>{release=resolve;});let accepted=0,firstBody,key;
  mail.fetcher=async(_url,options)=>{accepted++;firstBody=options.body;key=options.headers['Idempotency-Key'];entered();await waiting;return Response.json({id:'one'});};
  const first=mail.tick();await started;db.rows('authMail')[0].leaseUntil=new Date(0);
  const other=new TransactionalEmail(db);other.fetcher=async(_url,options)=>{assert.equal(options.body,firstBody);assert.equal(options.headers['Idempotency-Key'],key);return Response.json({id:'one'});};await other.tick();release();await first;
  assert.equal(accepted,1);assert.equal(db.rows('authToken').length,1);assert.equal(db.rows('authMailEnvelope').length,1);assert.equal(db.rows('authMail')[0].attempts,2);assert.equal(db.rows('authMail')[0].state,'DONE');
}));
test('verification and security messages reuse persisted payloads (a retry mints no new link); another resend replaces the earlier link',()=>settings(async()=>{
  for(const kind of ['VERIFY','SECURITY']){
    const {db,mail,user}=await fixture(kind);if(kind==='VERIFY')db.rows('user')[0].emailVerifiedAt=null;
    const bodies=[];mail.fetcher=async(_url,options)=>{bodies.push(options.body);if(bodies.length===1)throw Error('network');return Response.json({id:'fixture'});};
    await mail.tick();due(db);await mail.tick();assert.equal(bodies[0],bodies[1]);
    if(kind==='VERIFY'){const old=db.rows('authToken')[0];await mail.enqueue(db,user.id,'VERIFY');await mail.tick();assert.equal(db.rows('authToken').length,2);assert.ok(old.consumedAt);assert.equal(db.rows('authToken')[1].consumedAt,null);}
  }
}));
test('permanent errors stop, rate limits respect retry-after, ambiguity is terminal after three attempts',()=>settings(async()=>{
  for(const status of [400,401,409]){const {db,mail}=await fixture();mail.fetcher=async()=>new Response('never logged',{status});await mail.tick();assert.equal(db.rows('authMail')[0].state,status===409?'UNCERTAIN':'FAILED');}
  const {db,mail}=await fixture();mail.fetcher=async()=>new Response(null,{status:429,headers:{'Retry-After':'120'}});await mail.tick();assert.ok(db.rows('authMail')[0].nextAttemptAt>Date.now()+110000);
  mail.fetcher=async()=>{throw Error('timeout');};for(let n=0;n<2;n++){due(db);await mail.tick();}assert.equal(db.rows('authMail')[0].state,'UNCERTAIN');assert.equal(db.rows('authToken').length,1);
  due(db);await mail.tick();assert.equal(db.rows('authMail')[0].attempts,3);
}));
test('expired ambiguity never resends beyond deduplication window and preparation failures roll back tokens',()=>settings(async()=>{
  const {db,mail}=await fixture('SECURITY');db.rows('authMail')[0].createdAt=new Date(Date.now()-24*3600000);db.rows('authMail')[0].attempts=1;
  mail.fetcher=async()=>{throw Error('Must not call provider');};await mail.tick();assert.equal(db.rows('authMail')[0].state,'UNCERTAIN');assert.equal(db.rows('authMailEnvelope').length,0);
  const f=await fixture();f.db.authMailEnvelope.create=async()=>{throw Error('write failed');};let sent=0;f.mail.fetcher=async()=>{sent++;return Response.json({id:'bad'});};await f.mail.tick();assert.equal(sent,0);assert.equal(f.db.rows('authToken').length,0);
}));
test('outbox encryption rejects wrong job/tampering; missing keys/extensions fail closed without DB access',()=>settings(async()=>{
  const encrypted=sealed.sealMail('job',{private:'one-time-token'});assert.deepEqual(sealed.openMail('job',encrypted),{private:'one-time-token'});assert.throws(()=>sealed.openMail('other',encrypted));assert.throws(()=>sealed.openMail('job',encrypted.slice(0,-2)+'zz'));
  const mail=new TransactionalEmail(new Proxy({},{get(){throw Error('Database forbidden');}}));delete process.env.AUTH_EMAIL_KEYS;assert.equal(mail.mode(),'off');await mail.tick();
  process.env.AUTH_SECURITY_EXTENSIONS_ENABLED='false';const auth=new AuthService({},mail);await auth.assertExtensionsReady();await auth.enforceWorkspace({sub:'x'},'workspace');
}));
test('provider acceptance followed by metadata failure retries the same logical message safely',()=>settings(async()=>{
  const {db,mail}=await fixture();const original=db.authMailEnvelope.update;let calls=0;
  db.authMailEnvelope.update=async args=>{if(++calls===1)throw Error('metadata write unavailable');return original(args);};
  const bodies=[];mail.fetcher=async(_url,options)=>{bodies.push(options.body);return Response.json({id:'accepted-once'});};
  await mail.tick();assert.equal(db.rows('authMail')[0].state,'PENDING');due(db);await mail.tick();assert.equal(db.rows('authMail')[0].state,'DONE');assert.equal(bodies[0],bodies[1]);assert.equal(db.rows('authToken').length,1);
}));
test('legacy attempted jobs without an envelope are quarantined without creating a new link or provider request',()=>settings(async()=>{
  const {db,mail}=await fixture();db.rows('authMail')[0].attempts=1;let calls=0;mail.fetcher=async()=>{calls++;return Response.json({id:'must-not-send'});};await mail.tick();assert.equal(calls,0);assert.equal(db.rows('authMail')[0].state,'UNCERTAIN');assert.equal(db.rows('authToken').length,0);
}));
test('change password checks current password, confirmation and history; revokes all sessions and tokens atomically',()=>settings(async()=>{
  const {db,user,auth}=await fixture();const actor={sub:user.id,sid:'session'},req={headers:{},ip:'127.0.0.1'},res={clearCookie(){}};
  await db.authSession.create({data:{userId:user.id}});await db.authToken.create({data:{userId:user.id,purpose:'RESET'}});
  const body={currentPassword:'Original fixture passphrase',newPassword:'New fixture passphrase',confirmPassword:'New fixture passphrase'};
  await assert.rejects(auth.changePassword(req,actor,{...body,currentPassword:'wrong'},res));await assert.rejects(auth.changePassword(req,actor,{...body,confirmPassword:'mismatch'},res));
  await auth.changePassword(req,actor,body,res);assert.ok(await c.checkPassword(body.newPassword,db.rows('user')[0].passwordHash));assert.equal(db.rows('authPasswordHistory').length,1);assert.ok(db.rows('authSession')[0].revokedAt);assert.ok(db.rows('authToken')[0].consumedAt);
  await assert.rejects(auth.assertNewPassword(db,db.rows('user')[0],body.newPassword));await assert.rejects(auth.assertNewPassword(db,db.rows('user')[0],'Original fixture passphrase'));
}));
test('activity scopes failures to the account, excludes old events and returns no identity/subject fields',()=>settings(async()=>{
  const {db,user,auth}=await fixture();await db.authSecurityEvent.create({data:{kind:'LOGIN_SUCCEEDED',userId:user.id}});await db.authSecurityEvent.create({data:{kind:'LOGIN_FAILED',subjectHash:c.digest(user.email)}});await db.authSecurityEvent.create({data:{kind:'LOGIN_FAILED',subjectHash:c.digest('other@example.test')}});await db.authSecurityEvent.create({data:{kind:'LOGIN_SUCCEEDED',userId:user.id,createdAt:new Date(0)}});
  const result=await auth.activity({sub:user.id});assert.equal(result.events.length,2);for(const row of result.events)assert.deepEqual(Object.keys(row).sort(),['createdAt','id','kind']);
}));
test('workspace MFA enforcement is opt-in, waits for grace and leaves account recovery available',()=>settings(async()=>{
  const {db,user,auth}=await fixture();await auth.enforceWorkspace({sub:user.id},'w');await db.workspaceAuthPolicy.create({data:{workspaceId:'w',requireMfa:true,enforceAfter:new Date(Date.now()+86400000)}});await auth.enforceWorkspace({sub:user.id},'w');db.rows('workspaceAuthPolicy')[0].enforceAfter=new Date(0);await assert.rejects(auth.enforceWorkspace({sub:user.id},'w'));db.rows('user')[0].mfaEnabledAt=new Date();await auth.enforceWorkspace({sub:user.id},'w');
}));
test('workspace policy requires owner reauthentication, protects unenrolled owners and blocks MFA disable until policy recovery',()=>settings(async()=>{
  const {db,user,auth}=await fixture();const req={headers:{},ip:'127.0.0.1'},actor={sub:user.id,sid:'s'};
  db.rows('user')[0].mfaEnabledAt=new Date();db.rows('user')[0].mfaSecret=c.encryptMfa(user.id,c.base32(crypto.randomBytes(20)));
  await db.membership.create({data:{workspaceId:'w',userId:user.id,status:'ACTIVE',role:'OWNER'}});
  const codes=['1234567890abcdef0001','1234567890abcdef0002','1234567890abcdef0003'];
  for(const code of codes)await db.authRecoveryCode.create({data:{userId:user.id,codeHash:c.recoveryHash(user.id,code)}});
  await assert.rejects(auth.workspacePolicy({sub:'outsider'},'w'));
  await assert.rejects(auth.setWorkspacePolicy(req,actor,'w',{requireMfa:true,password:'wrong',code:codes[0]}));
  await db.membership.create({data:{workspaceId:'w',userId:'unenrolled',status:'ACTIVE',role:'OWNER'}});await db.user.create({data:{id:'unenrolled',email:'other@example.test'}});
  await assert.rejects(auth.setWorkspacePolicy(req,actor,'w',{requireMfa:true,password:'Original fixture passphrase',code:codes[0]}));
  db.rows('membership')[1].role='ADMIN';
  const enabled=await auth.setWorkspacePolicy(req,actor,'w',{requireMfa:true,password:'Original fixture passphrase',code:codes[0]});assert.ok(enabled.enforceAfter>Date.now()+6*86400000);
  await assert.rejects(auth.mfaChange(req,actor,{password:'Original fixture passphrase',code:codes[1]},'disable',{cookie(){}}));assert.equal(db.rows('authRecoveryCode')[1].consumedAt,null);
  await auth.setWorkspacePolicy(req,actor,'w',{requireMfa:false,password:'Original fixture passphrase',code:codes[1]});
  await auth.mfaChange(req,actor,{password:'Original fixture passphrase',code:codes[2]},'disable',{cookie(){}});assert.equal(db.rows('user')[0].mfaEnabledAt,null);
}));
test('patched CLI temp-file dependency creates and cleans an editor fixture using D: temp',()=>{
  const {ExternalEditor}=require('external-editor');const editor=new ExternalEditor('synthetic fixture',{prefix:'campaignos-qa-'});assert.equal(editor.text,'synthetic fixture');editor.cleanup();
});
test('password hashing bounds concurrent memory work and rejects overflow with temporary errors',async()=>{
  const results=await Promise.allSettled(Array.from({length:20},()=>c.hashPassword('Synthetic bounded worker passphrase')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,18);
  for(const r of results.filter(r=>r.status==='rejected'))assert.equal(r.reason.getStatus(),503);
});
test('workspace MFA guard covers Express case/URL decoding and excludes account-recovery routes',async()=>{
  const {AuthGuard}=require('../dist/auth/auth.guard'),{setAuthenticated}=require('../dist/auth/request-security');
  const seen=[];const guard=new AuthGuard({authenticate:async req=>setAuthenticated(req,{sub:'fixture',sid:'session'}),enforceWorkspace:async(_actor,id)=>{seen.push(id);throw Error('MFA required');}});
  for(const path of ['/api/workspaces/workspace/contacts','/API/WORKSPACES/%77orkspace/contacts']){
    const req={path,method:'GET',headers:{}};await assert.rejects(guard.canActivate({switchToHttp:()=>({getRequest:()=>req,getResponse:()=>({setHeader(){}})})}),/MFA required/);
  }assert.deepEqual(seen,['workspace','workspace']);
  const req={path:'/api/auth/me',method:'GET',headers:{}};assert.equal(await guard.canActivate({switchToHttp:()=>({getRequest:()=>req,getResponse:()=>({setHeader(){}})})}),true);
});
test('login throttling adds progressive delay, expires temporary buckets and audits hashed subjects',()=>settings(async()=>{
  const {db,auth}=await fixture(),start=Date.now();
  for(let i=0;i<6;i++)await auth.limit('login:subject:fixture@example.test',6,900000,true);
  assert.ok(Date.now()-start>=600);
  await assert.rejects(auth.limit('login:subject:fixture@example.test',6,900000,true),error=>error.getStatus()===429);
  assert.ok(db.rows('authSecurityEvent').some(event=>event.kind==='AUTH_THROTTLED'));assert.doesNotMatch(db.rows('authRateBucket')[0].id,/fixture/);
  db.rows('authRateBucket')[0].expiresAt=new Date(0);await auth.limit('login:subject:fixture@example.test',6,900000,true);assert.equal(db.rows('authRateBucket')[0].count,1);
}));
test('external-account ownership verification cannot be bypassed using case-insensitive Express routes',async()=>{
  const {AuthGuard}=require('../dist/auth/auth.guard'),{setAuthenticated}=require('../dist/auth/request-security');
  let verified=false;
  const guard=new AuthGuard({authenticate:async req=>setAuthenticated(req,{sub:'fixture',sid:'session'}),enforceWorkspace:async()=>{},db:{user:{findUnique:async()=>({emailVerifiedAt:verified?new Date():null})}}});
  for(const path of ['/api/workspaces/w/integrations/google/connect','/API/WORKSPACES/w/INTEGRATIONS/GOOGLE/id/RECONNECT','/API/WORKSPACES/w/DELIVERABILITY/POSTMASTER/domain/CONNECT']){
    const req={path,method:'POST',headers:{}};const ctx={switchToHttp:()=>({getRequest:()=>req,getResponse:()=>({setHeader(){}})})};
    await assert.rejects(guard.canActivate(ctx),error=>error.getStatus()===403);verified=true;assert.equal(await guard.canActivate(ctx),true);verified=false;
  }
});
