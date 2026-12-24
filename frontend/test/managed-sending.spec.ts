import {test,expect,type Page} from '@playwright/test';

// Managed Sending setup screen (Sending infrastructure → Managed Sending) against a production build with mocked APIs.
// The server decides availability, subscription and allowed reply-to addresses; these tests check what the screen
// shows for each state and exactly what it submits.
const DOMAIN='send.emailgenz.test';
const status=(over:any={})=>({available:true,entitled:true,domain:DOMAIN,domainReady:true,identity:null,replyToOptions:['owner@example.test'],suggestedName:'Acme Bakery',suggestedPrefix:'acme-bakery',prefixRules:'Use 2 to 32 lowercase letters, numbers and single hyphens, starting and ending with a letter or number.',blockers:[],...over});
const identity={email:`acme-bakery@${DOMAIN}`,prefix:'acme-bakery',displayName:'Acme Bakery',replyTo:'owner@example.test',postalAddress:'1 Main St, Springfield',senderId:'s1',version:1,connectionStatus:'CONNECTED',enabled:true,createdAt:'2026-12-24T10:00:00Z'};
const NONE={DOMAIN:{name:'Domain Sending',active:false,sources:[]},MANAGED:{name:'Managed Sending',active:false,sources:[]},GOOGLE:{name:'Google Sending',active:false,sources:[]}};

// Prefixes the mocked server reports as taken by another workspace or reserved.
const TAKEN=['abc','roots'],RESERVED=['support','admin'],HELD=['acme'],YOURS=['acme-old'];
async function fixture(page:Page,o:{managed:any;role?:string;afterSave?:any}){
 const log={writes:[] as {path:string;body:any}[],errors:[] as string[],checks:[] as string[]};let current=o.managed;
 page.on('pageerror',e=>log.errors.push(e.message));
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url()),p=url.pathname,m=r.method();
  if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked');
  if(!p.startsWith('/api/'))return route.continue();
  const body=r.postData()?JSON.parse(r.postData()!):undefined;
  if(m!=='GET')log.writes.push({path:p,body});
  const ok=(json:any)=>route.fulfill({json});
  if(p==='/api/auth/me')return ok({user:{id:'u1',email:'owner@example.test',displayName:'Owner'}});
  if(p==='/api/auth/config')return ok({registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:false,workspaceMfaPolicyAvailable:false});
  if(p==='/api/workspaces')return ok([{role:o.role||'OWNER',workspace:{id:'ws1',name:'Acme Bakery',slug:'ws1',kind:'INDIVIDUAL',createdAt:'2026-12-01T00:00:00Z'}}]);
  if(p==='/api/workspaces/ws1/summary')return ok({members:1,contacts:0,subscribed:0,unsubscribed:0,segments:0,campaigns:0,recentImports:0,recentContacts:[],recentImportJobs:[]});
  if(p==='/api/workspaces/ws1/members')return ok([]);
  if(p==='/api/workspaces/ws1/billing/entitlements')return ok({methods:current.entitled?{...NONE,MANAGED:{name:'Managed Sending',active:true,sources:[{kind:'STANDALONE',product:'MANAGED'}]}}:NONE});
  if(p==='/api/workspaces/ws1/sending/settings')return ok({configured:true,smtpEnabled:false,perDay:500,perMinute:20});
  if(p==='/api/workspaces/ws1/sending/domains')return ok({items:[]});
  if(p==='/api/workspaces/ws1/sending/relays'||p==='/api/workspaces/ws1/sending/identities')return ok({items:[]});
  if(p==='/api/workspaces/ws1/sending/health')return ok({jobs:[],events:[],observability:'Provider acceptance is not confirmed delivery.'});
  if(p==='/api/workspaces/ws1/sending/managed'&&m==='GET')return ok(current);
  if(p==='/api/workspaces/ws1/sending/managed/prefix'){const x=url.searchParams.get('prefix')||'';log.checks.push(x);
   if(TAKEN.includes(x))return ok({prefix:x,available:false,reason:'TAKEN',message:'This prefix is already used by another sender. Choose another.'});
   if(RESERVED.includes(x))return ok({prefix:x,available:false,reason:'RESERVED',message:'This prefix is reserved for EmailGenZ or system mail. Choose another.'});
   if(HELD.includes(x))return ok({prefix:x,available:false,reason:'HELD',message:'This prefix was recently used by another sender and is held for them for 15 days. Choose another.'});
   if(YOURS.includes(x))return ok({prefix:x,available:true,reason:'YOURS',message:'Your previous prefix, held for you until 2027-01-08. You can use it again.'});
   return ok({prefix:x,available:true,reason:current.identity?.prefix===x?'CURRENT':null,message:'Available.'});}
  if(p==='/api/workspaces/ws1/sending/managed'&&m==='POST'){current=o.afterSave||current;return ok(current);}
  if(p==='/api/billing/plans')return ok({billingEnabled:true,plans:[]});
  if(p==='/api/workspaces/ws1/billing')return ok({billingEnabled:true,canManage:true,workspaceKind:'INDIVIDUAL',hasBillingAccount:false,purchasable:[],subscriptions:[],entitlements:{methods:NONE}});
  if(p==='/api/workspaces/ws1/billing/invoices')return ok({invoices:[]});
  return route.fulfill({status:404,json:{message:'Not in fixture'}});
 });
 return log;
}
async function openManaged(page:Page){
 await page.goto('/#sending');
 await page.getByRole('tablist',{name:'Sending infrastructure'}).getByRole('tab',{name:'Managed Sending'}).click();
 return page.locator('.managed-sending');
}

