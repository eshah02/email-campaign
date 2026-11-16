// Only loopback UI, with every API request mocked and all external destinations blocked.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),directory='D:/campaign-os.logs/security-investigation';
const {chromium}=require('../../frontend/node_modules/@playwright/test');
(async()=>{
  const env={...process.env,TEMP:'D:/DevTools/temp',TMP:'D:/DevTools/temp',TMPDIR:'D:/DevTools/temp',NEXT_DIST_DIR:'.next-security',NEXT_TELEMETRY_DISABLED:'1'};
  const log=fs.openSync(path.join(directory,'local-frontend.txt'),'w');
  const child=spawn(process.execPath,[path.join(root,'frontend/node_modules/next/dist/bin/next'),'start','-p','3099','-H','127.0.0.1'],{cwd:path.join(root,'frontend'),env,windowsHide:true,stdio:['ignore',log,log]});
  let browser;
  try{
    let ready=false;for(let i=0;i<40;i++){try{const response=await fetch('http://127.0.0.1:3099');if(response.ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,500));}
    assert.ok(ready,'Isolated frontend did not start');
    browser=await chromium.launch({headless:true,env});const results=[];
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',acceptDownloads:false});
      let mocked=0,externalBlocked=0;
      await context.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!=='http://127.0.0.1:3099'){externalBlocked++;return route.abort();}
        if(url.pathname.startsWith('/api/')){mocked++;return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({message:'Sign in required'})});}
        return route.continue();
      });
      const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.name));
      const response=await page.goto('http://127.0.0.1:3099');
      await page.getByRole('heading',{name:'Welcome back'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Create account',exact:true}).count(),0);
      assert.ok(await page.getByText('Public registration is currently unavailable.').isVisible());
      assert.equal(await page.getByLabel('Password',{exact:true}).inputValue(),'');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
      const headers=response.headers();assert.equal(headers['x-frame-options'],'DENY');assert.match(headers['content-security-policy'],/frame-ancestors 'none'/);assert.equal(headers['referrer-policy'],'no-referrer');
      assert.equal(errors.length,0);
      results.push({width,loginVisible:true,registrationClosed:true,noHorizontalOverflow:true,apiRequestsMocked:mocked,externalRequestsBlocked:externalBlocked,pageErrors:errors.length,securityHeadersPresent:true});
      await context.close();
    }
    fs.writeFileSync(path.join(directory,'browser-check.json'),JSON.stringify({observedAt:new Date().toISOString(),credentialsSubmitted:false,productionSiteVisited:false,results},null,2));
    console.log(JSON.stringify(results,null,2));
  }finally{await browser?.close();child.kill();fs.closeSync(log);}
})().catch(error=>{console.error(JSON.stringify({failed:true,error: String(error.message).replace(/https?:\/\/\S+/g,'[URL withheld]').slice(0,400)}));process.exitCode=1;});
