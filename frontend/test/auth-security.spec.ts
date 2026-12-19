import { test,expect } from '@playwright/test';

for(const {width,theme} of [{width:1440,theme:'dark'},{width:820,theme:'light'},{width:390,theme:'dark'}]){
  test(`${width}px ${theme}: production invitations queue recipient mail without displaying an inviter token`,async({page})=>{
    await page.setViewportSize({width,height:1000});await page.addInitScript(theme=>localStorage.setItem('campaignos-theme',theme),theme);
    await invitationFixture(page,()=>({delivery:'queued'}));await page.goto('/#contributors');
    await page.locator('.invite-form input[type=email]').fill('recipient@example.test');await page.getByRole('button',{name:'Create invitation',exact:true}).click();
    await expect(page.getByText('Invitation email queued for the recipient. They can sign in and paste the emailed code in Workspaces.')).toBeVisible();
    await expect(page.getByLabel('Development invitation token')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
  });
}
test('invitation delivery failure stays explicit and older development responses remain compatible',async({page})=>{
  let fail=true;await invitationFixture(page,()=>fail?null:{developmentInviteToken:'synthetic-development-invitation'});await page.goto('/#contributors');
  await page.locator('.invite-form input[type=email]').fill('recipient@example.test');await page.getByRole('button',{name:'Create invitation',exact:true}).click();
  await expect(page.getByText('Service unavailable (HTTP 503). Try again later.')).toBeVisible();await expect(page.getByLabel('Development invitation token')).toHaveCount(0);
  fail=false;await page.getByRole('button',{name:'Create invitation',exact:true}).click();await expect(page.getByLabel('Development invitation token')).toHaveValue('synthetic-development-invitation');
});
async function invitationFixture(page:import('@playwright/test').Page,response:()=>Record<string,string>|null){
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('Unexpected external request');if(!url.pathname.startsWith('/api/'))return route.continue();
    if(request.method()==='POST'){
      expect(url.pathname).toBe('/api/workspaces/qa/invitations');expect(request.postDataJSON()).toEqual({email:'recipient@example.test',role:'EDITOR'});
      const data=response();return route.fulfill(data?{status:201,json:{id:'qa-invitation',...data}}:{status:503,json:{message:'Invitation email delivery is unavailable'}});
    }
    const replies:Record<string,unknown>={
      '/api/auth/me':{user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}},
      '/api/auth/config':{registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:false,workspaceMfaPolicyAvailable:false},
      '/api/workspaces':[{role:'OWNER',workspace:{id:'qa',name:'QA workspace',slug:'qa'}}],
      '/api/workspaces/qa/summary':{members:1,contacts:0,subscribed:0,unsubscribed:0,segments:0,recentImports:0,recentContacts:[],recentImportJobs:[]},
      '/api/workspaces/qa/members':[{id:'qa-member',role:'OWNER',status:'ACTIVE',user:{id:'qa-owner',email:'owner@example.test',displayName:'QA owner'}}],
      // Phase 3B member administration (Owner/Admin Contributors view).
      '/api/workspaces/qa/member-admin':{actorRole:'OWNER',assignableRoles:['OWNER','ADMIN','CAMPAIGN_MANAGER','EDITOR','ANALYST'],members:[{id:'qa-member',userId:'qa-owner',email:'owner@example.test',displayName:'QA owner',role:'OWNER',status:'ACTIVE',joinedAt:'2026-11-01T10:00:00Z',self:true,manageable:false,activeSenderGrants:0,personalSenders:0,googleConnections:0}],invitations:[]},
    };
    if(!(url.pathname in replies))throw Error('Unexpected API route');return route.fulfill({json:replies[url.pathname]});
  });
}

