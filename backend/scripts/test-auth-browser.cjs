// Local QA backend + production-built frontend. No real credentials, providers or customer records.
require('reflect-metadata');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),dest=process.env.AUTH_QA_EVIDENCE_DIR||'D:/campaign-os.logs/auth-7.5';
const {chromium}=require('../../frontend/node_modules/@playwright/test');
(async()=>{
  if(process.env.AUTH_QA_SCHEMA_MIGRATIONS_APPROVED!=='true')throw Error('Separate approval required for database-backed browser fixture writes');
  Object.assign(process.env,{AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_KEYS:JSON.stringify({qa:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'qa',VERIFY_SMTP_ENABLED:'false'});
  process.loadEnvFile(path.join(root,'backend/.env'));const url=new URL(process.env.DATABASE_URL);
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw Error('Local database required');
  const evidence=JSON.parse(fs.readFileSync(path.join(dest,'integration.json')));if(!/^campaignos_auth75_\d+$/.test(evidence.schema))throw Error('Reviewed QA schema required');url.searchParams.set('schema',evidence.schema);
  Object.assign(process.env,{DATABASE_URL:url.href,NODE_ENV:'test',APP_ORIGIN:'http://127.0.0.1:3098',JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_REGISTRATION_MODE:'open',AUTH_EMAIL_MODE:'capture',AUTH_EMAIL_CAPTURE_ENABLED:'true',AUTH_EMAIL_DELIVERY_ENABLED:'false',AUTH_MFA_KEYS:JSON.stringify({browser:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'browser',ENABLE_CAMPAIGN_SENDING:'false',SMTP_PROBING_ENABLED:'false',ENABLE_SMTP_PROBING:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false',GOOGLE_GMAIL_SENDING_ENABLED:'false',ENABLE_POSTMASTER:'false',ENABLE_ENGAGEMENT_TRACKING:'false'});
  const {NestFactory}=require('@nestjs/core'),{AppModule}=require('../dist/module'),{ApiErrors}=require('../dist/api-errors'),{bodyParsers}=require('../dist/http-parsers'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{totp}=require('../dist/auth/crypto');
  const app=await NestFactory.create(AppModule,{logger:false,bodyParser:false});app.use(bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(4017,'127.0.0.1');const mail=app.get(TransactionalEmail);mail.onModuleDestroy();
  const log=fs.openSync(path.join(dest,'browser-frontend.txt'),'w');
  const frontendEnv={...process.env,NODE_ENV:'production',NEXT_DIST_DIR:process.env.AUTH_QA_FRONTEND_DIST||'.next-auth75',API_PROXY_ORIGIN:'http://127.0.0.1:4017',NEXT_TELEMETRY_DISABLED:'1'};
  delete frontendEnv.NODE_OPTIONS;delete frontendEnv.DATABASE_URL;delete frontendEnv.JWT_SECRET;delete frontendEnv.AUTH_MFA_KEYS;delete frontendEnv.AUTH_EMAIL_KEYS;
  const child=spawn(process.execPath,[path.join(root,'frontend/node_modules/next/dist/bin/next'),'start','-p','3098','-H','127.0.0.1'],{cwd:path.join(root,'frontend'),env:frontendEnv,windowsHide:true,stdio:['ignore',log,log]});
  let browser,lastPage;const httpFailures=[];let phase='startup';
  try{
    let ready=false;for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:3098')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}assert.ok(ready,'Local frontend must start');
    browser=await chromium.launch({headless:true});const results=[];
    async function token(address,kind){const seen=new Set(mail.captures);for(let i=0;i<20;i++){await mail.tick();const captured=mail.captures.find(x=>!seen.has(x)&&x.to===address&&x.text.includes('/auth/'+kind));if(captured)return captured.text.match(/#token=([A-Za-z0-9_-]{43})/)[1];}throw Error('Local transactional capture missing');}
    for(const [width,theme]of [[1440,'dark'],[1440,'light'],[820,'dark'],[820,'light'],[390,'dark'],[390,'light']]){
      const context=await browser.newContext({viewport:{width,height:1100},serviceWorkers:'block',acceptDownloads:false});
      await context.addInitScript(theme=>{localStorage.setItem('campaignos-theme',theme);},theme);
      let blocked=0;const blockedOrigins=new Set();await context.route('**/*',async route=>{const u=new URL(route.request().url()),origin=u.origin;if(origin!=='http://127.0.0.1:3098'){blocked++;blockedOrigins.add(origin);return route.abort();}if(process.env.AUTH_QA_BROWSER_API_INTERCEPT==='true'&&u.pathname.startsWith('/api/'))return route.fulfill({response:await route.fetch({url:'http://127.0.0.1:4017'+u.pathname+u.search,headers:{...route.request().headers(),origin:'http://127.0.0.1:3098'}})});return route.continue();});
      const page=await context.newPage(),errors=[];lastPage=page;phase=`${width}-${theme}:signup`;page.on('pageerror',e=>errors.push(e.name));page.on('dialog',dialog=>dialog.accept());
      page.on('response',response=>{const u=new URL(response.url());if(u.pathname.startsWith('/api/')&&response.status()>=400)httpFailures.push({phase,path:u.pathname,status:response.status()});});
      const address=`browser-${width}-${Date.now()}@example.test`,password='Browser test password !123';
      await page.goto('http://127.0.0.1:3098/auth/signup');await page.getByLabel('Your name').fill('Synthetic browser user');await page.getByLabel('Email address',{exact:true}).fill(address);await page.getByLabel('Password',{exact:true}).fill(password);await page.getByLabel('Confirm password',{exact:true}).fill(password);await page.getByRole('button',{name:'Create account',exact:true}).click();await page.getByRole('status').waitFor();
      phase=`${width}-${theme}:verification`;const verification=await token(address,'verify-email');await page.goto('http://127.0.0.1:3098/auth/verify-email#token='+verification);await page.getByRole('button',{name:'Confirm email verification'}).waitFor();await page.waitForFunction(()=>location.hash==='');await page.getByRole('button',{name:'Confirm email verification'}).click();await page.getByText('Email verified. You can now sign in.',{exact:true}).waitFor();
      await page.goto('http://127.0.0.1:3098/auth/login');await page.getByLabel('Email address',{exact:true}).fill(address);await page.getByLabel('Password',{exact:true}).fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.getByRole('heading',{name:'Create a workspace'}).waitFor();
      await page.getByLabel('Workspace name',{exact:true}).fill('Synthetic preservation workspace');await page.getByRole('button',{name:'Create workspace',exact:true}).click();await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
      // Verify the real database-backed session survives a fresh document load.
      await page.reload();await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
      const sessionCookie=(await context.cookies()).find(item=>item.name==='saas_session');assert.ok(sessionCookie?.httpOnly);assert.equal(sessionCookie.sameSite,'Lax');assert.equal(sessionCookie.path,'/');
      const navigation=['Overview','Getting started','Campaigns','Audience intelligence','Experiments','Optimization','Automations','Sending infrastructure','Analytics','Deliverability center','Sender reputation','Health alerts','Contacts','Audience segments','Email verification','Tags','Import history','Suppression list','Contributors','Workspace settings'];
      for(const name of navigation){
        if(width<=800)await page.getByRole('button',{name:'Open navigation',exact:true}).click();
        const scope=['Contributors','Workspace settings'].includes(name)?page:page.getByRole('navigation',{name:'Main navigation',exact:true});await scope.getByRole('button',{name,exact:true}).click();
        await page.getByRole('heading',{level:1,name,exact:true}).waitFor();await page.waitForTimeout(80);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Dashboard overflow at '+width+' '+name);
      }
      await page.screenshot({path:path.join(dest,`dashboard-${width}-${theme}.png`),fullPage:true});
      await page.goto('http://127.0.0.1:3098/account/security');await page.getByText('Your email is verified.',{exact:true}).waitFor();await page.getByLabel('Current password',{exact:true}).fill(password);await page.getByRole('button',{name:'Set up authenticator',exact:true}).click();const setup=page.getByLabel('Setup key');await setup.waitFor();const secret=await setup.inputValue();await page.getByLabel('Authenticator or recovery code',{exact:true}).fill(totp(secret,Math.floor(Date.now()/30000)));await page.getByRole('button',{name:'Confirm authenticator',exact:true}).click();await page.getByRole('heading',{name:'Save these recovery codes'}).waitFor();const codes=await page.locator('.auth-recovery-codes code').allTextContents();assert.equal(codes.length,10);await page.getByRole('button',{name:'I have saved my codes'}).click();assert.equal(await page.locator('.auth-recovery-codes').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.getByRole('button',{name:'Sign out all devices',exact:true}).click();await page.waitForURL('**/auth/login');
      phase=`${width}-${theme}:recovery`;await page.getByRole('link',{name:'Forgot password?'}).click();await page.getByLabel('Email address',{exact:true}).fill(address);await page.getByRole('button',{name:'Send recovery link',exact:true}).click();await page.getByRole('status').waitFor();const reset=await token(address,'reset-password');
      await page.goto('http://127.0.0.1:3098/auth/reset-password#token='+reset);await page.waitForFunction(()=>location.hash==='');await page.getByLabel('New password',{exact:true}).fill(password+' new');await page.getByLabel('Confirm password',{exact:true}).fill(password+' new');await page.getByLabel('Authenticator or recovery code').fill(codes[0]);await page.getByRole('button',{name:'Update password'}).click();await page.getByText('Password updated. Sign in again on each device.',{exact:true}).waitFor();
      assert.equal(errors.length,0,'Browser page errors: '+errors.join(', '));assert.equal(blocked,0,'Unexpected destinations: '+[...blockedOrigins].join(', '));results.push({width,theme,signup:true,verification:true,login:true,workspaceCreation:true,dashboardNavigation:navigation,mfaSetup:true,recoveryCodes:true,logoutAll:true,passwordRecovery:true,fragmentRemoved:true,noOverflow:true,pageErrors:errors.length,externalRequests:blocked});
      await context.close();
      console.log(JSON.stringify({browserFlowPassed:true,width,theme,navigationRoutes:20}));
    }
    fs.writeFileSync(path.join(dest,'browser.json'),JSON.stringify({recordedAt:new Date().toISOString(),localOnly:true,realCustomerCredentialsUsed:false,externalEmailsSent:0,results},null,2));console.log(JSON.stringify(results,null,2));
  }catch(error){
    fs.writeFileSync(path.join(dest,'browser-failure.json'),JSON.stringify({phase,httpFailures,pageErrorsPresent:!!lastPage&&await lastPage.locator('[role="alert"]').count()>0},null,2));throw error;
  }finally{await browser?.close();child.kill();fs.closeSync(log);await app.close();}
})().catch(error=>{console.error(JSON.stringify({failed:true,message:String(error.message).replace(/https?:\/\/\S+|(?:token|secret|code)=[^\s]+/gi,'[sensitive URL withheld]').slice(0,700)}));process.exitCode=1;});