test('not on sale yet: the tab says Coming soon and offers nothing to configure',async({page})=>{
 const log=await fixture(page,{managed:status({available:false,entitled:false,blockers:['MANAGED_SENDING_NOT_AVAILABLE','MANAGED_SENDING_SUBSCRIPTION_REQUIRED']})});
 const panel=await openManaged(page);
 await expect(panel.getByText('Coming soon')).toBeVisible();
 await expect(panel.locator('form')).toHaveCount(0);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('on sale but not subscribed: no "Coming soon", a Subscribe action that opens Plans & billing',async({page})=>{
 const log=await fixture(page,{managed:status({entitled:false,blockers:['MANAGED_SENDING_SUBSCRIPTION_REQUIRED']})});
 const panel=await openManaged(page);
 await expect(panel.getByText('Coming soon')).toHaveCount(0);
 await expect(panel.getByText('Not subscribed')).toBeVisible();
 await expect(panel.locator('form')).toHaveCount(0);
 await panel.getByRole('button',{name:'Subscribe in Plans & billing'}).click();
 await expect(page).toHaveURL(/#billing$/);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('the overview describes Managed Sending as available (not Coming soon)',async({page})=>{
 await fixture(page,{managed:status()});await page.goto('/#sending');
 const card=page.locator('.sending-method-card',{hasText:'Managed Sending'});
 await expect(card).toContainText('No domain needed');await expect(card).not.toContainText('Coming soon');
});

test('subscribed Owner sets a custom identity: live preview, availability, and exactly the chosen fields are sent',async({page})=>{
 const offers={...identity,email:`offers@${DOMAIN}`,prefix:'offers',displayName:'My Online Store'};
 const log=await fixture(page,{managed:status(),afterSave:status({identity:offers})});
 const panel=await openManaged(page);
 await expect(panel.getByText('Set up your address')).toBeVisible();
 const preview=panel.locator('.managed-sending-preview');
 await expect(preview).toContainText(`Acme Bakery <acme-bakery@${DOMAIN}>`);
 await expect(panel.locator('.managed-prefix-domain')).toHaveText('@'+DOMAIN);
 await expect(panel.locator('.managed-prefix-domain input, input[name="domain"]')).toHaveCount(0);
 await panel.getByLabel('Business display name').fill('My Online Store');
 const prefix=panel.getByLabel('Email prefix');
 await prefix.fill('Offers');
 await expect(prefix).toHaveValue('offers');
 await expect(preview).toContainText(`My Online Store <offers@${DOMAIN}>`);
 await expect(panel.locator('#managed-prefix-status')).toHaveText('Available.');
 await panel.getByLabel('Business postal address').fill('1 Main St, Springfield');
 await panel.getByRole('button',{name:'Create my sending address'}).click();
 expect(log.writes,'the consent box is required before anything is sent').toEqual([]);
 await panel.getByLabel(/I will only send to people who agreed/).check();
 await panel.getByRole('button',{name:'Create my sending address'}).click();
 await expect(panel.getByText(`My Online Store <offers@${DOMAIN}>`)).toBeVisible();
 await expect(panel.getByText('Ready to send')).toBeVisible();
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/sending/managed',body:{displayName:'My Online Store',emailPrefix:'offers',replyTo:'owner@example.test',postalAddress:'1 Main St, Springfield',authorized:true}}]);
 expect(log.errors).toEqual([]);
});

test('taken, reserved and badly formed prefixes are explained and cannot be saved',async({page})=>{
 const log=await fixture(page,{managed:status()});
 const panel=await openManaged(page);
 const prefix=panel.getByLabel('Email prefix'),note=panel.locator('#managed-prefix-status'),save=panel.getByRole('button',{name:'Create my sending address'});
 await prefix.fill('abc');
 await expect(note).toHaveText('This prefix is already used by another sender. Choose another.');await expect(save).toBeDisabled();
 await prefix.fill('support');
 await expect(note).toHaveText(/reserved/);await expect(save).toBeDisabled();
 const checked=log.checks.length;
 for(const bad of ['-abc','abc-','a--b','a']){await prefix.fill(bad);await expect(note).toHaveText(/Use 2 to 32 lowercase letters/);await expect(save).toBeDisabled();}
 await prefix.fill('Ab c@x');await expect(prefix).toHaveValue('ab c@x');await expect(note).toHaveText(/Use 2 to 32/);
 expect(log.checks.length,'badly formed prefixes are not sent to the server').toBe(checked);
 await prefix.fill('abc-marketing');await expect(note).toHaveText('Available.');await expect(save).toBeEnabled();
 expect(log.writes).toEqual([]);
});

test('Owner updates name and prefix later with the current version; the saved identity reloads',async({page})=>{
 const updated={...identity,displayName:'Digital Solutions',prefix:'marketing',email:`marketing@${DOMAIN}`,version:2};
 const log=await fixture(page,{managed:status({identity}),afterSave:status({identity:updated})});
 const panel=await openManaged(page);
 await panel.getByRole('button',{name:'Edit sender identity'}).click();
 await expect(panel.getByLabel('Email prefix')).toHaveValue('acme-bakery');
 await expect(panel.locator('#managed-prefix-status')).toHaveText('Your current prefix.');
 await expect(panel.getByRole('note').filter({hasText:'approved again'})).toBeVisible();
 await panel.getByLabel('Business display name').fill('Digital Solutions');
 await panel.getByLabel('Email prefix').fill('marketing');
 await expect(panel.locator('.managed-sending-preview')).toContainText(`Digital Solutions <marketing@${DOMAIN}>`);
 await expect(panel.locator('#managed-prefix-status')).toHaveText('Available.');
 await panel.getByRole('button',{name:'Save sender identity'}).click();
 // A prefix change asks first, showing both addresses and the 15-day hold; nothing is sent yet.
 const confirm=panel.getByRole('alertdialog',{name:'Change your sending address?'});
 await expect(confirm).toContainText(`Acme Bakery <acme-bakery@${DOMAIN}>`);
 await expect(confirm).toContainText(`Digital Solutions <marketing@${DOMAIN}>`);
 await expect(confirm).toContainText('stays reserved for this workspace for 15 days');
 await expect(confirm).toContainText('no other customer can use it and you can switch back to it');
 expect(log.writes,'nothing is saved before confirming').toEqual([]);
 await confirm.getByRole('button',{name:'Change address'}).click();
 await expect(panel.locator('.managed-sending-address')).toContainText(`Digital Solutions <marketing@${DOMAIN}>`);
 await expect(panel.getByRole('status').filter({hasText:'Sender identity saved'})).toBeVisible();
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/sending/managed',body:{displayName:'Digital Solutions',emailPrefix:'marketing',replyTo:'owner@example.test',postalAddress:'1 Main St, Springfield',version:1}}]);
});

test('prefix change confirmation: Keep editing sends nothing; a name-only change needs no confirmation',async({page})=>{
 const log=await fixture(page,{managed:status({identity}),afterSave:status({identity:{...identity,displayName:'Acme Bakery News',version:2}})});
 const panel=await openManaged(page);
 await panel.getByRole('button',{name:'Edit sender identity'}).click();
 await panel.getByLabel('Email prefix').fill('acme-news');
 await expect(panel.locator('#managed-prefix-status')).toHaveText('Available.');
 await panel.getByRole('button',{name:'Save sender identity'}).click();
 await panel.getByRole('alertdialog').getByRole('button',{name:'Keep editing'}).click();
 await expect(panel.getByRole('alertdialog')).toHaveCount(0);
 expect(log.writes).toEqual([]);
 await panel.getByLabel('Email prefix').fill('acme-bakery');
 await panel.getByLabel('Business display name').fill('Acme Bakery News');
 await panel.getByRole('button',{name:'Save sender identity'}).click();
 await expect(panel.locator('.managed-sending-address')).toContainText(`Acme Bakery News <acme-bakery@${DOMAIN}>`);
 expect(log.writes.map(w=>w.body.emailPrefix)).toEqual(['acme-bakery']);
});

test('held prefixes: another sender\'s 15-day hold is refused; your own previous prefix can be taken back and is listed',async({page})=>{
 const log=await fixture(page,{managed:status({identity,reservations:[{prefix:'acme-old',email:`acme-old@${DOMAIN}`,expiresAt:'2027-01-08T10:00:00Z'}],reservationDays:15})});
 const panel=await openManaged(page);
 await expect(panel.locator('.managed-sending-details')).toContainText(`acme-old@${DOMAIN} until`);
 await panel.getByRole('button',{name:'Edit sender identity'}).click();
 const note=panel.locator('#managed-prefix-status');
 await panel.getByLabel('Email prefix').fill('acme');
 await expect(note).toHaveText(/held for them for 15 days/);await expect(panel.getByRole('button',{name:'Save sender identity'})).toBeDisabled();
 await panel.getByLabel('Email prefix').fill('acme-old');
 await expect(note).toHaveText(/Your previous prefix, held for you/);await expect(note).toHaveClass(/managed-prefix-ok/);
 await expect(panel.getByRole('button',{name:'Save sender identity'})).toBeEnabled();
 expect(log.writes).toEqual([]);
});

test('a server refusal (prefix claimed meanwhile) is shown and the form stays open',async({page})=>{
 await fixture(page,{managed:status({identity})});
 await page.route('**/api/workspaces/ws1/sending/managed',route=>route.request().method()==='POST'?route.fulfill({status:409,json:{code:'PREFIX_TAKEN',message:'This prefix is already used by another sender. Choose another.'}}):route.fallback());
 const panel=await openManaged(page);
 await panel.getByRole('button',{name:'Edit sender identity'}).click();
 await panel.getByLabel('Email prefix').fill('sales');
 await panel.getByRole('button',{name:'Save sender identity'}).click();
 await panel.getByRole('alertdialog').getByRole('button',{name:'Change address'}).click();
 await expect(panel.getByRole('alert')).toContainText('already used by another sender');
 await expect(panel.getByLabel('Email prefix')).toHaveValue('sales');
});

test('an Admin sees the state but only the Owner can set it up; a paused shared domain is explained',async({page})=>{
 await fixture(page,{managed:status({domainReady:false,blockers:['MANAGED_DOMAIN_SUSPENDED']}),role:'ADMIN'});
 const panel=await openManaged(page);
 await expect(panel.getByText('Only the workspace Owner can set up the Managed Sending address.')).toBeVisible();
 await expect(panel.getByText('Managed Sending is paused by EmailGenZ',{exact:false})).toBeVisible();
 await expect(panel.locator('form')).toHaveCount(0);
});

for(const scheme of ['light','dark'] as const)test(`setup form readable in ${scheme} mode`,async({page})=>{
 await page.emulateMedia({colorScheme:scheme});await fixture(page,{managed:status()});
 const panel=await openManaged(page);
 const look=await panel.locator('.managed-sending-preview').evaluate(e=>{const s=getComputedStyle(e);return {bg:s.backgroundImage,color:getComputedStyle(e.querySelector('strong')!).color,domain:getComputedStyle(document.querySelector('.managed-prefix-domain')!).color};});
 expect(look.bg).toContain('linear-gradient');expect(look.color).not.toBe('rgba(0, 0, 0, 0)');expect(look.domain).not.toBe('rgba(0, 0, 0, 0)');
 await panel.getByLabel('Email prefix').fill('abc');await expect(panel.locator('.managed-prefix-error')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

for(const scheme of ['light','dark'] as const)test(`readable in ${scheme} mode with the brand surfaces`,async({page})=>{
 await page.emulateMedia({colorScheme:scheme});await fixture(page,{managed:status({identity})});
 const panel=await openManaged(page);const address=panel.locator('.managed-sending-address');
 await expect(address).toBeVisible();
 const look=await address.evaluate(e=>{const s=getComputedStyle(e);return {bg:s.backgroundImage,border:s.borderTopColor,color:getComputedStyle(e.querySelector('strong')!).color};});
 expect(look.bg).toContain('linear-gradient');expect(look.border).not.toBe('rgba(0, 0, 0, 0)');expect(look.color).not.toBe(look.border);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