test('deployed extensions-off contract keeps account security usable without workspace policy requests',async({page})=>{
  const paths:string[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='http://127.0.0.1:3105')throw Error('Unexpected external request');
    if(!url.pathname.startsWith('/api/'))return route.continue();
    paths.push(url.pathname);
    const responses:Record<string,unknown>={
      '/api/auth/config':{registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:true,workspaceMfaPolicyAvailable:false},
      '/api/auth/me':{user:{email:'synthetic@example.test',emailVerified:true,mfaEnabled:false}},
      '/api/auth/sessions':{sessions:[]},
      '/api/auth/security':{events:[]},
    };
    if(!(url.pathname in responses))throw Error('Unexpected API request');
    return route.fulfill({json:responses[url.pathname]});
  });
  await page.goto('/account/security');
  await expect(page.getByRole('heading',{name:'Change password',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Recent account activity',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Workspace MFA policy',exact:true})).toHaveCount(0);
  expect(paths).toContain('/api/auth/security');
  expect(paths.some(path=>path.includes('/policy')||path==='/api/workspaces')).toBe(false);
});
test('signup waits for configuration without collecting credentials or submitting requests',async({page})=>{
  let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});let submissions=0;
  await page.route('**/api/auth/config',async route=>{await pending;return route.fulfill({json:{registrationMode:'open',emailDeliveryAvailable:true}});});
  await page.route('**/api/auth/signup',async route=>{submissions++;return route.abort();});
  await page.goto('/auth/signup');await expect(page.getByRole('status')).toHaveText('Checking registration availability…');await expect(page.locator('input[type="password"],input[type="email"]')).toHaveCount(0);expect(submissions).toBe(0);
  release();await expect(page.getByLabel('Email address',{exact:true})).toBeVisible();await expect(page.getByLabel('Password',{exact:true})).toBeVisible();
});
for(const state of ['closed','email-off','unreachable'] as const)test(`signup collects no credentials when ${state}`,async({page})=>{
  let submissions=0;await page.route('**/api/auth/config',route=>state==='unreachable'?route.abort():route.fulfill({json:{registrationMode:state==='closed'?'closed':'open',emailDeliveryAvailable:false}}));
  await page.route('**/api/auth/signup',async route=>{submissions++;return route.abort();});
  await page.goto('/auth/signup');await expect(page.getByRole('status')).toHaveText(state==='email-off'?'Account registration is unavailable while email delivery is offline. Please try again later.':'Public registration is currently unavailable.');
  await expect(page.locator('input[type="password"],input[type="email"]')).toHaveCount(0);await expect(page.getByRole('button',{name:'Create account',exact:true})).toHaveCount(0);expect(submissions).toBe(0);
  await page.goto('/auth/login');await expect(page.getByLabel('Password',{exact:true})).toBeVisible();
});
for(const status of [307,308])for(const foreign of [false,true])test(`credential-bearing auth POST refuses ${status} ${foreign?'foreign':'same-origin'} redirects`,async({page})=>{
  let posts=0,replays=0;
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!=='http://127.0.0.1:3105'||u.pathname==='/credential-replay-trap'){replays++;return route.abort();}
    if(u.pathname==='/api/auth/config')return route.fulfill({json:{registrationMode:'closed',emailDeliveryAvailable:false}});
    if(u.pathname==='/api/auth/login'){posts++;return route.fulfill({status,headers:{Location:(foreign?'https://example.invalid':'http://127.0.0.1:3105')+'/credential-replay-trap'}});}
    return route.continue();
  });
  await page.goto('/auth/login');await page.getByLabel('Email address',{exact:true}).fill('synthetic@example.test');await page.getByLabel('Password',{exact:true}).fill('Synthetic transport test password');await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.locator('.form-error[role="alert"]')).toBeVisible();expect(posts).toBe(1);expect(replays).toBe(0);
});
test('account security exposes no credential prompts while checking or after a rejected session',async({page})=>{
  let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/**',async route=>{await pending;return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({message:'Sign in required'})});});
  await page.goto('/account/security');await expect(page.getByRole('status')).toHaveText('Checking your session…');await expect(page.locator('input[type="password"]')).toHaveCount(0);
  release();await expect(page.getByRole('link',{name:'Sign in to continue',exact:true})).toBeVisible();await expect(page.locator('input[type="password"]')).toHaveCount(0);await expect(page.getByRole('button',{name:'Set up authenticator',exact:true})).toHaveCount(0);
});
test('account security fails closed on a session/configuration network failure',async({page})=>{
  await page.route('**/api/**',route=>route.abort('connectionfailed'));await page.goto('/account/security');await expect(page.getByText('Account security is unavailable until your session is verified.',{exact:true})).toBeVisible();await expect(page.locator('input[type="password"]')).toHaveCount(0);
});
// Synthetic browser fixtures only. All API calls are intercepted; no real mail,
// account, database or OAuth provider is contacted.
for(const [width,theme]of [[1440,'dark'],[820,'light'],[390,'dark']] as const){
  test(`${width}px ${theme}: confirmation, password visibility, MFA QR/manual setup, activity and workspace policy`,async({page},testInfo)=>{
    await page.setViewportSize({width,height:1000});
    await page.addInitScript(theme=>localStorage.setItem('campaignos-theme',theme),theme);
    const requests:{path:string;body:any}[]=[];let policy=false;
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='http://127.0.0.1:3105')throw Error('Unexpected external request');
      if(!url.pathname.startsWith('/api/'))return route.continue();
      const path=url.pathname,method=route.request().method(),body=route.request().postDataJSON();requests.push({path,body});
      let data:any={};
      if(path==='/api/auth/config')data={registrationMode:'allowlist',emailDeliveryAvailable:true,mfaAvailable:true,workspaceMfaPolicyAvailable:true};
      else if(path==='/api/auth/me')data={user:{email:'browser@example.test',emailVerified:true,mfaEnabled:false}};
      else if(path==='/api/auth/sessions')data={sessions:[]};
      else if(path==='/api/auth/security')data={events:[{id:'a',kind:'LOGIN_SUCCEEDED',createdAt:'2026-11-16T10:00:00Z'},{id:'b',kind:'LOGIN_FAILED',createdAt:'2026-11-16T09:00:00Z'}]};
      else if(path==='/api/auth/mfa/setup')data={secret:'JBSWY3DPEHPK3PXP',uri:'otpauth://totp/CampaignOS:browser@example.test?secret=JBSWY3DPEHPK3PXP&issuer=CampaignOS&algorithm=SHA1&digits=6&period=30'};
      else if(path==='/api/auth/mfa/enable')data={recoveryCodes:['synthetic-code-0001','synthetic-code-0002']};
      else if(path==='/api/workspaces')data=[{role:'OWNER',workspace:{id:'synthetic-workspace',name:'Synthetic workspace'}}];
      else if(path.endsWith('/policy')){if(method==='POST')policy=body.requireMfa;data={requireMfa:policy,enforceAfter:policy?'2026-11-23T10:00:00Z':null,canManage:true};}
      else if(path==='/api/auth/change-password')data={message:'Password changed. Sign in again on every device.'};
      else data={message:'Check your email.'};
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
    });
    await page.goto('/auth/signup');await page.getByLabel('Email address',{exact:true}).fill('browser@example.test');await page.getByLabel('Password',{exact:true}).fill('Synthetic new passphrase');await page.getByLabel('Confirm password',{exact:true}).fill('Different passphrase');
    await page.getByRole('button',{name:'Show password',exact:true}).click();await expect(page.getByLabel('Password',{exact:true})).toHaveAttribute('type','text');await page.getByRole('button',{name:'Hide password',exact:true}).click();
    await page.getByRole('button',{name:'Create account',exact:true}).click();await expect(page.getByRole('region',{name:'Create your account'}).getByRole('alert')).toHaveText('Passwords must match.');expect(requests.filter(r=>r.path==='/api/auth/signup')).toHaveLength(0);
    await page.getByLabel('Confirm password',{exact:true}).fill('Synthetic new passphrase');await page.getByRole('button',{name:'Create account',exact:true}).click();await expect(page.getByRole('region',{name:'Create your account'}).getByRole('alert')).toHaveText('Accept the Terms of Service, Privacy Policy and Acceptable Use Policy to create an account.');expect(requests.filter(r=>r.path==='/api/auth/signup')).toHaveLength(0);
    await page.getByRole('checkbox',{name:/I agree to the Terms of Service/}).check();await page.getByRole('button',{name:'Create account',exact:true}).click();await expect(page.getByRole('status')).toHaveText('Check your email.');
    await page.goto('/auth/reset-password#token=synthetic-fixture');await expect(page.getByLabel('New password',{exact:true})).toBeVisible();await expect.poll(()=>new URL(page.url()).hash).toBe('');await expect(page.getByLabel('Confirm password',{exact:true})).toBeVisible();
    await page.goto('/auth/login');await expect(page.getByRole('link',{name:'Forgot password?'})).toBeVisible();
    await page.goto('/account/security');await expect(page.getByText('login succeeded',{exact:true})).toBeVisible();await expect(page.getByText('login failed',{exact:true})).toBeVisible();
    await page.getByLabel('Current password',{exact:true}).fill('Synthetic current passphrase');await page.getByRole('button',{name:'Set up authenticator',exact:true}).click();await expect(page.locator('.auth-setup-key svg')).toBeVisible();await expect(page.getByLabel('Setup key',{exact:true})).toHaveValue('JBSWY3DPEHPK3PXP');
    await page.getByLabel('Authenticator or recovery code',{exact:true}).fill('123456');await page.getByRole('button',{name:'Confirm authenticator',exact:true}).click();await expect(page.getByRole('heading',{name:'Save these recovery codes'})).toBeVisible();await page.getByRole('button',{name:'I have saved my codes'}).click();await expect(page.getByRole('heading',{name:'Save these recovery codes'})).toHaveCount(0);
    await page.getByRole('button',{name:'Load my workspaces'}).click();await page.getByRole('combobox',{name:'Workspace',exact:true}).selectOption('synthetic-workspace');await page.getByLabel('Password for workspace policy',{exact:true}).fill('Synthetic passphrase');await page.getByLabel('Code for workspace policy').fill('123456');await page.getByRole('button',{name:'Require MFA in seven days'}).click();await expect(page.getByRole('button',{name:'Make MFA optional'})).toBeVisible();
    await page.getByLabel('Current password for password change',{exact:true}).fill('Synthetic current passphrase');await page.getByLabel('New password',{exact:true}).fill('Synthetic replacement passphrase');await page.getByLabel('Confirm new password',{exact:true}).fill('Synthetic replacement passphrase');await page.getByRole('button',{name:'Change password',exact:true}).click();await expect(page.getByText('Password changed. Sign in again on every device.',{exact:false})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
    await page.screenshot({path:testInfo.outputPath('synthetic-account-security.png'),fullPage:true});
  });
}
