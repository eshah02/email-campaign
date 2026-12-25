import {test,expect,type Page} from '@playwright/test';

// Company Campaign Sending (Phase A) smoke tests against a production build with mocked APIs only.
// Nothing leaves the browser; every write is recorded and answered by the fixture.
type Company={id:string;name:string;role:'OWNER'|'ADMIN'|'CAMPAIGN_MANAGER'|'EDITOR'|'ANALYST';isAdmin:boolean;createdAt:string;access:any};
type State={enabled:boolean;staff:boolean;onSale?:boolean;noProvider?:boolean;canCreateDirectly?:boolean;pending?:{id:string;name:string;product:string;createdAt:string}[];activateOnRefresh?:boolean;companies:Company[];workspaces:{id:string;name:string;kind:'INDIVIDUAL'|'COMPANY'}[];writes:{method:string;path:string;body:any}[];errors:string[];domainApi?:(m:string,p:string,body:any)=>Promise<any>};
const NO_ACCESS={active:false,source:'NONE',features:[],maxEmployees:null,maxDomains:null,dailySendLimit:null,monthlySendLimit:null,expiresAt:null};
const PREVIEW={active:true,source:'INTERNAL_PREVIEW',features:['company.access'],maxEmployees:25,maxDomains:3,dailySendLimit:null,monthlySendLimit:null,expiresAt:'2027-01-06T00:00:00Z'};
const CID='11111111-1111-4111-8111-111111111111';
const ME={role:'CAMPAIGN_MANAGER',permissions:{canSend:false,requiresApproval:true,canSchedule:true,canImportRecipients:true,dailyQuota:null,monthlyQuota:null},addresses:{total:0,ready:0},campaigns:{drafts:[],changesRequested:[],waiting:[],approved:[],total:0},usage:{today:0,dailyLimit:null,period:0,monthlyLimit:null,companyDailyLimit:null},sendingIncluded:false};
const OVERVIEW={checklist:[{key:'company',done:true},{key:'domain',done:false},{key:'allowed',done:false},{key:'approved',done:false},{key:'address',done:false},{key:'people',done:false}],counts:{people:1,active:1,suspended:0,invitations:0,domains:0,connectedDomains:0,addresses:0,readyAddresses:0,waitingApprovals:0},campaigns:[],sending:{paused:false,today:{used:0,limit:null},period:{used:0,limit:null},people:[]}};

// Paddle.js stub: records Checkout.open and reports a completed checkout; nothing is loaded from Paddle's CDN.
async function paddleStub(page:Page){
 await page.addInitScript(()=>{const w=window as any;w.__paddle={opened:[]};
  w.Paddle={Environment:{set:()=>{}},Initialize:(o:any)=>{w.__paddle.cb=o.eventCallback;},Checkout:{open:(o:any)=>{w.__paddle.opened.push(o.transactionId);setTimeout(()=>w.__paddle.cb?.({name:'checkout.completed'}),50);},close:()=>{}}};});
}
async function fixture(page:Page,init:Partial<State>={}){
 const s:State={enabled:true,staff:false,companies:[],workspaces:[{id:'ws1',name:'My workspace',kind:'INDIVIDUAL'}],writes:[],errors:[],...init};
 page.on('pageerror',e=>s.errors.push(e.message));
 await page.context().addCookies([{name:'saas_session',value:'qa-fixture',url:'http://127.0.0.1:3105'}]); // signed-in browser: / opens the application, not the public landing page
 let version=1,profile={legalName:'Acme Ltd',website:'https://acme.example',postalAddress:'1 Main Street',defaultReplyTo:'hello@acme.example'};
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url());if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked');if(!url.pathname.startsWith('/api/'))return route.continue();
  const m=r.method(),p=url.pathname,body=r.postData()?JSON.parse(r.postData()!):undefined;
  if(m!=='GET')s.writes.push({method:m,path:p,body});
  if(p==='/api/auth/me')return route.fulfill({json:{user:{id:'u1',email:'owner@example.test',displayName:'Owner'}}});
  if(p==='/api/workspaces')return route.fulfill({json:s.workspaces.map(w=>({role:'OWNER',workspace:{...w,slug:w.id,createdAt:'2026-12-01T00:00:00Z'}}))});
  if(p==='/api/company/context')return route.fulfill({json:{enabled:s.enabled,isPlatformStaff:s.staff,onSale:!!s.onSale,canCreateDirectly:!!s.canCreateDirectly,companies:s.enabled?s.companies:[],pending:s.pending||[]}});
  if(p==='/api/billing/plans'){const pr=(amount:number)=>s.noProvider?{amount:null,currency:null,interval:null,listAmount:amount,listCurrency:'usd',listInterval:'month'}:{amount,currency:'usd',interval:'month',listAmount:amount,listCurrency:'usd',listInterval:'month'};return route.fulfill({json:{billingEnabled:!s.noProvider,plans:[{product:'COMPANY_STANDARD',name:'Company Standard',summary:'For small teams.',company:true,includes:[],bonus:[],memberLimit:10,...pr(5000),available:false,comingSoon:false},{product:'COMPANY_UNLIMITED',name:'Company Unlimited',summary:'For growing teams.',company:true,includes:[],bonus:[],memberLimit:null,...pr(10000),available:false,comingSoon:false},{product:'DOMAIN',name:'Domain Sending',summary:'',company:false,includes:[],bonus:[],...pr(2000),available:false,comingSoon:false},{product:'MANAGED',name:'Managed Sending',summary:'',company:false,includes:[],bonus:[],amount:null,currency:null,interval:null,listAmount:null,listCurrency:'usd',listInterval:'month',available:false,comingSoon:true}]}});}
  if(p==='/api/company/purchase'&&m==='POST'){if(!s.onSale)return route.fulfill({status:503,json:{message:'Plans are not on sale yet. Please check back soon.',code:'BILLING_NOT_ACTIVATED'}});s.pending=[{id:CID,name:body.name,product:body.product,createdAt:'2026-12-18T00:00:00Z'}];return route.fulfill({status:201,json:{transactionId:'txn_01hv8x0000000000000000qa02',environment:'sandbox',clientToken:'test_qa_client_token_fixture',companyId:CID}});}
  const refresh=p.match(/^\/api\/company\/purchases\/([^/]+)\/refresh$/);
  if(refresh&&m==='POST'){const pend=(s.pending||[]).find(x=>x.id===refresh[1]);if(!pend)return route.fulfill({status:404,json:{message:'Workspace not found'}});if(!s.activateOnRefresh)return route.fulfill({json:{status:'PENDING'}});s.pending=[];s.companies.push({id:pend.id,name:pend.name,role:'OWNER',isAdmin:true,createdAt:'2026-12-18T00:00:00Z',access:{...PREVIEW,source:'PLAN'}});return route.fulfill({json:{status:'ACTIVATED'}});}
  if(p==='/api/company'&&m==='POST'){const c:Company={id:CID,name:body.name,role:'OWNER',isAdmin:true,createdAt:'2026-12-07T00:00:00Z',access:NO_ACCESS};s.companies.push(c);profile={legalName:body.legalName||body.name,website:body.website||'',postalAddress:body.postalAddress||'',defaultReplyTo:body.defaultReplyTo||''};return route.fulfill({status:201,json:{company:c}});}
  const detail=p.match(/^\/api\/company\/([^/]+)$/);
  if(detail){const c=s.companies.find(x=>x.id===detail[1]);if(!c)return route.fulfill({status:404,json:{message:'We could not find this company, or you are no longer a member of it.'}});
   return route.fulfill({json:{company:{id:c.id,name:c.name,createdAt:c.createdAt},profile:c.isAdmin?{...profile,version}:{legalName:profile.legalName,website:profile.website},me:{role:c.role,isAdmin:c.isAdmin,isOwner:c.role==='OWNER'},access:c.access,counts:c.isAdmin?{members:1,admins:1,domains:0}:undefined}});}
  if(/^\/api\/company\/[^/]+\/profile$/.test(p)&&m==='PATCH'){if(body.version!==version)return route.fulfill({status:409,json:{message:'Someone else changed this while you were editing. Reload the page and try again.',code:'VERSION_CONFLICT'}});version++;const c=s.companies[0];if(body.name)c.name=body.name;profile={...profile,...body};return route.fulfill({json:{}});}
  if(s.domainApi){const handled=await s.domainApi(m,p,body);if(handled)return route.fulfill(handled);}
  if(p==='/api/platform/company-grants'&&m==='GET')return route.fulfill({json:{grants:[]}});
  if(p==='/api/platform/company-grants'&&m==='POST'){s.companies[0].access=PREVIEW;return route.fulfill({status:201,json:{grant:{id:'g1'}}});}
  if(/^\/api\/company\/[^/]+\/overview$/.test(p))return route.fulfill({json:OVERVIEW});
  if(/^[/]api[/]company[/][^/]+[/]me$/.test(p))return route.fulfill({json:ME});
  if(p.endsWith('/summary'))return route.fulfill({json:{members:1,contacts:0,subscribed:0,unsubscribed:0,segments:0,recentImports:0,recentContacts:[],recentImportJobs:[]}});
  if(p.endsWith('/members'))return route.fulfill({json:[]});
  if(p.endsWith('/contact-locks')&&m==='GET')return route.fulfill({json:{canRelease:true,locks:[]}});
  return route.fulfill({status:404,json:{message:'Not available in the company fixture'}});
 });
 return s;
}
const companyNav=(page:Page)=>page.getByRole('navigation',{name:'Company'});

