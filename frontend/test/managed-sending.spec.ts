import {test,expect,type Page} from '@playwright/test';

// Managed Sending setup screen (Sending infrastructure → Managed Sending) against a production build with mocked APIs.
// The server decides availability, subscription and allowed reply-to addresses; these tests check what the screen
// shows for each state and exactly what it submits.
const DOMAIN='send.emailgenz.test';
const status=(over:any={})=>({available:true,entitled:true,domain:DOMAIN,domainReady:true,identity:null,replyToOptions:['owner@example.test'],suggestedName:'Acme Bakery',blockers:[],...over});
const identity={email:`acme-bakery.k3j9qa@${DOMAIN}`,displayName:'Acme Bakery',replyTo:'owner@example.test',postalAddress:'1 Main St, Springfield',senderId:'s1',version:1,connectionStatus:'CONNECTED',enabled:true,createdAt:'2026-12-24T10:00:00Z'};
const NONE={DOMAIN:{name:'Domain Sending',active:false,sources:[]},MANAGED:{name:'Managed Sending',active:false,sources:[]},GOOGLE:{name:'Google Sending',active:false,sources:[]}};

async function fixture(page:Page,o:{managed:any;role?:string;afterSave?:any}){
 const log={writes:[] as {path:string;body:any}[],errors:[] as string[]};let current=o.managed;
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

test('subscribed Owner creates the address: exactly the chosen fields are sent; the server-made address is shown',async({page})=>{
 const log=await fixture(page,{managed:status(),afterSave:status({identity})});
 const panel=await openManaged(page);
 await expect(panel.getByText('Set up your address')).toBeVisible();
 await expect(panel.getByText(`acme-bakery.xxxxxx@${DOMAIN}`)).toBeVisible();
 await panel.getByLabel('Address name (optional)').fill('Acme News');
 await expect(panel.getByText(`acme-news.xxxxxx@${DOMAIN}`)).toBeVisible();
 await panel.getByLabel('Business postal address').fill('1 Main St, Springfield');
 await panel.getByRole('button',{name:'Create my sending address'}).click();
 expect(log.writes).toEqual([],'the consent box is required before anything is sent');
 await panel.getByLabel(/I will only send to people who agreed/).check();
 await panel.getByRole('button',{name:'Create my sending address'}).click();
 await expect(panel.getByText(`Acme Bakery <${identity.email}>`)).toBeVisible();
 await expect(panel.getByText('Ready to send')).toBeVisible();
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/sending/managed',body:{displayName:'Acme Bakery',replyTo:'owner@example.test',postalAddress:'1 Main St, Springfield',authorized:true,addressName:'Acme News'}}]);
 expect(log.errors).toEqual([]);
});

test('Owner edits sender details with the current version; the address itself never changes',async({page})=>{
 const log=await fixture(page,{managed:status({identity}),afterSave:status({identity:{...identity,displayName:'Acme Bakery News',version:2}})});
 const panel=await openManaged(page);
 await panel.getByRole('button',{name:'Edit sender details'}).click();
 await expect(panel.getByLabel('Address name (optional)')).toHaveCount(0);
 await panel.getByLabel('Sender name').fill('Acme Bakery News');
 await panel.getByRole('button',{name:'Save sender details'}).click();
 await expect(panel.getByText(`Acme Bakery News <${identity.email}>`)).toBeVisible();
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/sending/managed',body:{displayName:'Acme Bakery News',replyTo:'owner@example.test',postalAddress:'1 Main St, Springfield',version:1}}]);
});

test('an Admin sees the state but only the Owner can set it up; a paused shared domain is explained',async({page})=>{
 await fixture(page,{managed:status({domainReady:false,blockers:['MANAGED_DOMAIN_SUSPENDED']}),role:'ADMIN'});
 const panel=await openManaged(page);
 await expect(panel.getByText('Only the workspace Owner can set up the Managed Sending address.')).toBeVisible();
 await expect(panel.getByText('Managed Sending is paused by EmailGenZ',{exact:false})).toBeVisible();
 await expect(panel.locator('form')).toHaveCount(0);
});

for(const scheme of ['light','dark'] as const)test(`readable in ${scheme} mode with the brand surfaces`,async({page})=>{
 await page.emulateMedia({colorScheme:scheme});await fixture(page,{managed:status({identity})});
 const panel=await openManaged(page);const address=panel.locator('.managed-sending-address');
 await expect(address).toBeVisible();
 const look=await address.evaluate(e=>{const s=getComputedStyle(e);return {bg:s.backgroundImage,border:s.borderTopColor,color:getComputedStyle(e.querySelector('strong')!).color};});
 expect(look.bg).toContain('linear-gradient');expect(look.border).not.toBe('rgba(0, 0, 0, 0)');expect(look.color).not.toBe(look.border);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
