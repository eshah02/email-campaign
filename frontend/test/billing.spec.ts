import {test,expect,type Page} from '@playwright/test';

// Plans & billing (PR1 Billing Core) against a production build with mocked APIs only.
// No Paddle, no network: window.Paddle is a stub that records Checkout.open and reports the outcome the test chooses;
// the portal answer is a same-origin URL recorded by the fixture.
const TXN='txn_01hv8x0000000000000000qa01';
const TXN_COMPANY='txn_01hv8x0000000000000000qa03';
async function paddleStub(page:Page,outcome:'completed'|'closed'='completed'){
 await page.addInitScript(o=>{
  const w=window as any;w.__paddle={env:null,token:null,opened:[]};
  w.Paddle={Environment:{set:(e:string)=>{w.__paddle.env=e;}},Initialize:(opts:any)=>{w.__paddle.token=opts.token;w.__paddle.cb=opts.eventCallback;},
   Checkout:{open:(opts:any)=>{w.__paddle.opened.push(opts);setTimeout(()=>w.__paddle.cb?.({name:o==='completed'?'checkout.completed':'checkout.closed'}),50);},close:()=>{}}};
 },outcome);
}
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

type Opts={plans?:any[];invoices?:any[];paidAfterSync?:boolean;role?:'OWNER'|'ADMIN'|'EDITOR';billing?:any;entitlements?:any;sendBlocked?:string;companyRole?:'OWNER'|'ADMIN'|'EDITOR';companyBilling?:any;companyMembers?:number;companyOnSale?:boolean};
async function fixture(page:Page,o:Opts={}){
 const log={writes:[] as {path:string;body:any}[],errors:[] as string[]};let synced=false;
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
  if(p==='/api/billing/plans')return ok({billingEnabled:true,plans:o.plans||PLANS});
  if(p==='/api/workspaces/ws1/billing'&&m==='GET'){
   if(role==='EDITOR')return route.fulfill({status:403,json:{statusCode:403,code:'BILLING_VIEW_NOT_ALLOWED',message:'Only the Owner or an Admin can view billing.'}});
   if(synced&&o.paidAfterSync)return ok(state({canManage:true,onSale:true,hasBillingAccount:true,subscriptions:[sub()]}));
   return ok(o.billing||state({canManage:role==='OWNER',onSale:true}));
  }
  if(p==='/api/workspaces/ws1/billing/invoices')return ok({invoices:o.invoices||[]});
  if(p==='/api/workspaces/ws1/billing/sync'&&m==='POST'){synced=true;return ok({synced:1});}
  if(p==='/api/workspaces/ws1/billing/cancel'&&m==='POST')return ok({ok:true});
  if(p==='/api/workspaces/ws1/billing/change-plan'&&m==='POST')return ok(body?.preview?{upgrade:false,chargeNow:0,currency:'usd',nextAmount:1000,nextBilledAt:'2027-02-15T00:00:00Z'}:{ok:true});
  if(/^\/api\/workspaces\/ws1\/billing\/invoices\/txn_[a-z0-9]+\/pdf$/.test(p))return ok({url:'https://invoices.example.test/qa-invoice.pdf'});
  if(p==='/api/workspaces/ws1/billing/entitlements')return ok(o.entitlements||{methods:NONE});
  if(p==='/api/workspaces/ws1/billing/checkout'&&m==='POST')return ok({transactionId:TXN,environment:'sandbox',clientToken:'test_qa_client_token_fixture'});
  if(p==='/api/workspaces/ws1/billing/portal'&&m==='POST')return ok({url:'/?paddle-portal-fixture=1#billing'});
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
  if(p==='/api/company/purchase'&&m==='POST')return route.fulfill({status:201,json:{transactionId:TXN_COMPANY,environment:'sandbox',clientToken:'test_qa_client_token_fixture',companyId:CID}});
  if(p==='/api/company/context')return ok({enabled:true,isPlatformStaff:false,onSale:!!o.companyOnSale,pending:[],companies:crole?[{id:CID,name:'Acme',role:crole,isAdmin:crole!=='EDITOR',createdAt:'2026-12-01T00:00:00Z',access:ACCESS}]:[]});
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

test('Owner must accept the terms before Subscribe sends anything',async({page})=>{
 await paddleStub(page);const log=await fixture(page);await page.goto('/#billing');
 await page.getByRole('button',{name:'Subscribe to Domain Sending'}).click();
 await expect(page.getByText('Accept the Terms of Service',{exact:false})).toBeVisible();
 expect(log.writes).toEqual([]);
 expect(await page.evaluate(()=>(window as any).__paddle.opened.length)).toBe(0);
});

test('Owner subscribes: POST checkout with product and terms version, opens the Paddle overlay, then confirms the plan',async({page})=>{
 await paddleStub(page);const log=await fixture(page,{paidAfterSync:true});await page.goto('/#billing');
 await expect(page.getByRole('button',{name:'Subscribe to Managed Sending'})).toHaveCount(0);
 await page.locator('.billing-terms input[type=checkbox]').check();
 await page.getByRole('button',{name:'Subscribe to Domain Sending'}).click();
 await expect(page.getByText('Domain Sending is active.')).toBeVisible({timeout:10000});
 expect(log.writes[0]).toEqual({path:'/api/workspaces/ws1/billing/checkout',body:{product:'DOMAIN',acceptTerms:true,legalVersion:'2026-12-20'}});
 expect(log.writes.slice(1).every(w=>w.path==='/api/workspaces/ws1/billing/sync')).toBe(true);
 const paddle=await page.evaluate(()=>{const p=(window as any).__paddle;return {env:p.env,token:p.token,opened:p.opened.map((o:any)=>o.transactionId)};});
 expect(paddle).toEqual({env:'sandbox',token:'test_qa_client_token_fixture',opened:[TXN]});
 expect(log.errors).toEqual([]);
});

test('Managed Sending on sale: its card shows the Paddle price and Subscribe opens the same Paddle checkout with product MANAGED',async({page})=>{
 await paddleStub(page);
 const plans=PLANS.map(p=>p.product==='MANAGED'?{...p,amount:3000,currency:'usd',interval:'month',available:true,comingSoon:false}:p);
 const log=await fixture(page,{plans,billing:state({onSale:true,purchasable:['GOOGLE','DOMAIN','MANAGED','COMPANY_STANDARD','COMPANY_UNLIMITED']})});
 await page.goto('/#billing');
 const managed=planCard(page,'Managed Sending');
 await expect(managed.getByText('Coming soon')).toHaveCount(0);
 await expect(managed).toContainText('$30');
 await page.locator('.billing-terms input[type=checkbox]').check();
 await page.getByRole('button',{name:'Subscribe to Managed Sending'}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__paddle.opened.length)).toBe(1);
 expect(log.writes[0]).toEqual({path:'/api/workspaces/ws1/billing/checkout',body:{product:'MANAGED',acceptTerms:true,legalVersion:'2026-12-20'}});
 expect(log.errors).toEqual([]);
});

