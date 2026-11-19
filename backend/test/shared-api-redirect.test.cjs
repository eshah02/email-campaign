const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),vm=require('node:vm'),ts=require('typescript');
const serve=handler=>new Promise(resolve=>{const server=http.createServer(handler);server.listen(0,'127.0.0.1',()=>resolve(server));}),close=server=>new Promise(resolve=>server.close(resolve));
test('shared API transport cannot replay sensitive POST bodies through same-origin or foreign 307/308 redirects',async t=>{
  let forwarded=0,status=307,foreign=false;
  const destination=await serve((_req,res)=>{forwarded++;res.setHeader('Content-Type','application/json');res.end('{"unexpected":true}');});
  const source=await serve((req,res)=>{if(req.url==='/destination'){forwarded++;res.setHeader('Content-Type','application/json');res.end('{"unexpected":true}');return;}res.writeHead(status,{Location:foreign?'http://127.0.0.1:'+destination.address().port+'/destination':'/destination'});res.end();});
  try{
    const module={exports:{}},code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../../frontend/lib/api.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    vm.runInNewContext(code,{module,exports:module.exports,fetch:(url,options)=>{assert.equal(options.redirect,'error');assert.equal(options.credentials,'same-origin');return fetch('http://127.0.0.1:'+source.address().port+url,options);}});
    for(const code of [307,308])for(const external of [false,true])await t.test(`${code} ${external?'foreign':'same-origin'} blocks replay even if caller asks to follow`,async()=>{
      status=code;foreign=external;await assert.rejects(module.exports.api('/mock-credentials',{method:'POST',redirect:'follow',body:JSON.stringify({credential:'synthetic-local-only-canary'})}));assert.equal(forwarded,0);
    });
  }finally{await close(source);await close(destination);}
});