test('every user sees the tab and the real Company & Team screen (no coming soon); company workspaces stay out of the regular switcher',async({page})=>{
 const s=await fixture(page,{workspaces:[{id:'ws1',name:'My workspace',kind:'INDIVIDUAL'},{id:CID,name:'Acme company',kind:'COMPANY'}]});
 await page.goto('/');
 await expect(companyNav(page).getByRole('button',{name:'Company Campaigns'})).toBeVisible();
 await expect(page.getByRole('combobox',{name:'Select workspace'}).locator('option')).toHaveText(['My workspace']);
 await expect(page.getByRole('navigation',{name:'Main navigation'}).getByRole('button')).toHaveCount(7);
 await companyNav(page).getByRole('button',{name:'Company Campaigns'}).click();
 await expect(page).toHaveURL(/#company$/);
 await expect(page.getByRole('heading',{name:'Send campaigns as a company'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Choose a Company plan'})).toBeEnabled();
 await expect(page.getByText(/coming soon/i)).toHaveCount(0);await expect(page.getByText('This feature is not available yet.')).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('buying a company: plan choice, review, secure payment; the company appears only after the payment is confirmed',async({page})=>{
 await paddleStub(page);const s=await fixture(page,{onSale:true});
 await page.goto('/#company');
 await page.getByRole('button',{name:'Choose a Company plan'}).click();
 await expect(page.getByText('Step 1 of 4')).toBeVisible();
 await page.getByLabel('Company name').fill('Acme');await page.getByRole('button',{name:'Continue'}).click();
 await page.getByLabel('Mailing address (optional)').fill('1 Main Street');await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText('Step 3 of 4')).toBeVisible();await expect(page.getByRole('button',{name:'Continue'})).toBeDisabled();
 await expect(page.getByRole('radio')).toHaveCount(2,{timeout:5000});
 await expect(page.getByText('Up to 10 members')).toBeVisible();await expect(page.getByText('Unlimited members')).toBeVisible();
 await page.getByRole('radio',{name:/Company Unlimited/}).check();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText(/Company Unlimited — \$100\.00 \/ month/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Create without a plan (EmailGenZ staff)'})).toHaveCount(0);
 // Payment cannot start until the buyer accepts the terms.
 await expect(page.getByRole('button',{name:'Continue to secure payment'})).toBeDisabled();
 await page.getByLabel(/I agree to the Terms of Service/).check();
 await page.getByRole('button',{name:'Continue to secure payment'}).click();
 // The Paddle overlay completes; the purchase then waits for the server to confirm the payment with Paddle.
 await expect(page.getByRole('heading',{name:'Waiting for payment confirmation'})).toBeVisible();
 expect(s.writes[0]).toEqual({method:'POST',path:'/api/company/purchase',body:{name:'Acme',postalAddress:'1 Main Street',product:'COMPANY_UNLIMITED',acceptTerms:true,legalVersion:'2026-12-20'}});
 expect(await page.evaluate(()=>(window as any).__paddle.opened)).toEqual(['txn_01hv8x0000000000000000qa02']);
 expect(s.companies).toEqual([]);
 await expect(page).toHaveURL(/#company\?checkout=success$|#company$/);
 await expect(page.getByText('Acme will be ready as soon as your payment is confirmed.')).toBeVisible();
 await page.getByRole('button',{name:'Check again'}).click();
 await expect(page.getByText('The payment is not confirmed yet.')).toBeVisible();
 s.activateOnRefresh=true;await page.getByRole('button',{name:'Check again'}).click();
 await expect(page.getByText('Payment confirmed. Acme is ready and you are its Owner.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Acme',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Waiting for payment confirmation'})).toHaveCount(0);
 expect(s.errors).toEqual([]);
});

test('plans not on sale: the plans are shown but payment cannot start',async({page})=>{
 const s=await fixture(page,{onSale:false});
 await page.goto('/#company');
 await page.getByRole('button',{name:'Choose a Company plan'}).click();
 await page.getByLabel('Company name').fill('Acme');await page.getByRole('button',{name:'Continue'}).click();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText('Online payment for Company plans is not open yet, so this step cannot be completed today.',{exact:false})).toBeVisible();
 await page.getByRole('radio',{name:/Company Standard/}).check();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByRole('button',{name:'Continue to secure payment'})).toBeDisabled();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('no payment provider connected: every signed-in user sees the real offer, both packages with prices, the five roles and the invitation path; nothing can be bought or created',async({page})=>{
 const s=await fixture(page,{onSale:false,noProvider:true});
 await page.goto('/#company');
 await expect(page.getByRole('heading',{name:'Send campaigns as a company'})).toBeVisible();
 await expect(page.getByText('Online payment for Company plans is not open yet.',{exact:false})).toBeVisible();
 const packages=page.getByRole('region',{name:'Company plans'});
 await expect(packages.getByRole('heading',{name:'Company Standard'})).toBeVisible();
 await expect(packages.getByText('$50.00')).toBeVisible();await expect(packages.getByText('$100.00')).toBeVisible();
 await expect(packages.getByText('Up to 10 members')).toBeVisible();await expect(packages.getByText('Unlimited members')).toBeVisible();
 await expect(packages.getByRole('article')).toHaveCount(2,{timeout:5000});
 const roles=page.getByRole('region',{name:'Five roles for your team'});
 for(const r of ['Owner','Admin','Campaign manager','Editor','Analyst'])await expect(roles.getByText(r,{exact:true})).toBeVisible();
 await expect(page.getByText('contacts stay private to them',{exact:false}).first()).toBeVisible();
 await expect(page.getByText('Have an invitation code?')).toBeVisible();await expect(page.getByRole('button',{name:'Join company'})).toBeVisible();
 await expect(page.getByText(/coming soon|check back soon|Stripe/i)).toHaveCount(0);
 // The wizard shows the list prices, but payment cannot start and nothing is written.
 await page.getByRole('button',{name:'Choose a Company plan'}).click();
 await page.getByLabel('Company name').fill('Acme');await page.getByRole('button',{name:'Continue'}).click();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText(/Company Standard — \$50\.00 \/ month/)).toBeVisible();
 await page.getByRole('radio',{name:/Company Standard/}).check();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByRole('button',{name:'Continue to secure payment'})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Create without a plan (EmailGenZ staff)'})).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.companies).toEqual([]);expect(s.errors).toEqual([]);
});

test('the emergency off switch shows a plain unavailable message',async({page})=>{
 const s=await fixture(page,{enabled:false});
 await page.goto('/#company');
 await expect(page.getByText('Company & Team is temporarily unavailable. Please try again later.')).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('staff early-access company: direct creation, locked state and versioned settings for an owner',async({page})=>{
 const s=await fixture(page,{staff:true,canCreateDirectly:true});
 await page.goto('/#company');
 await expect(page.getByRole('heading',{name:'Send campaigns as a company'})).toBeVisible();
 await page.getByRole('button',{name:'Choose a Company plan'}).click();
 await expect(page.getByText('Step 1 of 4')).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue'})).toBeDisabled();
 await page.getByLabel('Company name').fill('Acme');await page.getByRole('button',{name:'Continue'}).click();
 await page.getByLabel('Website (optional)').fill('https://acme.example');await page.getByLabel('Mailing address (optional)').fill('1 Main Street');await page.getByRole('button',{name:'Continue'}).click();
 await page.getByRole('radio',{name:/Company Standard/}).check();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText('Check the details below.')).toBeVisible();await page.getByRole('button',{name:'Create without a plan (EmailGenZ staff)'}).click();
 await expect(page.getByText('Acme is ready. You are the company owner.')).toBeVisible();
 expect(s.writes[0]).toEqual({method:'POST',path:'/api/company',body:{name:'Acme',website:'https://acme.example',postalAddress:'1 Main Street'}});
 await expect(page.getByRole('heading',{name:'Acme',exact:true})).toBeVisible();
 await expect(page.getByText('Sending features are locked')).toBeVisible();
 await expect(page.getByText('Connect your company domain')).toBeVisible();
 await page.getByRole('button',{name:'Company settings'}).click();
 await page.getByLabel('Legal company name').fill('Acme Limited');await page.getByRole('button',{name:'Save changes'}).click();
 await expect(page.getByText('Your changes have been saved.')).toBeVisible();
 expect(s.writes[1]).toMatchObject({method:'PATCH',path:`/api/company/${CID}/profile`,body:{legalName:'Acme Limited',version:1}});
 expect(s.errors).toEqual([]);
});

test('an employee sees the plain locked message and read-only settings',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:NO_ACCESS}]});
 await page.goto('/#company');
 await expect(page.getByText('Your company does not have access to sending features yet. Please contact your company admin.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Getting started'})).toHaveCount(0);
 await page.getByRole('button',{name:'Company settings'}).click();
 await expect(page.getByText('Only company admins can change these details.')).toBeVisible();
 await expect(page.getByLabel('Company name',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Save changes'})).toHaveCount(0);
 await expect(page.getByLabel('Mailing address')).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('a user with only company memberships reaches the module without an individual workspace',async({page})=>{
 const s=await fixture(page,{workspaces:[{id:CID,name:'Acme',kind:'COMPANY'}],companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}]});
 await page.goto('/');
 await expect(page.getByRole('heading',{name:'Create a workspace'})).toBeVisible();
 await page.getByRole('button',{name:'Company Campaigns'}).click();
 await expect(page.getByRole('heading',{name:'Acme',exact:true})).toBeVisible();
 await expect(page.locator('.company-header').getByText('Early access',{exact:true})).toBeVisible();
 await expect(page.getByText('Sending features are locked')).toHaveCount(0);
 await page.getByRole('button',{name:'Back to my workspace'}).click();
 await expect(page.getByRole('heading',{name:'Create a workspace'})).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('platform staff can give early access from the module',async({page})=>{
 const s=await fixture(page,{staff:true,companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:NO_ACCESS}]});
 await page.goto('/#company');
 await page.getByRole('button',{name:'Early access (staff)'}).click();
 await page.getByLabel('Reason').fill('Named pilot customer');await page.getByLabel('Number of days (1 to 90)').fill('14');
 await page.getByRole('button',{name:'Give early access'}).click();
 await expect(page.getByText('Early access given.')).toBeVisible();
 expect(s.writes).toEqual([{method:'POST',path:'/api/platform/company-grants',body:{companyId:CID,reason:'Named pilot customer',days:14}}]);
 expect(s.errors).toEqual([]);
});

const EXPLAIN={title:'Ownership record not found yet',detail:'We could not see the ownership record yet.',fix:'Make sure the ownership record was saved exactly as shown, wait a little, then check again.'};
function domainDetail(status:'NOT_STARTED'|'CONNECTED',addresses=0){
 const connected=status==='CONNECTED';
 return {id:'d1',domain:'mail.acme.example',status,statusText:connected?{title:'Connected',detail:'This domain is ready.'}:{title:'Add the records',detail:'Add the records below at your domain provider, then select “Check now”.'},usable:connected,lastCheckedAt:connected?'2026-12-07T10:00:00Z':null,addresses,
  steps:[{key:'ownership',state:connected?'done':'waiting',title:'Prove you own the domain',explanation:connected?null:EXPLAIN},{key:'email',state:connected?'done':'locked',title:'Add the email records',explanation:connected?null:{title:'Available after step 1',detail:'The email records appear after your ownership is confirmed.'}},{key:'policy',state:'done',title:'Check your email policy',explanation:null},{key:'connected',state:connected?'done':'waiting',title:'Connected',explanation:null}],
  records:[{key:'ownership',type:'TXT',host:'_campaignos.mail.acme.example',relativeHost:'_campaignos.mail',value:'campaignos-domain-verification=abc123',priority:null,purposeText:'Proves your company owns this domain',state:connected?'done':'waiting',explanation:connected?null:EXPLAIN}],
  problems:connected?[]:[{code:'OWNERSHIP_NOT_VERIFIED',title:'Ownership not confirmed yet',detail:'We have not confirmed that your company controls this domain.',fix:'Add the ownership record, then check again.'}],
  companyItems:[{code:'WORKSPACE_NOT_AUTHORIZED',title:'Company sending not allowed yet',detail:'An admin must confirm that your company wants to send email through EmailGenZ.',fix:'Select “Allow company sending”.'},{code:'PLATFORM_APPROVAL_REQUIRED',title:'Waiting for EmailGenZ approval',detail:'Every company is reviewed by EmailGenZ before its first campaign is sent.',fix:'No action needed.'}],
  provider:{name:'Cloudflare',url:'https://dash.cloudflare.com/'},spf:[],itInstructions:'Hello,\n\nWe are connecting mail.acme.example to EmailGenZ.\n\n1. Proves your company owns this domain\n   Type: TXT\n   Value: campaignos-domain-verification=abc123',technical:{stage:connected?'READY_TO_SEND':'NEEDS_ACTION'}};
}

test('Domain Connection: add a domain, follow the steps, copy records and instructions, check and see Connected',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:'http://127.0.0.1:3105'});
 let added=false,checks=0,allowed=false;
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,features:['company.access','company.domains']}}],
  domainApi:async(m,p,body)=>{
   const base=`/api/company/${CID}`;
   const items=()=>domainDetail('NOT_STARTED').companyItems.filter(i=>!(allowed&&i.code==='WORKSPACE_NOT_AUTHORIZED'));
   if(p===base+'/domains'&&m==='GET')return {json:{domains:added?[{id:'d1',domain:'mail.acme.example',status:checks?'CONNECTED':'NOT_STARTED',statusText:{title:checks?'Connected':'Add the records',detail:''},usable:!!checks,lastCheckedAt:null,addresses:0}]:[],limits:{maxDomains:3,used:added?1:0},companyItems:items(),canAdd:true}};
   if(p===base+'/domains'&&m==='POST'){added=true;return {status:201,json:{...domainDetail('NOT_STARTED'),companyItems:items()}};}
   if(p===base+'/domains/d1'&&m==='GET')return {json:{...domainDetail(checks?'CONNECTED':'NOT_STARTED'),companyItems:items()}};
   if(p===base+'/domains/d1/check'){checks++;return {json:{...domainDetail('CONNECTED'),companyItems:items()}};}
   if(p===base+'/sending-permission'){allowed=body.confirm===true;return {json:{companyItems:items()}};}
   return null;
  }});
 await page.goto('/#company');
 await page.getByRole('button',{name:'Domains'}).click();
 await expect(page.getByText('No domains yet. Add your company domain to get started.')).toBeVisible();
 await expect(page.getByText('Company sending not allowed yet')).toBeVisible();
 await expect(page.getByRole('button',{name:'Allow company sending'})).toBeDisabled();
 await page.getByLabel(/I confirm that my company wants to send/).check();await page.getByRole('button',{name:'Allow company sending'}).click();
 await expect(page.getByText('Company sending not allowed yet')).toHaveCount(0);
 await page.getByLabel('Domain name').fill('mail.acme.example');await page.getByRole('button',{name:'Add domain'}).click();
 await expect(page.getByRole('heading',{name:/mail\.acme\.example/})).toBeVisible();
 await expect(page.getByText('Prove you own the domain')).toBeVisible();await expect(page.getByText('Not yet')).toBeVisible();
 await expect(page.getByText('Ownership not confirmed yet')).toBeVisible();
 await expect(page.getByRole('link',{name:'Open Cloudflare'})).toHaveAttribute('href','https://dash.cloudflare.com/');
 const card=page.getByRole('article',{name:'Proves your company owns this domain'});
 await card.getByRole('button',{name:'Copy'}).nth(2).click();
 await expect(card.getByRole('button',{name:'Copied'})).toBeVisible();
 expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('campaignos-domain-verification=abc123');
 await page.getByRole('button',{name:'Copy instructions'}).click();
 expect(await page.evaluate(()=>navigator.clipboard.readText())).toContain('We are connecting mail.acme.example to EmailGenZ.');
 await page.getByText('Technical details').click();await expect(page.getByText('"stage": "NEEDS_ACTION"')).toBeVisible();
 await page.getByRole('button',{name:'Check now'}).click();
 await expect(page.locator('#company-domain-title').getByText('Connected')).toBeVisible();
 await expect(page.getByText('Ownership not confirmed yet')).toHaveCount(0);
 await page.getByRole('button',{name:'All domains'}).click();
 await expect(page.getByRole('button',{name:'Open mail.acme.example'})).toBeVisible();
 expect(s.writes.map(w=>w.method+' '+w.path)).toEqual([`POST /api/company/${CID}/sending-permission`,`POST /api/company/${CID}/domains`,`POST /api/company/${CID}/domains/d1/check`]);
 expect(s.writes[0].body).toEqual({confirm:true});expect(s.writes[1].body).toEqual({domain:'mail.acme.example'});
 expect(s.errors).toEqual([]);
});

