const {test}=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto');
const c=require('../dist/auth/crypto'),{TransactionalEmail,appOrigin}=require('../dist/auth/transactional-email');
test('Scrypt passwords preserve spaces, reject malformed hashes and support existing bcrypt accounts',async()=>{
  const value='  A long unique password  ',hash=await c.hashPassword(value);assert.equal(await c.checkPassword(value,hash),true);assert.equal(await c.checkPassword(value.trim(),hash),false);assert.equal(await c.checkPassword('wrong',hash),false);
  assert.equal(await c.checkPassword('anything','scrypt$v1$bad$bad'),false);
  const old=await require('bcryptjs').hash('legacy-account-password',4);assert.equal(await c.checkPassword('legacy-account-password',old),true);
  for(const invalid of ['short','password1234','x'.repeat(129)])assert.throws(()=>c.password(invalid));
  assert.equal(c.password(value),value);assert.equal(c.email(' OWNER@EXAMPLE.TEST '),'owner@example.test');
});
test('TOTP matches RFC 6238 SHA-1 vectors and enforces replay/window limits',()=>{
  const secret=c.base32(Buffer.from('12345678901234567890'));
  for(const [seconds,expected]of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037'],[20000000000,'65353130']])assert.equal(c.totp(secret,Math.floor(seconds/30),8),expected);
  const now=1700000000000,step=Math.floor(now/30000),code=c.totp(secret,step);
  assert.equal(c.totpStep(secret,code,-1n,now),BigInt(step));assert.equal(c.totpStep(secret,code,BigInt(step),now),null);assert.equal(c.totpStep(secret,c.totp(secret,step-2),-1n,now),null);assert.equal(c.totpStep(secret,'not-a-code',-1n,now),null);
});
test('MFA encryption authenticates user binding, supports retained keys, and fails closed on missing configuration',()=>{
  const saved={AUTH_MFA_KEYS:process.env.AUTH_MFA_KEYS,AUTH_MFA_ACTIVE_KEY_ID:process.env.AUTH_MFA_ACTIVE_KEY_ID};try{
    const keys={first:crypto.randomBytes(32).toString('base64'),second:crypto.randomBytes(32).toString('base64')};process.env.AUTH_MFA_KEYS=JSON.stringify(keys);process.env.AUTH_MFA_ACTIVE_KEY_ID='first';
    const encrypted=c.encryptMfa('one','ISOLATEDSECRET');assert.equal(c.decryptMfa('one',encrypted),'ISOLATEDSECRET');assert.throws(()=>c.decryptMfa('two',encrypted));assert.throws(()=>c.decryptMfa('one',encrypted.slice(0,-2)+'zz'));
    process.env.AUTH_MFA_ACTIVE_KEY_ID='second';assert.equal(c.decryptMfa('one',encrypted),'ISOLATEDSECRET');delete process.env.AUTH_MFA_KEYS;assert.equal(c.mfaConfigured(),false);
    assert.equal(c.recoveryHash('one','ABCD-EFGH-1234-5678'),c.recoveryHash('one','abcdefgh12345678'));assert.notEqual(c.recoveryHash('two','abcdefgh12345678'),c.recoveryHash('one','abcdefgh12345678'));
  }finally{for(const [key,value]of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
test('Transactional email is off by default and capture cannot run in production',async()=>{
  const saved={...process.env};try{
    for(const key of ['AUTH_EMAIL_MODE','AUTH_EMAIL_DELIVERY_ENABLED','AUTH_EMAIL_API_KEY','AUTH_EMAIL_FROM','AUTH_EMAIL_CAPTURE_ENABLED'])delete process.env[key];
    const adapter=new TransactionalEmail({});assert.equal(adapter.mode(),'off');await assert.rejects(adapter.send({to:'fixture@example.test',subject:'fixture',text:'fixture'},'one'));
    process.env.AUTH_EMAIL_MODE='capture';process.env.AUTH_EMAIL_CAPTURE_ENABLED='true';process.env.NODE_ENV='production';assert.equal(adapter.mode(),'off');process.env.NODE_ENV='test';assert.equal(adapter.mode(),'off');Object.assign(process.env,{AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'test'});assert.equal(adapter.mode(),'capture');await adapter.send({to:'fixture@example.test',subject:'fixture',text:'fixture'},'one');assert.equal(adapter.captures.length,1);
    process.env.APP_ORIGIN='https://app.example.test/?token=bad';assert.throws(()=>appOrigin());
  }finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
test('Production registration requires explicit review and session cookies remain secure',()=>{
  const {AuthService}=require('../dist/auth/auth.service'),saved={...process.env};
  try{
    const service=new AuthService({},{});process.env.NODE_ENV='production';delete process.env.AUTH_REGISTRATION_MODE;delete process.env.AUTH_SECURITY_REVIEW_APPROVED;assert.equal(service.registrationMode(),'closed');process.env.AUTH_REGISTRATION_MODE='open';assert.equal(service.registrationMode(),'closed');process.env.AUTH_SECURITY_REVIEW_APPROVED='true';assert.equal(service.registrationMode(),'open');process.env.AUTH_REGISTRATION_MODE='allowlist';assert.equal(service.registrationMode(),'allowlist');
    let options;service.setCookie({cookie:(_name,_token,value)=>{options=value;}},'isolated-fixture');assert.equal(options.secure,true);assert.equal(options.httpOnly,true);assert.equal(options.sameSite,'lax');assert.equal(options.path,'/');
  }finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
