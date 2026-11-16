const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const ts=require('typescript');
const root=path.resolve(__dirname,'../..');
const {apiOrigin}=require('../../frontend/lib/server/api-origin.cjs');
function load(file,env={},fetcher=()=>{throw Error('Network prohibited in isolated tests');}) {
  const filename=path.join(root,file),module={exports:{}};
  const code=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const localRequire=createRequire(filename);
  const isolatedRequire=name=>name.endsWith('api-origin.cjs')?{apiOrigin:()=>apiOrigin(env)}:localRequire(name);
  vm.runInNewContext(code,{module,exports:module.exports,require:isolatedRequire,process:{env,cwd:()=>root},URL,Headers,Request,Response,AbortSignal,fetch:fetcher},{filename});
  return module.exports;
}
test('API origins fail closed on Vercel and reject paths, credentials and insecure remote targets',()=>{
  assert.equal(apiOrigin({}),'http://127.0.0.1:4000');
  assert.equal(apiOrigin({VERCEL:'1',API_PROXY_ORIGIN:'https://backend.example.test/'}),'https://backend.example.test');
  for(const value of [undefined,'http://backend.example.test','https://user:pass@backend.example.test','https://backend.example.test/api','https://backend.example.test/?key=x','https://backend.example.test/#x','http://127.0.0.1:4000','https://localhost:4000','javascript:alert(1)'])assert.throws(()=>apiOrigin({VERCEL:'1',API_PROXY_ORIGIN:value}));
});
test('Next rewrites and response protections share validated server configuration',async()=>{
  const config=load('frontend/next.config.ts').default;
  assert.equal((await config.rewrites())[0].destination,'http://127.0.0.1:4000/api/:path*');
  const headers=(await config.headers())[0].headers;
  assert.equal(headers.find(h=>h.key==='X-Frame-Options').value,'DENY');
  assert.match(headers.find(h=>h.key==='Content-Security-Policy').value,/frame-ancestors 'none'/);
  assert.throws(()=>load('frontend/next.config.ts',{VERCEL:'1'}));
});
test('Both OAuth proxies use the configured backend and preserve only same-origin redirects',async()=>{
  for(const provider of ['google','postmaster']){
    const env={VERCEL:'1',API_PROXY_ORIGIN:'https://backend.example.test'};
    const request=new Request(`https://app.example.test/api/integrations/${provider}/callback?code=isolated&state=isolated`,{headers:{Cookie:'isolated=fixture'}});
    const callback=load('frontend/lib/server/oauth-callback.ts',env,async(url,options)=>{
      assert.equal(url.origin,'https://backend.example.test');assert.equal(url.pathname,`/api/integrations/${provider}/callback`);
      assert.equal(url.searchParams.get('code'),'isolated');assert.equal(options.redirect,'manual');assert.equal(options.cache,'no-store');
      assert.equal(options.headers.Cookie,'isolated=fixture');
      return new Response(null,{status:303,headers:{Location:'https://app.example.test/?google_result=connected#onboarding','Set-Cookie':'isolated=; HttpOnly; Secure; SameSite=Lax'}});
    }).oauthCallback;
    const response=await callback(request,provider);
    assert.equal(response.status,303);assert.match(response.headers.get('set-cookie'),/HttpOnly/);assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    for(const target of ['https://evil.example.test/','https://user:pass@app.example.test/','javascript:alert(1)','//evil.example.test/']){
      const rejected=load('frontend/lib/server/oauth-callback.ts',env,async()=>new Response(null,{status:303,headers:{Location:target,'Set-Cookie':'must-not-forward=1'}})).oauthCallback;
      const failure=await rejected(request,provider);assert.equal(failure.status,503);assert.equal(failure.headers.get('set-cookie'),null);assert.equal(failure.headers.get('location'),null);
      assert.doesNotMatch(await failure.text(),/isolated|evil\.example/);
    }
    const unavailable=load('frontend/lib/server/oauth-callback.ts',env,async()=>{throw Error('private-provider-response');}).oauthCallback;
    assert.doesNotMatch(await(await unavailable(request,provider)).text(),/private-provider-response/);
  }
});
test('API helper distinguishes proxy failures without displaying upstream bodies',async()=>{
  for(const [status,expected] of [[404,/API route unavailable/],[502,/Service unavailable/],[503,/Service unavailable/],[504,/Service unavailable/],[500,/HTTP 500/]]){
    const {api}=load('frontend/lib/api.ts',{},async(url,options)=>{assert.equal(url,'/api/auth/signup');assert.equal(options.credentials,'same-origin');return new Response('<html>private-upstream-data</html>',{status});});
    await assert.rejects(api('/auth/signup'),error=>expected.test(error.message)&&!error.message.includes('private-upstream-data'));
  }
  const {api}=load('frontend/lib/api.ts',{},async()=>Response.json({message:'Invalid origin'},{status:403}));
  await assert.rejects(api('/auth/login'),/Invalid origin/);
  await assert.rejects(load('frontend/lib/api.ts',{},async()=>new Response('not json')).api('/health'),/invalid response/);
});
test('Production registration stops before database access; existing origin and session protections remain',async()=>{
  const {protectOrigin,session}=require('../dist/saas.controller');
  const {AuthController}=require('../dist/auth/auth.controller'),{AuthService}=require('../dist/auth/auth.service');
  const previous={NODE_ENV:process.env.NODE_ENV,APP_ORIGIN:process.env.APP_ORIGIN};
  try{
    process.env.NODE_ENV='production';process.env.APP_ORIGIN='https://app.example.test';
    const database=new Proxy({},{get(){throw Error('Database must not be accessed');}});
    const controller=new AuthController(new AuthService(database,{}));
    const request={headers:{origin:'https://app.example.test'}};
    await assert.rejects(controller.signup(request,{},{}),error=>error.getStatus()===403&&error.message==='Public registration is unavailable');
    assert.throws(()=>protectOrigin({headers:{origin:'https://evil.example.test'}}),error=>error.getStatus()===403);
    assert.throws(()=>protectOrigin({headers:{origin:'https://app.example.test','sec-fetch-site':'cross-site'}}),error=>error.getStatus()===403);
    assert.throws(()=>session({headers:{cookie:'saas_session=%E0%A4%A'}}),error=>error.getStatus()===401);
    delete process.env.APP_ORIGIN;
    assert.throws(()=>protectOrigin({headers:{}}),error=>error.getStatus()===503);
  }finally{for(const [key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
test('Request parsers reject compression before decoding and retain signed webhook raw bytes',async()=>{
  const express=require('express'),{gzipSync}=require('node:zlib');
  const {bodyParsers}=require('../dist/http-parsers'),{ApiErrors}=require('../dist/api-errors');
  const app=express();app.use(bodyParsers());
  app.post('/api/webhooks/email-provider',(req,res)=>res.json({body:req.body,raw:req.rawBody.toString('utf8')}));
  app.post('/api/probe',(req,res)=>res.json(req.body));
  app.use((error,_req,res,_next)=>new ApiErrors().catch(error,{switchToHttp:()=>({getResponse:()=>res})}));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  try{
    const origin=`http://127.0.0.1:${server.address().port}`;
    for(const route of ['/api/webhooks/email-provider','/api/probe']){
      const r=await fetch(origin+route,{method:'POST',headers:{'Content-Type':'application/json','Content-Encoding':'gzip'},body:gzipSync('{}')});
      assert.equal(r.status,415);assert.match((await r.json()).message,/Compressed request bodies/);
    }
    const form=await fetch(origin+'/api/probe',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Content-Encoding':'gzip'},body:gzipSync('name=isolated')});assert.equal(form.status,415);
    const hook=await fetch(origin+'/api/webhooks/email-provider',{method:'POST',headers:{'Content-Type':'application/json'},body:'{ "event": "isolated" }'});
    const data=await hook.json();assert.equal(hook.status,200);assert.equal(data.raw,'{ "event": "isolated" }');assert.equal(data.body.event,'isolated');
    const oversized=await fetch(origin+'/api/webhooks/email-provider',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({value:'x'.repeat(262144)})});assert.equal(oversized.status,413);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