test('Domain Connection: employees have no Domains tab; disconnect is blocked while addresses are in use',async({page})=>{
 const emp=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}]});
 await page.goto('/#company');await expect(page.getByRole('button',{name:'Company settings'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Domains'})).toHaveCount(0);expect(emp.writes).toEqual([]);
 const page2=await page.context().newPage();
 const s=await fixture(page2,{companies:[{id:CID,name:'Acme',role:'ADMIN',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],domainApi:async(m,p)=>{
  if(p===`/api/company/${CID}/domains`)return {json:{domains:[{id:'d1',domain:'mail.acme.example',status:'CONNECTED',statusText:{title:'Connected',detail:''},usable:true,lastCheckedAt:'2026-12-07T10:00:00Z',addresses:2}],limits:{maxDomains:3,used:1},companyItems:[],canAdd:true}};
  if(p===`/api/company/${CID}/domains/d1`)return {json:{...domainDetail('CONNECTED',2),companyItems:[]}};
  return null;}});
 await page2.goto('/#company');await page2.getByRole('button',{name:'Domains'}).click();
 await expect(page2.getByText('2 addresses')).toBeVisible();await page2.getByRole('button',{name:'Open mail.acme.example'}).click();
 await expect(page2.getByRole('button',{name:'Disconnect domain'})).toBeDisabled();
 await expect(page2.getByText('Turn off the company addresses on this domain before disconnecting it.')).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

const PEOPLE=[{userId:'u1',name:'Owner',email:'owner@example.test',role:'OWNER'},{userId:'u2',name:'Jane Employee',email:'jane@example.test',role:'CAMPAIGN_MANAGER'}];
function address(over:any={}){return {id:'a1',email:'news@mail.acme.example',displayName:'Acme News',replyTo:'',domain:'mail.acme.example',kind:'SHARED',status:'NEEDS_CONFIRMATION',statusText:{title:'Needs confirmation',detail:'Send a confirmation email so we know your company controls this mailbox.'},owner:null,usable:false,version:1,assigned:[],...over};}

test('Sender addresses: create a shared address, send the confirmation, give an employee access and remove it',async({page})=>{
 let rows:any[]=[];
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,features:['company.access','company.identities']}}],
  domainApi:async(m,p,body)=>{
   const base=`/api/company/${CID}/addresses`;
   if(p===base&&m==='GET')return {json:{addresses:rows,people:PEOPLE,connectedDomains:[{id:'d1',domain:'mail.acme.example'}],hasPostalAddress:true,canCreate:true}};
   if(p===base&&m==='POST'){rows=[address({email:`${body.localPart}@mail.acme.example`,displayName:body.displayName})];return {status:201,json:rows[0]};}
   if(p===base+'/a1/send-confirmation'){rows=[{...rows[0],status:'READY',statusText:{title:'Ready',detail:'This address is confirmed.'},usable:true}];return {json:rows[0]};}
   if(p===base+'/a1/assign'){rows=[{...rows[0],assigned:[{grantId:'g1',userId:body.userId,name:'Jane Employee'}]}];return {json:rows[0]};}
   if(p===base+'/a1/unassign'){rows=[{...rows[0],assigned:[]}];return {json:rows[0]};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('button',{name:'Sender addresses'}).click();
 await expect(page.getByText('No addresses yet.')).toBeVisible();
 await page.getByLabel('Address',{exact:true}).fill('news');await page.getByLabel('Sender name').fill('Acme News');
 await expect(page.getByLabel('Shared address')).toBeChecked();
 await page.getByLabel('Who controls this mailbox?').fill('Marketing team inbox, managed by Jane');
 await page.getByRole('button',{name:'Create address'}).click();
 await expect(page.getByText('Address created. Send a confirmation email next.')).toBeVisible();
 await page.getByRole('button',{name:'Send confirmation email'}).click();
 await expect(page.getByText('We sent a confirmation email to news@mail.acme.example.')).toBeVisible();
 await page.getByRole('button',{name:'Give access'}).click();
 const dialog=page.getByRole('dialog');await expect(dialog.getByRole('heading',{name:'Who can send from news@mail.acme.example?'})).toBeVisible();
 await dialog.getByLabel('Person').selectOption('u2');await dialog.getByRole('button',{name:'Give access'}).click();
 await expect(page.getByText('Jane Employee',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Remove Jane Employee'}).click();await expect(page.getByText('Nobody yet')).toBeVisible();
 expect(s.writes.map(w=>w.method+' '+w.path.replace(`/api/company/${CID}`,''))).toEqual(['POST /addresses','POST /addresses/a1/send-confirmation','POST /addresses/a1/assign','POST /addresses/a1/unassign']);
 expect(s.writes[0].body).toEqual({localPart:'news',domainId:'d1',kind:'SHARED',displayName:'Acme News',sharedReason:'Marketing team inbox, managed by Jane'});
 expect(s.writes[2].body).toEqual({userId:'u2'});
 expect(s.errors).toEqual([]);
});

test('Sender addresses: creation is explained when no domain is connected',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,features:['company.access','company.identities']}}],
  domainApi:async(m,p)=>p===`/api/company/${CID}/addresses`?{json:{addresses:[],people:PEOPLE,connectedDomains:[],hasPostalAddress:true,canCreate:false}}:null});
 await page.goto('/#company');await page.getByRole('button',{name:'Sender addresses'}).click();
 await expect(page.getByText('Connect a company domain first. Addresses can only be created on connected domains.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Create address'})).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('My addresses: an employee sees only usable addresses and a plain hint for their own unconfirmed one',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>p===`/api/company/${CID}/addresses`?{json:{addresses:[{...address({status:'READY',usable:true}),assigned:undefined,version:undefined},{...address({id:'a2',email:'jane@mail.acme.example',displayName:'Jane',kind:'PERSONAL',owner:PEOPLE[1],status:'WAITING_FOR_CONFIRMATION'}),assigned:undefined,version:undefined,waitingForMe:true}]}}:null});
 await page.goto('/#company');await expect(page.getByRole('button',{name:'Domains'})).toHaveCount(0);
 await page.getByRole('button',{name:'My addresses'}).click();
 await expect(page.getByText('Ready to use')).toBeVisible();
 await expect(page.getByText('Check the inbox for jane@mail.acme.example and open the confirmation link while signed in to EmailGenZ.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Give access'})).toHaveCount(0);await expect(page.getByRole('button',{name:'Create address'})).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

const PERSON=(over:any={})=>({userId:'u2',name:'Jane Employee',email:'jane@example.test',role:'CAMPAIGN_MANAGER',status:'ACTIVE',joinedAt:'2026-12-01T00:00:00Z',permissions:{canSend:false,requiresApproval:true,canSchedule:true,canImportRecipients:true,dailyQuota:null,monthlyQuota:null,version:1},campaigns:2,addresses:1,isMe:false,manageable:true,...over});
const OWNER_ROW={userId:'u1',name:'Owner',email:'owner@example.test',role:'OWNER',status:'ACTIVE',joinedAt:'2026-12-01T00:00:00Z',campaigns:0,addresses:0,isMe:true,manageable:false};
const POLICY={defaultCanSend:false,defaultRequiresApproval:true,defaultCanSchedule:true,defaultCanImport:true,defaultDailyQuota:null,defaultMonthlyQuota:null,companyDailyLimit:500,companyMonthlyLimit:null,version:3};

// D-C6: removing someone who does not share their contacts locks them; only the owner releases them, on purpose.
const lockFixture=(role:'OWNER'|'ADMIN',state:{people:any[];locks:any[]})=>({companies:[{id:CID,name:'Acme',role,isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,features:['company.access','company.employees','company.identities']}}],
 domainApi:async(m:string,p:string,body:any)=>{
  const b=`/api/company/${CID}`;
  if(p===b+'/employees')return {json:{people:state.people,invitations:[],limits:{companyDaily:500,companyMonthly:null,accessDaily:1000,accessMonthly:null},maxPeople:25,seatsUsed:state.people.length,canInvite:true}};
  if(p===b+'/policy')return {json:{policy:POLICY,access:{dailySendLimit:1000,monthlySendLimit:null}}};
  if(p===b+'/addresses')return {json:{addresses:[],people:PEOPLE,connectedDomains:[],hasPostalAddress:true,canCreate:true}};
  if(p===b+'/contact-locks')return {json:{canRelease:role==='OWNER',locks:state.locks}};
  if(p===b+'/employees/u2/removal-impact')return {json:{contactsShared:false,contacts:42,lists:2,sharedLists:1,campaigns:2,othersCampaignsOnSharedLists:1}};
  if(p===b+'/contact-locks/l1/resolve-duplicates'){state.locks=[{...state.locks[0],canResolve:false,duplicatesResolvedAt:'2026-12-13T12:00:00Z',resolvedContacts:1,mergedContacts:2}];return {json:{ok:true,moved:1,merged:2}};}
  if(p===b+'/employees/u2/remove'){state.people=state.people.filter(x=>x.userId!=='u2');state.locks=[{id:'l1',formerName:'Jane Employee',removedBy:'Owner',lockedAt:'2026-12-13T10:00:00Z',contacts:42,lists:2,status:'LOCKED',releasedTo:null,releasedAt:null,keptContacts:null}];return {json:{ok:true,campaigns:2,lists:0,contacts:0,contactsLocked:42,listsLocked:2}};}
  if(p===b+'/contact-locks/l1/release'){state.locks=[{...state.locks[0],status:'RELEASED',releasedTo:'Owner',releasedAt:'2026-12-13T11:00:00Z',keptContacts:3,canResolve:role==='OWNER'}];return {json:{ok:true,contacts:39,kept:3,lists:2}};}
  return null;
 }});

