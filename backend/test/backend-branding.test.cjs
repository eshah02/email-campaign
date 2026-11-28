// EmailGenZ branding of remaining backend user-visible text, and authenticator-issuer compatibility.
// In-memory database only; no network, no email.
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {memoryDatabase}=require('./auth-memory.cjs');
const {TransactionalEmail}=require('../dist/auth/transactional-email');
const {AuthService,MFA_ISSUER}=require('../dist/auth/auth.service');
const {SendingController}=require('../dist/sending/sending.controller');
const c=require('../dist/auth/crypto');
const OLD=/campaign\s*os/i,PASS='Original fixture passphrase',req={headers:{},ip:'127.0.0.1',socket:{}};
async function settings(action){const saved={...process.env};try{Object.assign(process.env,{NODE_ENV:'test',APP_ORIGIN:'https://app.example.test',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_MFA_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'test',AUTH_EMAIL_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'test',JWT_SECRET:crypto.randomBytes(40).toString('hex')});await action();}finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}}
async function setup(){const db=memoryDatabase(),user=await db.user.create({data:{email:'synthetic@example.test',passwordHash:await c.hashPassword(PASS),emailVerifiedAt:new Date()}});const mail=new TransactionalEmail(db);mail.onModuleInit=()=>{};return {db,user,auth:new AuthService(db,mail),actor:{sub:user.id,sid:'s'}};}
const nowCode=(secret,offset=0)=>c.totp(secret,Math.floor(Date.now()/30000)+offset);
const parse=uri=>{const u=new URL(uri);return {type:u.host,label:decodeURIComponent(u.pathname.slice(1)),params:Object.fromEntries(u.searchParams)};};

test('new authenticator enrollments show EmailGenZ; URI parameters otherwise unchanged',()=>settings(async()=>{
 assert.equal(MFA_ISSUER,'EmailGenZ');
 const {db,auth,actor}=await setup();const setupResult=await auth.mfaSetup(req,actor,{password:PASS});
 assert.match(setupResult.uri,/^otpauth:\/\/totp\/EmailGenZ%3Asynthetic%40example\.test\?secret=[A-Z2-7]{32}&issuer=EmailGenZ&algorithm=SHA1&digits=6&period=30$/);
 const {type,label,params}=parse(setupResult.uri);
 assert.equal(type,'totp');assert.equal(label,'EmailGenZ:synthetic@example.test');
 assert.deepEqual(params,{secret:setupResult.secret,issuer:'EmailGenZ',algorithm:'SHA1',digits:'6',period:'30'});
 assert.doesNotMatch(setupResult.uri,OLD);assert.equal(setupResult.expiresIn,600);
 // The issuer is never persisted: only the encrypted pending secret is stored.
 const row=db.rows('user')[0];assert.ok(!Object.keys(row).some(k=>/issuer/i.test(k)));assert.doesNotMatch(JSON.stringify(row,(k,v)=>typeof v==='bigint'?String(v):v),/EmailGenZ|CampaignOS/);
 await auth.mfaChange(req,actor,{password:PASS,code:nowCode(setupResult.secret)},'enable',{cookie(){}});
 assert.ok(db.rows('user')[0].mfaEnabledAt instanceof Date);assert.equal(c.decryptMfa(row.id,db.rows('user')[0].mfaSecret),setupResult.secret);
}));

test('authenticators enrolled under the former CampaignOS label keep verifying (login, re-auth, replay protection)',()=>settings(async()=>{
 // Codes below are computed from the current 30 s TOTP step; never start within 6 s of a step
 // boundary, or a step change mid-test makes the "previous step" code two steps old (flaky).
 const left=30000-Date.now()%30000;if(left<6000)await new Promise(r=>setTimeout(r,left+100));
 const {db,user,auth,actor}=await setup();
 // Exactly what the previous release produced and stored for an enrolled user.
 const secret=c.base32(crypto.randomBytes(20)),legacyUri=`otpauth://totp/${encodeURIComponent('CampaignOS:'+user.email)}?secret=${secret}&issuer=CampaignOS&algorithm=SHA1&digits=6&period=30`;
 const fromApp=parse(legacyUri).params.secret;assert.equal(fromApp,secret);
 Object.assign(db.rows('user')[0],{mfaSecret:c.encryptMfa(user.id,secret),mfaEnabledAt:new Date(Date.now()-86400000),mfaLastStep:0n});
 const code=nowCode(fromApp);
 await db.$transaction(tx=>auth.secondFactor(tx,db.rows('user')[0],code)); // login second factor
 await assert.rejects(db.$transaction(tx=>auth.secondFactor(tx,db.rows('user')[0],code))); // same step cannot be replayed
 await assert.rejects(db.$transaction(tx=>auth.secondFactor(tx,db.rows('user')[0],code==='000000'?'111111':'000000')));
 // A later code from the same legacy entry re-authenticates a sensitive action (disable).
 db.rows('user')[0].mfaLastStep=BigInt(Math.floor(Date.now()/30000)-2);
 await auth.mfaChange(req,actor,{password:PASS,code:nowCode(fromApp,-1)},'disable',{cookie(){}});
 assert.equal(db.rows('user')[0].mfaEnabledAt,null);
}));

test('public sender confirmation page is branded and still posts the same token',()=>{
 const controller=Object.create(SendingController.prototype),headers={};let html='';
 const res={setHeader:(k,v)=>{headers[k]=v;},type(){return this;},send(v){html=v;return this;}};
 controller.confirmPage('tok_"<x>',res);
 assert.match(html,/EMAILGENZ<\/small>/);assert.match(html,/for your EmailGenZ workspace\./);assert.doesNotMatch(html,OLD);
 assert.match(html,/<form method="post" action="\/api\/public\/sender-confirmation"><input type="hidden" name="token" value="tok_&quot;&lt;x&gt;">/);
 assert.equal(headers['Cache-Control'],'no-store');assert.match(headers['Content-Security-Policy'],/form-action 'self'/);
});
