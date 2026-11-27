const {test}=require('node:test'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),path=require('node:path');
const {startupError}=require('../dist/startup-logging');
test('startup diagnostics preserve only allowlisted codes, never exception content',()=>{
  const secret='synthetic-secret-canary';
  for(const code of ['P1001','P2028','EADDRINUSE','CONFIG_JWT_SECRET']){
    const error=Object.assign(new Error(secret),{code,meta:{password:secret},cause:new Error(secret)});
    assert.deepEqual(startupError(error),{event:'BACKEND_STARTUP_FAILED',code});
    assert.ok(!JSON.stringify(startupError(error)).includes(secret));
  }
  assert.equal(startupError({errorCode:'P1000',message:secret}).code,'P1000');
  assert.equal(startupError({code:secret,name:secret,stack:secret}).code,'UNCLASSIFIED');
  assert.equal(startupError(new Proxy({},{get(){throw Error(secret);}})).code,'UNCLASSIFIED');
});
test('real bootstrap and Nest initialization failures are sanitized before either logger can serialize them',()=>{
  const modulePath=path.resolve(__dirname,'../dist/main.js');
  const code=`const Module=require('node:module'),original=Module._load;Module._load=function(name,...args){if(name==='./module')return{AppModule:class{}};if(name==='@nestjs/core')return{NestFactory:{create:async(_module,options)=>{if(options.abortOnError!==false)throw Error('unsafe abort behavior');const e=Object.assign(new Error('synthetic-private-password postgres://credential-canary'),{code:'P1001',meta:{token:'private-token-canary'}});options.logger.error(e,e.stack);throw e;}}};return original.call(this,name,...args)};require(${JSON.stringify(modulePath)});`;
  const r=spawnSync(process.execPath,['-e',code],{cwd:path.join(__dirname,'..'),encoding:'utf8',env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,TMPDIR:process.env.TMPDIR,NODE_ENV:'production',JWT_SECRET:'synthetic-startup-test-secret-32-characters',DATABASE_URL:'postgresql://127.0.0.1:1/unused'},timeout:30000,windowsHide:true});
  assert.equal(r.status,1);const output=r.stdout+r.stderr;assert.match(output,/BACKEND_FRAMEWORK_ERROR/);assert.match(output,/BACKEND_STARTUP_FAILED/);assert.match(output,/P1001/);assert.doesNotMatch(output,/synthetic-private-password|credential-canary|private-token-canary|Error:|at bootstrap/);
});
test('production invitation response never exposes code; off delivery and denied roles cannot create invitations',async()=>{
  const {SaaSController}=require('../dist/saas.controller'),{setAuthenticated}=require('../dist/auth/request-security');
  const previous={NODE_ENV:process.env.NODE_ENV,APP_ORIGIN:process.env.APP_ORIGIN};
  try{
    process.env.NODE_ENV='production';process.env.APP_ORIGIN='https://app.example.test';
    const req={headers:{origin:process.env.APP_ORIGIN}};setAuthenticated(req,{sub:'actor',sid:'session',purpose:'session'});
    let role='OWNER',created=0,mode='resend';const limits=[],queued=[],audits=[];
    const tx={invitation:{create:async({data})=>{created++;assert.match(data.tokenHash,/^[a-f0-9]{64}$/);return{id:'invitation',email:data.email,role:data.role,expiresAt:data.expiresAt};}},auditEvent:{create:async({data})=>{audits.push(data);return data;}}};
    const db={membership:{findUnique:async()=>({userId:'actor',role,status:'ACTIVE'})},user:{findUnique:async()=>null},$transaction:async f=>f(tx)};
    const mail={mode:()=>mode,enqueueInvitation:async(...args)=>{assert.match(args[4],/^[a-f0-9]{64}$/);queued.push(args);}};
    const auth={limit:async(...args)=>limits.push(args)};
    const controller=new SaaSController(db,{}, {},mail,auth);
    const result=await controller.invite(req,'workspace',{email:'recipient@example.test',role:'EDITOR'});
    assert.equal(audits.at(-1).action,'workspace.invitation.created');assert.doesNotMatch(JSON.stringify(audits),/@/);
    assert.equal(result.delivery,'queued');assert.equal('developmentInviteToken' in result,false);assert.equal(created,1);assert.equal(queued.length,1);assert.equal(limits.length,2);
    assert.ok(!JSON.stringify(result).includes(queued[0][4]));
    mode='off';await assert.rejects(controller.invite(req,'workspace',{email:'recipient@example.test',role:'EDITOR'}),e=>e.getStatus()===503);assert.equal(created,1);
    mode='resend';role='ANALYST';await assert.rejects(controller.invite(req,'workspace',{email:'recipient@example.test',role:'EDITOR'}),e=>e.getStatus()===403);assert.equal(created,1);
    role='ADMIN';await assert.rejects(controller.invite(req,'workspace',{email:'recipient@example.test',role:'ADMIN'}),e=>e.getStatus()===403);assert.equal(created,1);
    role='OWNER';auth.limit=async()=>{throw Object.assign(new Error('throttled'),{getStatus:()=>429});};await assert.rejects(controller.invite(req,'workspace',{email:'recipient@example.test',role:'EDITOR'}),e=>e.getStatus()===429);assert.equal(created,1);
  }finally{for(const [k,v]of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
