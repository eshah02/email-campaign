// Fault injection uses a synthetic repository; never loads .env or a database.
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {NestFactory,APP_GUARD}=require('@nestjs/core'),{Module,Logger}=require('@nestjs/common');
const {AuthController}=require('../dist/auth/auth.controller'),{AuthService}=require('../dist/auth/auth.service'),{AuthGuard}=require('../dist/auth/auth.guard'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{ApiErrors}=require('../dist/api-errors'),{bodyParsers}=require('../dist/http-parsers'),{hashPassword}=require('../dist/auth/crypto');
const {memoryDatabase}=require('./auth-memory.cjs');

test('login fails closed during database outages and recovers without automatic retries',async t=>{
  const saved={...process.env};Object.assign(process.env,{NODE_ENV:'production',APP_ORIGIN:'https://app.example.test',JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_REGISTRATION_MODE:'closed',AUTH_EMAIL_MODE:'off',AUTH_EMAIL_DELIVERY_ENABLED:'false',AUTH_SECURITY_EXTENSIONS_ENABLED:'false'});
  const db=memoryDatabase(),mail=new TransactionalEmail(db),auth=new AuthService(db,mail);mail.onModuleInit=()=>{};
  const password='Synthetic existing account passphrase',address='existing@example.test';
  await db.user.create({data:{email:address,passwordHash:await hashPassword(password),legacyAccount:true}});
  class FixtureModule{}Module({controllers:[AuthController],providers:[{provide:AuthService,useValue:auth},{provide:APP_GUARD,useClass:AuthGuard}]})(FixtureModule);
  const app=await NestFactory.create(FixtureModule,{logger:false,bodyParser:false});app.use(bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl();
  const warnings=[],originalWarn=Logger.prototype.warn;Logger.prototype.warn=function(message){warnings.push(message);};
  const realQuery=db.$queryRaw;let injected,calls=0;
  db.$queryRaw=async(...args)=>{calls++;if(injected)throw injected;return realQuery(...args);};
  const request=body=>fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:'https://app.example.test','Content-Type':'application/json'},body:JSON.stringify(body)});
  try{
    for(const [property,code] of [['code','P1001'],['errorCode','P1001'],['code','P1002'],['code','P1017'],['code','P2024']]){
      await t.test(property+' '+code+' returns a private temporary error without issuing a session',async()=>{
        injected=Object.assign(Error('secret-canary-must-not-be-logged'),{[property]:code});calls=0;
        const response=await request({email:address,password});assert.equal(response.status,503);assert.equal(response.headers.get('set-cookie'),null);assert.equal(response.headers.get('cache-control'),'private, no-store');
        const body=await response.json();assert.equal(body.code,'AUTH_TEMPORARILY_UNAVAILABLE');assert.doesNotMatch(JSON.stringify(body),/canary|P1001|P1002|P1017|P2024/);assert.equal(calls,1,'No automatic retry of authentication writes');assert.equal(db.rows('authSession').length,0);
      });
    }
    await t.test('restored connectivity preserves the existing account and production cookie protections',async()=>{
      injected=null;const before=db.rows('user')[0].passwordHash,response=await request({email:address,password});assert.equal(response.status,201);
      const cookie=response.headers.get('set-cookie');assert.match(cookie,/HttpOnly/i);assert.match(cookie,/Secure/i);assert.match(cookie,/SameSite=Lax/i);assert.match(cookie,/Path=\//);assert.doesNotMatch(cookie,/Domain=/i);
      assert.equal(db.rows('user').length,1);assert.equal(db.rows('user')[0].passwordHash,before);assert.equal(db.rows('authSession').length,1);
      const me=await fetch(base+'/api/auth/me',{headers:{Cookie:cookie.split(';')[0]}});assert.equal(me.status,200);
      const invalid=await request({email:address,password:'invalid'}),unknown=await request({email:'absent@example.test',password:'invalid'});assert.equal(invalid.status,401);assert.equal(unknown.status,401);assert.equal((await invalid.json()).message,(await unknown.json()).message);
      assert.equal(warnings.length,5);assert.ok(warnings.every(message=>/^Authentication database unavailable \(P\d{4}\)\.$/.test(message)));
    });
  }finally{Logger.prototype.warn=originalWarn;await app.close();for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
