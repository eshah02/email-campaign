const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),http=require('node:http');
const root=path.resolve(__dirname,'../..');
function load(file,fetcher,dependencies={}){
  const module={exports:{}},code=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code,{module,exports:module.exports,fetch:fetcher,require:name=>{assert.ok(name in dependencies,'Unexpected import');return dependencies[name];}});return module.exports;
}
test('dedicated auth transport enforces same-origin/no redirects without changing request bodies or API contracts',async()=>{
  for(const route of ['/auth/login','/auth/signup','/auth/reset-password','/auth/change-password','/auth/mfa/setup','/auth/workspaces/fixture/policy']){
    let seen;const api=load('frontend/lib/api.ts',async(url,options)=>{seen={url,options};return Response.json({ok:true});});
    const {authApi}=load('frontend/components/auth/auth-api.ts',undefined,{'../../lib/api':api});
    const body=JSON.stringify({password:'synthetic-only',code:'synthetic-factor'});await authApi(route,{method:'POST',body,redirect:'follow',mode:'cors',cache:'force-cache'});
    assert.equal(seen.url,'/api'+route);assert.equal(seen.options.body,body);assert.equal(seen.options.method,'POST');assert.equal(seen.options.credentials,'same-origin');assert.equal(seen.options.mode,'same-origin');assert.equal(seen.options.redirect,'error');assert.equal(seen.options.cache,'no-store');
  }
});
test('auth transport does not replay a POST after a same-origin or foreign 307/308 redirect',async()=>{
  let targetHits=0;
  const target=http.createServer((_req,res)=>{targetHits++;res.end('{}');});await new Promise(r=>target.listen(0,'127.0.0.1',r));
  const redirect=http.createServer((req,res)=>{if(req.url==='/replayed'){targetHits++;res.end('{}');return;}res.writeHead(req.url.endsWith('307')?307:308,{Location:req.url.includes('foreign')?`http://127.0.0.1:${target.address().port}/replayed`:'/replayed'});res.end();});await new Promise(r=>redirect.listen(0,'127.0.0.1',r));
  try{
    const base=`http://127.0.0.1:${redirect.address().port}`;
    const api=load('frontend/lib/api.ts',(url,options)=>fetch(base+url,options)),{authApi}=load('frontend/components/auth/auth-api.ts',undefined,{'../../lib/api':api});
    for(const route of ['/auth/foreign307','/auth/foreign308','/auth/local307','/auth/local308'])await assert.rejects(authApi(route,{method:'POST',body:'{"password":"synthetic-only"}'}));
    assert.equal(targetHits,0);
  }finally{redirect.closeAllConnections();target.closeAllConnections();await Promise.all([new Promise(r=>redirect.close(r)),new Promise(r=>target.close(r))]);}
});
test('all dedicated account credential forms use the hardened transport and keep correct password autofill semantics',()=>{
  for(const name of ['auth-portal','account-security','change-password','workspace-mfa-policy']){
    const source=fs.readFileSync(path.join(root,'frontend/components/auth',name+'.tsx'),'utf8');assert.match(source,/authApi as api.*from '\.\/auth-api'/);assert.doesNotMatch(source,/from '\.\.\/\.\.\/lib\/api'/);
  }
  const portal=fs.readFileSync(path.join(root,'frontend/components/auth/auth-portal.tsx'),'utf8');assert.match(portal,/mode==='login'\?'current-password':'new-password'/);assert.match(portal,/Never enter your Google password here/);
});
