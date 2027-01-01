// Production-mode HTTP contracts with synthetic storage and a mocked Resend API.
// Never loads .env, creates a PostgreSQL client, or delivers an actual email.
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {NestFactory,APP_GUARD}=require('@nestjs/core'),{Module}=require('@nestjs/common');
const {AuthController}=require('../dist/auth/auth.controller'),{AuthService}=require('../dist/auth/auth.service'),{AuthGuard}=require('../dist/auth/auth.guard'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{ApiErrors}=require('../dist/api-errors'),{bodyParsers}=require('../dist/http-parsers');
const {memoryDatabase}=require('./auth-memory.cjs');

test('public production-mode registration, Resend verification and account access remain gated and compatible',async t=>{
  const saved={...process.env},origin='https://email-campaign-five.vercel.app',password='Synthetic public signup passphrase';
  Object.assign(process.env,{NODE_ENV:'production',APP_ORIGIN:origin,JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_REGISTRATION_MODE:'open',AUTH_REGISTRATION_EMAILS:'unrelated-allowlist@example.test',AUTH_SECURITY_REVIEW_APPROVED:'false',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_MODE:'resend',AUTH_EMAIL_DELIVERY_ENABLED:'true',AUTH_EMAIL_API_KEY:'synthetic-provider-key',AUTH_EMAIL_FROM:'security@notify.rootsmultimedia.com',AUTH_EMAIL_KEYS:JSON.stringify({qa:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'qa',AUTH_MFA_KEYS:'{}',AUTH_MFA_ACTIVE_KEY_ID:''});
  const db=memoryDatabase(),mail=new TransactionalEmail(db),auth=new AuthService(db,mail),deliveries=[];
  mail.fetcher=async(url,options)=>{
    assert.equal(url,'https://api.resend.com/emails');assert.equal(options.redirect,'error');assert.match(options.headers['Idempotency-Key'],/^campaignos-auth\//);
    const payload=JSON.parse(options.body);assert.equal(payload.from,'security@notify.rootsmultimedia.com');assert.ok(payload.to.every(address=>address.endsWith('@example.test')));deliveries.push(payload);return Response.json({id:'synthetic-'+deliveries.length});
  };
  class FixtureModule{}Module({controllers:[AuthController],providers:[{provide:AuthService,useValue:auth},{provide:APP_GUARD,useClass:AuthGuard}]})(FixtureModule);
  const app=await NestFactory.create(FixtureModule,{logger:false,bodyParser:false});app.use(bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl();let cookie='',verification,reset,signupResponse;
  const address='new-public-user@example.test';
  async function request(route,method='GET',body){const r=await fetch(base+'/api/auth'+route,{method,headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return{status:r.status,body:await r.json(),headers:r.headers};}
  async function deliver(kind){await db.authMail.updateMany({where:{state:'PENDING'},data:{nextAttemptAt:new Date(0)}});await mail.tick();const payload=deliveries.findLast(value=>value.text.includes('/auth/'+kind));assert.ok(payload);const link=new URL(payload.text.match(/https:\/\/[^\s]+/)[0]);assert.equal(link.origin,origin);assert.equal(link.pathname,'/auth/'+kind);assert.equal(link.search,'');assert.match(link.hash,/^#token=[A-Za-z0-9_-]{43}$/);return link.hash.slice(7);}
  try{
    await t.test('open mode cannot bypass unapproved production security review',async()=>{
      assert.equal((await request('/config')).body.registrationMode,'closed');assert.equal((await request('/signup','POST',{email:address,password})).status,403);assert.equal(db.rows('user').length,0);assert.equal(db.rows('authMail').length,0);assert.equal(deliveries.length,0);
    });
    await t.test('delivery activation requires extensions, key ring and delivery switch independently',async()=>{
      process.env.AUTH_SECURITY_REVIEW_APPROVED='true';
      for(const [name,value]of [['AUTH_SECURITY_EXTENSIONS_ENABLED','false'],['AUTH_EMAIL_KEYS','{}'],['AUTH_EMAIL_DELIVERY_ENABLED','false']]){
        const previous=process.env[name];process.env[name]=value;assert.equal((await request('/config')).body.emailDeliveryAvailable,false);assert.equal((await request('/signup','POST',{email:address,password})).status,503);assert.equal(db.rows('user').length,0);process.env[name]=previous;
      }
      assert.equal((await request('/config')).body.emailDeliveryAvailable,true);assert.equal(deliveries.length,0);
    });
    await t.test('public registration validates input and needs no invitation or allowlist match',async()=>{
      assert.equal((await request('/signup','POST',{email:'invalid',password,acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION})).status,400);assert.equal((await request('/signup','POST',{email:address,password:'password1234',acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION})).status,400);
      assert.equal((await request('/signup','POST',{email:address,password})).status,400);assert.equal(db.rows('user').length,0);
      const result=await request('/signup','POST',{email:address,password,acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION});assert.equal(result.status,201);assert.equal(result.headers.get('set-cookie'),null);assert.deepEqual(Object.keys(result.body),['status','message']);assert.equal(result.body.status,'CREATED');signupResponse=result.body;assert.deepEqual(db.rows('legalAcceptance').map(r=>[r.version,r.context]),[[require('../dist/legal/legal').LEGAL_VERSION,'REGISTRATION']]);
      assert.equal(db.rows('user').length,1);assert.equal(db.rows('user')[0].legacyAccount,false);assert.equal(db.rows('user')[0].emailVerifiedAt,null);assert.equal(db.rows('authMail').length,1);assert.equal(deliveries.length,0);
    });
    await t.test('duplicate signup is refused clearly and preserves the original password and mail job',async()=>{
      const hash=db.rows('user')[0].passwordHash;const result=await request('/signup','POST',{email:address,password:'Different synthetic passphrase',acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION});assert.equal(result.status,409);assert.equal(result.body.code,'ACCOUNT_EXISTS');assert.notDeepEqual(result.body,signupResponse);assert.equal(db.rows('user').length,1);assert.equal(db.rows('user')[0].passwordHash,hash);assert.equal(db.rows('authMail').length,1);
    });
    await t.test('mock Resend sends an encrypted-outbox verification link on the intended frontend domain',async()=>{
      verification=await deliver('verify-email');assert.equal(deliveries.length,1);assert.equal(db.rows('authMail')[0].state,'DONE');assert.equal(db.rows('authMailEnvelope').length,1);assert.ok(!db.rows('authMailEnvelope')[0].payloadCiphertext.includes(verification));
      assert.equal((await request('/login','POST',{email:address,password})).status,403);assert.equal((await request('/verify-email','POST',{token:verification})).status,201);const reopened=await request('/verify-email','POST',{token:verification});assert.equal(reopened.status,201);assert.equal(reopened.body.status,'ALREADY_VERIFIED');
    });
    await t.test('verified new users receive secure sessions that survive repeated me reads and logout',async()=>{
      assert.equal((await request('/login','POST',{email:address,password:'incorrect'})).status,401);const result=await request('/login','POST',{email:address,password});assert.equal(result.status,201);const set=result.headers.get('set-cookie');for(const flag of [/HttpOnly/i,/Secure/i,/SameSite=Lax/i,/Path=\//,/Max-Age=28800/i])assert.match(set,flag);assert.doesNotMatch(set,/Domain=/i);
      assert.equal((await request('/me')).status,200);assert.equal((await request('/me')).status,200);assert.equal((await request('/logout','POST')).status,201);assert.equal((await request('/me')).status,401);
    });
    await t.test('public password recovery uses the same frontend domain and preserves account identity',async()=>{
      assert.equal((await request('/forgot-password','POST',{email:address})).status,201);reset=await deliver('reset-password');assert.equal((await request('/reset-password','POST',{token:reset,password:'Recovered synthetic public passphrase'})).status,201);assert.equal((await request('/login','POST',{email:address,password})).status,401);assert.equal((await request('/login','POST',{email:address,password:'Recovered synthetic public passphrase'})).status,201);assert.equal(db.rows('user').length,1);
    });
    await t.test('closed signup does not block an existing bcrypt account or weaken protected routes',async()=>{
      await request('/logout','POST');process.env.AUTH_REGISTRATION_MODE='closed';await db.user.create({data:{email:'legacy@example.test',passwordHash:await require('bcryptjs').hash(password,4),legacyAccount:true}});
      assert.equal((await request('/me')).status,401);assert.equal((await request('/login','POST',{email:'legacy@example.test',password})).status,201);assert.equal((await request('/me')).status,200);assert.equal(db.rows('workspace').length,0);
    });
  }finally{await app.close();for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
