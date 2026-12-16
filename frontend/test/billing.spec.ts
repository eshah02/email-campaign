import {test,expect,type Page} from '@playwright/test';

// Plans & billing (PR1 Billing Core) against a production build with mocked APIs only.
// No Stripe, no network: checkout/portal answers are same-origin URLs recorded by the fixture.
const CID='11111111-1111-4111-8111-111111111111';
const PLANS=[
 {product:'GOOGLE',name:'Google Sending',summary:'Send through your own Google account.',company:false,includes:['Google Sending'],bonus:[],amount:1000,currency:'usd',interval:'month',available:true,comingSoon:false},
 {product:'DOMAIN',name:'Domain Sending',summary:'Send from your own domain.',company:false,includes:['Domain Sending'],bonus:['Google Sending'],amount:2000,currency:'usd',interval:'month',available:true,comingSoon:false},
 {product:'MANAGED',name:'Managed Sending',summary:'We run delivery for you.',company:false,includes:['Managed Sending'],bonus:['Google Sending'],amount:null,currency:null,interval:null,available:false,comingSoon:true},
 {product:'COMPANY_STANDARD',name:'Company Standard',summary:'For teams.',company:true,includes:['Company workspace'],bonus:['Google Sending'],memberLimit:10,amount:5000,currency:'usd',interval:'month',available:true,comingSoon:false},
 {product:'COMPANY_UNLIMITED',name:'Company Unlimited',summary:'For large teams.',company:true,includes:['Company workspace'],bonus:['Google Sending'],memberLimit:null,amount:10000,currency:'usd',interval:'month',available:true,comingSoon:false},
];
const NONE={DOMAIN:{name:'Domain Sending',active:false,sources:[]},MANAGED:{name:'Managed Sending',active:false,sources:[]},GOOGLE:{name:'Google Sending',active:false,sources:[]}};
const sub=(over:any={})=>({id:'s1',product:'DOMAIN',name:'Domain Sending',status:'ACTIVE',currentPeriodEnd:'2027-02-15T00:00:00Z',cancelAtPeriodEnd:false,cancelAt:null,canceledAt:null,endedAt:null,latestInvoiceStatus:'paid',includes:['Google Sending'],paid:true,...over});
const state=(over:any={})=>({billingEnabled:true,canManage:true,workspaceKind:'INDIVIDUAL',hasBillingAccount:false,purchasable:['GOOGLE','DOMAIN','COMPANY_STANDARD','COMPANY_UNLIMITED'],subscriptions:[],entitlements:{methods:NONE},...over});

