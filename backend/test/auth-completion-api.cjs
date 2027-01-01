// Real Nest routing/guards/controllers/crypto with a synthetic repository.
// Intentionally does not import PrismaClient, load .env or create QA schemas.
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {NestFactory,APP_GUARD}=require('@nestjs/core'),{Module}=require('@nestjs/common');
const {AuthController}=require('../dist/auth/auth.controller'),{AuthService}=require('../dist/auth/auth.service'),{AuthGuard}=require('../dist/auth/auth.guard'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{ApiErrors}=require('../dist/api-errors'),{bodyParsers}=require('../dist/http-parsers');
const {memoryDatabase}=require('./auth-memory.cjs');
test('auth completion API integration without database writes or external delivery',async t=>{
  const saved={...process.env};Object.assign(process.env,{NODE_ENV:'test',APP_ORIGIN:'https://app.example.test',JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_REGISTRATION_MODE:'open',AUTH_EMAIL_MODE:'capture',AUTH_EMAIL_CAPTURE_ENABLED:'true',AUTH_EMAIL_DELIVERY_ENABLED:'false',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'test',AUTH_MFA_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'test'});
  const db=memoryDatabase(),mail=new TransactionalEmail(db),auth=new AuthService(db,mail);mail.onModuleInit=()=>{};
  class LocalAuthModule{}Module({controllers:[AuthController],providers:[{provide:AuthService,useValue:auth},{provide:TransactionalEmail,useValue:mail},{provide:APP_GUARD,useClass:AuthGuard}]})(LocalAuthModule);
  const app=await NestFactory.create(LocalAuthModule,{logger:false,bodyParser:false});app.use(bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl();let cookie='';
  const password='Synthetic original passphrase',address='owner@example.test';
  let recoveryCodes=[];
  async function request(route,method='GET',body,headers={}){const response=await fetch(base+'/api/auth'+route,{method,headers:{Origin:'https://app.example.test','Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return{status:response.status,body:await response.json(),headers:response.headers};}
  try{
    await t.test('registration, verification, login and private cookie contract',async()=>{
      assert.equal((await request('/signup','POST',{email:address,password,acceptTerms:true,legalVersion:require('../dist/legal/legal').LEGAL_VERSION})).status,201);await mail.tick();const token=mail.captures[0].text.match(/#token=([\w-]{43})/)[1];assert.equal((await request('/verify-email','POST',{token})).status,201);assert.equal((await request('/verify-email','POST',{token})).body.status,'ALREADY_VERIFIED');
      assert.equal((await request('/login','POST',{email:address,password})).status,201);assert.match(cookie,/saas_session=/);const me=await request('/me');assert.equal(me.status,200);assert.equal(me.body.user.emailVerified,true);assert.equal(me.headers.get('cache-control'),'private, no-store');
    });
    await t.test('change password validates confirmation/current secret and origin before changing data',async()=>{
      const original=db.rows('user')[0].passwordHash;
      const b={currentPassword:password,newPassword:'Synthetic replacement passphrase',confirmPassword:'Synthetic replacement passphrase'};
      assert.equal((await request('/change-password','POST',{...b,currentPassword:'wrong'})).status,401);
      assert.equal((await request('/change-password','POST',{...b,confirmPassword:'different'})).status,400);
      assert.equal((await request('/change-password','POST',b,{Origin:'https://evil.example.test'})).status,403);
      assert.equal(db.rows('user')[0].passwordHash,original);
    });
    await t.test('change password revokes all old sessions, records history and sends capture-only notice',async()=>{
      const oldCookie=cookie;
      assert.equal((await request('/change-password','POST',{currentPassword:password,newPassword:'Synthetic replacement passphrase',confirmPassword:'Synthetic replacement passphrase'})).status,201);
      assert.equal((await request('/me','GET',undefined,{Cookie:oldCookie})).status,401);
      cookie='';assert.equal((await request('/login','POST',{email:address,password})).status,401);assert.equal((await request('/login','POST',{email:address,password:'Synthetic replacement passphrase'})).status,201);await mail.tick();assert.ok(mail.captures.some(message=>message.subject.includes('security changed')));
    });
    await t.test('recent login activity contains own successes/failures without identity hashes',async()=>{
      const result=await request('/security');assert.equal(result.status,200);assert.ok(result.body.events.some(e=>e.kind==='LOGIN_SUCCEEDED'));assert.ok(result.body.events.some(e=>e.kind==='LOGIN_FAILED'));assert.ok(result.body.events.every(e=>!('subjectHash'in e)&&!('userId'in e)));
    });
    await t.test('MFA setup/enrollment rotates sessions, rejects TOTP replay and consumes recovery codes once',async()=>{
      const current='Synthetic replacement passphrase',oldCookie=cookie;
      const setup=await request('/mfa/setup','POST',{password:current});assert.equal(setup.status,201);assert.match(setup.body.uri,/^otpauth:\/\/totp\//);
      const code=require('../dist/auth/crypto').totp(setup.body.secret,Math.floor(Date.now()/30000));
      const enabled=await request('/mfa/enable','POST',{password:current,code});assert.equal(enabled.status,201);recoveryCodes=enabled.body.recoveryCodes;assert.equal(recoveryCodes.length,10);
      assert.equal((await request('/me','GET',undefined,{Cookie:oldCookie})).status,401);
      await request('/logout','POST');
      assert.equal((await request('/login','POST',{email:address,password:current})).status,401);
      assert.equal((await request('/login','POST',{email:address,password:current,code})).status,401);
      assert.equal((await request('/login','POST',{email:address,password:current,code:recoveryCodes[0]})).status,201);
      assert.equal((await request('/login','POST',{email:address,password:current,code:recoveryCodes[0]})).status,401);
    });
    await t.test('password recovery enforces MFA, rejects password reuse and consumes the link atomically',async()=>{
      await request('/forgot-password','POST',{email:address});let token;
      for(let i=0;i<6;i++){await mail.tick();const message=mail.captures.find(m=>m.text.includes('/auth/reset-password'));if(message){token=message.text.match(/#token=([\w-]{43})/)[1];break;}}
      assert.ok(token);const reset={token,password:'Synthetic recovered passphrase',code:recoveryCodes[1]};
      assert.equal((await request('/reset-password','POST',{...reset,code:''})).status,401);
      assert.equal((await request('/reset-password','POST',{...reset,password:'Synthetic replacement passphrase'})).status,400);
      assert.equal((await request('/reset-password','POST',reset)).status,201);
      assert.equal((await request('/reset-password','POST',reset)).status,400);
      assert.equal((await request('/login','POST',{email:address,password:reset.password,code:recoveryCodes[2]})).status,201);
    });
    await t.test('session listing, all-device signout and closed registration remain enforced',async()=>{
      assert.equal((await request('/sessions')).body.sessions.length,1);assert.equal((await request('/logout-all','POST')).status,201);assert.equal((await request('/me')).status,401);process.env.AUTH_REGISTRATION_MODE='closed';assert.equal((await request('/signup','POST',{email:'other@example.test',password})).status,403);
    });
  }finally{await app.close();for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
