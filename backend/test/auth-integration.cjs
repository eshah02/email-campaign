// Reviewed local-only integration. Retains a new QA schema; never resets/deletes a schema or record.
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
test('Milestone 7.5 local PostgreSQL auth, security and tenant integration',{timeout:240000},async t=>{
  if(process.env.AUTH_QA_SCHEMA_MIGRATIONS_APPROVED!=='true')throw Error('Separate approval required before creating a QA schema and applying migrations');
  const disposable=process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?require('./disposable-postgres-guard.cjs').verify():null;
  if(!disposable)process.loadEnvFile(path.join(__dirname,'../.env'));
  const url=new URL(process.env.DATABASE_URL);
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.searchParams.get('schema')&&url.searchParams.get('schema')!=='public')throw Error('Only an explicitly local public database may host a new QA schema');
  const admin=new PrismaClient();
  const storage=await admin.$queryRaw`SELECT current_setting('data_directory') AS directory`;
  if(disposable)assert.equal(storage[0].directory.replaceAll('\\','/').toLowerCase(),disposable.directory.replaceAll('\\','/').toLowerCase());
  else assert.match(storage[0].directory.replaceAll('\\','/'),/^D:\/PostgreSQL\/18\/data$/i);
  const before=await Promise.all([admin.user.count(),admin.workspace.count(),admin.membership.count(),admin.contact.count(),admin.campaign.count()]);
  const schema='campaignos_auth75_'+Date.now();assert.match(schema,/^campaignos_auth75_\d+$/);
  Object.assign(process.env,{AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_KEYS:JSON.stringify({qa:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'qa',VERIFY_SMTP_ENABLED:'false'});
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  url.searchParams.set('schema',schema);process.env.DATABASE_URL=url.href;
  Object.assign(process.env,{NODE_ENV:'test',APP_ORIGIN:'http://localhost:3000',JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_REGISTRATION_MODE:'open',AUTH_EMAIL_MODE:'capture',AUTH_EMAIL_CAPTURE_ENABLED:'true',AUTH_EMAIL_DELIVERY_ENABLED:'false',AUTH_MFA_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'test',ENABLE_CAMPAIGN_SENDING:'false',ENABLE_SMTP_PROBING:'false',SMTP_PROBING_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false',GOOGLE_GMAIL_SENDING_ENABLED:'false',ENABLE_ENGAGEMENT_TRACKING:'false',ENABLE_POSTMASTER:'false'});
  const migrated=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',timeout:60000});
  assert.equal(migrated.status,0,'Reviewed migrations must apply in the new local QA schema');
  const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{AuthService}=require('../dist/auth/auth.service'),{bodyParsers}=require('../dist/http-parsers'),{totp}=require('../dist/auth/crypto');
  const app=await NestFactory.create(AppModule,{logger:false,bodyParser:false});app.use(bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');
  const base=await app.getUrl(),db=app.get(Database),mail=app.get(TransactionalEmail),auth=app.get(AuthService);mail.onModuleDestroy();
  const cookies={};let secret='  Unique test account password  ',owner,other,workspace,otherWorkspace,recoveryCodes=[],mfaSecret;
  t.afterEach(async()=>{await db.authRateBucket.updateMany({data:{expiresAt:new Date(Date.now()-1000)}});});
  async function request(actor,route,method='GET',body,extra={}){const res=await fetch(base+'/api'+route,{method,headers:{'Content-Type':'application/json',Origin:'http://localhost:3000',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});const cookie=res.headers.get('set-cookie');if(cookie)cookies[actor]=cookie.split(';')[0];return{status:res.status,data:await res.json(),headers:res.headers};}
  async function good(actor,route,method='GET',body){const r=await request(actor,route,method,body);assert.ok(r.status<300,`Expected success for ${method} ${route}: ${r.status}`);return r.data;}
  async function delivery(address,kind){const count=mail.captures.length;for(let i=0;i<20;i++){await mail.tick();const item=mail.captures.slice(count).find(item=>item.to===address&&item.text.includes('/auth/'+kind));if(item){const match=item.text.match(/#token=([A-Za-z0-9_-]{43})/);assert.ok(match);return match[1];}}throw Error('Expected a local capture, not external delivery');}
  try{
    await t.test('registration default/review gates, validation and no premature session',async()=>{
      process.env.AUTH_REGISTRATION_MODE='closed';assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret})).status,403);
      process.env.AUTH_REGISTRATION_MODE='open';assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:'short'})).status,400);
      process.env.AUTH_EMAIL_MODE='off';assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret})).status,503);process.env.AUTH_EMAIL_MODE='capture';
      process.env.AUTH_REGISTRATION_MODE='allowlist';process.env.AUTH_REGISTRATION_EMAILS='another@example.test';assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret,acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION})).status,201);assert.equal(await db.user.count(),0);process.env.AUTH_REGISTRATION_MODE='open';
      const legalVersion=require('../dist/legal/legal').LEGAL_VERSION;assert.equal((await request('owner','/auth/config')).data.legalVersion,legalVersion);
      assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret})).status,400);assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret,acceptTerms:'yes',legalVersion})).status,400);
      assert.equal((await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret,acceptTerms:true,legalVersion:'2000-01-01'})).status,409);assert.equal(await db.user.count(),0);
      const r=await request('owner','/auth/signup','POST',{email:'owner@example.test',password:secret,name:'Test owner',acceptTerms:true,legalVersion});assert.equal(r.status,201);assert.equal(r.headers.get('set-cookie'),null);assert.equal((await request('owner','/auth/me')).status,401);
      owner=await db.user.findUniqueOrThrow({where:{email:'owner@example.test'}});assert.equal(owner.legacyAccount,false);assert.equal(owner.legalVersion,legalVersion);assert.ok(owner.legalAcceptedAt);assert.deepEqual((await db.legalAcceptance.findMany({where:{userId:owner.id}})).map(a=>[a.version,a.context]),[[legalVersion,'REGISTRATION']]);assert.equal(owner.emailVerifiedAt,null);assert.equal((await request('owner','/auth/login','POST',{email:owner.email,password:secret})).status,403);
      const duplicate=await request('owner','/auth/signup','POST',{email:owner.email,password:secret,acceptTerms:true,legalVersion});assert.equal(duplicate.status,409);assert.equal(duplicate.data.code,'ACCOUNT_EXISTS');assert.equal(await db.legalAcceptance.count({where:{userId:owner.id}}),1);assert.equal(await db.user.count({where:{email:owner.email}}),1);
    });
    await t.test('verification single use, hashed storage and explicit confirmation',async()=>{
      const token=await delivery(owner.email,'verify-email'),stored=await db.authToken.findUniqueOrThrow({where:{tokenHash:crypto.createHash('sha256').update(token).digest('hex')}});assert.notEqual(stored.tokenHash,token);assert.equal(stored.purpose,'VERIFY');
      assert.equal((await request('owner','/auth/reset-password','POST',{token,password:secret})).status,400);
      assert.equal((await request('owner','/auth/verify-email','POST',{token})).status,201);const reopened=await request('owner','/auth/verify-email','POST',{token});assert.equal(reopened.status,201);assert.equal(reopened.data.status,'ALREADY_VERIFIED');
      const r=await request('owner','/auth/login','POST',{email:owner.email,password:secret});assert.equal(r.status,201);assert.match(r.headers.get('set-cookie'),/HttpOnly/);assert.match(r.headers.get('set-cookie'),/SameSite=Lax/);assert.equal(r.data.user.emailVerified,true);assert.equal(r.data.user.passwordHash,undefined);assert.equal(r.data.user.mfaSecret,undefined);
    });
    await t.test('legal acceptance: current users see their state, earlier users accept in-app, history is append-only',async()=>{
      const legalVersion=require('../dist/legal/legal').LEGAL_VERSION;
      assert.deepEqual({...(await good('owner','/auth/me')).user.legal,acceptedAt:null},{currentVersion:legalVersion,acceptedVersion:legalVersion,acceptedAt:null,acceptanceRequired:false});
      await db.user.update({where:{id:owner.id},data:{legalVersion:null,legalAcceptedAt:null}});
      assert.equal((await good('owner','/auth/me')).user.legal.acceptanceRequired,true);
      assert.equal((await request('owner','/auth/legal/accept','POST',{})).status,400);assert.equal((await request('owner','/auth/legal/accept','POST',{acceptTerms:true,legalVersion:'2000-01-01'})).status,409);
      assert.equal((await request('anonymous','/auth/legal/accept','POST',{acceptTerms:true,legalVersion})).status,401);
      const accepted=await good('owner','/auth/legal/accept','POST',{acceptTerms:true,legalVersion});assert.equal(accepted.legal.acceptanceRequired,false);
      await good('owner','/auth/legal/accept','POST',{acceptTerms:true,legalVersion});
      assert.deepEqual((await db.legalAcceptance.findMany({where:{userId:owner.id},orderBy:{acceptedAt:'asc'}})).map(a=>a.context),['REGISTRATION','UPDATED_TERMS']);
    });
    await t.test('sessions rotate, cannot be fixed and enforce per-user revocation',async()=>{
      const first=cookies.owner;await good('second','/auth/login','POST',{email:owner.email,password:secret});assert.notEqual(cookies.second,first);
      const list=await good('owner','/auth/sessions');assert.equal(list.sessions.length,2);assert.equal(list.sessions.filter(s=>s.current).length,1);
      await good('owner','/auth/sessions/'+list.sessions.find(s=>!s.current).id,'DELETE');assert.equal((await request('second','/auth/me')).status,401);assert.equal((await request('owner','/auth/me')).status,200);
      cookies.malformed='saas_session=%E0%A4%A';assert.equal((await request('malformed','/auth/me')).status,401);
      cookies.legacy='saas_session='+require('jsonwebtoken').sign({sub:owner.id,purpose:'session'},process.env.JWT_SECRET,{issuer:'email-saas',expiresIn:'8h'});assert.equal((await request('legacy','/auth/me')).status,401);
      await good('expired','/auth/login','POST',{email:owner.email,password:secret});const expiredSession=(await good('expired','/auth/sessions')).sessions.find(s=>s.current);await db.authSession.update({where:{id:expiredSession.id},data:{expiresAt:new Date(Date.now()-1000)}});assert.equal((await request('expired','/auth/me')).status,401);
    });
    await t.test('neutral forgot/resend, expired links, concurrent reset and revocation',async()=>{
      const a=await good('anonymous','/auth/forgot-password','POST',{email:owner.email}),b=await good('anonymous','/auth/forgot-password','POST',{email:'absent@example.test'});assert.deepEqual(a,b);
      const x=await good('anonymous','/auth/resend-verification','POST',{email:owner.email}),y=await good('anonymous','/auth/resend-verification','POST',{email:'absent@example.test'});assert.equal(x.status,'ALREADY_VERIFIED');assert.equal(y.status,'SENT');
      const expired=await delivery(owner.email,'reset-password');await db.authToken.updateMany({where:{userId:owner.id,purpose:'RESET'},data:{expiresAt:new Date(Date.now()-1000)}});assert.equal((await request('anonymous','/auth/reset-password','POST',{token:expired,password:secret})).status,400);
      await db.authRateBucket.deleteMany();await good('anonymous','/auth/forgot-password','POST',{email:owner.email});const token=await delivery(owner.email,'reset-password');const next='  First recovered account passphrase  ';const results=await Promise.all([request('anonymous','/auth/reset-password','POST',{token,password:next}),request('anonymous','/auth/reset-password','POST',{token,password:next})]);assert.deepEqual(results.map(r=>r.status).sort(),[201,400]);secret=next;assert.equal((await request('owner','/auth/me')).status,401);await good('owner','/auth/login','POST',{email:owner.email,password:secret});
    });
    await t.test('TOTP setup needs reauthentication, verifies before enabling and protects recovery codes',async()=>{
      assert.equal((await request('owner','/auth/mfa/setup','POST',{password:'wrong'})).status,401);
      const setup=await good('owner','/auth/mfa/setup','POST',{password:secret});mfaSecret=setup.secret;assert.match(setup.uri,/^otpauth:\/\/totp\//);const pending=await db.user.findUniqueOrThrow({where:{id:owner.id}});assert.notEqual(pending.mfaPendingSecret,mfaSecret);assert.equal(pending.mfaEnabledAt,null);
      const enrollmentCode=totp(mfaSecret,Math.floor(Date.now()/30000));
      const enabled=await good('owner','/auth/mfa/enable','POST',{password:secret,code:enrollmentCode});recoveryCodes=enabled.recoveryCodes;assert.equal(recoveryCodes.length,10);assert.equal((await db.authRecoveryCode.findMany({where:{userId:owner.id}})).some(r=>recoveryCodes.includes(r.codeHash)),false);
      assert.equal((await request('mfa','/auth/login','POST',{email:owner.email,password:secret})).status,401);
      assert.equal((await request('mfa','/auth/login','POST',{email:owner.email,password:secret,code:enrollmentCode})).status,401);
      const code=recoveryCodes.shift(),keys=process.env.AUTH_MFA_KEYS;delete process.env.AUTH_MFA_KEYS;try{await good('mfa','/auth/login','POST',{email:owner.email,password:secret,code});}finally{process.env.AUTH_MFA_KEYS=keys;}assert.equal((await request('replay','/auth/login','POST',{email:owner.email,password:secret,code})).status,401);
    });
    await t.test('password recovery cannot bypass MFA and logout-all revokes every device',async()=>{
      await db.authRateBucket.deleteMany();await good('anonymous','/auth/forgot-password','POST',{email:owner.email});const token=await delivery(owner.email,'reset-password');assert.equal((await request('anonymous','/auth/reset-password','POST',{token,password:secret})).status,401);
      const next='  Second recovered account passphrase  ';await good('anonymous','/auth/reset-password','POST',{token,password:next,code:recoveryCodes.shift()});secret=next;assert.equal((await request('mfa','/auth/me')).status,401);
      await good('owner','/auth/login','POST',{email:owner.email,password:secret,code:recoveryCodes.shift()});await good('mfa','/auth/login','POST',{email:owner.email,password:secret,code:recoveryCodes.shift()});await good('owner','/auth/logout-all','POST');assert.equal((await request('mfa','/auth/me')).status,401);
    });
    await t.test('MFA disable and recovery-code replacement require password plus second factor',async()=>{
      await good('owner','/auth/login','POST',{email:owner.email,password:secret,code:recoveryCodes.shift()});assert.equal((await request('owner','/auth/mfa/disable','POST',{password:secret})).status,401);
      const replacement=await good('owner','/auth/mfa/recover','POST',{password:secret,code:recoveryCodes.shift()});const old=recoveryCodes.shift();assert.equal((await request('replay','/auth/login','POST',{email:owner.email,password:secret,code:old})).status,401);
      await good('owner','/auth/mfa/disable','POST',{password:secret,code:replacement.recoveryCodes[0]});await good('owner','/auth/logout','POST');await good('owner','/auth/login','POST',{email:owner.email,password:secret});
    });
    await t.test('legacy bcrypt accounts retain access and tenant/role checks remain enforced',async()=>{
      other=await db.user.create({data:{email:'legacy@example.test',passwordHash:await require('bcryptjs').hash(secret,4)}});assert.equal(other.legacyAccount,true);await good('other','/auth/login','POST',{email:other.email,password:secret});
      workspace=(await good('owner','/workspaces','POST',{name:'Auth QA owner workspace'})).workspace.id;otherWorkspace=(await good('other','/workspaces','POST',{name:'Auth QA other workspace'})).workspace.id;
      for(const route of ['/summary','/members','/contacts','/campaigns','/tags','/segments'])assert.equal((await request('other','/workspaces/'+workspace+route)).status,403);
      const otherSession=(await good('other','/auth/sessions')).sessions[0];assert.equal((await request('owner','/auth/sessions/'+otherSession.id,'DELETE')).status,404);
      const invite=await good('owner','/workspaces/'+workspace+'/invitations','POST',{email:other.email,role:'ANALYST'});await good('other','/invitations/accept','POST',{token:invite.developmentInviteToken});assert.equal((await good('other','/workspaces')).length,2);assert.equal((await request('other','/workspaces/'+workspace+'/contacts','POST',{email:'fixture@example.test'})).status,403);
      assert.equal((await request('other','/workspaces/'+workspace+'/integrations/google/connect','POST',{})).status,403);
    });
    await t.test('brute force is temporarily throttled, shares buckets across instances, and audits safely',async()=>{
      let status;for(let i=0;i<11;i++)status=(await request('attacker','/auth/login','POST',{email:'unknown-brute@example.test',password:'wrong'})).status;assert.equal(status,429);
      const secondService=new AuthService(db,mail);await assert.rejects(secondService.limit('login:subject:unknown-brute@example.test',10,900000),e=>e.getStatus()===429);
      await db.authRateBucket.updateMany({where:{id:crypto.createHash('sha256').update('auth-limit:login:subject:unknown-brute@example.test').digest('hex')},data:{expiresAt:new Date(Date.now()-1000)}});assert.equal((await request('attacker','/auth/login','POST',{email:'unknown-brute@example.test',password:'wrong'})).status,401);
      assert.ok(await db.authSecurityEvent.count({where:{kind:'AUTH_THROTTLED'}}));
    });
    await t.test('CSRF/origin and request size safeguards remain strict',async()=>{
      assert.equal((await request('owner','/auth/logout','POST',{}, {Origin:'https://evil.example.test'})).status,403);
      const noOrigin=await fetch(base+'/api/auth/logout',{method:'POST',headers:{Cookie:cookies.owner,'Content-Type':'application/json'},body:'{}'});assert.equal(noOrigin.status,403);
      assert.equal((await request('owner','/auth/login','POST',{email:owner.email,password:'x'.repeat(17000)})).status,413);
      assert.equal((await request('owner','/auth/me')).status,200);
    });
    const after=await Promise.all([admin.user.count(),admin.workspace.count(),admin.membership.count(),admin.contact.count(),admin.campaign.count()]);assert.deepEqual(after,before,'Existing public records must remain unchanged');
    const evidenceDir=process.env.AUTH_QA_EVIDENCE_DIR||'D:/campaign-os.logs/auth-7.5';fs.mkdirSync(evidenceDir,{recursive:true});fs.writeFileSync(path.join(evidenceDir,'integration.json'),JSON.stringify({observedAt:new Date().toISOString(),schema,publicRecordCountsUnchanged:true,externalEmailsSent:0,productionDatabaseTouched:false,captureOnly:true},null,2));
  }finally{await app.close();await admin.$disconnect();}
});
