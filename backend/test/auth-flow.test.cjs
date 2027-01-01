// Signup, verification, resend, duplicate signup, login and password reset: the user-facing flow.
// Production-mode HTTP contracts with synthetic storage and a mocked Resend API (no database, no real email).
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {NestFactory,APP_GUARD}=require('@nestjs/core'),{Module}=require('@nestjs/common');
const {AuthController}=require('../dist/auth/auth.controller'),{AuthService}=require('../dist/auth/auth.service'),{AuthGuard}=require('../dist/auth/auth.guard'),{TransactionalEmail,VERIFY_TTL_MS}=require('../dist/auth/transactional-email'),{ApiErrors}=require('../dist/api-errors'),{bodyParsers}=require('../dist/http-parsers');
const {hashPassword}=require('../dist/auth/crypto');
const {LEGAL_VERSION}=require('../dist/legal/legal');
const {memoryDatabase}=require('./auth-memory.cjs');

test('signup, verification, resend, duplicate signup, login and reset behave as users expect',async t=>{
  const saved={...process.env},origin='https://workspace.example.test',password='Original signup passphrase';
  Object.assign(process.env,{NODE_ENV:'production',APP_ORIGIN:origin,JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_REGISTRATION_MODE:'open',AUTH_SECURITY_REVIEW_APPROVED:'true',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_MODE:'resend',AUTH_EMAIL_DELIVERY_ENABLED:'true',AUTH_EMAIL_API_KEY:'synthetic-provider-key',AUTH_EMAIL_FROM:'security@example.test',AUTH_EMAIL_KEYS:JSON.stringify({qa:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'qa',AUTH_MFA_KEYS:'{}',AUTH_MFA_ACTIVE_KEY_ID:''});
  const db=memoryDatabase(),mail=new TransactionalEmail(db),auth=new AuthService(db,mail),deliveries=[];
  mail.fetcher=async(url,options)=>{deliveries.push(JSON.parse(options.body));return Response.json({id:'synthetic-'+deliveries.length});};
  class FixtureModule{}Module({controllers:[AuthController],providers:[{provide:AuthService,useValue:auth},{provide:APP_GUARD,useClass:AuthGuard}]})(FixtureModule);
  const app=await NestFactory.create(FixtureModule,{logger:false,bodyParser:false});app.use(bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl();
  let cookie='';
  async function request(route,body){const r=await fetch(base+'/api/auth'+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return{status:r.status,body:await r.json()};}
  /** Delivers pending account mail and returns the newest link token of that kind. */
  async function deliver(kind,to){await db.authMail.updateMany({where:{state:'PENDING'},data:{nextAttemptAt:new Date(0)}});for(let i=0;i<5;i++)await mail.tick();const payload=deliveries.findLast(m=>m.to[0]===to&&m.text.includes('/auth/'+kind));assert.ok(payload,'no '+kind+' email');const link=new URL(payload.text.match(/https:\/\/\S+/)[0]);assert.equal(link.origin,origin);return link.hash.slice('#token='.length);}
  const endCooldowns=()=>{for(const row of db.rows('authRateBucket'))row.expiresAt=new Date(0);};
  const sent=()=>deliveries.length;
  const address='new.user@example.test';
  try{
    await t.test('new user signup creates one account and sends one verification email',async()=>{
      const r=await request('/signup',{email:' New.User@Example.test ',password,name:'New user',acceptTerms:true,legalVersion:LEGAL_VERSION});
      assert.equal(r.status,201);assert.equal(r.body.status,'CREATED');assert.match(r.body.message,/Account created\. We sent a verification link to new\.user@example\.test\. Open it within 24 hours/);
      assert.equal(db.rows('user').length,1);assert.equal(db.rows('user')[0].email,address);assert.equal(db.rows('authMail').length,1);
    });
    await t.test('signing in before verifying explains what to do',async()=>{
      const r=await request('/login',{email:address,password});assert.equal(r.status,403);assert.equal(r.body.code,'EMAIL_NOT_VERIFIED');
    });
    await t.test('an immediate resend after signup is held by the one-minute cooldown',async()=>{
      const r=await request('/resend-verification',{email:address});assert.equal(r.status,429);assert.equal(r.body.code,'EMAIL_COOLDOWN');
      assert.equal(db.rows('authMail').length,1);
    });
    await t.test('duplicate signup is refused clearly and changes nothing',async()=>{
      const hash=db.rows('user')[0].passwordHash;
      const r=await request('/signup',{email:address,password:'A different new passphrase',acceptTerms:true,legalVersion:LEGAL_VERSION});
      assert.equal(r.status,409);assert.equal(r.body.code,'ACCOUNT_EXISTS');assert.equal(r.body.message,"An account with this email already exists. Please sign in or reset your password if you've forgotten it.");
      assert.equal(db.rows('user').length,1);assert.equal(db.rows('user')[0].passwordHash,hash);assert.equal(db.rows('authMail').length,1);assert.equal(db.rows('legalAcceptance').length,1);
    });
    let first,second,third;
    await t.test('verification links last 24 hours',async()=>{
      first=await deliver('verify-email',address);
      const token=db.rows('authToken').find(x=>x.purpose==='VERIFY'),job=db.rows('authMail')[0];const ttl=token.expiresAt-job.createdAt;
      assert.ok(ttl<=VERIFY_TTL_MS&&ttl>VERIFY_TTL_MS-60000,'ttl '+ttl);assert.equal(VERIFY_TTL_MS,24*3600000);
    });
    await t.test('resend sends a new link and replaces the previous one',async()=>{
      endCooldowns();const before=sent();
      const r=await request('/resend-verification',{email:address});assert.equal(r.status,201);assert.equal(r.body.status,'SENT');
      second=await deliver('verify-email',address);assert.equal(sent(),before+1);assert.notEqual(second,first);
      const old=await request('/verify-email',{token:first});assert.equal(old.status,410);assert.equal(old.body.code,'LINK_REPLACED');
      assert.equal(db.rows('user')[0].emailVerifiedAt,null);
      const again=await request('/resend-verification',{email:address});assert.equal(again.status,429);assert.equal(again.body.code,'EMAIL_COOLDOWN');
    });
    await t.test('resend answers the same for an unknown address (no account discovery)',async()=>{
      endCooldowns();const before=sent();
      const unknown=await request('/resend-verification',{email:'nobody@example.test'});
      endCooldowns();const known=await request('/resend-verification',{email:address});
      assert.equal(unknown.status,201);assert.deepEqual(unknown.body,known.body);
      third=await deliver('verify-email',address);assert.equal(sent(),before+1);
    });
    await t.test('an expired link for an unverified account says expired and offers a new one',async()=>{
      for(const row of db.rows('authToken'))if(row.purpose==='VERIFY'&&!row.consumedAt)row.expiresAt=new Date(Date.now()-1000);
      const r=await request('/verify-email',{token:third});assert.equal(r.status,410);assert.equal(r.body.code,'LINK_EXPIRED');assert.match(r.body.message,/expired/);
      endCooldowns();await request('/resend-verification',{email:address});third=await deliver('verify-email',address);
    });
    await t.test('the first click verifies; opening the same link again says already verified, not expired',async()=>{
      const r=await request('/verify-email',{token:third});assert.equal(r.status,201);assert.deepEqual(r.body,{status:'VERIFIED',message:'Email verified successfully. You can now sign in.'});
      assert.ok(db.rows('user')[0].emailVerifiedAt);
      const again=await request('/verify-email',{token:third});assert.equal(again.status,201);assert.deepEqual(again.body,{status:'ALREADY_VERIFIED',message:'Your email is already verified.'});
      // Earlier (replaced or expired) links of a verified account also just say so.
      for(const token of [first,second])assert.equal((await request('/verify-email',{token})).body.status,'ALREADY_VERIFIED');
      assert.equal((await request('/verify-email',{token:'x'.repeat(43)})).body.code,'LINK_INVALID');
    });
    await t.test('resend for a verified account says so and sends nothing',async()=>{
      endCooldowns();const before=sent();const r=await request('/resend-verification',{email:address});
      assert.equal(r.body.status,'ALREADY_VERIFIED');await mail.tick();assert.equal(sent(),before);
    });
    await t.test('login works with the original signup credentials (email in any case)',async()=>{
      assert.equal((await request('/login',{email:address,password:'A different new passphrase'})).status,401);
      const r=await request('/login',{email:'NEW.USER@example.test',password});assert.equal(r.status,201);assert.equal(r.body.user.emailVerified,true);
      cookie='';
    });
    await t.test('forgot password: one link per minute, single use, then sign in with the new password',async()=>{
      endCooldowns();assert.equal((await request('/forgot-password',{email:address})).status,201);
      assert.equal((await request('/forgot-password',{email:address})).body.code,'EMAIL_COOLDOWN');
      endCooldowns();const a=await request('/forgot-password',{email:'nobody@example.test'});endCooldowns();const b=await request('/forgot-password',{email:address});assert.deepEqual(a.body,b.body);
      const token=await deliver('reset-password',address),next='Brand new recovered passphrase';
      const r=await request('/reset-password',{token,password:next});assert.equal(r.status,201);assert.equal(r.body.status,'PASSWORD_RESET');
      assert.equal((await request('/reset-password',{token,password:next+' again'})).status,400);
      assert.equal((await request('/login',{email:address,password})).status,401);
      assert.equal((await request('/login',{email:address,password:next})).status,201);cookie='';
    });
    await t.test('production incident: an older unverified account can be recovered by resetting its password',async()=>{
      // An account created earlier with a password the person no longer uses, never verified.
      const older='returning@example.test';
      await db.user.create({data:{email:older,passwordHash:await hashPassword('Forgotten old passphrase'),legacyAccount:false,emailVerifiedAt:null}});
      endCooldowns();const signup=await request('/signup',{email:older,password:'Passphrase typed today',acceptTerms:true,legalVersion:LEGAL_VERSION});
      assert.equal(signup.body.code,'ACCOUNT_EXISTS');
      endCooldowns();await request('/forgot-password',{email:older});const token=await deliver('reset-password',older);
      assert.equal((await request('/reset-password',{token,password:'Passphrase typed today'})).status,201);
      const user=db.rows('user').find(u=>u.email===older);assert.ok(user.emailVerifiedAt,'reset proves mailbox control');
      assert.equal((await request('/login',{email:older,password:'Passphrase typed today'})).status,201);
    });
  }finally{await app.close();for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