type Opts={role?:'OWNER'|'ADMIN'|'EDITOR';billing?:any;entitlements?:any;sendBlocked?:string;companyRole?:'OWNER'|'ADMIN'|'EDITOR';companyBilling?:any;companyMembers?:number};
async function fixture(page:Page,o:Opts={}){
 const log={writes:[] as {path:string;body:any}[],errors:[] as string[]};
 page.on('pageerror',e=>log.errors.push(e.message));
 const role=o.role||'OWNER';
 const campaign={id:'c1',name:'Winter news',subject:'Hello',preheader:'',senderName:'QA sender',replyTo:'',senderAddressId:'a1',segmentId:'g1',templateId:null,systemTemplateKey:null,verificationFilter:'',status:'APPROVED',version:3,updatedAt:'2026-11-19T12:00:00Z',scheduledAt:null};
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url()),p=url.pathname,m=r.method();
  if(url.origin!=='http://127.0.0.1:3105')throw Error('External request blocked');
  if(!p.startsWith('/api/'))return route.continue();
  const body=r.postData()?JSON.parse(r.postData()!):undefined;
  if(m!=='GET')log.writes.push({path:p,body});
  const ok=(json:any)=>route.fulfill({json});
  if(p==='/api/auth/me')return ok({user:{id:'u1',email:'owner@example.test',displayName:'Owner'}});
  if(p==='/api/auth/config')return ok({registrationMode:'closed',emailDeliveryAvailable:false,mfaAvailable:false,workspaceMfaPolicyAvailable:false});
  if(p==='/api/workspaces')return ok([{role,workspace:{id:'ws1',name:'QA workspace',slug:'ws1',kind:'INDIVIDUAL',createdAt:'2026-12-01T00:00:00Z'}}]);
  if(p==='/api/workspaces/ws1/summary')return ok({members:1,contacts:0,subscribed:0,unsubscribed:0,segments:1,campaigns:1,recentImports:0,recentContacts:[],recentImportJobs:[]});
  if(p==='/api/workspaces/ws1/members')return ok([]);
  if(p==='/api/billing/plans')return ok({billingEnabled:true,plans:PLANS});
  if(p==='/api/workspaces/ws1/billing'&&m==='GET'){
   if(role==='EDITOR')return route.fulfill({status:403,json:{statusCode:403,code:'BILLING_VIEW_NOT_ALLOWED',message:'Only the Owner or an Admin can view billing.'}});
   return ok(o.billing||state({canManage:role==='OWNER'}));
  }
  if(p==='/api/workspaces/ws1/billing/invoices')return ok({invoices:[]});
  if(p==='/api/workspaces/ws1/billing/entitlements')return ok(o.entitlements||{methods:NONE});
  if(p==='/api/workspaces/ws1/billing/checkout'&&m==='POST')return ok({url:'/?stripe-checkout-fixture=1#billing'});
  if(p==='/api/workspaces/ws1/billing/portal'&&m==='POST')return ok({url:'/?stripe-portal-fixture=1#billing'});
  // Campaign delivery (blocked send)
  if(p==='/api/workspaces/ws1/campaigns')return ok({items:[campaign],total:1,counts:{APPROVED:1}});
  if(p==='/api/workspaces/ws1/campaigns/c1'&&m==='GET')return ok(campaign);
  if(p==='/api/workspaces/ws1/campaigns/c1/delivery')return ok({jobs:[],job:null,items:[],total:0,page:1,counts:{},facts:{accepted:0,delivered:0,bounced:0,complained:0},recentEvents:[],observability:'',externalEnabled:true,connectionMode:'RESEND',blockers:[],actions:{start:true,pause:false,resume:false,cancel:false}});
  if(p==='/api/workspaces/ws1/campaigns/c1/validate')return ok({contentReady:true,preparationReady:true,errors:[],warnings:[],audience:{eligible:1}});
  if(p==='/api/workspaces/ws1/campaigns/c1/send'&&m==='POST')return route.fulfill({status:403,json:{statusCode:403,code:o.sendBlocked||'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED',message:'Your current subscription does not include Domain Sending. Subscribe to the Domain Sending plan to send campaigns.'}});
  if(p==='/api/workspaces/ws1/campaigns/c1/history')return ok({approvals:[],schedules:[],captures:[]});
  if(p==='/api/workspaces/ws1/campaigns/c1/audience')return ok({matched:1,eligible:1,risky:0,unknown:0,sample:[]});
  if(p==='/api/workspaces/ws1/campaigns/senders')return ok({items:[]});
  if(p==='/api/workspaces/ws1/campaigns/settings')return ok({campaignSeparationOfDuties:false,personalizationTokens:[]});
  if(p==='/api/workspaces/ws1/segments')return ok([]);
  // Company
  const crole=o.companyRole;
  if(p==='/api/company/context')return ok({enabled:true,isPlatformStaff:false,companies:crole?[{id:CID,name:'Acme',role:crole,isAdmin:crole!=='EDITOR',createdAt:'2026-12-01T00:00:00Z',access:ACCESS}]:[]});
  if(crole&&p==='/api/company/'+CID)return ok({company:{id:CID,name:'Acme',createdAt:'2026-12-01T00:00:00Z'},profile:{legalName:'Acme Ltd',website:'',postalAddress:'1 Main Street',defaultReplyTo:'',version:1},me:{role:crole,isAdmin:crole!=='EDITOR',isOwner:crole==='OWNER'},access:ACCESS,counts:crole!=='EDITOR'?{members:o.companyMembers??7,seats:(o.companyMembers??7)+1,admins:1,domains:0}:undefined});
  if(crole&&p==='/api/company/'+CID+'/billing'&&m==='GET')return ok(o.companyBilling||state({canManage:crole==='OWNER',workspaceKind:'COMPANY'}));
  if(crole&&p==='/api/company/'+CID+'/billing/invoices')return ok({invoices:[]});
  if(crole&&p==='/api/company/'+CID+'/overview')return ok(COMPANY_OVERVIEW);
  if(crole&&/^\/api\/company\/[^/]+\/me$/.test(p))return ok({...COMPANY_ME,role:crole});
  if(crole&&p.endsWith('/contact-locks'))return ok({canRelease:true,locks:[]});
  return route.fulfill({status:404,json:{message:'Not available in the billing fixture'}});
 });
 return log;
}
const COMPANY_ME={role:'CAMPAIGN_MANAGER',permissions:{canSend:false,requiresApproval:true,canSchedule:true,canImportRecipients:true,dailyQuota:null,monthlyQuota:null},addresses:{total:0,ready:0},campaigns:{drafts:[],changesRequested:[],waiting:[],approved:[],total:0},usage:{today:0,dailyLimit:null,period:0,monthlyLimit:null,companyDailyLimit:null},sendingIncluded:false};
const COMPANY_OVERVIEW={checklist:[{key:'company',done:true},{key:'domain',done:false},{key:'allowed',done:false},{key:'approved',done:false},{key:'address',done:false},{key:'people',done:false}],counts:{people:1,active:1,suspended:0,invitations:0,domains:0,connectedDomains:0,addresses:0,readyAddresses:0,waitingApprovals:0},campaigns:[],sending:{paused:false,today:{used:0,limit:null},period:{used:0,limit:null},people:[]}};
const ACCESS={active:true,source:'SUBSCRIPTION',features:['company.access'],maxEmployees:10,maxDomains:3,dailySendLimit:null,monthlySendLimit:null,expiresAt:null};
const planCard=(page:Page,name:string)=>page.locator('article.billing-plan').filter({has:page.getByRole('heading',{name,exact:true})});