test('People: invite an employee with permissions and an address, edit permissions, suspend and remove with reassignment',async({page})=>{
 page.on('dialog',d=>d.accept());
 let people:any[]=[OWNER_ROW,PERSON()],invitations:any[]=[];
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,features:['company.access','company.employees','company.identities']}}],
  domainApi:async(m,p,body)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/employees')return {json:{people,invitations,limits:{companyDaily:500,companyMonthly:null,accessDaily:1000,accessMonthly:null},maxPeople:25,seatsUsed:people.length+invitations.length,canInvite:true}};
   if(p===b+'/policy')return {json:{policy:POLICY,access:{dailySendLimit:1000,monthlySendLimit:null}}};
   if(p===b+'/addresses')return {json:{addresses:[address({status:'READY',usable:true}),address({id:'a2',email:'jane@mail.acme.example',kind:'PERSONAL',status:'READY'})],people:PEOPLE,connectedDomains:[],hasPostalAddress:true,canCreate:true}};
   if(p===b+'/invitations'){invitations=[{id:'i1',email:body.email,role:'CAMPAIGN_MANAGER',expiresAt:'2026-12-14T00:00:00Z',permissions:{...body,addresses:1},cancellable:true}];return {status:201,json:{id:'i1',email:body.email,developmentInviteToken:'abc123'}};}
   if(p===b+'/employees/u2/permissions'){people=[OWNER_ROW,PERSON({permissions:{...body,version:2}})];return {json:people[1]};}
   if(p===b+'/employees/u2/suspend'){people=[OWNER_ROW,PERSON({status:'SUSPENDED'})];return {json:people[1]};}
   if(p===b+'/employees/u2/remove'){people=[OWNER_ROW];return {json:{ok:true,campaigns:2,lists:0}};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('button',{name:'People'}).click();
 await expect(page.getByText('Jane Employee',{exact:true})).toBeVisible();
 await expect(page.getByText('Cannot send yet')).toBeVisible();
 await expect(page.getByText('2 of 25 places used (people and open invitations).')).toBeVisible();
 await page.getByLabel('Email address').fill('new@example.test');
 await expect(page.getByLabel('Can send campaigns')).not.toBeChecked();await expect(page.getByLabel('Needs approval before sending')).toBeChecked();
 await page.getByLabel('Can send campaigns').check();await page.getByLabel('Personal daily limit (optional)').fill('100');
 await expect(page.getByLabel('Acme News <jane@mail.acme.example>')).toHaveCount(0);
 await page.getByLabel('Acme News <news@mail.acme.example>').check();
 await page.getByRole('button',{name:'Send invitation'}).click();
 await expect(page.getByText('Invitation sent to new@example.test.')).toBeVisible();
 await expect(page.getByText('abc123')).toBeVisible();
 await expect(page.getByRole('button',{name:'Cancel invitation'})).toBeVisible();
 await page.getByRole('button',{name:'Edit permissions'}).click();
 const dialog=page.getByRole('dialog');await expect(dialog.getByRole('heading',{name:'Permissions for Jane Employee'})).toBeVisible();
 await dialog.getByLabel('Can send campaigns').check();await dialog.getByLabel('Needs approval before sending').uncheck();
 await dialog.getByRole('button',{name:'Save permissions'}).click();
 await expect(page.getByText('Jane Employee’s permissions are saved.')).toBeVisible();await expect(page.getByText('Sends without approval')).toBeVisible();
 await page.getByRole('button',{name:'Suspend'}).click();await expect(page.getByText('Jane Employee is suspended.')).toBeVisible();
 await page.getByRole('button',{name:'Remove',exact:true}).click();
 const rm=page.getByRole('dialog');await expect(rm.getByRole('button',{name:'Remove person'})).toBeDisabled();
 await rm.getByLabel('I understand this cannot be undone').check();await rm.getByRole('button',{name:'Remove person'}).click();
 await expect(page.getByText('Jane Employee has been removed.')).toBeVisible();
 expect(s.writes.map(w=>w.method+' '+w.path.replace(`/api/company/${CID}`,''))).toEqual(['POST /invitations','PATCH /employees/u2/permissions','POST /employees/u2/suspend','POST /employees/u2/remove']);
 expect(s.writes[0].body).toEqual({email:'new@example.test',role:'CAMPAIGN_MANAGER',canSend:true,requiresApproval:true,canSchedule:true,canImportRecipients:true,dailyQuota:100,monthlyQuota:null,addressIds:['a1']});
 expect(s.writes[1].body).toEqual({canSend:true,requiresApproval:false,canSchedule:true,canImportRecipients:true,dailyQuota:null,monthlyQuota:null,version:1});
 expect(s.writes[3].body).toEqual({confirm:true,reassignTo:'u1'});
 expect(s.errors).toEqual([]);
});

test('Sending rules and activity for admins; employees do not see the admin screens',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'ADMIN',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,dailySendLimit:1000}}],
  domainApi:async(m,p,body)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/policy'&&m==='GET')return {json:{policy:POLICY,access:{dailySendLimit:1000,monthlySendLimit:null}}};
   if(p===b+'/policy'&&m==='PATCH')return body.companyDailyLimit>1000?{status:400,json:{message:'A company limit cannot be higher than what your access allows.'}}:{json:{policy:{...POLICY,...body,version:4},access:{dailySendLimit:1000,monthlySendLimit:null}}};
   if(p===b+'/activity')return {json:{items:[{id:'e1',at:'2026-12-07T10:00:00Z',text:'Jane Employee joined the company as an employee.'},{id:'e2',at:'2026-12-07T09:00:00Z',text:'Owner changed the company sending rules.'}]}};
   return null;
  }});
 await page.goto('/#company');await page.getByRole('button',{name:'Sending rules'}).click();
 await expect(page.getByText('Your access allows up to 1,000.')).toBeVisible();
 await expect(page.getByLabel('Company daily limit')).toHaveValue('500');
 await page.getByLabel('Company daily limit').fill('2000');await page.getByRole('button',{name:'Save rules'}).click();
 await expect(page.getByText('A company limit cannot be higher than what your access allows.')).toBeVisible();
 await page.getByLabel('Company daily limit').fill('800');await page.getByLabel('Can send campaigns').check();await page.getByRole('button',{name:'Save rules'}).click();
 await expect(page.getByText('Sending rules saved.')).toBeVisible();
 expect(s.writes[1].body).toEqual({defaultCanSend:true,defaultRequiresApproval:true,defaultCanSchedule:true,defaultCanImport:true,defaultDailyQuota:null,defaultMonthlyQuota:null,companyDailyLimit:800,companyMonthlyLimit:null,personContactLimit:null,version:3});
 await page.getByRole('button',{name:'Activity'}).click();
 await expect(page.getByText('Jane Employee joined the company as an employee.')).toBeVisible();
 expect(s.errors).toEqual([]);
 const page2=await page.context().newPage();
 const s2=await fixture(page2,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}]});
 await page2.goto('/#company');await expect(page2.getByRole('button',{name:'My addresses'})).toBeVisible();
 for(const name of ['People','Sending rules','Activity'])await expect(page2.getByRole('button',{name,exact:true})).toHaveCount(0);
 expect(s2.writes).toEqual([]);expect(s2.errors).toEqual([]);
});

test('Joining a company with an invitation code; a bad code gets a plain explanation',async({page})=>{
 const s=await fixture(page,{domainApi:async(m,p,body)=>{
  if(p==='/api/invitations/accept'){if(body.token!=='good-code')return {status:400,json:{message:'Invalid, expired or mismatched invitation'}};s.companies.push({id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW});return {status:201,json:{ok:true,workspaceId:CID,kind:'COMPANY'}};}
  return null;
 }});
 await page.goto('/#company');
 await expect(page.getByRole('heading',{name:'Have an invitation code?'})).toBeVisible();
 await page.getByRole('textbox',{name:'Invitation code'}).fill('wrong');await page.getByRole('button',{name:'Join company'}).click();
 await expect(page.getByText('This invitation code did not work. It may have expired, been cancelled or been sent to a different email address.')).toBeVisible();
 await expect(page.getByText('Invalid, expired or mismatched invitation')).toHaveCount(0);
 await page.getByRole('textbox',{name:'Invitation code'}).fill('good-code');await page.getByRole('button',{name:'Join company'}).click();
 await expect(page.getByText('Welcome! You have joined the company.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Acme',exact:true})).toBeVisible();
 expect(s.writes.map(w=>w.body)).toEqual([{token:'wrong'},{token:'good-code'}]);expect(s.errors).toEqual([]);
});

const RIGHTS={canEdit:true,canManage:true,canApprove:false,canSend:true,canSchedule:true,needsAdminApproval:true};
const CAMPAIGN=(over:any={})=>({id:'c1',name:'Winter news',subject:'',senderName:'Acme Ltd',senderAddressId:null,segmentId:null,status:'DRAFT',statusText:'Draft',version:1,scheduledAt:null,visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,heading:'',message:'',collaborators:[],approvals:[],rights:RIGHTS,...over});
const OPTIONS={addresses:[{id:'a1',email:'jane@mail.acme.example',displayName:'Jane',mine:true}],lists:[{id:'l1',name:'Winter list'}],people:[{userId:'u3',name:'Sam'}]};

test('Campaigns: an employee creates a private campaign, writes it, chooses an address and list, and asks for approval',async({page})=>{
 let current:any=null;
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p,body)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:current?[{id:'c1',name:current.name,subject:current.subject,status:current.status,statusText:current.statusText,visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]:[]}};
   if(p===b+'/campaigns'&&m==='POST'){current=CAMPAIGN({name:body.name});return {status:201,json:current};}
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   if(p===b+'/campaigns/c1'&&m==='PATCH'){current={...current,...body,version:current.version+1};return {json:current};}
   if(p===b+'/campaigns/c1/request-approval'){current={...current,status:'IN_REVIEW',statusText:'Waiting for approval',approvals:[{status:'REQUESTED',requestedBy:{userId:'u1',name:'Owner'},reviewedBy:null,comments:'',createdAt:'2026-12-07T00:00:00Z'}]};return {json:current};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await expect(page.getByText('No campaigns yet.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Waiting for your approval'})).toHaveCount(0);
 await page.getByPlaceholder('Campaign name').fill('Winter news');await page.getByRole('button',{name:'New campaign'}).click();
 await expect(page.getByRole('heading',{name:'Winter news'})).toBeVisible();
 await expect(page.getByText('A company admin must approve this campaign before it is sent.')).toBeVisible();
 await page.getByLabel('Subject line').fill('Winter is here');await page.getByLabel('Heading').fill('Hello {{first_name}}');await page.getByLabel('Message').fill('Our winter offer is live.');
 await page.getByLabel('Send from').selectOption('a1');await page.getByLabel('Send to').selectOption('l1');
 await page.getByRole('button',{name:'Save campaign'}).click();await expect(page.getByText('Campaign saved.')).toBeVisible();
 await page.getByRole('button',{name:'Ask for approval'}).click();
 await expect(page.getByText('Approval requested. A company admin will review it.')).toBeVisible();
 await expect(page.getByText('Waiting for approval').first()).toBeVisible();
 await expect(page.getByRole('button',{name:'Send now'})).toHaveCount(0);await expect(page.getByRole('button',{name:'Approve'})).toHaveCount(0);
 expect(s.writes.map(w=>w.method+' '+w.path.replace(`/api/company/${CID}`,''))).toEqual(['POST /campaigns','PATCH /campaigns/c1','POST /campaigns/c1/request-approval']);
 expect(s.writes[1].body).toEqual({name:'Winter news',subject:'Winter is here',heading:'Hello {{first_name}}',message:'Our winter offer is live.',senderAddressId:'a1',segmentId:'l1',version:1});
 expect(s.errors).toEqual([]);
});

test('Campaigns: a cancelled approval is explained, and shared lists show who shares them',async({page})=>{
 const current=CAMPAIGN({segmentId:'l1',subject:'Winter',notice:'The approval of this campaign was cancelled because contacts were moved to the owner of its recipient list. Check who will receive it and ask for approval again.',approvals:[{status:'INVALIDATED',requestedBy:{userId:'u1',name:'Owner'},reviewedBy:{userId:'u9',name:'Ada'},comments:'',createdAt:'2026-12-06T00:00:00Z'}]});
 const options={...OPTIONS,lists:[{id:'l1',name:'Newsletter',mine:true,visibility:'PRIVATE',ownerName:'Owner'},{id:'l2',name:'Newsletter',mine:false,visibility:'COMPANY',ownerName:'Ada Admin'}]};
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[{id:'c1',name:current.name,subject:current.subject,status:'DRAFT',statusText:'Draft',visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/campaign-options')return {json:options};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   return null;}});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByText('The approval of this campaign was cancelled because contacts were moved')).toBeVisible();
 const picker=page.getByLabel('Send to');
 await expect(picker.locator('option')).toHaveText(['Choose a recipient list','Newsletter','Newsletter (shared by Ada Admin)']);
 expect(s.errors).toEqual([]);
});

test('Campaigns: an admin approves from the waiting list; a blocked send is explained in plain words',async({page})=>{
 page.on('dialog',d=>d.accept());
 let current=CAMPAIGN({status:'IN_REVIEW',statusText:'Waiting for approval',owner:{userId:'u2',name:'Jane Employee'},mine:false,subject:'Winter is here',rights:{...RIGHTS,canApprove:true,needsAdminApproval:false}});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p,body)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[]}};
   if(p===b+'/approvals')return {json:{items:current.status==='IN_REVIEW'?[{campaignId:'c1',name:'Winter news',subject:'Winter is here',owner:{userId:'u2',name:'Jane Employee'},requestedBy:{userId:'u2',name:'Jane Employee'},requestedAt:'2026-12-07T09:00:00Z'}]:[]}};
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   if(p===b+'/campaigns/c1/approve'){current={...current,status:'APPROVED',statusText:'Approved, ready to send',version:2};return {json:current};}
   if(p===b+'/campaigns/c1/send')return {status:400,json:{code:'SEND_BLOCKED',message:'This campaign could not be sent. Nothing was sent. EmailGenZ has paused all sending for now.'}};
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await expect(page.getByText('Requested by Jane Employee on')).toBeVisible();
 await page.getByRole('button',{name:'Open Winter news'}).click();
 await expect(page.getByRole('button',{name:'Ask for changes'})).toBeVisible();
 await page.getByRole('button',{name:'Approve'}).click();await expect(page.getByText('Campaign approved.')).toBeVisible();
 await page.getByRole('button',{name:'Send now'}).click();
 await expect(page.locator('.flash-error')).toHaveText(/This campaign could not be sent\. Nothing was sent\. EmailGenZ has paused all sending for now\./);
 expect(s.writes.map(w=>w.path.replace(`/api/company/${CID}`,''))).toEqual(['/campaigns/c1/approve','/campaigns/c1/send']);
 expect(s.writes[1].body).toEqual({version:2});
 expect(s.errors).toEqual([]);
});

