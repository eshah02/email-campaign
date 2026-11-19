const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');

test('anonymous public review never submits forms, follows redirects or fetches external embedded resources',async()=>{
  const calls=[],outputs=[],reports=[];
  const front='https://email-campaign-five.vercel.app';
  const source=fs.readFileSync(path.join(__dirname,'../scripts/launch-public-review.cjs'),'utf8');
  let complete;
  const done=new Promise(resolve=>{complete=resolve;});
  const fakeFs={mkdirSync(){},existsSync(){return false;},writeFileSync(file,value){reports.push(JSON.parse(value));}};
  const context={__dirname:path.join(__dirname,'../scripts'),Buffer,URL,AbortSignal,process:{exitCode:0},
    require:name=>name==='node:fs'?fakeFs:require(name),
    console:{log:value=>{outputs.push(value);complete();},error:()=>{throw Error('Unexpected public review failure');}},
    fetch:async(url,options)=>{
      calls.push({url,options});
      const isScript=url.endsWith('/asset.js');
      const body=isScript?'const destination="https://untrusted.example/ignored";':url.endsWith('/api/auth/config')?
        JSON.stringify({registrationMode:'closed',emailDeliveryAvailable:false,privateField:'never-output'}):url.endsWith('/api/health')?'{"ok":true}':
        '<title>CampaignOS</title><script src="/_next/static/asset.js"></script><script src="https://untrusted.example/injected.js"></script><iframe src="https://untrusted.example/embed"></iframe><form action="https://untrusted.example/login?token=never-output"></form>';
      return{status:url.endsWith('/auth/login')?302:200,headers:new Headers({'content-type':isScript?'application/javascript':url.includes('/api/')?'application/json':'text/html',location:'https://untrusted.example/redirect?token=never-output'}),arrayBuffer:async()=>Buffer.from(body)};
    }};
  vm.runInNewContext(source,context,{timeout:1000});await done;
  assert.equal(reports.length,1);assert.equal(calls.length,8);
  for(const {url,options} of calls){assert.ok([front,'https://email-campaign-production-0b690c2e.up.railway.app'].includes(new URL(url).origin));assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');assert.equal(options.method,undefined);assert.equal(options.body,undefined);assert.deepEqual(Object.keys(options.headers),['User-Agent']);}
  assert.equal(reports[0].formsSubmitted,false);assert.equal(reports[0].scriptsExecuted,false);assert.equal(reports[0].redirectsFollowed,false);assert.equal(reports[0].safeBrowsingClearanceVerified,false);
  assert.equal(JSON.stringify(reports).includes('never-output'),false);assert.equal(outputs.length,1);
  assert.equal(reports[0].results.find(x=>x.url.endsWith('/auth/login')).status,302);
  assert.equal(reports[0].results.find(x=>x.url.endsWith('/api/auth/config')).authConfig.registrationMode,'closed');
});