test('closing the Paddle overlay without paying grants nothing and says so',async({page})=>{
 await paddleStub(page,'closed');const log=await fixture(page);await page.goto('/#billing');
 await page.locator('.billing-terms input[type=checkbox]').check();
 await page.getByRole('button',{name:'Subscribe to Google Sending'}).click();
 await expect(page.getByText('Checkout was cancelled. You have not been charged.')).toBeVisible();
 expect(log.writes.map(w=>w.path)).toEqual(['/api/workspaces/ws1/billing/checkout']);
});

test('Owner cancels at period end only after confirming; plan changes show the Paddle preview first',async({page})=>{
 const log=await fixture(page,{billing:state({onSale:true,hasBillingAccount:true,subscriptions:[sub({actions:['CANCEL','CHANGE_TO_GOOGLE']})]})});
 await page.goto('/#billing');
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 const dialog=page.getByRole('alertdialog');
 await expect(dialog).toContainText('Cancel Domain Sending?');await expect(dialog).toContainText(/stays active until/);
 expect(log.writes).toEqual([]);
 await dialog.getByRole('button',{name:'Cancel at period end'}).click();
 await expect(page.getByText(/will end on/)).toBeVisible();
 expect(log.writes).toEqual([{path:'/api/workspaces/ws1/billing/cancel',body:{subscriptionId:'s1'}}]);
 await page.getByRole('button',{name:'Change to Google Sending'}).click();
 await expect(page.getByRole('alertdialog')).toContainText(/\$10\.00 per month/);
 expect(log.writes[1]).toEqual({path:'/api/workspaces/ws1/billing/change-plan',body:{subscriptionId:'s1',product:'GOOGLE',preview:true}});
 await page.getByRole('button',{name:'Go back'}).click();
 expect(log.writes).toHaveLength(2);expect(log.errors).toEqual([]);
});

test('invoices list amounts and download the PDF of this workspace transaction',async({page})=>{
 const log=await fixture(page,{billing:state({onSale:true,hasBillingAccount:true,subscriptions:[sub()]}),invoices:[{id:TXN,number:'INV-0001',description:'Domain Sending',created:'2027-01-15T00:00:00Z',amount:2000,currency:'usd',status:'completed',invoiceAvailable:true}]});
 await page.goto('/#billing');
 const row=page.locator('section[aria-labelledby=billing-invoices-title] tbody tr');
 await expect(row).toContainText('INV-0001');await expect(row).toContainText('$20.00');await expect(row).toContainText('Completed');
 await page.evaluate(()=>{const w=window as any;w.__opened=[];w.open=(u:string)=>{w.__opened.push(u);return null;};});
 await row.getByRole('button',{name:'Download INV-0001 as PDF'}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__opened)).toEqual(['https://invoices.example.test/qa-invoice.pdf']);
 expect(log.writes).toEqual([]);
});