test('Campaigns: scheduling while sending is paused saves the schedule without an error; it is confirmed after sending resumes',async({page})=>{
 let paused=true;
 let current=CAMPAIGN({status:'APPROVED',statusText:'Approved, ready to send',subject:'Winter is here',senderAddressId:'a1',segmentId:'l1',version:2,sendingPaused:true,schedule:null,rights:{...RIGHTS,canSchedule:true,canSend:true}});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[{id:'c1',name:current.name,subject:current.subject,status:current.status,statusText:current.statusText,visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/approvals')return {json:{items:[]}};
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:{...current,sendingPaused:paused}};
   if(p===b+'/campaigns/c1/schedule'){current={...current,status:'SCHEDULED',statusText:'Scheduled',version:3,scheduledAt:'2026-12-20T09:00:00Z',schedule:{armed:false,overdue:false}};return {json:{...current,sendingPaused:paused}};}
   if(p===b+'/campaigns/c1/send'){if(paused)return {status:400,json:{code:'SEND_BLOCKED',message:'paused'}};current={...current,version:4,schedule:{armed:true,overdue:false}};return {json:{...current,sendingPaused:false}};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await page.getByRole('button',{name:'Winter news'}).first().click();
 await page.getByLabel('Send on').fill('2026-12-20T09:00');await page.getByRole('button',{name:'Schedule',exact:true}).click();
 await expect(page.locator('.flash-error')).toHaveCount(0);
 await expect(page.getByText('Campaign scheduled. Sending is paused on EmailGenZ right now')).toBeVisible();
 await expect(page.getByRole('status').filter({hasText:'This campaign is scheduled, but it will not go out until sending resumes'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Confirm schedule'})).toHaveCount(0);
 expect(s.writes.map(w=>w.path.replace(`/api/company/${CID}`,'')),'no attempt to start delivery while paused').toEqual(['/campaigns/c1/schedule']);
 // Sending resumes: the saved schedule is confirmed with one click.
 paused=false;await page.reload();await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByText('This schedule is not confirmed yet, so the campaign will not go out.')).toBeVisible();
 await page.getByRole('button',{name:'Confirm schedule'}).click();
 await expect(page.getByText('Schedule confirmed. The campaign will go out at the scheduled time.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Confirm schedule'})).toHaveCount(0);
 expect(s.writes.map(w=>w.path.replace(`/api/company/${CID}`,''))).toEqual(['/campaigns/c1/schedule','/campaigns/c1/send']);
 expect(s.writes[1].body).toEqual({version:3,scheduled:true});
 expect(s.errors).toEqual([]);
});

test('Campaigns: unsaved edits block approval, scheduling and sending until saved; an overdue schedule says nothing was sent',async({page})=>{
 let current=CAMPAIGN({status:'APPROVED',statusText:'Approved, ready to send',subject:'Winter is here',senderAddressId:'a1',segmentId:'l1',version:2,sendingPaused:false,schedule:null,rights:{...RIGHTS,canSchedule:true,canSend:true}});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p,body)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[{id:'c1',name:current.name,subject:current.subject,status:current.status,statusText:current.statusText,visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/approvals')return {json:{items:[]}};
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   if(p===b+'/campaigns/c1'&&m==='PATCH'){current={...current,...(body as any),version:current.version+1};return {json:current};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByRole('button',{name:'Send now'})).toBeEnabled();
 await page.getByLabel('Subject').fill('Winter is here, with a new offer');
 await expect(page.getByRole('note').filter({hasText:'You have unsaved changes. Save them before'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Send now'})).toBeDisabled();
 await page.getByLabel('Send on').fill('2026-12-20T09:00');
 await expect(page.getByRole('button',{name:'Schedule',exact:true})).toBeDisabled();
 expect(s.writes,'nothing is sent or scheduled with unsaved edits').toEqual([]);
 await page.getByRole('button',{name:'Save campaign'}).click();
 await expect(page.getByRole('button',{name:'Send now'})).toBeEnabled();
 await expect(page.getByText('You have unsaved changes.')).toHaveCount(0);
 expect(s.writes.map(w=>w.path.replace(`/api/company/${CID}`,''))).toEqual(['/campaigns/c1']);
 // Overdue: the time passed before the schedule was confirmed.
 current={...current,status:'SCHEDULED',statusText:'Scheduled',scheduledAt:'2026-12-01T09:00:00Z',schedule:{armed:false,overdue:true}};
 await page.reload();await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByRole('status').filter({hasText:'The scheduled time passed before the schedule was confirmed, so nothing was sent.'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Confirm schedule'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Remove schedule'})).toBeVisible();
 expect(s.errors).toEqual([]);
});

test('Recipient lists: an admin creates a list of chosen people and shares it; lists show who can receive',async({page})=>{
 let lists:any[]=[];
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p,body)=>{
   const b=`/api/company/${CID}/lists`;
   if(p===b&&m==='GET')return {json:{lists}};
   if(p===b&&m==='POST'){lists=[{id:'l1',name:body.name,description:'',visibility:'PRIVATE',kind:body.kind,canReceive:0,owner:{userId:'u1',name:'Owner'},mine:true,canManage:true,canShare:true,canUnshare:true,canAddContacts:body.kind==='MANUAL'},{id:'l2',name:'Sales leads',description:'',visibility:'PRIVATE',kind:'ALL',canReceive:12,owner:{userId:'u2',name:'Jane'},mine:false,canManage:true,canShare:false,canUnshare:false,canAddContacts:false}];return {status:201,json:lists[0]};}
   if(p===b+'/l1/visibility'){lists=[{...lists[0],visibility:body.visibility},lists[1]];return {json:lists[0]};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('button',{name:'Recipient lists'}).click();
 await expect(page.getByText('No recipient lists yet.')).toBeVisible();
 await expect(page.getByLabel('Only the people I choose')).toBeChecked();
 await page.getByLabel('List name').fill('Winter list');
 await page.getByRole('button',{name:'Create list'}).click();await expect(page.getByText('List created.')).toBeVisible();
 await expect(page.getByText(/People you choose · 0 people can receive emails · Only you and the people working on it/)).toBeVisible();
 await expect(page.getByText(/All your contacts · 12 people can receive emails · By Jane/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Share with the company: Sales leads'})).toHaveCount(0);
 await page.getByRole('button',{name:'Share with the company: Winter list'}).click();await expect(page.getByText(/Everyone in the company/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Make private: Winter list'})).toBeVisible();
 expect(s.writes.map(w=>w.body)).toEqual([{name:'Winter list',kind:'MANUAL'},{visibility:'COMPANY'}]);expect(s.errors).toEqual([]);
});

const contact=(id:string,email:string,extra:any={})=>({id,email,firstName:'',lastName:'',status:'SUBSCRIBED',statusText:'Can receive your emails',canReceive:true,lists:[],owner:{userId:'u1',name:'Owner'},mine:true,addedAt:'2026-12-05T00:00:00Z',...extra});
function contactsApi(state:{contacts:any[];canAdd:boolean;lists:any[];dne:any;people?:any[];shared?:boolean;importGate?:Promise<void>;use?:any}){
 return async(m:string,p:string,body:any)=>{
  const b=`/api/company/${CID}`;
  if(p===b+'/contacts'&&m==='GET')return {json:{contacts:state.contacts,total:state.contacts.length,page:1,pageSize:50,viewing:'u1',myContacts:state.contacts.filter(c=>c.mine).length,contactLimit:50000,canAdd:state.canAdd,people:state.people||[],sharing:{shared:!!state.shared,since:state.shared?'2026-12-08T09:00:00Z':null}}};
  if(p===b+'/contacts/sharing'&&m==='POST'){state.shared=body.shared===true;return {status:201,json:{shared:state.shared,since:state.shared?'2026-12-08T09:00:00Z':null}};}
  if(p===b+'/lists'&&m==='GET')return {json:{lists:state.lists}};
  if(p===b+'/contacts'&&m==='POST'){state.contacts=[contact('c'+(state.contacts.length+1),body.email,{firstName:body.firstName}),...state.contacts];return {status:201,json:{id:'cx',doNotEmail:false,message:'Contact added.'}};}
  if(p===b+'/contacts/import/preview')return {status:201,json:{filename:body.filename,headers:['Email','First name','Phone'],total:3,sample:[['ann@example.test','Ann','1'],['ben@example.test','Ben','2'],['bad','X','3']],mapping:{email:'Email',firstName:'First name'}}};
  if(p===b+'/contacts/import'){if(state.importGate)await state.importGate;return {status:201,json:{added:2,alreadyThere:0,doNotEmail:0,invalid:1,repeated:0,total:3,problems:[{row:4,email:'bad',problem:'This is not a valid email address.'}],moreProblems:0}};}
  if(p===b+'/lists/l1/contacts')return {status:201,json:{ok:true,changed:body.contactIds.length}};
  if(p===b+'/contacts/campaign-use'&&m==='GET')return {json:state.use||{lists:[],people:[],given:[],received:[]}};
  if(p===b+'/contacts/campaign-use'&&m==='POST'){const u=state.use;u.given=[{id:'g'+(u.given.length+1),list:u.lists.find((l:any)=>l.id===body.listId),person:u.people.find((x:any)=>x.userId===body.userId),createdAt:'2026-12-14T09:00:00Z',active:true,revokedAt:null,revokeReason:null},...u.given];return {status:201,json:{id:u.given[0].id,active:true}};}
  const rv=p.match(/\/contacts\/campaign-use\/([^/]+)\/revoke$/);if(rv&&m==='POST'){const g=state.use.given.find((x:any)=>x.id===rv[1]);g.active=false;g.revokedAt='2026-12-14T10:00:00Z';g.revokeReason='REVOKED';return {status:201,json:{id:g.id,active:false}};}
  if(p===b+'/do-not-email'&&m==='GET')return {json:state.dne};
  if(p===b+'/do-not-email'&&m==='POST')return {status:201,json:{ok:true,message:'This address will not receive any email from your company.'}};
  if(p===b+'/do-not-email/remove')return {status:201,json:{ok:true,message:'Address taken off the do-not-email list. Its contacts stay unsubscribed until the person agrees again.'}};
  return null;
 };
}

test('Contacts (employee): add with agreement, import a file into a list, add people to a list and stop emailing an address',async({page})=>{
 let releaseImport=()=>{};
 const state={contacts:[contact('c0','zoe@example.test',{firstName:'Zoe'})],canAdd:true,lists:[{id:'l1',name:'Spring list',kind:'MANUAL',mine:true},{id:'l9',name:'Company list',kind:'ALL',mine:false}],dne:{total:3,canView:true,canRemove:false,matching:1,page:1,pageSize:50,entries:[{email:'zoe-old@example.test',reason:'unsubscribed',reasonText:'Unsubscribed',canRemove:false,addedAt:'2026-12-04T00:00:00Z'}]},importGate:new Promise<void>(r=>{releaseImport=r;})};
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],domainApi:contactsApi(state)});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Contacts'}).click();
 await expect(page.getByText('Your contacts are private to you. Nobody else in your company, not even the owner, can see them unless you choose to share them.')).toBeVisible();
 await expect(page.getByText('1 of 50,000 contacts')).toBeVisible();
 await expect(page.getByRole('combobox',{name:'Show contacts of'})).toHaveCount(0);
 // Add one contact: the button stays off until agreement is confirmed and explained.
 await page.getByRole('textbox',{name:'Email address'}).fill('amy@example.test');await page.getByLabel('First name (optional)').fill('Amy');
 const addButton=page.getByRole('button',{name:'Add contact'});await expect(addButton).toBeDisabled();
 await page.getByLabel('This person agreed to receive emails from our company').check();await page.locator('#cc-add-source').fill('Signed up at the shop');
 await addButton.click();await expect(page.locator('.flash-success')).toHaveText('Contact added.');
 await expect(page.getByRole('cell',{name:'amy@example.test',exact:true})).toBeVisible();
 // Import a file.
 await page.getByLabel('File to import').setInputFiles({name:'people.csv',mimeType:'text/csv',buffer:Buffer.from('Email,First name,Phone\nann@example.test,Ann,1\nben@example.test,Ben,2\nbad,X,3\n')});
 await page.getByRole('button',{name:'Read file'}).click();
 await expect(page.getByText('The file has 3 people.')).toBeVisible();
 await expect(page.getByRole('table',{name:'First rows of the file'}).getByRole('cell',{name:'ann@example.test'})).toBeVisible();
 await expect(page.getByLabel('Email address column')).toHaveValue('Email');await expect(page.getByLabel('First name column (optional)')).toHaveValue('First name');await expect(page.getByLabel('Last name column (optional)')).toHaveValue('');
 await page.getByLabel('Add everyone to list (optional)').selectOption('l1');
 const importButton=page.getByRole('button',{name:'Import contacts'});await expect(importButton).toBeDisabled();
 await page.getByLabel('These people agreed to receive emails from our company').check();await page.locator('#cc-import-source').fill('Newsletter sign-up form');
 await importButton.click();
 // Phase B (O3): while the import runs the page says what is happening and the button cannot be pressed again.
 await expect(page.getByText('Importing 3 people. Large files can take up to a minute. Keep this page open until the import finishes.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Importing…'})).toBeDisabled();
 releaseImport();
 await expect(page.getByRole('heading',{name:'Import finished'})).toBeVisible();await expect(page.getByText(/^Importing 3 people/)).toHaveCount(0);await expect(page.getByText('2 new contacts added.')).toBeVisible();await expect(page.getByText('Row 4 (bad): This is not a valid email address.')).toBeVisible();
 // Add selected people to a list (only the member's own manual lists are offered).
 await page.getByRole('checkbox',{name:'Select zoe@example.test'}).check();
 await expect(page.getByRole('combobox',{name:'Choose a list'}).locator('option')).toHaveText(['Choose a list','Spring list']);
 await page.getByRole('combobox',{name:'Choose a list'}).selectOption('l1');await page.getByRole('button',{name:'Add to list'}).click();
 await expect(page.locator('.flash-success')).toHaveText('1 contact updated.');
 // D-C7: employees see the count, and only entries for their own contacts or ones they typed.
 await expect(page.getByText('3 addresses are on the list.')).toBeVisible();await expect(page.getByText(/You see only addresses you added yourself or that are among contacts you can see\./)).toBeVisible();
 await expect(page.getByRole('cell',{name:'zoe-old@example.test'})).toBeVisible();await expect(page.getByText('Only company admins can see the addresses on this list.')).toHaveCount(0);
 await page.getByLabel('Address to stop emailing').fill('angry@example.test');await page.getByRole('button',{name:'Add to do-not-email list'}).click();
 await expect(page.getByText('This address will not receive any email from your company.')).toBeVisible();
 const paths=s.writes.map(w=>w.path.replace(`/api/company/${CID}`,''));
 expect(paths).toEqual(['/contacts','/contacts/import/preview','/contacts/import','/lists/l1/contacts','/do-not-email']);
 expect(s.writes[0].body).toEqual({email:'amy@example.test',firstName:'Amy',lastName:'',consentConfirmed:true,consentSource:'Signed up at the shop'});
 expect(s.writes[1].body.filename).toBe('people.csv');expect(Buffer.from(s.writes[1].body.file,'base64').toString()).toContain('ann@example.test');
 expect({...s.writes[2].body,file:undefined}).toEqual({filename:'people.csv',file:undefined,mapping:{email:'Email',firstName:'First name'},consentConfirmed:true,consentSource:'Newsletter sign-up form',listId:'l1'});
 expect(s.writes[3].body).toEqual({contactIds:['c0']});expect(s.writes[4].body).toEqual({email:'angry@example.test'});
 expect(await a11yProblems(page)).toEqual([]);
 expect(s.errors).toEqual([]);
});

test('Phone size (390 px): contacts and lists fit the screen; wide tables scroll inside their own box',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const state={contacts:[contact('c0','a-very-long-address-for-testing@example.test',{firstName:'Zoe'})],canAdd:true,lists:[{id:'l1',name:'Spring list',kind:'MANUAL',mine:true}],dne:{total:3,canView:false,canRemove:false,entries:[]}};
 await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],domainApi:contactsApi(state)});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Contacts'}).click();
 await expect(page.getByText('1 of 50,000 contacts')).toBeVisible();
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth);expect(overflow).toBeLessThanOrEqual(1);
 const radio=await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Recipient lists'}).click().then(()=>page.getByRole('radio').first().boundingBox());
 expect(radio!.width).toBeLessThan(40);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
});

test('R-14 Contacts: an employee explicitly shares and stops sharing their contacts; admins with nobody sharing see a plain note',async({page})=>{
 page.on('dialog',d=>d.accept());
 const state:any={contacts:[contact('c0','zoe@example.test',{firstName:'Zoe'})],canAdd:true,lists:[],dne:{total:0,canView:false,canRemove:false,entries:[]},shared:false};
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],domainApi:contactsApi(state)});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Contacts'}).click();
 await expect(page.getByText('Your contacts are private. The company owner and admins cannot see them. Only you can send to your lists, the company owner when sending one of your own campaigns, and people you give permission to below.')).toBeVisible();
 await page.getByRole('button',{name:'Share my contacts'}).click();
 await expect(page.locator('.flash-success')).toHaveText('Your contacts are now shared.');
 await expect(page.getByText(/^You share your contacts for viewing\. The company owner and admins can look at them.*Sharing does not let anyone send to your lists/)).toBeVisible();
 await page.getByRole('button',{name:'Stop sharing'}).click();
 await expect(page.locator('.flash-success')).toHaveText('Your contacts are private again.');
 await expect(page.getByRole('button',{name:'Share my contacts'})).toBeVisible();
 expect(s.writes.filter(w=>w.path.endsWith('/contacts/sharing')).map(w=>w.body)).toEqual([{shared:true},{shared:false}]);
 expect(s.errors).toEqual([]);
});

