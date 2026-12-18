require('./local-qa-only.cjs');require('reflect-metadata');
// Billing core (PR1) isolated database suite. Disposable PostgreSQL schema only. Stripe is a local fake (no network);
// webhook signatures are real Stripe signatures made with a local test secret. No provider, DNS or email traffic.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
const StripeLib=require('stripe'),signer=new (StripeLib.default||StripeLib)('sk_test_signer_only');
test('Billing core uses an isolated database only',{timeout:300000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');
 const schema='billing_core_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 const WHSEC='whsec_'+Buffer.alloc(32,5).toString('base64');
 const PRICES={GOOGLE:'price_qagoogle01',DOMAIN:'price_qadomain01',MANAGED:'price_qamanaged01',COMPANY_STANDARD:'price_qacostd01',COMPANY_UNLIMITED:'price_qacounl01'};
 Object.assign(process.env,{COMPANY_MODULE_ENABLED:'true',ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_platform_management_key',CAMPAIGN_SENDING_SUSPENDED:'true',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false',
  BILLING_ENABLED:'true',STRIPE_SECRET_KEY:'sk_test_isolatedfakekey0123456789',STRIPE_WEBHOOK_SECRET:WHSEC,APP_PUBLIC_URL:'https://app.example.test',
  STRIPE_PRICE_GOOGLE:PRICES.GOOGLE,STRIPE_PRICE_DOMAIN:PRICES.DOMAIN,STRIPE_PRICE_MANAGED:PRICES.MANAGED,STRIPE_PRICE_COMPANY_STANDARD:PRICES.COMPANY_STANDARD,STRIPE_PRICE_COMPANY_UNLIMITED:PRICES.COMPANY_UNLIMITED,
  DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'1000',COMPANY_DAILY_SEND_LIMIT:'200',COMPANY_MONTHLY_SEND_LIMIT:'2000',RESEND_DOMAIN_CAPACITY:'5',BILLING_SENDING_ACTIVATED:'true'});
 // Enforcement must be ON in this suite, whatever the runner sets for older suites.
 for(const k of ['BILLING_ENFORCEMENT','SENDER_GRANTS_ENFORCED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS','AUTH_TRUST_PROXY_HOPS','MANAGED_SENDING_ENABLED','BILLING_LIVE_MODE'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{BillingService}=require('../dist/billing/billing.service');
 const app=await NestFactory.create(AppModule,{logger:false,bodyParser:false});app.use(require('../dist/http-parsers').bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database);const sending=app.get(SendingService);sending.stopPolling();
 const billing=app.get(BillingService);
 // Resend (Domain Sending) is never contacted: the account's domain list is a local fixture.
 const {SendingSetupService}=require('../dist/sending/sending-setup.service'),setup=app.get(SendingSetupService);
 setup.onboarding.pauseProvider=async()=>{};
 setup.onboarding.provider.fetcher=async(url,init)=>{const u=new URL(url);assert.equal(u.origin,'https://api.resend.com');if(u.pathname==='/domains'&&(init.method||'GET')==='GET')return Response.json({data:[{id:randomUUID()},{id:randomUUID()},{id:randomUUID()}],has_more:false});throw Error('Unexpected provider operation '+init.method+' '+u.pathname);};

 // ---- Local Stripe fake: records every call; subscriptions are mutable test state. No request leaves the process. ----
 const calls=[],stripeSubs=new Map();let customerSeq=0;const customersByKey=new Map();
 const now=()=>Math.floor(Date.now()/1000),DAY=86400;
 function stripeSub(id,customer,product,{status='active',end=now()+30*DAY,cancelAtPeriodEnd=false,endedAt=null,invoice='paid',metadata={},created=now()-3*3600}={}){
  const s={id,object:'subscription',customer,status,created,cancel_at_period_end:cancelAtPeriodEnd,cancel_at:cancelAtPeriodEnd?end:null,canceled_at:endedAt,ended_at:endedAt,metadata,latest_invoice:{id:'in_'+id,status:invoice,amount_paid:0},items:{data:[{id:'si_'+id,price:{id:PRICES[product]||product},current_period_start:end-30*DAY,current_period_end:end}]}};
  stripeSubs.set(id,s);return s;
 }
 const sessions=[];
 // Stripe-style cursor pagination over a list (limit, starting_after, has_more).
 const page=(rows,p={})=>{const start=p.starting_after?rows.findIndex(r=>r.id===p.starting_after)+1:0,limit=p.limit||10,data=rows.slice(start,start+limit);return {data:data.map(x=>structuredClone(x)),has_more:start+limit<rows.length};};
 // Invoice payments and PaymentIntents of unfinished first payments (L3), keyed by invoice and intent id.
 const invoicePayments=new Map(),intents=new Map();let stripeHook={};
 billing.stripeClient={
  customers:{create:async(p,o)=>{calls.push(['customers.create',p,o]);if(customersByKey.has(o.idempotencyKey))return customersByKey.get(o.idempotencyKey);const c={id:'cus_qa'+(++customerSeq)};customersByKey.set(o.idempotencyKey,c);return c;}},
  checkout:{sessions:{create:async(p,o)=>{calls.push(['checkout.create',p,o]);if(stripeHook.beforeCreate)await stripeHook.beforeCreate();if(stripeHook.badUrl)return {id:'cs_bad',url:'http://evil.example'};const id='cs_test_'+randomUUID().slice(0,8),s={id,url:'https://checkout.stripe.com/c/pay/'+id,customer:p.customer,metadata:p.metadata,status:'open'};sessions.push(s);return {id,url:s.url};},
   list:async p=>{calls.push(['checkout.list',p]);return page(sessions.filter(s=>s.customer===p.customer&&s.status===p.status),p);},
   expire:async id=>{calls.push(['checkout.expire',id]);const s=sessions.find(x=>x.id===id);s.status='expired';if(stripeHook.onExpire)await stripeHook.onExpire(s);return structuredClone(s);}}},
  billingPortal:{sessions:{create:async p=>{calls.push(['portal.create',p]);return {url:'https://billing.stripe.com/p/session/test_qa'};}},configurations:{list:async()=>({data:[{id:'bpc_1'}]})}},
  invoices:{retrieve:async id=>{calls.push(['invoices.retrieve',id]);if(stripeHook.invoiceAtRetrieve)return {id,status:stripeHook.invoiceAtRetrieve};const s=[...stripeSubs.values()].find(x=>x.latest_invoice?.id===id);return structuredClone(s?.latest_invoice??{id,status:'void'});},voidInvoice:async(id,p,o)=>{calls.push(['invoices.void',id,o]);if(stripeHook.voidFails)throw Object.assign(new Error('This invoice can no longer be voided'),{type:'StripeInvalidRequestError',code:'invoice_not_voidable'});const s=[...stripeSubs.values()].find(x=>x.latest_invoice?.id===id);if(s)s.latest_invoice.status='void';return {id,status:'void'};},list:async p=>{calls.push(['invoices.list',p]);return {data:[{id:'in_1',number:'QA-0001',status:'paid',created:now(),amount_due:2000,amount_paid:2000,currency:'usd',period_end:now(),hosted_invoice_url:'https://invoice.stripe.com/i/qa',invoice_pdf:'https://pay.stripe.com/invoice/qa/pdf',lines:{data:[{description:'Domain Sending'}]}},{id:'in_2',hosted_invoice_url:'javascript:alert(1)',invoice_pdf:'http://insecure.example'}]};}},
  subscriptions:{cancel:async(id,p,o)=>{calls.push(['subscriptions.cancel',id,o]);const s=stripeSubs.get(id);s.status='canceled';s.ended_at=now();return structuredClone(s);},retrieve:async id=>{calls.push(['subscriptions.retrieve',id]);const s=stripeSubs.get(id);if(!s)throw Object.assign(new Error('No such subscription'),{type:'StripeInvalidRequestError'});return structuredClone(s);},list:async p=>{calls.push(['subscriptions.list',p]);return page([...stripeSubs.values()].filter(s=>s.customer===p.customer),p);}},
  invoicePayments:{list:async p=>{calls.push(['invoicePayments.list',p]);if(stripeHook.paymentsUnreadable)throw Object.assign(new Error('Stripe unavailable'),{type:'StripeConnectionError'});return page(invoicePayments.get(p.invoice)||[],p);}},
  paymentIntents:{retrieve:async id=>{calls.push(['paymentIntents.retrieve',id]);if(stripeHook.onIntent)stripeHook.onIntent(id);const pi=intents.get(id);if(!pi)throw Object.assign(new Error('No such payment_intent'),{type:'StripeInvalidRequestError'});return structuredClone(pi);}},
  prices:{retrieve:async id=>{const product=Object.keys(PRICES).find(k=>PRICES[k]===id);const cents={GOOGLE:1000,DOMAIN:2000,MANAGED:3000,COMPANY_STANDARD:5000,COMPANY_UNLIMITED:10000}[product];return {id,active:true,currency:'usd',unit_amount:cents,recurring:{interval:'month',interval_count:1},livemode:false};}},
  webhookEndpoints:{list:async()=>stripeHook.endpoints?{data:stripeHook.endpoints}:({data:[{url:'https://app.example.test/api/webhooks/billing/stripe',status:'enabled',enabled_events:['*']}]})},
 };

 const cookies={};
 async function request(actor,route,method='GET',body,headers={}){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 const status=(r,s,code,msg)=>{assert.equal(r.status,s,(msg||'')+' '+JSON.stringify(r.data));if(code)assert.equal(r.data.code,code,msg);};
 const resetLimits=()=>db.sendRateBucket.deleteMany({});
 const userId=async email=>(await db.user.findUniqueOrThrow({where:{email}})).id;
 let eventSeq=0;
 async function deliver(type,object,{id='evt_qa_'+(++eventSeq),secret=WHSEC,rawOverride}={}){
  const payload=rawOverride??JSON.stringify({id,object:'event',type,api_version:'2026-11-18',created:now(),data:{object}});
  const header=signer.webhooks.generateTestHeaderString({payload,secret});
  const r=await fetch(base+'/api/webhooks/billing/stripe',{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':header},body:payload});
  return {status:r.status,data:await r.json().catch(()=>null),id};
 }
 const methodsOf=async w=>{const e=await billing.entitlements(w);return {DOMAIN:e.methods.DOMAIN.active,MANAGED:e.methods.MANAGED.active,GOOGLE:e.methods.GOOGLE.active};};
 const pw='BillingCore!12345';
 try{
  for(const a of ['owner','admin','editor','outsider','staff','cowner','cadmin','cm'])await register(app,good,a,{email:'bc-'+a+'@example.test',password:pw,name:'QA '+a});
  const ids={};for(const a of ['owner','admin','editor','outsider','staff','cowner','cadmin','cm'])ids[a]=await userId('bc-'+a+'@example.test');
  const ws=(await good('owner','/workspaces','POST',{name:'Billing QA'})).workspace,wp='/workspaces/'+ws.id;
  const other=(await good('outsider','/workspaces','POST',{name:'Other QA'})).workspace;
  for(const [a,role] of [['admin','ADMIN'],['editor','EDITOR']])await db.membership.create({data:{workspaceId:ws.id,userId:ids[a],role}});

  await t.test('B1 plans list the five products; Managed is visible but cannot be bought yet; amounts come from Stripe',async()=>{
   const p=await good('owner','/billing/plans');
   assert.deepEqual(p.plans.map(x=>x.product),['GOOGLE','DOMAIN','MANAGED','COMPANY_STANDARD','COMPANY_UNLIMITED']);
   assert.deepEqual(p.plans.map(x=>x.amount),[1000,2000,3000,5000,10000]);
   const m=p.plans.find(x=>x.product==='MANAGED');assert.equal(m.available,false);assert.equal(m.comingSoon,true);
   assert.deepEqual(p.plans.find(x=>x.product==='DOMAIN').bonus,['Google Sending']);
   assert.equal((await request('anon','/billing/plans')).status,401,'signed-in users only');
  });

  await t.test('B2 only the Owner buys; Admin views; other roles and outsiders are refused; checkout grants nothing',async()=>{
   status(await request('admin',wp+'/billing/checkout','POST',{product:'DOMAIN'}),403,'BILLING_OWNER_REQUIRED');
   status(await request('editor',wp+'/billing'),403,'BILLING_VIEW_NOT_ALLOWED');
   status(await request('outsider',wp+'/billing'),404);
   status(await request('outsider',wp+'/billing/checkout','POST',{product:'DOMAIN'}),404);
   status(await request('owner','/workspaces/'+other.id+'/billing'),404,undefined,'another customer\'s billing is invisible');
   status(await request('owner',wp+'/billing/checkout','POST',{product:'MANAGED'}),409,'PLAN_NOT_AVAILABLE');
   status(await request('owner',wp+'/billing/checkout','POST',{product:'COMPANY_STANDARD'}),409,'PLAN_NOT_FOR_WORKSPACE');
   status(await request('owner',wp+'/billing/checkout','POST',{product:'BOGUS'}),400,'PLAN_INVALID');
   status(await request('owner',wp+'/billing/checkout','POST',{product:'DOMAIN'},{Origin:'https://evil.example'}),403,undefined,'cross-origin write refused');
   const c=await good('owner',wp+'/billing/checkout','POST',{product:'DOMAIN'});
   assert.match(c.url,/^https:\/\/checkout\.stripe\.com\//);
   const created=calls.filter(x=>x[0]==='checkout.create').at(-1)[1];
   assert.equal(created.mode,'subscription');assert.deepEqual(created.line_items,[{price:PRICES.DOMAIN,quantity:1}]);assert.equal(created.subscription_data.metadata.workspaceId,ws.id);
   await good('owner',wp+'/billing/checkout','POST',{product:'GOOGLE'});
   assert.equal(calls.filter(x=>x[0]==='customers.create').length,1,'one Stripe customer per workspace');
   assert.equal(await db.billingCustomer.count({where:{workspaceId:ws.id}}),1);
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:false,MANAGED:false,GOOGLE:false},'opening Checkout grants nothing');
   const view=await good('admin',wp+'/billing');assert.equal(view.canManage,false);assert.deepEqual(view.subscriptions,[]);
  });

  const cust=async w=>(await db.billingCustomer.findUniqueOrThrow({where:{workspaceId:w}})).stripeCustomerId;

  await t.test('B3 webhooks: invalid signatures refused; a paid subscription unlocks Domain + Google; duplicates are ignored',async()=>{
   const customer=await cust(ws.id);
   stripeSub('sub_domain',customer,'DOMAIN',{metadata:{workspaceId:ws.id,product:'DOMAIN',purchasedBy:ids.owner}});
   const bad=await deliver('checkout.session.completed',{id:'cs_1',mode:'subscription',subscription:'sub_domain'},{secret:'whsec_'+Buffer.alloc(32,1).toString('base64')});
   assert.equal(bad.status,400);assert.equal(await db.subscription.count(),0);
   const r0=await fetch(base+'/api/webhooks/billing/stripe',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(r0.status,400,'missing signature');
   const ok=await deliver('checkout.session.completed',{id:'cs_1',mode:'subscription',subscription:'sub_domain'});
   assert.equal(ok.status,200);assert.deepEqual(ok.data,{received:true});
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:true,MANAGED:false,GOOGLE:true});
   const row=await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_domain'}});
   assert.equal(row.product,'DOMAIN');assert.equal(row.status,'ACTIVE');assert.equal(row.purchasedByUserId,ids.owner);assert.equal(row.latestInvoiceStatus,'paid');
   const again=await deliver('checkout.session.completed',{id:'cs_1',mode:'subscription',subscription:'sub_domain'},{id:ok.id});
   assert.deepEqual(again.data,{received:true,duplicate:true});
   assert.equal(await db.billingAuditEvent.count({where:{stripeEventId:ok.id}}),1,'a duplicate delivery writes nothing');
   status(await request('owner',wp+'/billing/checkout','POST',{product:'DOMAIN'}),409,'ALREADY_SUBSCRIBED');
   const view=await good('owner',wp+'/billing');
   assert.deepEqual(view.entitlements.methods.GOOGLE.sources,[{kind:'INCLUDED',product:'DOMAIN',plan:'Domain Sending'}]);
  });

  await t.test('B4 out-of-order and stale events cannot move a subscription backwards',async()=>{
   const customer=await cust(ws.id);
   stripeSub('sub_google',customer,'GOOGLE',{status:'canceled',endedAt:now()-10,metadata:{workspaceId:ws.id}});
   // A late "created" event arrives after the subscription was already cancelled: the current state is applied.
   await deliver('customer.subscription.created',{id:'sub_google',status:'active'});
   const row=await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_google'}});
   assert.equal(row.status,'CANCELED');assert.ok(row.endedAt);
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:true,MANAGED:false,GOOGLE:true},'Google still comes from Domain');
  });

  await t.test('B5 payment failure blocks immediately; recovery restores; standalone Google survives a failed Domain payment',async()=>{
   const customer=await cust(ws.id);
   stripeSub('sub_google2',customer,'GOOGLE',{metadata:{workspaceId:ws.id}});
   await deliver('customer.subscription.created',{id:'sub_google2'});
   const s=stripeSubs.get('sub_domain');s.status='past_due';s.latest_invoice={id:'in_x',status:'open'};
   await deliver('invoice.payment_failed',{id:'in_x',parent:{subscription_details:{subscription:'sub_domain'}}});
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:false,MANAGED:false,GOOGLE:true},'PAST_DUE blocks Domain at once; standalone Google stays');
   const g=(await good('owner',wp+'/billing')).entitlements.methods.GOOGLE.sources;assert.deepEqual(g.map(x=>x.kind),['STANDALONE']);
   s.status='active';s.latest_invoice={id:'in_y',status:'paid'};
   await deliver('invoice.paid',{id:'in_y',subscription:'sub_domain'});
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:true,MANAGED:false,GOOGLE:true});
   const both=(await good('owner',wp+'/billing')).entitlements.methods.GOOGLE.sources.map(x=>x.kind).sort();assert.deepEqual(both,['INCLUDED','STANDALONE'],'both Google sources shown');
   // Renewal moves the paid-through date forward.
   const before=(await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_domain'}})).currentPeriodEnd;
   s.items.data[0].current_period_end+=30*DAY;await deliver('invoice.paid',{id:'in_z',subscription:'sub_domain'});
   assert.ok((await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_domain'}})).currentPeriodEnd>before,'renewal recorded');
  });

  await t.test('B6 cancel at period end keeps access until the paid-through date; expiry removes only that source',async()=>{
   const s=stripeSubs.get('sub_domain');s.cancel_at_period_end=true;
   await deliver('customer.subscription.updated',{id:'sub_domain'});
   assert.equal((await methodsOf(ws.id)).DOMAIN,true,'still paid until the period ends');
   assert.equal((await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_domain'}})).cancelAtPeriodEnd,true);
   s.status='canceled';s.ended_at=now();
   await deliver('customer.subscription.deleted',{id:'sub_domain'});
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:false,MANAGED:false,GOOGLE:true},'cancelling Domain does not touch standalone Google');
   const g=stripeSubs.get('sub_google2');g.status='canceled';g.ended_at=now();await deliver('customer.subscription.deleted',{id:'sub_google2'});
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:false,MANAGED:false,GOOGLE:false});
   assert.ok(await db.subscription.count({where:{workspaceId:ws.id}})>=3,'records are kept, never deleted');
  });

  await t.test('B7 unknown prices, foreign customers and mismatched workspaces never grant anything',async()=>{
   const customer=await cust(ws.id);
   stripeSub('sub_unknown',customer,'price_somethingelse1');
   await deliver('customer.subscription.created',{id:'sub_unknown'});
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:'sub_unknown'}}),0);
   assert.ok(await db.billingAuditEvent.findFirst({where:{action:'billing.subscription.ignored',metadata:{path:['reason'],equals:'UNKNOWN_PRICE'}}}));
   stripeSub('sub_foreign','cus_not_ours','DOMAIN');await deliver('customer.subscription.created',{id:'sub_foreign'});
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:'sub_foreign'}}),0);
   stripeSub('sub_mismatch',customer,'DOMAIN',{metadata:{workspaceId:other.id}});await deliver('customer.subscription.created',{id:'sub_mismatch'});
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:'sub_mismatch'}}),0);
   stripeSub('sub_twoitems',customer,'DOMAIN');stripeSubs.get('sub_twoitems').items.data.push({id:'si_2',price:{id:PRICES.MANAGED},current_period_end:now()+DAY});
   await deliver('customer.subscription.created',{id:'sub_twoitems'});
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:'sub_twoitems'}}),0,'a subscription with extra items is refused');
   assert.equal((await methodsOf(ws.id)).DOMAIN,false);
  });

  await t.test('B8 portal, invoices and sync: Owner manages, Admin views, unsafe invoice links dropped',async()=>{
   status(await request('admin',wp+'/billing/portal','POST'),403,'BILLING_OWNER_REQUIRED');
   assert.match((await good('owner',wp+'/billing/portal','POST')).url,/^https:\/\/billing\.stripe\.com\//);
   const inv=(await good('admin',wp+'/billing/invoices')).invoices;
   assert.equal(inv[0].hostedInvoiceUrl,'https://invoice.stripe.com/i/qa');assert.equal(inv[1].hostedInvoiceUrl,null);assert.equal(inv[1].pdfUrl,null);
   status(await request('admin',wp+'/billing/sync','POST'),403);
   const s=stripeSubs.get('sub_domain');s.status='active';s.ended_at=null;s.canceled_at=null;s.cancel_at_period_end=false;s.cancel_at=null;s.items.data[0].current_period_end=now()+20*DAY;
   const synced=await good('owner',wp+'/billing/sync','POST');assert.ok(synced.synced>=3);
   assert.equal((await methodsOf(ws.id)).DOMAIN,true,'a missed webhook is repaired from Stripe');
  });

  // ---------------------------------------------------------------------------------------------
  // Dispatch enforcement. A Domain Sending job is built directly in the database (nothing is sent: the platform
  // sending hold stays on). The billing code must appear at every dispatch step: start, the per-recipient claim
  // and the final pre-provider check (checkQuota=false).
  // ---------------------------------------------------------------------------------------------
  async function fixture(w,actor,{binding=true,mode='RESEND'}={}){
   const domain=await db.sendingDomain.create({data:{workspaceId:w,domain:'mail'+randomUUID().slice(0,8)+'.example.test',status:'VERIFIED',dnsVerifiedAt:new Date(),lastCheckedAt:new Date(),challengeHash:'h',ownershipToken:'t',dmarcStatus:'POLICY_PUBLISHED'}});
   const relay=await db.smtpRelayConnection.create({data:{workspaceId:w,label:'r',host:'api.resend.com',port:443,tlsMode:'HTTPS',mode,status:'CONNECTED',testedVersion:1,lastSuccessAt:new Date(),allowedDomains:[domain.domain],providerReference:randomUUID(),webhookProvider:'resend'}});
   if(binding)await db.managedSendingDomain.create({data:{domain:domain.domain,workspaceId:w,sendingDomainId:domain.id,relayId:relay.id,phase:'ACTIVE'}});
   const sender=await db.senderAddress.create({data:{workspaceId:w,sendingDomainId:domain.id,email:'news@'+domain.domain,relayId:relay.id,verificationStatus:'MAILBOX_CONFIRMED',verifiedAt:new Date(),confirmedRelayVersion:1,postalAddress:'1 Main St',displayName:'News'}});
   const campaign=await db.campaign.create({data:{workspaceId:w,name:'C',subject:'S',status:'APPROVED',senderAddressId:sender.id,senderName:'News'}});
   const revision=await db.campaignRevision.create({data:{workspaceId:w,campaignId:campaign.id,version:campaign.version,snapshot:{},actorUserId:actor}});
   const approval=await db.campaignApproval.create({data:{workspaceId:w,campaignId:campaign.id,revisionId:revision.id,requestedBy:actor,reviewedBy:actor,status:'APPROVED',reviewedAt:new Date()}});
   const job=await db.campaignSendJob.create({data:{workspaceId:w,campaignId:campaign.id,revisionId:revision.id,approvalId:approval.id,senderId:sender.id,relayId:relay.id,relayVersion:1,actorUserId:actor,mode,snapshot:{sender:{version:sender.version,email:sender.email}},idempotencyKey:randomUUID(),state:'QUEUED',dueAt:new Date()}});
   return {job,campaign};
  }
  const {LIVE_INCLUDE}=require('../dist/sending/sending.service');
  const errorsFor=async(jobId,checkQuota=true)=>(await sending.problems(await db.campaignSendJob.findUniqueOrThrow({where:{id:jobId},include:LIVE_INCLUDE}),db,checkQuota)).errors;
  const wsJob=await fixture(ws.id,ids.owner);
  const DAYMS=86400000;
  const paidRow=(w,product,extra={})=>db.subscription.create({data:{workspaceId:w,product,status:'ACTIVE',billingSubscriptionId:'sub_row_'+randomUUID().slice(0,12),currentPeriodStart:new Date(Date.now()-20*DAYMS),currentPeriodEnd:new Date(Date.now()+10*DAYMS),...extra}});
  const billingCodes=errs=>errs.filter(e=>/SUBSCRIPTION_REQUIRED|BILLING_|LEGACY_CONNECTION_RETIRED|PLAN_/.test(e));
  const envWith=async(changes,fn)=>{const saved={};for(const [k,v] of Object.entries(changes)){saved[k]=process.env[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}try{return await fn();}finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}};

  await t.test('B9 dispatch: Domain jobs need a paid Domain entitlement at every step, including the final provider check',async()=>{
   assert.ok(!(await errorsFor(wsJob.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'paid: no billing block');
   assert.ok((await errorsFor(wsJob.job.id)).includes('PLATFORM_SUSPENDED'),'the existing platform hold still applies');
   const s=stripeSubs.get('sub_domain');s.status='past_due';await deliver('invoice.payment_failed',{id:'in_f',subscription:'sub_domain'});
   for(const q of [true,false])assert.ok((await errorsFor(wsJob.job.id,q)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'checkQuota='+q);
   // Per-recipient claim: a queued job pauses on the billing reason (it is the first error for an individual workspace).
   await db.campaignRecipient.create({data:{workspaceId:ws.id,jobId:wsJob.job.id,email:'r@example.test',normalizedEmail:'r@example.test',destinationDomain:'example.test',messageId:randomUUID()+'@x'}});
   await sending['claim']();
   const paused=await db.campaignSendJob.findUniqueOrThrow({where:{id:wsJob.job.id}});
   assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');
   assert.equal(await db.campaignRecipient.count({where:{jobId:wsJob.job.id,state:{not:'QUEUED'}}}),0,'nothing was submitted');
   s.status='active';await deliver('invoice.paid',{id:'in_g',subscription:'sub_domain'});
   assert.ok(!(await errorsFor(wsJob.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'));
  });

  await t.test('B10 one method never unlocks another; legacy connections are retired; capture is never blocked',async()=>{
   const legacy=await fixture(ws.id,ids.owner,{binding:false});
   assert.ok((await errorsFor(legacy.job.id)).includes('LEGACY_CONNECTION_RETIRED'),'own Resend key');
   const smtp=await fixture(ws.id,ids.owner,{binding:false,mode:'SMTP'});
   assert.ok((await errorsFor(smtp.job.id)).includes('LEGACY_CONNECTION_RETIRED'),'customer SMTP');
   // Google-only workspace cannot send through Domain.
   const gws=(await good('outsider','/workspaces','POST',{name:'Google only'})).workspace;await good('outsider','/workspaces/'+gws.id+'/billing/checkout','POST',{product:'GOOGLE'});
   stripeSub('sub_gonly',await cust(gws.id),'GOOGLE');await deliver('customer.subscription.created',{id:'sub_gonly'});
   const gjob=await fixture(gws.id,ids.outsider);
   assert.ok((await errorsFor(gjob.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'Google does not unlock Domain');
   const capture=await fixture(gws.id,ids.outsider,{binding:false,mode:'CAPTURE'});
   assert.ok(!(await errorsFor(capture.job.id)).some(e=>e.endsWith('SUBSCRIPTION_REQUIRED')||e==='LEGACY_CONNECTION_RETIRED'));
   // Creating or editing a retired connection is refused; records are kept.
   status(await request('owner',wp+'/sending/relays','POST',{label:'x',host:'smtp.example.test',port:587,tlsMode:'STARTTLS',username:'u',password:'p'}),403,'LEGACY_CONNECTION_RETIRED');
   assert.ok(await db.smtpRelayConnection.count({where:{workspaceId:ws.id,mode:'SMTP'}}),'existing configuration untouched');
  });

  await t.test('B11 plan caps: unset caps fail closed; a full daily bucket blocks; caps count only when enforced',async()=>{
   // Unset caps make the activation configuration incomplete, so every send is refused (fail closed).
   await envWith({DOMAIN_DAILY_SEND_LIMIT:undefined},async()=>assert.deepEqual(billingCodes(await errorsFor(wsJob.job.id)),['BILLING_ACTIVATION_INCOMPLETE']));
   await db.sendRateBucket.create({data:{key:'delivery:plan-domain-day:'+ws.id,count:100,resetAt:new Date(Date.now()+3600000),nextAt:new Date()}});
   assert.ok((await errorsFor(wsJob.job.id)).includes('PLAN_DAILY_LIMIT_REACHED'));
   assert.ok(!(await errorsFor(wsJob.job.id,false)).includes('PLAN_DAILY_LIMIT_REACHED'),'the provider gate re-checks entitlement, quotas are checked at claim');
   await resetLimits();
   const smtpJob=await db.campaignSendJob.findFirstOrThrow({where:{workspaceId:ws.id,mode:'SMTP'}});
   for(const railway of ['production','staging'])await envWith({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:railway},async()=>assert.ok((await errorsFor(smtpJob.id)).includes('LEGACY_CONNECTION_RETIRED'),'the off switch is ignored on Railway '+railway));
   await envWith({BILLING_ENFORCEMENT:'off',NODE_ENV:'production'},async()=>assert.ok((await errorsFor(smtpJob.id)).includes('LEGACY_CONNECTION_RETIRED'),'ignored with NODE_ENV=production'));
   await envWith({BILLING_ENFORCEMENT:'off'},async()=>assert.ok(!(await errorsFor(smtpJob.id)).includes('LEGACY_CONNECTION_RETIRED'),'honoured only in an isolated local test process'));
  });

  // ---------------------------------------------------------------------------------------------
  // Company plans: only the company Owner buys; Admins view; seats = Owner + active + pending invitations.
  // ---------------------------------------------------------------------------------------------
  // Customers create companies by buying a plan (B27). This suite's fixture company uses the development-only direct path.
  const company=(await envWith({BILLING_ENFORCEMENT:'off'},()=>good('cowner','/company','POST',{name:'Billing Co',postalAddress:'1 Main Street, Springfield'}))).company,cp='/company/'+company.id;
  await t.test('B12 company billing: Owner-only purchase, Admin view, plan unlocks company features and Domain + Google',async()=>{
   status(await request('cowner',cp+'/invitations','POST',{email:'bc-cadmin@example.test',role:'ADMIN'}),403,'COMPANY_PLAN_REQUIRED','no plan: no invitations');
   status(await request('cowner',cp+'/billing/checkout','POST',{product:'DOMAIN'}),409,'PLAN_NOT_FOR_WORKSPACE');
   await good('cowner',cp+'/billing/checkout','POST',{product:'COMPANY_STANDARD'});
   stripeSub('sub_costd',await cust(company.id),'COMPANY_STANDARD',{metadata:{workspaceId:company.id}});await deliver('checkout.session.completed',{id:'cs_c',mode:'subscription',subscription:'sub_costd'});
   assert.deepEqual(await methodsOf(company.id),{DOMAIN:true,MANAGED:false,GOOGLE:true},'Company includes Domain + Google, never Managed');
   status(await request('cowner',cp+'/billing/checkout','POST',{product:'COMPANY_UNLIMITED'}),409,'ALREADY_SUBSCRIBED','tier changes go through the portal');
   const inv=await good('cowner',cp+'/invitations','POST',{email:'bc-cadmin@example.test',role:'ADMIN'});await good('cadmin','/invitations/accept','POST',{token:inv.developmentInviteToken});
   const view=await good('cadmin',cp+'/billing');assert.equal(view.canManage,false);assert.equal(view.entitlements.company.tier,'COMPANY_STANDARD');
   status(await request('cadmin',cp+'/billing/checkout','POST',{product:'COMPANY_UNLIMITED'}),403,'BILLING_OWNER_REQUIRED');
   status(await request('cadmin',cp+'/billing/portal','POST'),403,'BILLING_OWNER_REQUIRED');
   status(await request('outsider',cp+'/billing'),404);
   status(await request('cowner','/workspaces/'+company.id+'/billing'),404,undefined,'company billing is not reachable through the individual routes');
  });

  await t.test('B13 Company Standard seats: Owner + active + pending invitations; suspended free a seat; downgrade keeps members',async()=>{
   const people=async()=>good('cowner',cp+'/employees');
   assert.equal((await people()).maxPeople,10);assert.equal((await people()).seatsUsed,2);
   const invites=[];for(let i=0;i<8;i++){await resetLimits();invites.push(await good('cowner',cp+'/invitations','POST',{email:`seat${i}@example.test`}));}
   assert.equal((await people()).seatsUsed,10);
   await resetLimits();status(await request('cowner',cp+'/invitations','POST',{email:'seat-over@example.test'}),409,'PEOPLE_LIMIT_REACHED');
   await good('cowner',cp+'/invitations/'+invites[0].id+'/cancel','POST');
   await resetLimits();const cmInv=await good('cowner',cp+'/invitations','POST',{email:'bc-cm@example.test'});await good('cm','/invitations/accept','POST',{token:cmInv.developmentInviteToken});
   assert.equal((await people()).seatsUsed,10);
   await good('cowner',cp+'/employees/'+ids.cm+'/suspend','POST');
   assert.equal((await people()).seatsUsed,9,'a suspended member does not hold a seat');
   status(await request('cm',cp+'/campaigns'),404,undefined,'a suspended member loses access immediately');
   await resetLimits();const filler=await good('cowner',cp+'/invitations','POST',{email:'seat-fill@example.test'});
   status(await request('cowner',cp+'/employees/'+ids.cm+'/reactivate','POST'),409,'PEOPLE_LIMIT_REACHED','reactivation needs a free seat');
   await good('cowner',cp+'/invitations/'+filler.id+'/cancel','POST');
   await good('cowner',cp+'/employees/'+ids.cm+'/reactivate','POST');
   // Downgrade: Unlimited -> Standard while over 10 keeps everyone but blocks new invitations.
   const s=stripeSubs.get('sub_costd');s.items.data[0].price={id:PRICES.COMPANY_UNLIMITED};await deliver('customer.subscription.updated',{id:'sub_costd'});
   assert.equal((await people()).maxPeople,null,'Unlimited has no member limit');
   for(let i=0;i<3;i++){await resetLimits();await good('cowner',cp+'/invitations','POST',{email:`unl${i}@example.test`});}
   s.items.data[0].price={id:PRICES.COMPANY_STANDARD};await deliver('customer.subscription.updated',{id:'sub_costd'});
   const after=await people();assert.equal(after.maxPeople,10);assert.ok(after.seatsUsed>10);
   assert.ok(after.people.some(p=>p.userId===ids.cm),'nobody is removed');
   await resetLimits();status(await request('cowner',cp+'/invitations','POST',{email:'blocked@example.test'}),409,'PEOPLE_LIMIT_REACHED');
  });

  await t.test('B14 company plan lapse blocks company sending; the preview grant path still requires company.sending',async()=>{
   const cjob=await fixture(company.id,ids.cowner);
   const before=await errorsFor(cjob.job.id);assert.ok(!before.includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED')&&!before.includes('COMPANY_PLAN_REQUIRED'),before.join());
   const s=stripeSubs.get('sub_costd');s.status='unpaid';await deliver('customer.subscription.updated',{id:'sub_costd'});
   const after=await errorsFor(cjob.job.id);assert.ok(after.includes('COMPANY_PLAN_REQUIRED')&&after.includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),after.join());
   s.status='active';await deliver('customer.subscription.updated',{id:'sub_costd'});
  });

  await t.test('B15 domain capacity: new Resend domains need a Domain entitlement and verified free capacity',async()=>{
   const {reserveNewProviderDomain,reservedDomainSlots,capacityTiming,CAPACITY_LEASE_KEY}=require('../dist/billing/domain-capacity');const {ManagedProviderError}=require('../dist/sending/managed-provider');
   const fakeProvider=count=>({request:async()=>({data:Array.from({length:count},()=>({id:randomUUID()})),has_more:false})});
   const pause=async()=>{},made=[];
   // A binding under a setup lease, as onboarding holds one while it checks a domain.
   async function leased(w,leaseMs=120000){const d=await db.sendingDomain.create({data:{workspaceId:w,domain:'cap'+randomUUID().slice(0,8)+'.example.test',status:'VERIFIED',dnsVerifiedAt:new Date(),lastCheckedAt:new Date(),challengeHash:'h',ownershipToken:'t'}});const leaseToken=randomUUID();await db.managedSendingDomain.create({data:{domain:d.domain,workspaceId:w,sendingDomainId:d.id,leaseToken,leaseUntil:new Date(Date.now()+leaseMs)}});made.push(d.domain);return {domain:d.domain,workspaceId:w,leaseToken};}
   const reserve=(count,b)=>reserveNewProviderDomain(db,typeof count==='number'?fakeProvider(count):count,b,pause);
   const setupChanged=e=>/Setup changed/.test(JSON.stringify(e.getResponse?.()??e.message));
   try{
    const a=await leased(ws.id);await reserve(2,a);
    const row=await db.managedSendingDomain.findUniqueOrThrow({where:{domain:a.domain}});
    assert.equal(row.phase,'DOMAIN_IN_FLIGHT');assert.ok(row.leaseUntil>new Date(Date.now()+100000),'the reservation carries a fresh lease');
    assert.equal(await reservedDomainSlots(db),1,'a live reservation counts as used');
    const b=await leased(ws.id);
    await assert.rejects(reserve(4,b),e=>e.code==='DOMAIN_CAPACITY_REACHED','4 in the account + 1 live reservation fill a capacity of 5');
    // A crashed or abandoned setup frees its slot once its lease lapses (the domain is then counted in the account, or was never created).
    await db.managedSendingDomain.update({where:{domain:a.domain},data:{leaseUntil:new Date(Date.now()-1000)}});
    assert.equal(await reservedDomainSlots(db),0,'an expired reservation no longer counts');
    await reserve(4,b);
    // A lapsed lease cannot reserve: another check may own the domain now.
    const c=await leased(ws.id,-1000);await assert.rejects(reserve(0,c),setupChanged,'lapsed lease');
    // Waiting for another reservation is bounded; the customer is asked to check again (nothing is submitted).
    // Another reservation holds the capacity lease: the wait is bounded and holds no database connection.
    const d=await leased(ws.id);capacityTiming.leaseWaitMs=500;
    await db.sendRateBucket.create({data:{key:CAPACITY_LEASE_KEY,count:99,resetAt:new Date(Date.now()+60000)}});
    const idle=Number((await db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND xact_start IS NOT NULL AND pid<>pg_backend_pid()`)[0].n);
    await assert.rejects(reserve(0,d),e=>e.code==='PROVIDER_SETUP_BUSY','capacity wait is bounded');assert.equal(idle,0);
    assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}})).phase,'OWNERSHIP_REQUIRED','nothing reserved');
    // A lapsed capacity lease (crashed holder) no longer blocks.
    await db.sendRateBucket.update({where:{key:CAPACITY_LEASE_KEY},data:{resetAt:new Date(Date.now()-1000)}});await reserve(0,d);
    assert.equal(await db.sendRateBucket.count({where:{key:CAPACITY_LEASE_KEY}}),0,'the lease is released');
    await db.managedSendingDomain.update({where:{domain:d.domain},data:{phase:'OWNERSHIP_REQUIRED',leaseUntil:new Date(Date.now()+120000)}});
    // Losing the capacity lease while counting (it lapsed and another check took it) reserves nothing.
    const stolen={request:async()=>{await db.sendRateBucket.updateMany({where:{key:CAPACITY_LEASE_KEY},data:{count:12345}});return {data:[],has_more:false};}};
    await assert.rejects(reserve(stolen,d),e=>e.code==='PROVIDER_SETUP_BUSY','lease lost during the count');
    assert.equal((await db.managedSendingDomain.findUniqueOrThrow({where:{domain:d.domain}})).phase,'OWNERSHIP_REQUIRED');await db.sendRateBucket.deleteMany({where:{key:CAPACITY_LEASE_KEY}});
    // Provider pacing during the count asks the customer to check again; capacity is not reported unknown.
    await assert.rejects(reserve({request:async()=>{throw new ManagedProviderError('PROVIDER_RATE_LIMITED');}},d),e=>e.code==='PROVIDER_SETUP_BUSY','rate limited count');capacityTiming.leaseWaitMs=30000;
    const cap=process.env.RESEND_DOMAIN_CAPACITY;delete process.env.RESEND_DOMAIN_CAPACITY;
    await assert.rejects(reserve(0,d),e=>e.code==='DOMAIN_CAPACITY_UNVERIFIED','unknown tier');
    process.env.RESEND_DOMAIN_CAPACITY=cap;
    await assert.rejects(reserve({request:async()=>({data:'x'})},d),e=>e.code==='DOMAIN_CAPACITY_UNVERIFIED','unreadable count');
    const gws=await db.workspace.findFirstOrThrow({where:{name:'Google only'}});
    const g=await leased(gws.id);await assert.rejects(reserve(0,g),e=>e.code==='DOMAIN_SENDING_SUBSCRIPTION_REQUIRED','Google-only workspace');
   }finally{capacityTiming.leaseWaitMs=30000;await db.managedSendingDomain.deleteMany({where:{domain:{in:made}}});}
  });

  await t.test('B16 staff readiness is staff-only and read-only, and reports the open safety state',async()=>{
   status(await request('owner','/platform/billing/readiness'),403,'PLATFORM_ADMIN_REQUIRED');
   process.env.PLATFORM_ADMIN_USER_IDS=ids.staff;
   const before=calls.length;
   const r=await good('staff','/platform/billing/readiness');
   assert.equal(r.stripe.mode,'TEST');assert.ok(r.stripe.prices.every(p=>p.matches));assert.equal(r.stripe.webhook.found,true);
   assert.equal(r.resend.capacity.state,'OK');assert.equal(r.resend.capacity.domainsInAccount,3);assert.equal(r.resend.capacity.available,2);
   assert.equal(r.safety.campaignSendingSuspended,true);assert.equal(r.managedSending.enabled,false);assert.equal(r.safety.enforcement.enforced,true);
   assert.ok(!calls.slice(before).some(c=>/create/.test(c[0])),'readiness creates nothing in Stripe');
   const w=await good('staff','/platform/billing/workspaces/'+ws.id);assert.ok(w.subscriptions.length&&w.audit.length);
   delete process.env.PLATFORM_ADMIN_USER_IDS;
  });

  await t.test('B17 review fixes: one open checkout; refused updates revoke access; stale state is never written; retired relays stay retired',async()=>{
   const x=(await good('outsider','/workspaces','POST',{name:'Review fixes'})).workspace,xp='/workspaces/'+x.id;
   // L1: a second checkout for the same plan reuses the open session; another plan expires it first.
   const first=await good('outsider',xp+'/billing/checkout','POST',{product:'DOMAIN'});
   const creates=calls.filter(c=>c[0]==='checkout.create').length;
   const again=await good('outsider',xp+'/billing/checkout','POST',{product:'DOMAIN'});
   assert.equal(again.url,first.url,'the open session is reused');assert.equal(calls.filter(c=>c[0]==='checkout.create').length,creates,'no second session');
   await resetLimits();
   const google=await good('outsider',xp+'/billing/checkout','POST',{product:'GOOGLE'});
   assert.notEqual(google.url,first.url);assert.equal(sessions.find(s=>first.url.endsWith(s.id)).status,'open','the open session of an unrelated plan is left alone (only conflicting plans are expired)');
   assert.ok(calls.filter(c=>c[0]==='checkout.create').at(-1)[1].expires_at<=now()+1800,'sessions expire within 30 minutes');
   // M1: a paid row whose subscription moves to an unknown or unavailable price stops counting immediately.
   const customer=await cust(x.id);
   stripeSub('sub_rev',customer,'DOMAIN',{metadata:{workspaceId:x.id}});await deliver('customer.subscription.created',{id:'sub_rev'});
   assert.equal((await methodsOf(x.id)).DOMAIN,true);
   stripeSubs.get('sub_rev').items.data[0].price={id:'price_rotated_unknown'};await deliver('customer.subscription.updated',{id:'sub_rev'});
   assert.deepEqual(await methodsOf(x.id),{DOMAIN:false,MANAGED:false,GOOGLE:false},'refused update revokes the old paid state');
   assert.ok((await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_rev'}})).endedAt);
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:x.id,action:'billing.subscription.revoked'}}));
   stripeSubs.get('sub_rev').items.data[0].price={id:PRICES.MANAGED};await deliver('customer.subscription.updated',{id:'sub_rev'});
   assert.deepEqual(await methodsOf(x.id),{DOMAIN:false,MANAGED:false,GOOGLE:false},'Managed is not grantable in PR1');
   stripeSubs.get('sub_rev').items.data[0].price={id:PRICES.DOMAIN};await deliver('customer.subscription.updated',{id:'sub_rev'});
   assert.equal((await methodsOf(x.id)).DOMAIN,true,'a valid price restores access');
   // M2: state read from Stripe before the stored state is not written over it.
   const stored=await db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:'sub_rev'}});
   const old=structuredClone(stripeSubs.get('sub_rev'));old.status='active';old.items.data[0].current_period_end=now()+90*DAY;
   const applied=await db.$transaction(tx=>billing.apply(tx,old,{reason:'qa-stale',fetchedAt:new Date(stored.syncedAt.getTime()-60000)}));
   assert.equal(applied,false);assert.equal((await db.subscription.findUniqueOrThrow({where:{id:stored.id}})).currentPeriodEnd.getTime(),stored.currentPeriodEnd.getTime());
   stripeSub('sub_rev',customer,'DOMAIN',{status:'past_due',metadata:{workspaceId:x.id}});await deliver('invoice.payment_failed',{id:'in_x',subscription:'sub_rev'});
   assert.equal((await methodsOf(x.id)).DOMAIN,false,'a newer state still applies');
   // L2: an empty mode cannot slip past the retired-connection check on an existing customer-key relay.
   const legacy=await fixture(x.id,ids.outsider,{binding:false});
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:legacy.job.relayId}});
   status(await request('outsider',xp+'/sending/relays/'+relay.id,'PATCH',{mode:'',version:relay.version,label:'changed'}),403,'LEGACY_CONNECTION_RETIRED');
   assert.equal((await db.smtpRelayConnection.findUniqueOrThrow({where:{id:relay.id}})).label,relay.label);
   // L3: no mailbox confirmation message goes through a retired relay.
   await assert.rejects(billing.setup.requestConfirmation(x.id,legacy.job.senderId,ids.outsider),e=>e.getResponse?.().code==='LEGACY_CONNECTION_RETIRED');
  });

  // ---- Review round 2 ----

  await t.test('B18 activation switch: off or incomplete blocks every real send at start and at the final gate; legacy stays retired; capture unaffected',async()=>{
   const x=(await good('outsider','/workspaces','POST',{name:'Activation QA'})).workspace;await paidRow(x.id,'DOMAIN');
   const dom=await fixture(x.id,ids.outsider),gmail=await fixture(x.id,ids.outsider,{binding:false,mode:'GMAIL'}),smtp=await fixture(x.id,ids.outsider,{binding:false,mode:'SMTP'}),capture=await fixture(x.id,ids.outsider,{binding:false,mode:'CAPTURE'});
   await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{
    for(const q of [true,false]){
     assert.deepEqual(billingCodes(await errorsFor(dom.job.id,q)),['BILLING_NOT_ACTIVATED'],'paid Domain, not activated, quota='+q);
     assert.deepEqual(billingCodes(await errorsFor(gmail.job.id,q)),['BILLING_NOT_ACTIVATED'],'Google, not activated');
     assert.deepEqual(billingCodes(await errorsFor(smtp.job.id,q)),['LEGACY_CONNECTION_RETIRED']);
     assert.deepEqual(billingCodes(await errorsFor(capture.job.id,q)),[],'capture');
    }
    // The development-only override is refused on a Railway deployment, so it cannot open sending there.
    await envWith({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'staging'},async()=>{
     assert.deepEqual(billingCodes(await errorsFor(dom.job.id)),['BILLING_NOT_ACTIVATED']);
     assert.deepEqual(billingCodes(await errorsFor(smtp.job.id)),['LEGACY_CONNECTION_RETIRED']);
    });
   });
   await envWith({STRIPE_WEBHOOK_SECRET:undefined},async()=>{
    assert.deepEqual(billingCodes(await errorsFor(dom.job.id)),['BILLING_ACTIVATION_INCOMPLETE'],'switched on, configuration incomplete');
    assert.deepEqual(billingCodes(await errorsFor(smtp.job.id)),['LEGACY_CONNECTION_RETIRED']);
   });
   assert.deepEqual(billingCodes(await errorsFor(dom.job.id)),[],'activated + paid Domain');
   assert.deepEqual(billingCodes(await errorsFor(gmail.job.id)),[],'Google included with Domain');
   assert.deepEqual(billingCodes(await errorsFor(smtp.job.id)),['LEGACY_CONNECTION_RETIRED'],'activated: legacy still retired');
   // The API start path and the job processor are covered end to end in domain-onboarding-postgres (billing full flow).
  });

  await t.test('B19 staff activation check is separate, staff-only, read-only, and reports readiness and consequences',async()=>{
   status(await request('owner','/platform/billing/activation-check'),403,'PLATFORM_ADMIN_REQUIRED');
   await envWith({PLATFORM_ADMIN_USER_IDS:ids.staff},async()=>{
    const before=calls.length;
    const r=await good('staff','/platform/billing/activation-check');
    assert.equal(r.readyToActivate,true,JSON.stringify(r.checks.filter(c=>!c.ok)));assert.equal(r.activation.state,'ACTIVE');assert.ok(r.checks.length>8);
    assert.ok(!calls.slice(before).some(c=>/create|expire|cancel/.test(c[0])),'creates nothing');
    assert.ok(!JSON.stringify(r).includes('sk_test_')&&!JSON.stringify(r).includes(WHSEC),'no secrets');
    await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{const n=await good('staff','/platform/billing/activation-check');assert.equal(n.activation.state,'NOT_ACTIVATED');assert.match(n.consequence,/BILLING_NOT_ACTIVATED/);});
    await envWith({DOMAIN_DAILY_SEND_LIMIT:undefined},async()=>{const n=await good('staff','/platform/billing/activation-check');assert.equal(n.readyToActivate,false);assert.equal(n.activation.state,'ACTIVATION_INCOMPLETE');});
    await envWith({RESEND_DOMAIN_CAPACITY:undefined},async()=>{assert.equal((await good('staff','/platform/billing/activation-check')).readyToActivate,false,'unverified Resend capacity');});
   });
  });

  await t.test('B20 Google Sending with enforcement activated: needs Google or a plan that includes it; payment failure blocks at once',async()=>{
   const g=(await good('outsider','/workspaces','POST',{name:'Google activation QA'})).workspace;
   const job=await fixture(g.id,ids.outsider,{binding:false,mode:'GMAIL'});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['GOOGLE_SENDING_SUBSCRIPTION_REQUIRED']);
   const google=await paidRow(g.id,'GOOGLE');
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[]);
   await db.subscription.update({where:{id:google.id},data:{status:'PAST_DUE'}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['GOOGLE_SENDING_SUBSCRIPTION_REQUIRED'],'payment failure blocks immediately');
   await paidRow(g.id,'DOMAIN');
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'Google stays available through Domain');
  });

  await t.test('B21 renewal grace: a late renewal webhook keeps sending for up to 24 h; expiry, cancellation and failed payment do not',async()=>{
   const r=(await good('outsider','/workspaces','POST',{name:'Grace QA'})).workspace;
   const job=await fixture(r.id,ids.outsider);
   const row=await paidRow(r.id,'DOMAIN',{currentPeriodEnd:new Date(Date.now()+DAYMS)});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'normal renewal period');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()-3600000)}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'renewal webhook 1 h late');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()-25*3600000)}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'],'expired: grace is bounded');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()-3600000),cancelAtPeriodEnd:true}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'],'cancelled at period end: no grace');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()+DAYMS),cancelAtPeriodEnd:false,status:'PAST_DUE'}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'],'failed payment: immediate');
   // Through the webhook as well: a renewal that Stripe reports late is applied, and a failed renewal blocks.
   await db.billingCustomer.create({data:{workspaceId:r.id,stripeCustomerId:'cus_grace_qa'}});const customer=await cust(r.id);await db.subscription.delete({where:{id:row.id}});
   stripeSub('sub_grace',customer,'DOMAIN',{end:now()-3600,metadata:{workspaceId:r.id}});await deliver('customer.subscription.updated',{id:'sub_grace'});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'stored period just ended, renewal pending');
   stripeSub('sub_grace',customer,'DOMAIN',{status:'past_due',end:now()-3600,metadata:{workspaceId:r.id}});await deliver('invoice.payment_failed',{id:'in_grace',subscription:'sub_grace'});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED']);
  });

  await t.test('B22 checkout retries: one open session, unique attempt keys, no double payment, abandoned payments do not block',async()=>{
   const y=(await good('outsider','/workspaces','POST',{name:'Checkout retry QA'})).workspace,yp='/workspaces/'+y.id;await resetLimits();
   const createsBefore=calls.filter(c=>c[0]==='checkout.create').length;
   const [a,b]=await Promise.all([good('outsider',yp+'/billing/checkout','POST',{product:'DOMAIN'}),good('outsider',yp+'/billing/checkout','POST',{product:'DOMAIN'})]);
   assert.equal(a.url,b.url,'a double click opens one session');assert.equal(calls.filter(c=>c[0]==='checkout.create').length,createsBefore+1);
   await good('outsider',yp+'/billing/checkout','POST',{product:'GOOGLE'});
   const again=await good('outsider',yp+'/billing/checkout','POST',{product:'DOMAIN'});assert.match(again.url,/^https:\/\/checkout\.stripe\.com\//,'retry after switching plans works');
   const keys=calls.filter(c=>c[0]==='checkout.create').slice(createsBefore).map(c=>c[2].idempotencyKey);
   assert.equal(new Set(keys).size,keys.length,'each attempt has its own key');assert.equal(sessions.filter(x=>x.customer===calls.filter(c=>c[0]==='checkout.create').at(-1)[1].customer&&x.status==='open'&&x.metadata.product==='DOMAIN').length,1,'one open Domain session');
   // Paid in Stripe, webhook not yet received: buying again is refused.
   const customer=await cust(y.id);stripeSub('sub_paid_pending',customer,'DOMAIN',{metadata:{workspaceId:y.id}});
   status(await request('outsider',yp+'/billing/checkout','POST',{product:'DOMAIN'}),409,'ALREADY_SUBSCRIBED','Stripe is consulted before the webhook arrives');
   // A provably abandoned first payment (incomplete for 3 h, its only card payment declined) is cancelled, then a new attempt is allowed.
   stripeSub('sub_incomplete',customer,'GOOGLE',{status:'incomplete',invoice:'open',metadata:{workspaceId:y.id}});
   invoicePayments.set('in_sub_incomplete',[{id:'inpay_inc',status:'open',payment:{type:'payment_intent',payment_intent:'pi_inc'}}]);intents.set('pi_inc',{id:'pi_inc',status:'requires_payment_method'});
   await db.subscription.create({data:{workspaceId:y.id,product:'GOOGLE',status:'INCOMPLETE',billingSubscriptionId:'sub_incomplete',currentPeriodEnd:new Date(Date.now()+DAYMS)}});
   await resetLimits();
   const g=await good('outsider',yp+'/billing/checkout','POST',{product:'GOOGLE'});assert.match(g.url,/^https:\/\/checkout\.stripe\.com\//);
   assert.ok(calls.some(c=>c[0]==='subscriptions.cancel'&&c[1]==='sub_incomplete'),'the abandoned subscription is cancelled first');
   assert.equal(stripeSubs.get('sub_incomplete').status,'canceled');
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:y.id,action:'billing.checkout.incomplete_cancelled'}}));
   await envWith({STRIPE_WEBHOOK_SECRET:undefined},async()=>{await resetLimits();status(await request('outsider',yp+'/billing/checkout','POST',{product:'GOOGLE'}),503,'BILLING_NOT_CONFIGURED','no checkout without the webhook secret');});
  });

  await t.test('B23 Domain Sending connections stay editable and disableable; customer connections stay retired; confirmation needs the plan',async()=>{
   const z=(await good('outsider','/workspaces','POST',{name:'Managed relay QA'})).workspace,zp='/workspaces/'+z.id;
   const managed=await fixture(z.id,ids.outsider);let relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:managed.job.relayId}});
   const listed=(await good('outsider',zp+'/sending/relays')).items.find(r=>r.id===relay.id);assert.equal(listed.managed,true);
   let r=await good('outsider',zp+'/sending/relays/'+relay.id,'PATCH',{version:relay.version,label:'Newsletter domain'});
   assert.equal(r.label,'Newsletter domain');assert.equal(r.version,relay.version,'a rename keeps the tested version');assert.equal(r.managed,true);
   r=await good('outsider',zp+'/sending/relays/'+relay.id,'PATCH',{version:relay.version,enabled:false});
   assert.equal(r.enabled,false);assert.equal(r.version,relay.version+1);
   assert.equal((await db.smtpRelayConnection.findUniqueOrThrow({where:{id:relay.id}})).enabled,false,'disabled');
   relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:relay.id}});
   for(const body of [{apiKey:'re_replacement_key_attempt'},{mode:'SMTP'},{allowedDomains:['other.example.test']},{providerReference:randomUUID()},{host:'smtp.example.test'}])
    status(await request('outsider',zp+'/sending/relays/'+relay.id,'PATCH',{version:relay.version,...body}),409,undefined,'managed setting '+Object.keys(body)[0]);
   assert.equal((await db.smtpRelayConnection.findUniqueOrThrow({where:{id:relay.id}})).version,relay.version,'refused edits change nothing');
   {const foreign=await request('admin',zp+'/sending/relays/'+relay.id,'PATCH',{version:relay.version,enabled:true});assert.ok([403,404].includes(foreign.status),'not a member of this workspace: '+foreign.status);}
   const legacy=await fixture(z.id,ids.outsider,{binding:false});
   status(await request('outsider',zp+'/sending/relays/'+legacy.job.relayId,'PATCH',{version:1,label:'x'}),403,'LEGACY_CONNECTION_RETIRED','own-key connection stays retired');
   // Mailbox confirmation through a Domain Sending connection needs the Domain plan.
   await db.smtpRelayConnection.update({where:{id:relay.id},data:{enabled:true}});
   await assert.rejects(billing.setup.requestConfirmation(z.id,managed.job.senderId,ids.outsider),e=>e.getResponse?.().code==='DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');
   // With the plan the confirmation is really submitted: proven end to end (mock provider receives the email) in
   // domain-onboarding-postgres, "a Domain Sending mailbox confirmation needs the Domain plan".
  });

  // ---- Review round 3 ----

  await t.test('B24 unfinished first payments: nothing being paid is ever cancelled; only a provably abandoned one is',async()=>{
   const v=(await good('outsider','/workspaces','POST',{name:'Payment safety QA'})).workspace,vp='/workspaces/'+v.id;await resetLimits();
   await good('outsider',vp+'/billing/checkout','POST',{product:'DOMAIN'});const customer=await cust(v.id);
   const {ABANDONED_AFTER_MS}=require('../dist/billing/billing.service');
   assert.equal(ABANDONED_AFTER_MS,(1800+3600)*1000,'Checkout lifetime (30 min) plus a 60-minute margin');
   const OLD=now()-Math.ceil(ABANDONED_AFTER_MS/1000)-60;
   let seq=0;const realRetrieve=billing.stripeClient.subscriptions.retrieve;
   // One unfinished Google first payment per scenario; each scenario is removed afterwards.
   async function scenario(name,{created=OLD,invoice='open',amountPaid=0,payments,retrieveAs},expect){
    const id='sub_l3_'+(++seq);const s=stripeSub(id,customer,'GOOGLE',{status:'incomplete',invoice,created,metadata:{workspaceId:v.id}});s.latest_invoice.amount_paid=amountPaid;
    invoicePayments.set('in_'+id,(payments||[]).map((p,i)=>{const pi='pi_'+id+'_'+i;if(p.intent)intents.set(pi,{id:pi,status:p.intent,payment_method_types:[p.method||'card']});return {id:'inpay_'+id+'_'+i,status:p.status||'open',payment:p.type?{type:p.type}:{type:'payment_intent',payment_intent:pi}};}));
    if(retrieveAs){const real=stripeSubs.get(id);const fn=billing.stripeClient.subscriptions.retrieve;billing.stripeClient.subscriptions.retrieve=async(x,o)=>x===id?{...structuredClone(real),status:retrieveAs}:fn(x,o);}
    const audits0=await db.billingAuditEvent.count({where:{workspaceId:v.id,action:'billing.checkout.payment_in_progress'}}),creates0=calls.filter(c=>c[0]==='checkout.create').length;
    await resetLimits();const r=await request('outsider',vp+'/billing/checkout','POST',{product:'GOOGLE'});
    try{
     const cancelled=calls.some(c=>c[0]==='subscriptions.cancel'&&c[1]===id);
     if(expect==='IN_PROGRESS'){
      status(r,409,'PAYMENT_IN_PROGRESS',name);assert.match(r.data.message,/still being processed or is waiting for you/);
      assert.equal(cancelled,false,name+': never cancelled');assert.equal(stripeSubs.get(id).status,'incomplete');
      assert.equal(calls.filter(c=>c[0]==='checkout.create').length,creates0,name+': no new checkout');
      assert.equal(await db.billingAuditEvent.count({where:{workspaceId:v.id,action:'billing.checkout.payment_in_progress'}}),audits0+1,name+': recorded');
     }else if(expect==='ALREADY'){status(r,409,'ALREADY_SUBSCRIBED',name);assert.equal(cancelled,false);}
     else if(expect==='UNREADABLE'){assert.ok(r.status>=500,name+' '+r.status);assert.equal(cancelled,false,name+': never cancelled');assert.equal(calls.filter(c=>c[0]==='checkout.create').length,creates0);}
     else if(expect==='CANCEL_THEN_FAIL'){status(r,502,'CHECKOUT_UNAVAILABLE',name);assert.equal(cancelled,true,name+': cancelled');}
     else{status(r,201,undefined,name);assert.equal(cancelled,true,name+': cancelled');if(invoice==='open'||invoice==='uncollectible'){const vi=calls.findIndex(c=>c[0]==='invoices.void'&&c[1]==='in_'+id),ci=calls.findIndex(c=>c[0]==='subscriptions.cancel'&&c[1]===id);assert.ok(vi>=0,name+': open invoice voided');assert.ok(vi<ci,name+': voided before the subscription is cancelled');assert.equal(calls[vi][2].idempotencyKey,'emailgenz-abandoned-invoice-in_'+id);assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:v.id,action:'billing.checkout.abandoned_invoice_voided',metadata:{path:['stripeSubscriptionId'],equals:id}}}),name+': void audited');}assert.equal(calls.find(c=>c[0]==='subscriptions.cancel'&&c[1]===id)[2].idempotencyKey,'emailgenz-abandoned-'+id);}
    }finally{stripeSubs.delete(id);billing.stripeClient.subscriptions.retrieve=realRetrieve;}
    return r;
   }
   await scenario('recent: the 30-minute Checkout may still be open, even after a decline',{created:now()-600,payments:[{intent:'requires_payment_method'}]},'IN_PROGRESS');
   await scenario('just inside the 90-minute window',{created:now()-Math.floor(ABANDONED_AFTER_MS/1000)+120,payments:[{intent:'requires_payment_method'}]},'IN_PROGRESS');
   await scenario('3D Secure authentication pending',{payments:[{intent:'requires_action'}]},'IN_PROGRESS');
   await scenario('ACH bank account awaiting microdeposit verification',{payments:[{intent:'requires_action',method:'us_bank_account'}]},'IN_PROGRESS');
   await scenario('ACH debit processing',{payments:[{intent:'processing',method:'us_bank_account'}]},'IN_PROGRESS');
   await scenario('SEPA debit processing',{payments:[{intent:'processing',method:'sepa_debit'}]},'IN_PROGRESS');
   await scenario('awaiting confirmation',{payments:[{intent:'requires_confirmation'}]},'IN_PROGRESS');
   await scenario('authorised, awaiting capture',{payments:[{intent:'requires_capture'}]},'IN_PROGRESS');
   await scenario('payment succeeded, webhook not yet applied',{payments:[{intent:'succeeded'}]},'IN_PROGRESS');
   await scenario('a declined attempt then a processing retry',{payments:[{intent:'requires_payment_method'},{intent:'processing',method:'sepa_debit'}]},'IN_PROGRESS');
   await scenario('invoice already paid',{invoice:'paid',payments:[{intent:'succeeded',status:'paid'}]},'IN_PROGRESS');
   await scenario('invoice partly paid',{amountPaid:500,payments:[{intent:'requires_payment_method'}]},'IN_PROGRESS');
   await scenario('a payment of an unrecognised kind',{payments:[{type:'payment_record'}]},'IN_PROGRESS');
   await scenario('a payment marked paid',{payments:[{intent:'requires_payment_method',status:'paid'}]},'IN_PROGRESS');
   await scenario('Stripe now reports it active',{payments:[],retrieveAs:'active'},'ALREADY');
   stripeHook.paymentsUnreadable=true;await scenario('payments cannot be read',{payments:[{intent:'requires_payment_method'}]},'UNREADABLE');stripeHook.paymentsUnreadable=false;
   // Pagination of invoice payments: a processing payment on the second page still blocks.
   await scenario('processing payment on page 2',{payments:[...Array.from({length:100},()=>({intent:'canceled'})),{intent:'processing',method:'sepa_debit'}]},'IN_PROGRESS');
   assert.ok(calls.some(c=>c[0]==='invoicePayments.list'&&c[1].starting_after),'the second page was read');
   // Genuinely abandoned: every attempt declined or cancelled, older than 90 minutes.
   await scenario('abandoned: declined and cancelled attempts',{payments:[{intent:'requires_payment_method'},{intent:'canceled'}]},'CANCEL');
   await scenario('abandoned: invoice voided',{invoice:'void',payments:[]},'CANCEL');
   // An uncollectible invoice could still be paid on its hosted page: it is voided before the cancel, like an open one.
   await scenario('abandoned: invoice marked uncollectible',{invoice:'uncollectible',payments:[{intent:'requires_payment_method'}]},'CANCEL');
   // Re-checked immediately before anything changes: a payment that started after the first read blocks the cancel.
   {let n=0;const target='pi_sub_l3_'+(seq+1)+'_';stripeHook.onIntent=pi=>{if(pi.startsWith(target)&&++n===2)intents.get(pi).status='processing';};
    try{await scenario('payment started between the check and the cancel',{payments:[{intent:'requires_payment_method',method:'sepa_debit'}]},'IN_PROGRESS');}finally{stripeHook.onIntent=null;}
    assert.ok(!calls.some(c=>c[0]==='invoices.void'&&c[1]==='in_sub_l3_'+seq),'nothing voided either');}
   // A refusal raised just before the lease is released must be handled at once. The lease release is slowed down
   // here so the refusal always settles first: before the fix (a bare `return inProgress(...)` inside try/finally) this
   // produced an unhandled rejection on every run instead of only on fast machines.
   const unhandled=[],onUnhandled=e=>unhandled.push(String(e?.message||e));process.on('unhandledRejection',onUnhandled);
   const realLease=billing.checkoutLease;
   billing.checkoutLease=async function(w){const l=await realLease.call(this,w);return {...l,release:async()=>{await new Promise(r=>setTimeout(r,300));await l.release();}};};
   try{
   // The invoice changed after the final re-check (a card payment succeeded; or a draft or unrecognised state): nothing is
   // voided or cancelled, the customer is told a payment is in progress, and the change is recorded.
   for(const st of ['paid','draft','processing_unknown']){
    stripeHook.invoiceAtRetrieve=st;
    try{await scenario('invoice became '+st+' between the re-check and the cancel',{payments:[{intent:'requires_payment_method'}]},'IN_PROGRESS');}finally{stripeHook.invoiceAtRetrieve=null;}
    assert.ok(!calls.some(c=>c[0]==='invoices.void'&&c[1]==='in_sub_l3_'+seq),st+': nothing voided');
    assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:v.id,action:'billing.checkout.abandoned_invoice_changed',metadata:{path:['invoiceStatus'],equals:st}}}),st+': recorded');
   }
   // Stripe refuses to void (for example a payment got under way): nothing is cancelled, and the refusal is recorded.
   stripeHook.voidFails=true;
   try{await scenario('void refused by Stripe',{payments:[{intent:'requires_payment_method'}]},'IN_PROGRESS');}finally{stripeHook.voidFails=false;}
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:v.id,action:'billing.checkout.abandoned_void_refused',metadata:{path:['stripeSubscriptionId'],equals:'sub_l3_'+seq}}}),'void refusal audited');
   await new Promise(r=>setTimeout(r,50));
   }finally{billing.checkoutLease=realLease;process.off('unhandledRejection',onUnhandled);}
   assert.deepEqual(unhandled,[],'every refusal is handled before the lease is released');
   // A cancellation stays recorded even when the checkout then fails.
   for(const s of sessions)if(s.customer===customer)s.status='expired';stripeHook.badUrl=true;
   try{await scenario('abandoned, then Checkout fails',{payments:[{intent:'requires_payment_method'}]},'CANCEL_THEN_FAIL');}finally{stripeHook.badUrl=false;}
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:v.id,action:'billing.checkout.incomplete_cancelled',metadata:{path:['stripeSubscriptionId'],equals:'sub_l3_'+seq}}}),'the cancel audit survives the later refusal');
   await resetLimits();
  });

  await t.test('B25 checkout concurrency: one attempt at a time, no transaction held during Stripe calls, crashed attempts expire, lists are paginated',async()=>{
   const q=(await good('outsider','/workspaces','POST',{name:'Checkout lease QA'})).workspace,qp='/workspaces/'+q.id;await resetLimits();
   const {checkoutTiming}=require('../dist/billing/billing.service');
   // While Stripe is being called, no database transaction is open (nothing sits "idle in transaction").
   const idle=[];stripeHook.beforeCreate=async()=>{await new Promise(r=>setTimeout(r,800));idle.push(Number((await db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND xact_start IS NOT NULL AND now()-xact_start > interval '600 milliseconds' AND pid<>pg_backend_pid()`)[0].n));};
   try{
    const results=await Promise.all([0,1,2].map(()=>request('outsider',qp+'/billing/checkout','POST',{product:'DOMAIN'})));
    assert.ok(results.every(r=>r.status===201),JSON.stringify(results.map(r=>r.status)));
    assert.equal(new Set(results.map(r=>r.data.url)).size,1,'three tabs, one Checkout');assert.deepEqual(idle,[0],'one create, no transaction held open');
   }finally{stripeHook.beforeCreate=null;}
   const customer=await cust(q.id),key='billing-checkout-lease:'+q.id;
   assert.equal(await db.sendRateBucket.count({where:{key}}),0,'the lease is released');
   // A live lease held by another attempt: this one waits, then reports that checkout is already being opened.
   checkoutTiming.leaseWaitMs=600;await resetLimits();await db.sendRateBucket.create({data:{key,count:7,resetAt:new Date(Date.now()+60000)}});
   status(await request('outsider',qp+'/billing/checkout','POST',{product:'DOMAIN'}),409,'CHECKOUT_IN_PROGRESS');
   // A crashed attempt's lease lapses and no longer blocks.
   await db.sendRateBucket.update({where:{key},data:{resetAt:new Date(Date.now()-1000)}});
   assert.equal((await request('outsider',qp+'/billing/checkout','POST',{product:'DOMAIN'})).status,201,'expired lease');
   checkoutTiming.leaseWaitMs=25000;await resetLimits();
   // Subscription pagination: an active subscription beyond the first 100 still blocks a duplicate purchase.
   for(let i=0;i<101;i++)stripeSub('sub_pg_'+i,customer,'GOOGLE',{status:'canceled',endedAt:now()-DAY,metadata:{workspaceId:q.id}});
   stripeSub('sub_pg_live',customer,'GOOGLE',{metadata:{workspaceId:q.id}});
   await resetLimits();status(await request('outsider',qp+'/billing/checkout','POST',{product:'GOOGLE'}),409,'ALREADY_SUBSCRIBED','found on page 2');
   assert.ok(calls.some(c=>c[0]==='subscriptions.list'&&c[1].customer===customer&&c[1].starting_after),'the second page was read');
   for(let i=0;i<101;i++)stripeSubs.delete('sub_pg_'+i);stripeSubs.delete('sub_pg_live');
   // Public checkout: on sale with billed sending NOT activated (activation only governs sending); closed for
   // everyone only when the billing configuration is incomplete.
   await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{
    await resetLimits();assert.match((await good('outsider',qp+'/billing/checkout','POST',{product:'GOOGLE'})).url,/^https:\/\/checkout\.stripe\.com\//);
    assert.ok((await good('outsider','/billing/plans')).plans.some(p=>p.available===true),'plans shown as available');
   });
   await envWith({BILLING_SENDING_ACTIVATED:undefined,STRIPE_PRICE_DOMAIN:undefined},async()=>{
    await resetLimits();status(await request('outsider',qp+'/billing/checkout','POST',{product:'GOOGLE'}),503,'BILLING_NOT_ACTIVATED','incomplete configuration');
    assert.ok((await good('outsider','/billing/plans')).plans.every(p=>p.available===false),'no plan shown as available');
   });
   await resetLimits();
  });
  // ---- Review round 4 ----

  await t.test('B26 company tiers re-checked after expiry; live Stripe readiness gates checkout; mispriced subscriptions still block; early access never sends',async()=>{
   // L-1: tab A is paying Company Standard (3D Secure step completing) while tab B asks for Company Unlimited.
   const co=await db.workspace.create({data:{name:'Tier race Co',slug:'tier-race-'+randomUUID().slice(0,8),kind:'COMPANY'}});
   const actor={userId:ids.cowner,workspaceId:co.id,kind:'COMPANY',role:'OWNER',canView:true,canManage:true};
   await resetLimits();const std=await billing.checkout(actor,{product:'COMPANY_STANDARD'});const ccust=await cust(co.id);
   stripeHook.onExpire=async s=>{if(s.metadata?.product==='COMPANY_STANDARD')stripeSub('sub_tier_race',ccust,'COMPANY_STANDARD',{status:'incomplete',invoice:'open',created:now(),metadata:{workspaceId:co.id,product:'COMPANY_STANDARD'}});};
   const creates0=calls.filter(c=>c[0]==='checkout.create').length;
   try{await assert.rejects(billing.checkout(actor,{product:'COMPANY_UNLIMITED'}),e=>e.getResponse?.().code==='PAYMENT_IN_PROGRESS');}finally{stripeHook.onExpire=null;}
   assert.equal(sessions.find(s=>std.url.endsWith(s.id)).status,'expired','the conflicting tier session was expired');
   assert.equal(calls.filter(c=>c[0]==='checkout.create').length,creates0,'no second tier opened while the first may still be paid');
   assert.ok(!calls.some(c=>c[0]==='subscriptions.cancel'&&c[1]==='sub_tier_race'),'the new payment is not cancelled');
   // Once tab A's payment has completed, the other tier is refused as already subscribed.
   stripeSubs.get('sub_tier_race').status='active';await resetLimits();
   await assert.rejects(billing.checkout(actor,{product:'COMPANY_UNLIMITED'}),e=>e.getResponse?.().code==='ALREADY_SUBSCRIBED');
   stripeSubs.delete('sub_tier_race');
   // L-4: Checkout needs the live Stripe setup that lets a purchase grant access, not only the variables.
   billing.checkoutReadyUntil.clear();
   const w=(await good('outsider','/workspaces','POST',{name:'Readiness QA'})).workspace,wp='/workspaces/'+w.id,buy=()=>request('outsider',wp+'/billing/checkout','POST',{product:'DOMAIN'});
   const hookUrl='https://app.example.test/api/webhooks/billing/stripe';
   try{
    for(const [endpoints,why] of [[[],'no webhook endpoint'],[[{url:hookUrl,status:'enabled',enabled_events:['invoice.paid']}],'endpoint missing events'],[[{url:hookUrl,status:'disabled',enabled_events:['*']}],'endpoint disabled'],[[{url:'https://other.example.test/hook',status:'enabled',enabled_events:['*']}],'endpoint elsewhere']]){
     stripeHook.endpoints=endpoints;await resetLimits();status(await buy(),503,'BILLING_NOT_READY',why);
    }
   }finally{stripeHook.endpoints=null;}
   const realPrice=billing.stripeClient.prices.retrieve;
   billing.stripeClient.prices.retrieve=async id=>({...(await realPrice(id)),unit_amount:1});
   try{await resetLimits();status(await buy(),503,'BILLING_NOT_READY','price amount differs');}finally{billing.stripeClient.prices.retrieve=realPrice;}
   assert.equal(await db.billingCustomer.count({where:{workspaceId:w.id}}),0,'nothing created in Stripe while not ready');
   await resetLimits();assert.equal((await buy()).status,201,'ready: Checkout opens');
   // L-5: a subscription whose price no longer matches the configuration still blocks buying the same plan again.
   const wc=await cust(w.id),mis=stripeSub('sub_misprice',wc,'DOMAIN',{metadata:{workspaceId:w.id,product:'DOMAIN'}});mis.items.data[0].price={id:'price_rotated_unknown2'};
   try{await resetLimits();status(await buy(),409,'ALREADY_SUBSCRIBED','matched through its EmailGenZ product metadata');}finally{stripeSubs.delete('sub_misprice');}
   // M-C: a staff early-access grant is not a paid plan, so it never sends while billing is enforced.
   const job=await fixture(co.id,ids.cowner);
   await db.companyEntitlementGrant.create({data:{workspaceId:co.id,features:['company.sending'],grantedBy:ids.staff,reason:'QA early access',expiresAt:new Date(Date.now()+DAYMS)}});
   assert.ok(billingCodes(await errorsFor(job.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'early access alone cannot send');
   assert.deepEqual(await methodsOf(co.id),{DOMAIN:false,MANAGED:false,GOOGLE:false});
   await resetLimits();
  });

  // ---------------------------------------------------------------------------------------------
  // B27 Company & Team purchase journey on production settings: the module is on for everyone (COMPANY_MODULE_ENABLED
  // unset), billed sending is not activated, the sending hold is on, and every signed-in customer may buy (Stripe
  // test key, no user list). The purchaser becomes Owner only when Stripe reports the Company plan paid.
  // ---------------------------------------------------------------------------------------------
  await t.test('B27 company purchase: visible to all, public test checkout, Owner only after verified payment, roles, plan changes, failures and duplicates',async()=>{
   const who=['pown','padm','pcm','ped','pan','pout'];
   for(const a of who)await register(app,good,a,{email:'bc-'+a+'@example.test',password:pw,name:'QA '+a});
   for(const a of who)ids[a]=await userId('bc-'+a+'@example.test');
   const LIVE={STRIPE_SECRET_KEY:'sk_live_abcdefghijkl0123',BILLING_LIVE_MODE:'true'};
   const prod=fn=>envWith({BILLING_SENDING_ACTIVATED:undefined,COMPANY_MODULE_ENABLED:undefined,CAMPAIGN_SENDING_SUSPENDED:'true',BILLING_PILOT_USER_IDS:undefined},fn);
   const purchase=(actor,product,name='Pilot Co')=>request(actor,'/company/purchase','POST',{product,name,postalAddress:'1 Main Street, Springfield'});
   const pendingOf=u=>db.companyPurchase.findMany({where:{purchaserUserId:u,status:'PENDING'}});
   await prod(async()=>{
    // 1. Company & Team is visible to every signed-in user, and plans are on sale to all of them (no user list).
    for(const a of ['pout','owner','pown']){const c=await good(a,'/company/context');assert.equal(c.enabled,true,a);assert.equal(c.canCreateDirectly,false,a);assert.equal(c.onSale,true,a);}
    assert.equal((await request('anon','/company/context')).status,401);
    for(const a of ['pout','pown'])status(await request(a,'/company','POST',{name:'Free Co'}),409,'COMPANY_PURCHASE_REQUIRED','no company without a confirmed payment');
    await resetLimits();
    status(await purchase('pown','DOMAIN'),400,'PLAN_INVALID');
    // An incomplete or mixed configuration closes checkout for everyone (a test key never runs with live mode on).
    for(const env of [{STRIPE_SECRET_KEY:LIVE.STRIPE_SECRET_KEY},{BILLING_LIVE_MODE:'true'},{STRIPE_WEBHOOK_SECRET:undefined},{BILLING_ENABLED:undefined},{STRIPE_PRICE_COMPANY_STANDARD:undefined},{COMPANY_MONTHLY_SEND_LIMIT:undefined},{STRIPE_SECRET_KEY:undefined}])
     for(const a of ['pout','pown'])await envWith(env,async()=>{status(await purchase(a,'COMPANY_STANDARD'),503,undefined,a+' '+JSON.stringify(env));assert.equal((await good(a,'/company/context')).onSale,false);});
    assert.equal((await pendingOf(ids.pout)).length+(await pendingOf(ids.pown)).length,0,'refused purchases leave nothing behind');
    // Individual plans: open to every customer too. A list of user IDs (the retired pilot setting) changes nothing.
    const pws=(await good('pown','/workspaces','POST',{name:'Buyer QA'})).workspace,nws=(await good('pout','/workspaces','POST',{name:'Ordinary QA'})).workspace;
    await envWith({BILLING_PILOT_USER_IDS:ids.pown},async()=>{
     assert.equal((await good('pown','/workspaces/'+pws.id+'/billing')).onSale,true);assert.equal((await good('pout','/workspaces/'+nws.id+'/billing')).onSale,true,'an unlisted customer');
     await resetLimits();assert.match((await good('pout','/workspaces/'+nws.id+'/billing/checkout','POST',{product:'DOMAIN'})).url,/^https:\/\/checkout\.stripe\.com\//);
    });
    assert.deepEqual((await good('pout','/billing/plans')).plans.filter(p=>p.available).map(p=>p.product).sort(),['COMPANY_STANDARD','COMPANY_UNLIMITED','DOMAIN','GOOGLE'],'the four plans are on sale; Managed is not');
    // List prices are package information only: shown with no payment provider configured, and they never open checkout.
    await envWith({BILLING_ENABLED:undefined,STRIPE_SECRET_KEY:undefined},async()=>{
     const cat=(await good('pout','/billing/plans')).plans;
     assert.deepEqual(Object.fromEntries(cat.map(p=>[p.product,p.listAmount])),{GOOGLE:1000,DOMAIN:2000,MANAGED:null,COMPANY_STANDARD:5000,COMPANY_UNLIMITED:10000});
     assert.ok(cat.every(p=>p.available===false),'billing off: nothing purchasable');
     assert.equal((await good('pout','/company/context')).onSale,false);
     await resetLimits();status(await purchase('pout','COMPANY_STANDARD'),503,undefined,'no provider: no company purchase');
    });
    assert.equal((await pendingOf(ids.pout)).length,0,'nothing left behind');

    // 2. Purchase: a pending company with no members; repeated attempts reuse it.
    await resetLimits();
    const first=await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Pilot Co',postalAddress:'1 Main Street, Springfield'});
    assert.match(first.url,/^https:\/\/checkout\.stripe\.com\//);
    const [pend]=await pendingOf(ids.pown),coId=pend.workspaceId,pc='/company/'+coId;
    assert.equal(await db.membership.count({where:{workspaceId:coId}}),0,'no Owner before payment');
    const made=calls.filter(x=>x[0]==='checkout.create').at(-1)[1];
    assert.deepEqual(made.metadata,{workspaceId:coId,product:'COMPANY_STANDARD',purchasedBy:ids.pown});assert.equal(made.success_url,'https://app.example.test/#company?checkout=success');
    let ctx=await good('pown','/company/context');assert.deepEqual(ctx.companies,[]);assert.deepEqual(ctx.pending.map(p=>[p.id,p.name,p.product]),[[coId,'Pilot Co','COMPANY_STANDARD']]);
    for(const a of ['pown','pout'])status(await request(a,pc),404,undefined,'a pending company is not open to anyone');
    status(await request('pown',pc+'/billing'),404);
    assert.equal((await good('pout','/company/context')).pending.length,0,'nobody else sees it');
    await resetLimits();assert.equal((await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Pilot Co'})).url,first.url,'same plan: the open Checkout is reused');
    await resetLimits();const other=await good('pown','/company/purchase','POST',{product:'COMPANY_UNLIMITED',name:'Pilot Company'});assert.notEqual(other.url,first.url);
    assert.equal((await pendingOf(ids.pown)).length,1,'one pending company per purchaser');assert.equal((await pendingOf(ids.pown))[0].product,'COMPANY_UNLIMITED');
    assert.equal((await db.workspace.findUniqueOrThrow({where:{id:coId}})).name,'Pilot Company');
    await resetLimits();await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Pilot Co'});
    const customer=await cust(coId),meta={workspaceId:coId,product:'COMPANY_STANDARD',purchasedBy:ids.pown};

    // 3. Unfinished or failed first payment: no Owner. A subscription bought by someone else never makes them Owner.
    const s=stripeSub('sub_pco',customer,'COMPANY_STANDARD',{status:'incomplete',invoice:'open',metadata:meta});
    await deliver('checkout.session.completed',{id:'cs_pco',mode:'subscription',subscription:'sub_pco'});
    await deliver('invoice.payment_failed',{id:'in_pco_f',subscription:'sub_pco'});
    assert.equal((await db.companyPurchase.findUniqueOrThrow({where:{workspaceId:coId}})).status,'PENDING');assert.equal(await db.membership.count({where:{workspaceId:coId}}),0);
    const x=stripeSub('sub_pco_x',customer,'COMPANY_STANDARD',{metadata:{...meta,purchasedBy:ids.pout}});
    await deliver('customer.subscription.created',{id:'sub_pco_x'});
    assert.equal(await db.membership.count({where:{workspaceId:coId}}),0,'purchaser mismatch: nobody becomes Owner');
    assert.equal(await db.billingAuditEvent.count({where:{workspaceId:coId,action:'company.purchase.not_activated'}}),1);
    x.status='canceled';x.ended_at=now();await deliver('customer.subscription.deleted',{id:'sub_pco_x'});

    // 4. Payment confirmed by a verified webhook: the purchaser becomes Owner, exactly once.
    const bad=await request('anon','/webhooks/billing/stripe','POST','{"id":"evt_forged","type":"invoice.paid","data":{"object":{"subscription":"sub_pco"}}}',{'stripe-signature':'t=1,v1=00'});assert.equal(bad.status,400,'unsigned events are refused');
    s.status='active';s.latest_invoice.status='paid';
    await deliver('invoice.paid',{id:'in_pco',subscription:'sub_pco'},{id:'evt_pco_paid'});
    for(let i=0;i<2;i++)await deliver('invoice.paid',{id:'in_pco',subscription:'sub_pco'},{id:'evt_pco_paid'});
    await deliver('customer.subscription.updated',{id:'sub_pco'});await deliver('checkout.session.completed',{id:'cs_pco',mode:'subscription',subscription:'sub_pco'});
    const members=await db.membership.findMany({where:{workspaceId:coId}});
    assert.deepEqual(members.map(m=>[m.userId,m.role,m.status]),[[ids.pown,'OWNER','ACTIVE']],'the purchaser is the only member and the Owner');
    assert.equal(await db.auditEvent.count({where:{workspaceId:coId,action:'company.created'}}),1);assert.equal(await db.billingAuditEvent.count({where:{workspaceId:coId,action:'company.purchase.activated'}}),1);
    assert.equal((await db.companyPurchase.findUniqueOrThrow({where:{workspaceId:coId}})).status,'ACTIVATED');
    ctx=await good('pown','/company/context');assert.deepEqual(ctx.pending,[]);
    const mine=ctx.companies.find(c=>c.id===coId);assert.equal(mine.role,'OWNER');assert.equal(mine.access.active,true);assert.equal(mine.access.source,'PLAN');
    const ob=await good('pown',pc+'/billing');assert.equal(ob.canManage,true);assert.equal(ob.entitlements.company.tier,'COMPANY_STANDARD');assert.equal(ob.subscriptions.find(x=>x.id&&x.product==='COMPANY_STANDARD'&&x.status==='ACTIVE').paid,true);
    await resetLimits();assert.match((await good('pown',pc+'/billing/portal','POST')).url,/^https:\/\/billing\.stripe\.com\//);
    status(await request('pown',pc+'/billing/checkout','POST',{product:'COMPANY_UNLIMITED'}),409,'ALREADY_SUBSCRIBED','tier changes use the portal');
    status(await request('pout','/company/purchases/'+coId+'/refresh','POST'),404);

    // 5. The Owner invites employees; every role keeps its server-side permissions.
    const invite=async(by,email,role)=>request(by,pc+'/invitations','POST',{email,role});
    const join=async(a,r)=>{assert.ok(r.status<300,JSON.stringify(r.data));await good(a,'/invitations/accept','POST',{token:r.data.developmentInviteToken});};
    await join('padm',await invite('pown','bc-padm@example.test','ADMIN'));
    await join('pcm',await invite('pown','bc-pcm@example.test','CAMPAIGN_MANAGER'));
    status(await invite('padm','bc-pout@example.test','ADMIN'),403,undefined,'only the Owner manages Administrators');
    await join('ped',await invite('padm','bc-ped@example.test','EDITOR'));
    await join('pan',await invite('pown','bc-pan@example.test','ANALYST'));
    status(await invite('pcm','bc-pout@example.test','ANALYST'),403,undefined,'employees cannot invite');
    const adm=await good('padm',pc+'/billing');assert.equal(adm.canManage,false);
    for(const [a,route,method,code] of [['padm','/billing/checkout','POST','BILLING_OWNER_REQUIRED'],['padm','/billing/portal','POST','BILLING_OWNER_REQUIRED'],['padm','/billing/sync','POST','BILLING_OWNER_REQUIRED'],['pcm','/billing','GET','BILLING_VIEW_NOT_ALLOWED'],['ped','/billing','GET','BILLING_VIEW_NOT_ALLOWED'],['pan','/billing','GET','BILLING_VIEW_NOT_ALLOWED'],['pan','/billing/checkout','POST','BILLING_OWNER_REQUIRED']])
     status(await request(a,pc+route,method,method==='POST'&&route.endsWith('checkout')?{product:'COMPANY_UNLIMITED'}:undefined),403,code,a+' '+route);
    status(await request('pout',pc),404,undefined,'non-members see nothing');status(await request('owner',pc+'/billing'),404);
    assert.equal((await good('pan','/company/context')).companies.find(c=>c.id===coId).role,'ANALYST');

    // 6. Dispatch: paying never lifts the sending block. The paid company is still refused BILLING_NOT_ACTIVATED and
    // the sending hold; nothing is sent. Only an activated environment applies the plan rules.
    const job=await fixture(coId,ids.pcm);
    const errs=await errorsFor(job.job.id);assert.deepEqual(billingCodes(errs),['BILLING_NOT_ACTIVATED']);assert.ok(errs.includes('PLATFORM_SUSPENDED'));assert.ok(!errs.includes('COMPANY_PLAN_REQUIRED'));
    await envWith({BILLING_SENDING_ACTIVATED:'true'},async()=>{const e=await errorsFor(job.job.id);assert.deepEqual(billingCodes(e),[],'activated: the paid plan applies');assert.ok(e.includes('PLATFORM_SUSPENDED'),'the hold still applies');});
    await db.campaignRecipient.create({data:{workspaceId:coId,jobId:job.job.id,email:'p@example.test',normalizedEmail:'p@example.test',destinationDomain:'example.test',messageId:randomUUID()+'@x'}});
    await sending['claim']();
    assert.equal(await db.campaignRecipient.count({where:{jobId:job.job.id,state:{not:'QUEUED'}}}),0,'nothing submitted');
    assert.equal((await db.campaignSendJob.findUniqueOrThrow({where:{id:job.job.id}})).state,'PAUSED');

    // 7. Upgrade and downgrade (portal tier switch): limits follow; members are kept.
    const tier=async()=>(await good('pown',pc+'/billing')).entitlements.company;
    s.items.data[0].price={id:PRICES.COMPANY_UNLIMITED};await deliver('customer.subscription.updated',{id:'sub_pco'});
    assert.deepEqual(await tier(),{active:true,tier:'COMPANY_UNLIMITED',memberLimit:null,subscriptionId:(await tier()).subscriptionId});
    s.items.data[0].price={id:PRICES.COMPANY_STANDARD};await deliver('customer.subscription.updated',{id:'sub_pco'});
    assert.equal((await tier()).tier,'COMPANY_STANDARD');assert.equal((await tier()).memberLimit,10);
    assert.equal(await db.membership.count({where:{workspaceId:coId,status:'ACTIVE'}}),5,'downgrade keeps members');

    // 8. Failed renewal payment locks company features at once; recovery restores them; the Owner stays Owner.
    s.status='past_due';await deliver('invoice.payment_failed',{id:'in_pco_r',subscription:'sub_pco'});
    assert.equal((await good('pown','/company/context')).companies.find(c=>c.id===coId).access.active,false);
    status(await invite('pown','bc-pout@example.test','ANALYST'),403,'COMPANY_PLAN_REQUIRED');
    assert.ok((await errorsFor(job.job.id)).includes('COMPANY_PLAN_REQUIRED'));
    assert.equal((await db.membership.findFirstOrThrow({where:{workspaceId:coId,userId:ids.pown}})).role,'OWNER');
    s.status='active';await deliver('invoice.paid',{id:'in_pco_r2',subscription:'sub_pco'});
    assert.equal((await good('pown','/company/context')).companies.find(c=>c.id===coId).access.active,true);

    // 9. Cancellation: at period end keeps access until the paid-through date; ended removes it; the Owner can buy again.
    s.cancel_at_period_end=true;s.cancel_at=s.items.data[0].current_period_end;await deliver('customer.subscription.updated',{id:'sub_pco'});
    assert.equal((await tier()).active,true,'cancel at period end: access until the paid-through date');
    s.status='canceled';s.ended_at=now();await deliver('customer.subscription.deleted',{id:'sub_pco'});
    assert.equal((await tier()).active,false);assert.ok((await errorsFor(job.job.id)).includes('COMPANY_PLAN_REQUIRED'));
    assert.equal((await db.membership.findFirstOrThrow({where:{workspaceId:coId,userId:ids.pown}})).role,'OWNER','the company and its Owner remain');
    await resetLimits();assert.match((await good('pown',pc+'/billing/checkout','POST',{product:'COMPANY_STANDARD'})).url,/^https:\/\/checkout\.stripe\.com\//);

    // 10. A test-mode payment confirmed while a live key is set makes nobody Owner; Refresh in test mode completes it.
    await resetLimits();await good('pown','/company/purchase','POST',{product:'COMPANY_UNLIMITED',name:'Second Co'});
    const [p2]=await pendingOf(ids.pown),c2=p2.workspaceId;
    stripeSub('sub_pco2',await cust(c2),'COMPANY_UNLIMITED',{metadata:{workspaceId:c2,product:'COMPANY_UNLIMITED',purchasedBy:ids.pown}});
    await envWith(LIVE,async()=>{
     await deliver('checkout.session.completed',{id:'cs_pco2',mode:'subscription',subscription:'sub_pco2'});
     assert.equal(await db.membership.count({where:{workspaceId:c2}}),0,'test-mode payment under a live key: no Owner');
    });
    assert.equal((await db.billingAuditEvent.findFirstOrThrow({where:{workspaceId:c2,action:'company.purchase.not_activated'}})).metadata.reason,'TEST_MODE_NOT_ALLOWED');
    assert.equal(await db.billingAuditEvent.count({where:{workspaceId:c2,action:'company.purchase.not_activated'}}),1);
    status(await request('pout','/company/purchases/'+c2+'/refresh','POST'),404,undefined,'only the purchaser refreshes');
    await resetLimits();assert.equal((await good('pown','/company/purchases/'+c2+'/refresh','POST')).status,'ACTIVATED');
    assert.deepEqual((await db.membership.findMany({where:{workspaceId:c2}})).map(m=>[m.userId,m.role]),[[ids.pown,'OWNER']]);

    // 11. Test-mode subscriptions count the same for every customer while billing runs in test mode, and for nobody
    // once a live key is set (or with no usable key).
    const plain=await db.workspace.create({data:{name:'Ordinary Co',slug:'co-'+randomUUID().slice(0,12),kind:'COMPANY',members:{create:{userId:ids.pout,role:'OWNER'}}}});
    await paidRow(plain.id,'COMPANY_STANDARD');
    assert.equal((await good('pout','/company/context')).companies.find(c=>c.id===plain.id).access.active,true,'test mode: test rows count');
    for(const env of [LIVE,{STRIPE_SECRET_KEY:LIVE.STRIPE_SECRET_KEY},{STRIPE_SECRET_KEY:undefined},{BILLING_LIVE_MODE:'true'}])await envWith(env,async()=>{
     const t=JSON.stringify(env);
     assert.equal((await good('pout','/company/context')).companies.find(c=>c.id===plain.id).access.active,false,t+' test rows grant nothing');
     assert.equal((await good('pown','/company/context')).companies.find(c=>c.id===c2).access.active,false,t);
     assert.deepEqual(await methodsOf(plain.id),{DOMAIN:false,MANAGED:false,GOOGLE:false},t);
    });

    // 12a. Two different paid subscriptions confirmed at the same moment still make exactly one Owner: the first
    // transaction is held open while the second reads the purchase as PENDING and then waits on its row.
    await resetLimits();await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Third Co'});
    const [p3]=await pendingOf(ids.pown),c3=p3.workspaceId,c3cust=await cust(c3),m3={workspaceId:c3,product:'COMPANY_STANDARD',purchasedBy:ids.pown};
    const sa=structuredClone(stripeSub('sub_race_a',c3cust,'COMPANY_STANDARD',{metadata:m3})),sb=structuredClone(stripeSub('sub_race_b',c3cust,'COMPANY_STANDARD',{metadata:m3}));
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    const raceA=db.$transaction(async tx=>{await billing.apply(tx,sa,{reason:'race-a'});await wait(1500);},{timeout:20000});
    await wait(300);
    const raceB=db.$transaction(async tx=>{await billing.apply(tx,sb,{reason:'race-b'});},{timeout:20000});
    await Promise.all([raceA,raceB]);
    assert.deepEqual((await db.membership.findMany({where:{workspaceId:c3}})).map(m=>[m.userId,m.role]),[[ids.pown,'OWNER']]);
    assert.equal(await db.auditEvent.count({where:{workspaceId:c3,action:'company.created'}}),1,'activated exactly once');
    assert.equal(await db.billingAuditEvent.count({where:{workspaceId:c3,action:'company.purchase.activated'}}),1);

    // 12. The emergency switch still turns the whole module off.
    await envWith({COMPANY_MODULE_ENABLED:'false'},async()=>{assert.equal((await good('pown','/company/context')).enabled,false);await resetLimits();status(await purchase('pown','COMPANY_STANDARD'),503,'COMPANY_MODULE_DISABLED');status(await request('pown',pc),503,'COMPANY_MODULE_DISABLED');});
   });
   await resetLimits();
  });
 }finally{await app.close();}
});