test('Company plan Subscribe opens the company purchase wizard with that plan chosen, then the same Paddle checkout',async({page})=>{
 await paddleStub(page);const log=await fixture(page,{companyOnSale:true});await page.goto('/#billing');
 for(const name of ['Company Standard','Company Unlimited'])await expect(planCard(page,name).getByRole('button',{name:`Subscribe to ${name}`})).toBeEnabled();
 await expect(planCard(page,'Company Standard').getByRole('link',{name:'open the Company workspace'})).toHaveAttribute('href','#company');
 await planCard(page,'Company Standard').getByRole('button',{name:'Subscribe to Company Standard'}).click();
 await expect(page).toHaveURL(/#company$/);
 await expect(page.getByText('Step 1 of 4')).toBeVisible();
 await page.getByLabel('Company name').fill('Acme');await page.getByRole('button',{name:'Continue'}).click();
 await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText('Step 3 of 4')).toBeVisible();
 await expect(page.getByRole('radio',{name:/Company Standard/})).toBeChecked();
 await expect(page.getByRole('button',{name:'Continue'})).toBeEnabled();
 await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByText(/Company Standard — \$50\.00 \/ month/)).toBeVisible();
 await page.getByLabel(/I agree to the Terms of Service/).check();
 await page.getByRole('button',{name:'Continue to secure payment'}).click();
 await expect.poll(()=>log.writes.length).toBeGreaterThan(0);
 expect(log.writes[0]).toEqual({path:'/api/company/purchase',body:{name:'Acme',product:'COMPANY_STANDARD',acceptTerms:true,legalVersion:'2026-12-20'}});
 // The request is logged before the app has the reply, so wait for the overlay to open instead of reading it once.
 await expect.poll(()=>page.evaluate(()=>{const p=(window as any).__paddle;return {env:p.env,opened:p.opened.map((o:any)=>o.transactionId)};}),{timeout:5000}).toEqual({env:'sandbox',opened:[TXN_COMPANY]});
 expect(log.errors).toEqual([]);
});

test('Company Unlimited Subscribe preselects Company Unlimited; reopening the Company page later does not reopen the wizard',async({page})=>{
 const log=await fixture(page,{companyOnSale:true});await page.goto('/#billing');
 await planCard(page,'Company Unlimited').getByRole('button',{name:'Subscribe to Company Unlimited'}).click();
 await page.getByLabel('Company name').fill('Beta');await page.getByRole('button',{name:'Continue'}).click();await page.getByRole('button',{name:'Continue'}).click();
 await expect(page.getByRole('radio',{name:/Company Unlimited/})).toBeChecked();
 await expect(page.getByRole('radio',{name:/Company Standard/})).not.toBeChecked();
 await page.getByRole('button',{name:'Back'}).click();await page.getByRole('button',{name:'Back'}).click();await page.getByRole('button',{name:'Cancel'}).click();
 await page.getByRole('button',{name:'Plans & billing'}).click();await expect(page.getByRole('heading',{name:'Plans & billing'})).toBeVisible();
 await page.getByRole('button',{name:'Company Campaigns'}).click();
 await expect(page.getByRole('button',{name:'Choose a Company plan'})).toBeVisible();
 await expect(page.getByText('Step 1 of 4')).toHaveCount(0);
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('an existing company Owner can still buy another company from Plans & billing, and Cancel returns to their company',async({page})=>{
 const log=await fixture(page,{companyRole:'OWNER',companyOnSale:true});await page.goto('/#billing');
 await planCard(page,'Company Unlimited').getByRole('button',{name:'Subscribe to Company Unlimited'}).click();
 await expect(page.getByText('Step 1 of 4')).toBeVisible();
 await page.getByRole('button',{name:'Cancel'}).click();
 await expect(page.getByText('Step 1 of 4')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Company settings'})).toBeVisible();
 expect(log.writes).toEqual([]);expect(log.errors).toEqual([]);
});

test('Company plan cards follow the same rules: no Subscribe when billing is off or the plan is not on sale',async({page})=>{
 await fixture(page,{billing:state({canManage:true,onSale:false,billingEnabled:false})});await page.goto('/#billing');
 await expect(planCard(page,'Company Standard').getByRole('button')).toHaveCount(0);
 await expect(planCard(page,'Company Standard')).toContainText('Billing is not turned on yet.');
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
 const nav=page.waitForURL(/paddle-portal-fixture=1/);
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

test('returning from checkout with ?checkout=success shows a success notice',async({page})=>{
 const log=await fixture(page);await page.goto('/#billing?checkout=success');
 await expect(page.getByRole('status').filter({hasText:'your plan activates as soon as the payment is confirmed'})).toBeVisible();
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
 await expect(page.getByText('To switch Company plans, use Change plan under My subscriptions.')).toBeVisible();
});