test('F3 Contacts: campaign use is separate from sharing; a member gives a named colleague permission for one list and withdraws it',async({page})=>{
 page.on('dialog',d=>d.accept());
 const use={lists:[{id:'l1',name:'Winter list'}],people:[{userId:'u2',name:'Ada Admin'}],given:[],received:[{id:'r1',list:{id:'l9',name:'Spring'},from:{userId:'u3',name:'Sam'},createdAt:'2026-12-10T00:00:00Z'}]};
 const state:any={contacts:[contact('c0','zoe@example.test')],canAdd:true,lists:[],dne:{total:0,canView:false,canRemove:false,entries:[]},shared:false,use};
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],domainApi:contactsApi(state)});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Contacts'}).click();
 const panel=page.getByRole('region',{name:'Who may send to your lists'});
 await expect(panel.getByText(/This is separate from sharing/)).toBeVisible();
 await expect(panel.getByText('Nobody else may send to your lists.')).toBeVisible();
 await expect(panel.getByText('Sam’s campaigns to “Spring”')).toBeVisible();
 await panel.getByLabel('List',{exact:true}).selectOption('l1');await panel.getByLabel('Person',{exact:true}).selectOption('u2');
 const give=panel.getByRole('button',{name:'Give permission'});await expect(give).toBeDisabled();
 await panel.getByLabel('I allow this person to send my campaigns to this list').check();await give.click();
 await expect(panel.getByText('Permission given.')).toBeVisible();
 const row=panel.getByRole('table',{name:'Permissions you have given'}).getByRole('row',{name:/Winter list Ada Admin/});await expect(row.getByText('Active')).toBeVisible();
 await row.getByRole('button',{name:'Withdraw'}).click();
 await expect(panel.getByText(/Permission withdrawn\. Sends that relied on it will stop/)).toBeVisible();
 await panel.getByText('1 withdrawn permission').click();await expect(panel.getByText(/Ada Admin, “Winter list”: withdrawn/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Share my contacts'})).toBeVisible();
 expect(s.writes.filter(w=>w.path.includes('/campaign-use')).map(w=>[w.path.replace(`/api/company/${CID}`,''),w.body])).toEqual([['/contacts/campaign-use',{listId:'l1',userId:'u2',confirm:true}],['/contacts/campaign-use/g1/revoke',undefined]]);
 expect(s.errors).toEqual([]);
});

test('R-14 Campaigns: a collaborator cannot send or schedule a campaign that goes to someone else’s private contacts',async({page})=>{
 const current=CAMPAIGN({status:'APPROVED',statusText:'Approved, ready to send',subject:'Hello',senderAddressId:'a1',segmentId:'l1',version:2,mine:false,owner:{userId:'u2',name:'Jane Employee'},listBlocked:true,sendingPaused:false,schedule:null,rights:{...RIGHTS,canSchedule:true,canSend:true}});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[{id:'c1',name:current.name,subject:current.subject,status:current.status,statusText:current.statusText,visibility:'PRIVATE',owner:current.owner,mine:false,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/approvals')return {json:{items:[]}};
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByRole('note').filter({hasText:'This campaign goes to the private contacts of the person who owns it.'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Send now'})).toBeDisabled();
 await page.getByLabel('Send on').fill('2026-12-20T09:00');
 await expect(page.getByRole('button',{name:'Schedule',exact:true})).toBeDisabled();
 expect(s.writes).toEqual([]);
 expect(s.errors).toEqual([]);
});

test('Contacts (admin): look at everyone read-only, manage the do-not-email list; without permission employees cannot add',async({page})=>{
 const state={contacts:[contact('c1','sam@example.test',{mine:false,owner:{userId:'u2',name:'Jane'},status:'DO_NOT_EMAIL',statusText:'On the company do-not-email list',canReceive:false})],canAdd:true,lists:[],people:[{userId:'u2',name:'Jane',contacts:1}],
  dne:{total:5,byReason:{manual:1,unsubscribed:4},canView:true,canRemove:true,matching:2,page:1,pageSize:50,entries:[{email:'sam@example.test',reason:'manual',reasonText:'Added by your company',canRemove:true,addedAt:'2026-12-05T00:00:00Z'},{email:'gone@example.test',reason:'unsubscribed',reasonText:'Unsubscribed',canRemove:false,addedAt:'2026-12-04T00:00:00Z'}]}};
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'ADMIN',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],domainApi:contactsApi(state)});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Contacts'}).click();
 await expect(page.getByText(/You can look at other people’s contacts only if they choose to share them, and you cannot change them\./)).toBeVisible();
 await expect(page.getByRole('combobox',{name:'Show contacts of'}).locator('option')).toHaveText(['Me','Everyone','Jane (1)']);
 await page.getByRole('combobox',{name:'Show contacts of'}).selectOption('all');
 await expect(page.getByText('You are looking at someone else’s contacts. You cannot change them.')).toBeVisible();
 await expect(page.getByRole('columnheader',{name:'Belongs to'})).toBeVisible();await expect(page.getByRole('checkbox',{name:'Select sam@example.test'})).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Add a contact'})).toHaveCount(0);
 await expect(page.getByRole('cell',{name:'Unsubscribed'})).toBeVisible();await expect(page.getByText('Must stay',{exact:true})).toBeVisible();
 // D-C7: the admin sees counts by reason for the whole list, and addresses only within their scope.
 await expect(page.getByText('1 added by your company · 4 unsubscribed')).toBeVisible();await expect(page.getByText(/Addresses from other people’s private contacts stay private/)).toBeVisible();
 await page.getByRole('button',{name:'Take sam@example.test off the list'}).click();
 await expect(page.getByText(/Address taken off the do-not-email list/)).toBeVisible();
 expect(s.writes.map(w=>[w.path.replace(`/api/company/${CID}`,''),w.body])).toEqual([['/do-not-email/remove',{email:'sam@example.test'}]]);
 expect(await a11yProblems(page)).toEqual([]);
 // An employee without the permission sees why they cannot add contacts.
 state.canAdd=false;s.companies[0]={...s.companies[0],role:'CAMPAIGN_MANAGER',isAdmin:false};
 await page.reload();await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Contacts'}).click();
 await expect(page.getByText('You cannot add or import contacts yet. Ask a company admin for permission.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Import a file'})).toHaveCount(0);
 expect(s.errors).toEqual([]);
});