test('plans page shows the five plans with prices from the API; Managed is coming soon and not buyable',async({page})=>{
 const log=await fixture(page);await page.goto('/#billing');
 await expect(page.getByRole('heading',{name:'Plans & billing'})).toBeVisible();
 await expect(page.locator('article.billing-plan')).toHaveCount(5);
 await expect(planCard(page,'Google Sending')).toContainText('$10.00');
 await expect(planCard(page,'Domain Sending')).toContainText('$20.00');
 await expect(planCard(page,'Company Standard')).toContainText('$50.00');
 await expect(planCard(page,'Company Unlimited')).toContainText('$100.00');
 const managed=planCard(page,'Managed Sending');
 await expect(managed.getByText('Coming soon').first()).toBeVisible();
 await expect(managed.getByRole('button')).toHaveCount(0);
 await expect(managed).not.toContainText('$');
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('Owner subscribes: POST checkout with the product, then follows the returned URL',async({page})=>{
 const log=await fixture(page);await page.goto('/#billing');
 await expect(page.getByRole('button',{name:'Subscribe to Domain Sending'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Subscribe to Managed Sending'})).toHaveCount(0);
 const nav=page.waitForURL(/stripe-checkout-fixture=1/);
 await page.getByRole('button',{name:'Subscribe to Domain Sending'}).click();await nav;
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/billing/checkout',body:{product:'DOMAIN'}}]);
 expect(log.errors).toEqual([]);
});

test('Admin sees plans but no buy or manage buttons',async({page})=>{
 const log=await fixture(page,{role:'ADMIN'});await page.goto('/#billing');
 await expect(page.locator('article.billing-plan')).toHaveCount(5);
 await expect(page.getByRole('button',{name:/^Subscribe/})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Manage billing'})).toHaveCount(0);
 await expect(page.getByText('Only the workspace Owner can subscribe',{exact:false}).first()).toBeVisible();
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('an active subscription shows status, renewal date and Manage billing, which opens the portal',async({page})=>{
 const log=await fixture(page,{billing:state({hasBillingAccount:true,subscriptions:[sub()],entitlements:{methods:{...NONE,DOMAIN:{name:'Domain Sending',active:true,sources:[{kind:'STANDALONE',product:'DOMAIN'}]},GOOGLE:{name:'Google Sending',active:true,sources:[{kind:'INCLUDED',product:'DOMAIN'}]}}}})});
 await page.goto('/#billing');
 const row=page.locator('table').filter({has:page.getByRole('columnheader',{name:'Status'})}).first().locator('tbody tr').first();
 await expect(row).toContainText('Domain Sending');await expect(row.getByText('Active')).toBeVisible();await expect(row).toContainText(/Renews .*2027/);
 await expect(planCard(page,'Domain Sending').getByText('Current plan')).toBeVisible();
 const nav=page.waitForURL(/stripe-portal-fixture=1/);
 await page.getByRole('button',{name:'Manage billing'}).click();await nav;
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/billing/portal',body:undefined}]);
});

test('PAST_DUE explains that the payment failed and sending is paused',async({page})=>{
 await fixture(page,{billing:state({hasBillingAccount:true,subscriptions:[sub({status:'PAST_DUE',latestInvoiceStatus:'open'})]})});
 await page.goto('/#billing');
 await expect(page.getByText('Payment failed — sending paused')).toBeVisible();
});

test('overlapping Domain Sending (standalone and via Company) shows the multi-source line',async({page})=>{
 await fixture(page,{billing:state({hasBillingAccount:true,subscriptions:[sub()],entitlements:{methods:{...NONE,DOMAIN:{name:'Domain Sending',active:true,sources:[{kind:'STANDALONE',product:'DOMAIN'},{kind:'INCLUDED',product:'COMPANY_STANDARD'}]}}}})});
 await page.goto('/#billing');
 await expect(page.getByText('Domain Sending — available from 2 sources: it stays active while at least one remains')).toBeVisible();
 await expect(page.getByText('Managed Sending — Not included')).toBeVisible();
});

test('returning from Stripe with ?checkout=success shows a success notice',async({page})=>{
 const log=await fixture(page);await page.goto('/#billing?checkout=success');
 await expect(page.getByRole('status').filter({hasText:'your plan activates as soon as Stripe confirms the payment'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Refresh now'})).toBeVisible();
 expect(log.errors).toEqual([]);
});

test('a send blocked by DOMAIN_SENDING_SUBSCRIPTION_REQUIRED shows the backend message and a View plans button to #billing',async({page})=>{
 const log=await fixture(page);await page.goto('/#campaigns');
 await page.locator('.campaign-name').filter({hasText:'Winter news'}).click();
 await page.locator('.campaign-steps button').filter({hasText:'Delivery'}).click();
 await page.getByRole('button',{name:'Send approved campaign',exact:true}).click();
 await page.getByRole('button',{name:'Confirm dispatch',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByText('Your current subscription does not include Domain Sending',{exact:false})).toBeVisible();
 await dialog.getByRole('button',{name:'View plans'}).click();
 await expect(page).toHaveURL(/#billing$/);
 await expect(page.getByRole('heading',{name:'Plans & billing'})).toBeVisible();
 expect(log.errors).toEqual([]);
});

test('company Billing tab: visible to Owner and Admin, hidden for employees',async({page})=>{
 for(const [role,visible] of [['OWNER',true],['ADMIN',true],['EDITOR',false]] as const){
  await page.unrouteAll({behavior:'ignoreErrors'});
  await fixture(page,{companyRole:role});await page.goto('/#company');await page.reload();
  const nav=page.getByRole('navigation',{name:'Acme'});
  await expect(nav.getByRole('button',{name:'Overview',exact:true})).toBeVisible();
  await expect(nav.getByRole('button',{name:'Billing',exact:true}),role).toHaveCount(visible?1:0);
 }
});

test('Company Standard billing shows seat usage (members plus pending invitations) against the member limit',async({page})=>{
 await fixture(page,{companyRole:'OWNER',companyMembers:7,companyBilling:state({workspaceKind:'COMPANY',hasBillingAccount:true,subscriptions:[sub({id:'s2',product:'COMPANY_STANDARD',name:'Company Standard',includes:['Google Sending']})],entitlements:{methods:NONE,company:{active:true,tier:'STANDARD',memberLimit:10}}})});
 await page.goto('/#company');
 await page.getByRole('navigation',{name:'Acme'}).getByRole('button',{name:'Billing',exact:true}).click();
 await expect(page.getByText('Members: 8 of 10 used.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Subscribe to Company Unlimited'})).toHaveCount(0);
 await expect(page.getByText('To switch Company plans, use Manage billing.')).toBeVisible();
});