test('Admin overview, reports and audit log',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/overview')return {json:{...OVERVIEW,checklist:OVERVIEW.checklist.map(x=>({...x,done:['company','domain'].includes(x.key)})),counts:{...OVERVIEW.counts,people:3,suspended:1,waitingApprovals:2},campaigns:[{status:'DRAFT',statusText:'Draft',count:4}],sending:{paused:true,today:{used:120,limit:500},period:{used:900,limit:null},people:[{userId:'u2',name:'Jane Employee',status:'ACTIVE',canSend:true,today:20,dailyLimit:100,period:300,monthlyLimit:null}]}}};
   if(p===b+'/reports')return {json:{days:30,totals:{campaigns:1,recipients:3,accepted:3,delivered:2,bounced:1,unsubscribed:1},campaigns:[{campaignId:'c1',name:'Winter news',sentBy:'Jane Employee',startedAt:'2026-12-07T00:00:00Z',recipients:3,delivered:2,bounced:1,unsubscribed:1}],people:[{name:'Jane Employee',campaigns:1,recipients:3,delivered:2,bounced:1,unsubscribed:1}]}};
   if(p===b+'/audit')return {json:{page:1,pageSize:50,total:2,items:[{id:'e1',at:'2026-12-07T10:00:00Z',actor:'Owner',text:'Owner approved the campaign “Winter news”.',technical:false},{id:'e2',at:'2026-12-07T09:00:00Z',actor:'Owner',text:'Sending job created.',technical:true}]}};
   return null;
  }});
 await page.goto('/#company');
 await expect(page.getByText('Connect your company domain')).toBeVisible();
 await expect(page.getByText('In Sender addresses, for example news@yourcompany.com.')).toBeVisible();
 await expect(page.getByText('3 (1 suspended)')).toBeVisible();
 await expect(page.getByText('120 of 500')).toBeVisible();await expect(page.getByText('900 (no limit)')).toBeVisible();
 await expect(page.getByText('Sending is paused for your company. Check Domains for the reason.')).toBeVisible();
 await expect(page.getByText('Today 20 of 100 · 30 days 300')).toBeVisible();
 await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Reports'}).click();
 await expect(page.getByRole('row',{name:/Winter news Jane Employee 3 2 1 1/})).toBeVisible();
 await page.getByRole('button',{name:'Audit log'}).click();
 await expect(page.getByText('Owner approved the campaign “Winter news”.')).toBeVisible();
 await expect(page.getByText('(Technical event)')).toBeVisible();await expect(page.getByText('Page 1 of 1')).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('Reports explain when the plan does not include them; employees have no admin tabs',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'ADMIN',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>p===`/api/company/${CID}/reports`?{status:403,json:{code:'COMPANY_PLAN_REQUIRED',message:'This needs an active Company Plan.'}}:null});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Reports'}).click();
 await expect(page.getByText('Reports need a Company Plan.')).toBeVisible();
 expect(s.errors).toEqual([]);
 const page2=await page.context().newPage();
 const s2=await fixture(page2,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}]});
 await page2.goto('/#company');await expect(page2.getByRole('button',{name:'My addresses'})).toBeVisible();
 await expect(page2.getByRole('button',{name:'Reports',exact:true})).toBeVisible();// Phase C: every role has reports (own campaigns or company-wide).
 for(const name of ['Audit log','People','Domains'])await expect(page2.getByRole('button',{name,exact:true})).toHaveCount(0);
 expect(s2.errors).toEqual([]);
});

test('Employee dashboard: permissions, limits and campaigns needing attention',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/me')return {json:{...ME,permissions:{...ME.permissions,canSend:true,dailyQuota:100},addresses:{total:1,ready:1},campaigns:{drafts:[{id:'c2',name:'Spring draft',statusText:'Draft'}],changesRequested:[{id:'c1',name:'Winter news',statusText:'Changes requested'}],waiting:[],approved:[],total:2},usage:{today:20,dailyLimit:100,period:0,monthlyLimit:null,companyDailyLimit:500},sendingIncluded:true}};
   if(p===b+'/campaigns')return {json:{campaigns:[]}};
   return null;
  }});
 await page.goto('/#company');
 await expect(page.getByRole('heading',{name:'Welcome to Acme'})).toBeVisible();
 await expect(page.getByText('You can send campaigns.')).toBeVisible();
 await expect(page.getByText('A company admin approves your campaigns before they are sent.')).toBeVisible();
 await expect(page.getByText('Today you have sent 20 of your 100 emails.')).toBeVisible();
 await expect(page.getByText('You have 1 sender address ready to use.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Changes requested'})).toBeVisible();await expect(page.getByText('Winter news')).toBeVisible();
 await page.getByRole('button',{name:'Go to campaigns'}).click();await expect(page.getByRole('heading',{name:'Campaigns',exact:true})).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

async function a11yProblems(page:Page){
 return page.evaluate(()=>{
  const root=document.querySelector('section[aria-labelledby="company-title"]')||document.body,out:string[]=[];
  for(const el of Array.from(root.querySelectorAll('input,select,textarea')) as HTMLInputElement[]){if(el.type==='hidden')continue;const named=(el.labels&&el.labels.length)||el.getAttribute('aria-label')||el.getAttribute('aria-labelledby');if(!named)out.push('unlabelled '+el.outerHTML.slice(0,90));}
  for(const b of Array.from(root.querySelectorAll('button'))){if(!((b.textContent||'').trim()||b.getAttribute('aria-label')))out.push('unnamed '+b.outerHTML.slice(0,90));}
  for(const d of Array.from(document.querySelectorAll('[role="dialog"]'))){if(!(d.getAttribute('aria-labelledby')||d.getAttribute('aria-label')))out.push('unnamed dialog');}
  const ids=Array.from(document.querySelectorAll('[id]')).map(e=>e.id),dup=ids.filter((x,i)=>x&&ids.indexOf(x)!==i);if(dup.length)out.push('duplicate ids '+[...new Set(dup)].join(','));
  for(const h of Array.from(root.querySelectorAll('h2,h3,h4')))if(!(h.textContent||'').trim())out.push('empty heading');
  return out;
 });
}

test('Accessibility: every company screen has labelled controls, named buttons and unique ids',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:{...PREVIEW,features:['company.access','company.domains','company.identities','company.employees','company.sending','company.reports']}}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   const map:Record<string,any>={
    '/domains':{domains:[],limits:{maxDomains:3,used:0},companyItems:[],canAdd:true},
    '/addresses':{addresses:[address({status:'READY',usable:true,assigned:[{grantId:'g1',userId:'u2',name:'Jane Employee'}]})],people:PEOPLE,connectedDomains:[{id:'d1',domain:'mail.acme.example'}],hasPostalAddress:true,canCreate:true},
    '/employees':{people:[OWNER_ROW,PERSON()],invitations:[{id:'i1',email:'new@example.test',role:'CAMPAIGN_MANAGER',expiresAt:'2026-12-14T00:00:00Z',permissions:{...PERSON().permissions,addresses:0},cancellable:true}],limits:{companyDaily:500,companyMonthly:null,accessDaily:1000,accessMonthly:null},maxPeople:25,seatsUsed:3,canInvite:true},
    '/policy':{policy:POLICY,access:{dailySendLimit:1000,monthlySendLimit:null}},
    '/activity':{items:[{id:'e1',at:'2026-12-07T10:00:00Z',text:'Jane Employee joined the company as an employee.'}]},
    '/campaigns':{campaigns:[{id:'c1',name:'Winter news',subject:'Hi',status:'DRAFT',statusText:'Draft',visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]},
    '/approvals':{items:[]},
    '/campaigns/c1':CAMPAIGN({collaborators:[{userId:'u3',name:'Sam'}],approvals:[{status:'REJECTED',requestedBy:{userId:'u1',name:'Owner'},reviewedBy:{userId:'u1',name:'Owner'},comments:'Fix',createdAt:'2026-12-07T00:00:00Z'}],rights:{...RIGHTS,canApprove:true,needsAdminApproval:false}}),
    '/campaign-options':OPTIONS,
    '/lists':{lists:[{id:'l1',name:'Winter list',description:'',visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,canManage:true}]},
    '/reports':{days:30,totals:{campaigns:0,recipients:0,accepted:0,delivered:0,bounced:0,unsubscribed:0},campaigns:[],people:[]},
    '/audit':{page:1,pageSize:50,total:0,items:[]},
   };
   const key=p.slice(b.length);return m==='GET'&&key in map?{json:map[key]}:null;
  }});
 await page.goto('/#company');
 const tabs=page.getByRole('navigation',{name:'Acme'});
 for(const name of ['Overview','Campaigns','Recipient lists','Domains','Sender addresses','People','Sending rules','Activity','Reports','Audit log','Company settings']){
  await tabs.getByRole('button',{name,exact:true}).click();
  await expect(tabs.getByRole('button',{name,exact:true})).toHaveAttribute('aria-current','page');
  await expect(page.getByRole('status').filter({hasText:'Loading'})).toHaveCount(0);
  expect(await a11yProblems(page),name).toEqual([]);
 }
 await tabs.getByRole('button',{name:'Campaigns',exact:true}).click();await page.getByRole('button',{name:'Open Winter news'}).click();
 await expect(page.getByLabel('Subject line')).toBeVisible();expect(await a11yProblems(page),'campaign editor').toEqual([]);
 await page.getByRole('button',{name:/Back to campaigns/}).click();
 await tabs.getByRole('button',{name:'People',exact:true}).click();await page.getByRole('button',{name:'Edit permissions'}).click();
 await expect(page.getByRole('dialog')).toBeVisible();expect(await a11yProblems(page),'permissions dialog').toEqual([]);
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('Campaigns: preview shows the saved email in a sandbox, explains blank personal details and asks to save first',async({page})=>{
 let current:any=CAMPAIGN({subject:'Winter is here',heading:'Hello {{first_name}}',message:'Our winter offer is live.',senderAddressId:'a1',segmentId:'l1'});
 const previews:number[]=[];
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[{id:'c1',name:current.name,subject:current.subject,status:current.status,statusText:current.statusText,visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   if(p===b+'/campaigns/c1/preview'){previews.push(Date.now());return {json:{subject:current.subject,preheader:'',senderName:'Jane',senderEmail:'jane@mail.acme.example',plainText:'Hello ,',personalFields:['first_name'],
    html:'<html><body><h1>Hello ,</h1><p>Our winter offer is live.</p><script>parent.document.title="script ran"</script></body></html>'}};}
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await page.getByRole('button',{name:'Open Winter news'}).click();
 const title=await page.title();
 await page.getByRole('button',{name:'Show preview'}).click();
 await expect(page.getByText('jane@mail.acme.example',{exact:false}).last()).toBeVisible();
 await expect(page.locator('.company-preview-meta')).toContainText('Winter is here');
 await expect(page.getByText('Personal details such as first names are filled in for each person when the email goes out. They are left blank in this preview.')).toBeVisible();
 const frame=page.locator('iframe[title="Email preview"]');
 await expect(frame).toHaveAttribute('sandbox','');
 await expect(page.frameLocator('iframe[title="Email preview"]').getByText('Our winter offer is live.')).toBeVisible();
 expect(await page.title()).toBe(title);
 // Unsaved edits: the preview says it shows the saved version.
 await page.getByLabel('Subject line').fill('Winter is really here');
 await expect(page.getByText('The preview shows the last saved version. Save your changes to see them.')).toBeVisible();
 await page.getByRole('button',{name:'Refresh preview'}).click();await expect.poll(()=>previews.length).toBe(2);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('Audit log: choose a date range in local days; the server gets the exact start of each day',async({page})=>{
 const audits:string[]=[];
 page.on('request',r=>{if(r.url().includes('/audit'))audits.push(r.url());});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{
   const b=`/api/company/${CID}`;
   if(p===b+'/audit')return {json:{page:1,pageSize:50,total:0,items:[]}};
   return null;
  }});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Audit log'}).click();
 await expect(page.getByText('Nothing has been recorded yet.')).toBeVisible();
 await page.getByLabel('From').fill('2026-12-01');await page.getByLabel('To (including this day)').fill('2026-12-07');
 await expect(page.getByText('Nothing was recorded between these dates.')).toBeVisible();
 const [from,to]=await page.evaluate(()=>[new Date(2026,11,1).toISOString(),new Date(2026,11,8).toISOString()]);
 await expect.poll(()=>{const u=new URL(audits[audits.length-1]);return [u.searchParams.get('from'),u.searchParams.get('to'),u.searchParams.get('page')];}).toEqual([from,to,'1']);
 await expect(page.getByLabel('To (including this day)')).toHaveAttribute('min','2026-12-01');
 await page.getByRole('button',{name:'Show all dates'}).click();
 await expect.poll(()=>{const u=new URL(audits[audits.length-1]);return u.searchParams.has('from')||u.searchParams.has('to');}).toBe(false);
 await expect(page.getByText('Nothing has been recorded yet.')).toBeVisible();
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
});

test('Phase C roles: two areas in the menu; Editors prepare content only; Analysts only read',async({page})=>{
 const editorRights={canEdit:true,canManage:true,canDelete:true,canChooseAudience:false,canRequestApproval:false,canApprove:false,canSend:false,canSchedule:false,needsAdminApproval:false};
 let deleted=false;
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'EDITOR',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p,body)=>{const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:deleted?[]:[{id:'c1',name:'Winter news',subject:'',status:'DRAFT',statusText:'Draft',visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/campaign-options')return {json:{addresses:[],lists:[],people:[{userId:'u3',name:'Sam'}]}};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:CAMPAIGN({rights:editorRights})};
   if(p===b+'/campaigns/c1/delete'&&m==='POST'){expect(body).toEqual({version:1});deleted=true;return {json:{ok:true,deleted:true}};}
   if(p===b+'/reports')return {json:{days:30,scope:'mine',totals:{campaigns:0,recipients:0,accepted:0,delivered:0,bounced:0,unsubscribed:0},campaigns:[],people:[]}};
   return null;}});
 await page.goto('/#company');
 const nav=page.getByRole('navigation',{name:'Acme'});
 const sendingArea=nav.getByRole('group',{name:'Campaign sending'}),configArea=nav.getByRole('group',{name:'Company configuration'});
 await expect(sendingArea.getByRole('button')).toHaveText(['Overview','Campaigns','Reports']);
 await expect(configArea.getByRole('button')).toHaveText(['Company settings']);
 await expect(page.getByText('You are an editor: you write and edit campaign content.')).toBeVisible();
 await sendingArea.getByRole('button',{name:'Reports'}).click();
 await expect(page.getByText('How your campaigns, and the campaigns you work on, performed.')).toBeVisible();
 await expect(page.getByRole('group',{name:'Download as a spreadsheet (CSV)'})).toHaveCount(0,{timeout:1000});await expect(page.getByRole('button',{name:'Download campaign report'})).toHaveCount(0);
 await sendingArea.getByRole('button',{name:'Campaigns'}).click();
 await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByText('Recipients and the sender address are chosen by a campaign manager or admin.')).toBeVisible();
 await expect(page.getByLabel('Send to')).toHaveCount(0);await expect(page.locator('#ce-sender')).toHaveCount(0);
 for(const name of ['Ask for approval','Send now','Cancel campaign'])await expect(page.getByRole('button',{name})).toHaveCount(0);
 await expect(page.getByText('As an editor you prepare the message.')).toBeVisible();
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Delete campaign'}).click();
 await expect(page.locator('#company-campaigns-title')).toBeVisible();
 expect(deleted).toBe(true);
 expect(s.errors).toEqual([]);
 const page2=await page.context().newPage();
 const s2=await fixture(page2,{companies:[{id:CID,name:'Acme',role:'ANALYST',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{const b=`/api/company/${CID}`;if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[]}};return null;}});
 await page2.goto('/#company');
 const nav2=page2.getByRole('navigation',{name:'Acme'});
 await expect(nav2.getByRole('group',{name:'Campaign sending'}).getByRole('button')).toHaveText(['Overview','Campaigns','Reports']);
 await expect(page2.getByText('You are an analyst: you can read and download reports')).toBeVisible();
 await nav2.getByRole('button',{name:'Campaigns',exact:true}).click();
 await expect(page2.getByText('Analysts read campaigns and reports. Creating campaigns needs another role.')).toBeVisible();
 await expect(page2.locator('#new-campaign')).toHaveCount(0);
 expect(s2.errors).toEqual([]);
});

test('D-C3: a campaign manager who needs no approval gets the campaign ready alone, with no admin step',async({page})=>{
 let current:any=CAMPAIGN({subject:'Winter is here',heading:'Hi',message:'News',senderAddressId:'a1',segmentId:'l1',rights:{...RIGHTS,canApprove:true,needsAdminApproval:false}});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'CAMPAIGN_MANAGER',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{const b=`/api/company/${CID}`;
   if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[{id:'c1',name:current.name,subject:current.subject,status:current.status,statusText:current.statusText,visibility:'PRIVATE',owner:{userId:'u1',name:'Owner'},mine:true,updatedAt:'2026-12-07T00:00:00Z',canEdit:true}]}};
   if(p===b+'/campaign-options')return {json:OPTIONS};
   if(p===b+'/campaigns/c1'&&m==='GET')return {json:current};
   if(p===b+'/campaigns/c1/request-approval'){current={...current,status:'APPROVED',statusText:'Approved, ready to send',version:2};return {json:current};}
   return null;}});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Campaigns',exact:true}).click();
 await page.getByRole('button',{name:'Winter news'}).first().click();
 await expect(page.getByText('You don’t need anyone’s approval. This checks the campaign and makes it ready to send or schedule.')).toBeVisible();
 await expect(page.getByText('A company admin must approve this campaign before it is sent.')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Ask for approval'})).toHaveCount(0);
 await page.getByRole('button',{name:'Get ready to send'}).click();
 await expect(page.getByText('Your campaign is ready. You can send it now or schedule it.')).toBeVisible();
 await expect(page.getByText('Approved, ready to send').first()).toBeVisible();
 expect(s.writes.map(w=>w.method+' '+w.path.replace(`/api/company/${CID}`,''))).toEqual(['POST /campaigns/c1/request-approval']);
 expect(s.errors).toEqual([]);
});

test('D-C5: reports download as CSV for the owner and analysts; failures are explained; editors see no download',async({page})=>{
 const asked:string[]=[];let fail=false;
 const REPORT={days:30,scope:'company',totals:{campaigns:1,recipients:3,accepted:3,delivered:2,bounced:1,unsubscribed:1},campaigns:[{campaignId:'c1',name:'Winter news',sentBy:'Jane Employee',startedAt:'2026-12-07T00:00:00Z',recipients:3,delivered:2,bounced:1,unsubscribed:1}],people:[{name:'Jane Employee',campaigns:1,recipients:3,delivered:2,bounced:1,unsubscribed:1}]};
 page.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/reports/export'))asked.push(u.search);});
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{const b=`/api/company/${CID}`;
   if(p===b+'/reports')return {json:REPORT};
   if(p===b+'/reports/export'){if(fail)return {status:429,json:{message:'Too many downloads. Try again in an hour.',code:'RATE_LIMITED'}};
    return {status:200,headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="company-report-campaigns-2026-12-09.csv"'},body:'\uFEFF"Campaign"\r\n"Winter news"\r\n'};}
   return null;}});
 await page.goto('/#company');await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Reports'}).click();
 const group=page.getByRole('group',{name:'Download as a spreadsheet (CSV)'});
 await expect(group.getByText('It never contains anyone’s contacts or email addresses.',{exact:false})).toBeVisible();
 const dl=page.waitForEvent('download');await group.getByRole('button',{name:'Download campaign report'}).click();
 expect((await dl).suggestedFilename()).toBe('company-report-campaigns-2026-12-09.csv');
 await expect(page.getByRole('status').filter({hasText:'Downloaded company-report-campaigns-2026-12-09.csv.'})).toBeVisible();
 const dl2=page.waitForEvent('download');await page.getByRole('button',{name:'Download the report for Winter news'}).click();await dl2;
 fail=true;await group.getByRole('button',{name:'Download per-person report'}).click();
 await expect(page.getByRole('alert').filter({hasText:'Too many downloads. Try again in an hour.'})).toBeVisible();
 await expect(group.getByRole('button',{name:'Download per-person report'})).toBeEnabled();
 expect(asked).toEqual(['?type=campaigns&days=30','?type=campaign&campaignId=c1','?type=people&days=30']);
 expect(s.writes).toEqual([]);expect(s.errors).toEqual([]);
 const page2=await page.context().newPage();
 const s2=await fixture(page2,{companies:[{id:CID,name:'Acme',role:'ANALYST',isAdmin:false,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}],
  domainApi:async(m,p)=>{const b=`/api/company/${CID}`;if(p===b+'/reports')return {json:REPORT};if(p===b+'/campaigns'&&m==='GET')return {json:{campaigns:[]}};return null;}});
 await page2.goto('/#company');await page2.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Reports'}).click();
 await expect(page2.getByRole('button',{name:'Download campaign report'})).toBeVisible();
 expect(s2.errors).toEqual([]);
});

test('an expired session shows a plain message and a sign-in link, not the raw server text or a useless retry',async({page})=>{
 const s=await fixture(page,{companies:[{id:CID,name:'Acme',role:'OWNER',isAdmin:true,createdAt:'2026-12-01T00:00:00Z',access:PREVIEW}]});
 await page.route('**/api/company/context',route=>route.fulfill({status:401,json:{message:'Unable to authenticate'}}));
 await page.goto('/#company');
 await expect(page.getByRole('alert').getByText('Your session has ended. Sign in again to continue.')).toBeVisible();
 await expect(page.getByRole('link',{name:'Sign in'})).toHaveAttribute('href','/auth/login');
 await expect(page.getByText('Unable to authenticate')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Try again'})).toHaveCount(0);
 expect(s.errors).toEqual([]);
});

test('D-C6: removing a person who does not share locks their contacts; only the owner releases them, on purpose',async({page})=>{
 const state={people:[OWNER_ROW,PERSON()],locks:[] as any[]};
 const s=await fixture(page,lockFixture('OWNER',state));
 await page.goto('/#company');await page.getByRole('button',{name:'People'}).click();
 await expect(page.getByRole('heading',{name:'Locked contacts'})).toBeVisible();await expect(page.getByText('No locked contacts.')).toBeVisible();
 await page.getByRole('button',{name:'Remove',exact:true}).click();
 const rm=page.getByRole('dialog');
 await expect(rm.getByText(/If they do not, their contacts are locked: nobody can see, send to or export them, and nothing is deleted\./)).toBeVisible();
 await expect(rm.getByLabel('Move their campaigns to')).toBeVisible();
 // D-C6-C/I4: before anything happens, the dialog says what will happen (counts only).
 await expect(rm.getByText('They do not share their contacts, so 42 contacts and 2 lists will be locked. 1 campaign of other people uses a list they shared with the company. It will stop and need another list.')).toBeVisible();
 await rm.getByLabel('I understand this cannot be undone').check();await rm.getByRole('button',{name:'Remove person'}).click();
 await expect(page.getByText('Jane Employee has been removed. 42 private contacts were locked. Nobody can see or use them until the company owner releases them.')).toBeVisible();
 await expect(page.getByText('Jane Employee · 42 contacts and 2 lists')).toBeVisible();
 const release=page.getByRole('button',{name:'Release contacts'});await expect(release).toBeDisabled();
 await expect(page.getByLabel('Release Jane Employee’s contacts to')).toHaveValue('u1');
 await page.getByLabel(/I am giving this person these contacts on purpose/).check();await release.click();
 await expect(page.getByText('The contacts are released to Owner.')).toBeVisible();
 await expect(page.getByText(/^Released to Owner on /)).toBeVisible();await expect(page.getByText('3 contacts the receiver already had stay locked.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Release contacts'})).toHaveCount(0);
 // D-C6-A: the owner deals with the addresses the receiver already had, explicitly.
 const resolve=page.getByRole('button',{name:'Deal with these addresses'});await expect(resolve).toBeDisabled();
 await page.getByLabel(/I want these addresses dealt with as described/).check();await resolve.click();
 await expect(page.getByText(/1 moved and 2 joined the receiver’s own contacts\./)).toBeVisible();await expect(resolve).toHaveCount(0);
 const writes=s.writes.map(w=>w.method+' '+w.path.replace(`/api/company/${CID}`,''));
 expect(writes).toEqual(['POST /employees/u2/remove','POST /contact-locks/l1/release','POST /contact-locks/l1/resolve-duplicates']);
 expect(s.writes[1].body).toEqual({toUserId:'u1',confirm:true});
});

test('D-C6: an admin sees locked contacts as counts only and cannot release them',async({page})=>{
 const state={people:[{...OWNER_ROW,isMe:false},{...PERSON(),userId:'u3',name:'Ada Admin',role:'ADMIN',isMe:true,manageable:false}],locks:[{id:'l1',formerName:'Jane Employee',removedBy:'Ada Admin',lockedAt:'2026-12-13T10:00:00Z',contacts:1,lists:1,status:'LOCKED',releasedTo:null,releasedAt:null,keptContacts:null}]};
 const s=await fixture(page,lockFixture('ADMIN',state));
 await page.goto('/#company');await page.getByRole('button',{name:'People'}).click();
 await expect(page.getByText('Jane Employee · 1 contact and 1 list')).toBeVisible();
 await expect(page.getByText(/when Ada Admin removed them/)).toBeVisible();
 await expect(page.getByText('Only the company owner can release locked contacts.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Release contacts'})).toHaveCount(0);
 expect(s.writes).toEqual([]);
});
