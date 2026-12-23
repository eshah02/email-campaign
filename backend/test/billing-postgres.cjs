require('./local-qa-only.cjs');require('reflect-metadata');
// Billing core isolated database suite (Paddle Billing). Disposable PostgreSQL schema only. Paddle is a local fake at the
// PaddleApi level (no network) that answers with Paddle Billing shapes; notifications carry real Paddle-Signature HMACs made
// with a local test secret and go through the real HTTP route. Only fake sandbox credentials are used. No provider, DNS or
// email traffic.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,randomInt,createHmac}=require('node:crypto'),{spawnSync}=require('node:child_process'),path=require('node:path'),{PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
const {register}=require('./auth-fixtures.cjs');
test('Billing core uses an isolated database only',{timeout:600000},async t=>{
 const target=new URL(process.env.DATABASE_URL);assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,process.env.CAMPAIGNOS_DISPOSABLE_QA==='true'?process.env.CAMPAIGNOS_QA_PORT:'5432');assert.notEqual(target.port,'5432');
 const schema='billing_core_'+Date.now(),root=new PrismaClient();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migration.status,0,'Isolated migration chain failed');
 const ALNUM='abcdefghijklmnopqrstuvwxyz0123456789',pid=prefix=>prefix+'_'+Array.from({length:26},()=>ALNUM[randomInt(36)]).join('');
 const fixedPrice=tag=>'pri_'+tag.padEnd(26,'0');
 const PRICES={GOOGLE:fixedPrice('qagoogle'),DOMAIN:fixedPrice('qadomain'),MANAGED:fixedPrice('qamanaged'),COMPANY_STANDARD:fixedPrice('qacostd'),COMPANY_UNLIMITED:fixedPrice('qacounl')};
 // Fake sandbox credentials (never real): an API key, a public client token and a notification secret.
 const API_KEY='pdl_sdbx_apikey_isolatedfakekey0123456789',CLIENT='test_isolatedfaketoken0123',WHSEC='pdl_ntfset_isolatedfakesecret0123456789';
 const LIVE={PADDLE_ENVIRONMENT:'production',PADDLE_API_KEY:'pdl_live_apikey_isolatedfakekey0123456789',PADDLE_CLIENT_TOKEN:'live_isolatedfaketoken0123',BILLING_LIVE_MODE:'true'};
 for(const k of Object.keys(process.env))if(k.startsWith('STRIPE_')||k.startsWith('PADDLE_'))delete process.env[k];
 Object.assign(process.env,{COMPANY_MODULE_ENABLED:'true',ENABLE_MANAGED_SENDING_ONBOARDING:'true',CAMPAIGN_RESEND_MANAGEMENT_KEY:'re_isolated_platform_management_key',CAMPAIGN_SENDING_SUSPENDED:'true',ENABLE_CAMPAIGN_SENDING:'true',ENABLE_RESEND_CAMPAIGNS:'true',SMTP_CREDENTIAL_KEYS:JSON.stringify({qa:Buffer.alloc(32,7).toString('base64')}),SMTP_ACTIVE_KEY_ID:'qa',UNSUBSCRIBE_SIGNING_KEY:Buffer.alloc(32,6).toString('base64'),SENDING_PUBLIC_BASE_URL:'https://campaignos.example.test',APP_ORIGIN:'http://localhost:3000',ANALYTICS_AUTOMATIC_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false',
  BILLING_ENABLED:'true',PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:API_KEY,PADDLE_CLIENT_TOKEN:CLIENT,PADDLE_WEBHOOK_SECRET:WHSEC,APP_PUBLIC_URL:'https://app.example.test',
  PADDLE_PRICE_GOOGLE:PRICES.GOOGLE,PADDLE_PRICE_DOMAIN:PRICES.DOMAIN,PADDLE_PRICE_MANAGED:PRICES.MANAGED,PADDLE_PRICE_COMPANY_STANDARD:PRICES.COMPANY_STANDARD,PADDLE_PRICE_COMPANY_UNLIMITED:PRICES.COMPANY_UNLIMITED,
  DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'1000',COMPANY_DAILY_SEND_LIMIT:'200',COMPANY_MONTHLY_SEND_LIMIT:'2000',RESEND_DOMAIN_CAPACITY:'5',BILLING_SENDING_ACTIVATED:'true'});
 // Enforcement must be ON in this suite, whatever the runner sets for older suites.
 for(const k of ['BILLING_ENFORCEMENT','SENDER_GRANTS_ENFORCED','PLATFORM_ADMIN_USER_IDS','RESEND_MANAGED_WEBHOOK_ID','RESEND_MANAGED_WEBHOOK_SECRETS','AUTH_TRUST_PROXY_HOPS','MANAGED_SENDING_ENABLED','BILLING_LIVE_MODE'])delete process.env[k];
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{SendingService}=require('../dist/sending/sending.service'),{BillingService}=require('../dist/billing/billing.service');
 const {PaddleError,PADDLE_WEBHOOK_EVENTS}=require('../dist/billing/provider'),{LEGAL_VERSION}=require('../dist/legal/legal');
 const app=await NestFactory.create(AppModule,{logger:false,bodyParser:false});app.use(require('../dist/http-parsers').bodyParsers());app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database);const sending=app.get(SendingService);sending.stopPolling();
 const billing=app.get(BillingService);
 // Resend (Domain Sending) is never contacted: the account's domain list is a local fixture.
 const {SendingSetupService}=require('../dist/sending/sending-setup.service'),setup=app.get(SendingSetupService);
 setup.onboarding.pauseProvider=async()=>{};
 setup.onboarding.provider.fetcher=async(url,init)=>{const u=new URL(url);assert.equal(u.origin,'https://api.resend.com');if(u.pathname==='/domains'&&(init.method||'GET')==='GET')return Response.json({data:[{id:randomUUID()},{id:randomUUID()},{id:randomUUID()}],has_more:false});throw Error('Unexpected provider operation '+init.method+' '+u.pathname);};

 // ---- Local Paddle fake: records every call; customers, transactions and subscriptions are mutable test state. ----
 const ACCEPT={acceptTerms:true,legalVersion:LEGAL_VERSION};
 const DAYMS=86400000,iso=ms=>new Date(ms).toISOString(),wait=ms=>new Promise(r=>setTimeout(r,ms));
 const CENTS={GOOGLE:1000,DOMAIN:2000,MANAGED:3000,COMPANY_STANDARD:5000,COMPANY_UNLIMITED:10000};
 const productOf=price=>Object.keys(PRICES).find(k=>PRICES[k]===price);
 const calls=[],unexpected=[],customers=new Map(),txns=new Map(),subs=new Map();let hook={},invoiceSeq=0;
 const priceOf=id=>{const p=productOf(id);return p?{id,product_id:'pro_'+p.toLowerCase().replace('_','').padEnd(26,'0').slice(0,26),status:'active',description:p,type:'standard',name:null,billing_cycle:{interval:'month',frequency:1},trial_period:null,tax_mode:'account_setting',unit_price:{amount:String(CENTS[p]),currency_code:'USD'},unit_price_overrides:[],quantity:{minimum:1,maximum:1},custom_data:null,import_meta:null}:null;};
 const HOOK_URL='https://app.example.test/api/webhooks/billing/paddle';
 // Paddle returns the destination's secret in this list: it must never reach a response of ours.
 const SETTING={id:'ntfset_'+'qa'.padEnd(26,'0'),description:'EmailGenZ',type:'url',destination:HOOK_URL,active:true,api_version:1,include_sensitive_fields:false,traffic_source:'platform',endpoint_secret_key:WHSEC,subscribed_events:PADDLE_WEBHOOK_EVENTS.map(name=>({name,description:name,group:name.split('.')[0],available_versions:[1]}))};
 const totals=c=>({subtotal:String(c),discount:'0',tax:'0',total:String(c),credit:'0',credit_to_balance:'0',balance:String(c),grand_total:String(c),fee:null,earnings:null,currency_code:'USD'});
 function makeSub(customer_id,product,{status='active',start=Date.now()-DAYMS,end=start+30*DAYMS,custom_data=null}={}){
  const price=PRICES[product]||product,s={id:pid('sub'),status,customer_id,address_id:pid('add'),business_id:null,currency_code:'USD',created_at:iso(start),updated_at:iso(Date.now()),started_at:iso(start),first_billed_at:iso(start),next_billed_at:iso(end),paused_at:null,canceled_at:null,collection_mode:'automatic',billing_details:null,current_billing_period:{starts_at:iso(start),ends_at:iso(end)},billing_cycle:{interval:'month',frequency:1},scheduled_change:null,items:[{status:'active',quantity:1,recurring:true,created_at:iso(start),updated_at:iso(start),previously_billed_at:iso(start),next_billed_at:iso(end),trial_dates:null,price:priceOf(price)??{id:price}}],custom_data,management_urls:{update_payment_method:'https://sandbox-customer-portal.paddle.com/qa',cancel:'https://sandbox-customer-portal.paddle.com/qa'},discount:null,import_meta:null};
  subs.set(s.id,s);return s;
 }
 function makeTxn({customer_id,price,custom_data=null,status='ready',origin='api',subscription_id=null,period=null}){
  const now=Date.now(),t={id:pid('txn'),status,customer_id,address_id:null,business_id:null,custom_data,currency_code:'USD',origin,subscription_id,invoice_id:null,invoice_number:null,collection_mode:'automatic',discount_id:null,billing_details:null,billing_period:period,items:[{price:priceOf(price)??{id:price},quantity:1}],details:{totals:totals(CENTS[productOf(price)]??0)},payments:[],checkout:{url:null},created_at:iso(now),updated_at:iso(now),billed_at:['completed','paid','billed','past_due'].includes(status)?iso(now):null};
  if(status==='completed')t.invoice_number='QA-'+String(++invoiceSeq).padStart(5,'0');
  txns.set(t.id,t);return t;
 }
 /** The customer pays a checkout transaction: Paddle completes it and creates the subscription, copying its custom_data. */
 function pay(txnId,opts={}){const t=txns.get(txnId),s=makeSub(t.customer_id,productOf(t.items[0].price.id),{custom_data:structuredClone(t.custom_data),...opts});Object.assign(t,{status:'completed',subscription_id:s.id,billed_at:iso(Date.now()),invoice_number:'QA-'+String(++invoiceSeq).padStart(5,'0')});return s;}
 /** A renewal transaction of a subscription (origin subscription_recurring). */
 const renewal=(s,status)=>makeTxn({customer_id:s.customer_id,price:s.items[0].price.id,status,origin:'subscription_recurring',subscription_id:s.id,period:s.current_billing_period});
 /** Paddle ends a subscription: canceled, no current period, nothing scheduled. */
 const endSub=s=>Object.assign(s,{status:'canceled',canceled_at:iso(Date.now()),scheduled_change:null,next_billed_at:null,current_billing_period:null,updated_at:iso(Date.now())});
 // Paddle cursor pagination: per_page, after=<last id>, meta.pagination {next, has_more}.
 function page(rows,u){
  const per=Math.min(Number(u.searchParams.get('per_page')||50),hook.pageSize||200),after=u.searchParams.get('after'),start=after?rows.findIndex(r=>r.id===after)+1:0,data=rows.slice(start,start+per);
  const next=new URL(u.href);if(data.length)next.searchParams.set('after',data.at(-1).id);
  return {data:structuredClone(data),meta:{request_id:randomUUID(),pagination:{per_page:per,next:next.href,has_more:start+per<rows.length,estimated_total:rows.length}}};
 }
 const fail=(status,code,message)=>{throw new PaddleError(status,code,message);};
 billing.paddleClient={request:async(method,route,body)=>{
  calls.push([method,route,body===undefined?undefined:structuredClone(body)]);
  const u=new URL('https://sandbox-api.paddle.com'+route),q=u.searchParams,[kind,id,action]=u.pathname.split('/').filter(Boolean),out=v=>structuredClone(v);
  if(kind==='customers'&&!id&&method==='POST'){
   if([...customers.values()].some(c=>c.email.toLowerCase()===String(body?.email).toLowerCase()))fail(409,'customer_already_exists','customer email conflicts with an existing customer');
   const c={id:pid('ctm'),status:'active',name:body?.name??null,email:body.email,locale:'en',marketing_consent:false,custom_data:null,import_meta:null,created_at:iso(Date.now()),updated_at:iso(Date.now())};customers.set(c.id,c);return out(c);
  }
  if(kind==='customers'&&!id&&method==='GET'){const e=q.get('email');return page([...customers.values()].filter(c=>!e||c.email===e),u);}
  if(kind==='customers'&&action==='portal-sessions'&&method==='POST'){
   if(!customers.has(id))fail(404,'entity_not_found','customer not found');
   return {id:pid('cpls'),customer_id:id,urls:{general:{overview:hook.portalUrl??'https://customer-portal.paddle.com/cpl_'+'qa'.padEnd(26,'0')+'?action=overview&token=pga_qa'},subscriptions:(body?.subscription_ids??[]).map(s=>({id:s,cancel_subscription:'https://customer-portal.paddle.com/cpl_qa?action=cancel_subscription&subscription_id='+s,update_subscription_payment_method:'https://customer-portal.paddle.com/cpl_qa?action=update_subscription_payment_method&subscription_id='+s}))},created_at:iso(Date.now())};
  }
  if(kind==='transactions'&&!id&&method==='POST'){
   if(hook.beforeCreate)await hook.beforeCreate();
   if(hook.badTxn)return {id:'txn_not_valid',status:'ready'};
   return out(makeTxn({customer_id:body.customer_id,price:body.items[0].price_id,custom_data:body.custom_data??null,status:body.customer_id?'ready':'draft'}));
  }
  if(kind==='transactions'&&!id&&method==='GET'){
   const ids=(q.get('subscription_id')||'').split(',').filter(Boolean),st=(q.get('status')||'').split(',').filter(Boolean);
   return page([...txns.values()].filter(x=>ids.includes(x.subscription_id)&&(!st.length||st.includes(x.status))).reverse(),u);
  }
  if(kind==='transactions'){
   const x=txns.get(id);if(!x)fail(404,'entity_not_found','transaction not found');
   if(!action&&method==='GET'){if(hook.txnUnreadable)fail(503,null,'service unavailable');return out(x);}
   if(!action&&method==='PATCH'){
    if(body?.status!=='canceled')fail(400,'bad_request','unsupported change');
    if(hook.cancelRefused||!['draft','ready'].includes(x.status))fail(400,'transaction_immutable','transaction cannot be canceled');
    x.status='canceled';x.updated_at=iso(Date.now());return out(x);
   }
   if(action==='invoice'&&method==='GET'){if(!['completed','paid','billed'].includes(x.status))fail(400,'transaction_status_must_be_billed_or_completed','not billed');return {url:'https://sandbox-invoice-service.paddle.com/inv_'+x.id.slice(4)+'.pdf?token=qa'};}
  }
  if(kind==='subscriptions'&&!id&&method==='GET'){
   if(hook.subsUnreadable)fail(503,null,'service unavailable');
   const c=q.get('customer_id'),st=(q.get('status')||'').split(',').filter(Boolean);
   return page([...subs.values()].filter(s=>(!c||s.customer_id===c)&&(!st.length||st.includes(s.status))),u);
  }
  if(kind==='subscriptions'){
   const s=subs.get(id);if(!s)fail(404,'entity_not_found','subscription not found');
   if(hook.subFails===id)fail(500,'internal_error','unexpected error');
   if(!action&&method==='GET')return out(s);
   if(action==='cancel'&&method==='POST'){
    if(s.status==='canceled')fail(400,'subscription_locked_canceled','subscription is canceled');
    if(body?.effective_from==='immediately')endSub(s);else Object.assign(s,{scheduled_change:{action:'cancel',effective_at:s.current_billing_period.ends_at,resume_at:null},next_billed_at:null,updated_at:iso(Date.now())});
    return out(s);
   }
   if(method==='PATCH'&&(!action||action==='preview')){
    if(s.status==='canceled')fail(400,'subscription_locked_canceled','subscription is canceled');
    const next=structuredClone(s);let immediate=null;
    if(body&&'scheduled_change' in body){next.scheduled_change=body.scheduled_change;if(body.scheduled_change===null)next.next_billed_at=s.current_billing_period?.ends_at??null;}
    if(body?.items){
     if(s.status==='past_due')fail(400,'subscription_locked_past_due','past due subscriptions cannot be changed');
     if(!['prorated_immediately','prorated_next_billing_period','full_immediately','full_next_billing_period','do_not_bill'].includes(body.proration_billing_mode))fail(400,'invalid_field','proration_billing_mode is required');
     const to=productOf(body.items[0].price_id),from=productOf(s.items[0].price.id);if(!to)fail(404,'entity_not_found','price not found');
     next.items=[{...s.items[0],price:priceOf(body.items[0].price_id)}];
     // Half of the period is left: an upgrade charged now costs half the difference.
     const diff=Math.round((CENTS[to]-CENTS[from])/2);
     if(body.proration_billing_mode==='prorated_immediately'&&diff>0)immediate={details:{totals:totals(diff)}};
    }
    if(body&&'custom_data' in body)next.custom_data=body.custom_data;
    if(action==='preview')return {...out(next),immediate_transaction:immediate,next_transaction:null,recurring_transaction_details:{totals:totals(CENTS[productOf(next.items[0].price.id)])},update_summary:null};
    Object.assign(s,next,{updated_at:iso(Date.now())});return out(s);
   }
  }
  if(kind==='prices'&&id&&!action&&method==='GET'){const p=priceOf(id);if(!p)fail(404,'entity_not_found','price not found');return out(hook.price?hook.price(p):p);}
  if(kind==='notification-settings'&&!id&&method==='GET')return {data:out(hook.settings??[SETTING])};
  unexpected.push(method+' '+route);
  throw new Error('Unexpected Paddle request '+method+' '+route);
 }};
 // An earlier attempt (for example a lost database row) already created a Paddle customer with the outsider's email.
 const PRESEEDED=pid('ctm');customers.set(PRESEEDED,{id:PRESEEDED,status:'active',name:null,email:'bc-outsider@example.test',locale:'en',marketing_consent:false,custom_data:null,import_meta:null,created_at:iso(Date.now()),updated_at:iso(Date.now())});

 const cookies={};
 async function request(actor,route,method='GET',body,headers={}){const response=await fetch(base+'/api'+route,{method,headers:{Origin:'http://localhost:3000','Content-Type':'application/json',...(cookies[actor]?{Cookie:cookies[actor]}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookies[actor]=response.headers.get('set-cookie').split(';')[0];return {status:response.status,data:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()}}
 async function good(...args){const response=await request(...args);assert.ok(response.status<300,'Expected success: '+response.status+' '+JSON.stringify(response.data));return response.data}
 const status=(r,s,code,msg)=>{assert.equal(r.status,s,(msg||'')+' '+JSON.stringify(r.data));if(code)assert.equal(r.data.code,code,msg);};
 const resetLimits=()=>db.sendRateBucket.deleteMany({});
 const userId=async email=>(await db.user.findUniqueOrThrow({where:{email}})).id;
 // ---- Paddle notifications: Paddle-Signature ts=<unix>;h1=<hex HMAC-SHA256(secret, ts + ':' + raw body)> ----
 const sign=(raw,secret=WHSEC,ts=Math.floor(Date.now()/1000))=>`ts=${ts};h1=${createHmac('sha256',secret).update(ts+':'+raw).digest('hex')}`;
 async function post(raw,headers={}){const r=await fetch(base+'/api/webhooks/billing/paddle',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:raw});return {status:r.status,data:await r.json().catch(()=>null)};}
 // Notifications are answered at once and processed asynchronously: wait for the running pass, then run one more.
 async function settle(){await billing.lastRun;await billing.processPending(100);await billing.lastRun;}
 async function deliver(type,data,{id=pid('evt'),secret=WHSEC,ts,settled=true}={}){
  const raw=JSON.stringify({event_id:id,event_type:type,occurred_at:new Date().toISOString(),notification_id:pid('ntf'),data});
  const r=await post(raw,{'Paddle-Signature':sign(raw,secret,ts)});if(settled)await settle();return {...r,id};
 }
 const notify=(x,type='subscription.updated',opts)=>deliver(type,structuredClone(x),opts);
 const methodsOf=async w=>{const e=await billing.entitlements(w);return {DOMAIN:e.methods.DOMAIN.active,MANAGED:e.methods.MANAGED.active,GOOGLE:e.methods.GOOGLE.active};};
 const NONE={DOMAIN:false,MANAGED:false,GOOGLE:false};
 // ---- Checkout helpers ----
 const buy=(actor,route,product,extra={})=>request(actor,route+'/billing/checkout','POST',{product,...ACCEPT,...extra});
 async function bought(actor,route,product){await resetLimits();const r=await buy(actor,route,product);status(r,201,undefined,'checkout '+product);assert.match(r.data.transactionId,/^txn_[a-z0-9]{26}$/);return txns.get(r.data.transactionId);}
 const openTxn=async(w,product)=>txns.get((await db.billingCheckout.findFirstOrThrow({where:{workspaceId:w,product,status:'OPEN'},orderBy:{createdAt:'desc'}})).transactionId);
 const custOf=async u=>(await db.paddleCustomer.findUniqueOrThrow({where:{userId_environment:{userId:u,environment:'sandbox'}}})).paddleCustomerId;
 const rowOf=s=>db.subscription.findUniqueOrThrow({where:{billingSubscriptionId:s.id}});
 const creates=()=>calls.filter(c=>c[0]==='POST'&&c[1]==='/transactions').length;
 const lastCall=(method,route)=>calls.filter(c=>c[0]===method&&c[1]===route).at(-1)?.[2];
 const ignored=async(s,reason)=>!!(await db.billingAuditEvent.findFirst({where:{action:'billing.subscription.ignored',AND:[{metadata:{path:['paddleSubscriptionId'],equals:s.id}},{metadata:{path:['reason'],equals:reason}}]}}));
 const pw='BillingCore!12345';
 try{
  for(const a of ['owner','admin','editor','outsider','staff','cowner','cadmin','cm'])await register(app,good,a,{email:'bc-'+a+'@example.test',password:pw,name:'QA '+a});
  const ids={};for(const a of ['owner','admin','editor','outsider','staff','cowner','cadmin','cm'])ids[a]=await userId('bc-'+a+'@example.test');
  const ws=(await good('owner','/workspaces','POST',{name:'Billing QA'})).workspace,wp='/workspaces/'+ws.id;
  const other=(await good('outsider','/workspaces','POST',{name:'Other QA'})).workspace;
  for(const [a,role] of [['admin','ADMIN'],['editor','EDITOR']])await db.membership.create({data:{workspaceId:ws.id,userId:ids[a],role}});
  // Paddle objects shared between tests: the Domain and Google subscriptions of the Billing QA workspace.
  let dsub,dtx,gsub;

  await t.test('B1 plans list the five products; Managed is visible but cannot be bought yet; amounts come from Paddle',async()=>{
   const p=await good('owner','/billing/plans');
   assert.deepEqual(p.plans.map(x=>x.product),['GOOGLE','DOMAIN','MANAGED','COMPANY_STANDARD','COMPANY_UNLIMITED']);
   assert.deepEqual(p.plans.map(x=>x.amount),[1000,2000,3000,5000,10000]);
   assert.ok(p.plans.every(x=>x.currency==='usd'&&x.interval==='month'));
   assert.ok(calls.some(c=>c[0]==='GET'&&c[1]==='/prices/'+PRICES.DOMAIN),'amounts are read from Paddle');
   const m=p.plans.find(x=>x.product==='MANAGED');assert.equal(m.available,false);assert.equal(m.comingSoon,true);
   assert.deepEqual(p.plans.find(x=>x.product==='DOMAIN').bonus,['Google Sending']);
   assert.equal((await request('anon','/billing/plans')).status,401,'signed-in users only');
  });

  await t.test('B2 only the Owner buys; Admin views; other roles and outsiders are refused; checkout grants nothing',async()=>{
   status(await buy('admin',wp,'DOMAIN'),403,'BILLING_OWNER_REQUIRED');
   status(await request('editor',wp+'/billing'),403,'BILLING_VIEW_NOT_ALLOWED');
   status(await request('outsider',wp+'/billing'),404);
   status(await buy('outsider',wp,'DOMAIN'),404);
   status(await request('owner','/workspaces/'+other.id+'/billing'),404,undefined,'another customer\'s billing is invisible');
   status(await buy('owner',wp,'MANAGED'),409,'PLAN_NOT_AVAILABLE');
   status(await buy('owner',wp,'COMPANY_STANDARD'),409,'PLAN_NOT_FOR_WORKSPACE');
   status(await buy('owner',wp,'BOGUS'),400,'PLAN_INVALID');
   status(await request('owner',wp+'/billing/checkout','POST',{product:'DOMAIN',...ACCEPT},{Origin:'https://evil.example'}),403,undefined,'cross-origin write refused');
   const c=await good('owner',wp+'/billing/checkout','POST',{product:'DOMAIN',...ACCEPT});
   assert.match(c.transactionId,/^txn_[a-z0-9]{26}$/);assert.equal(c.environment,'sandbox');assert.equal(c.clientToken,CLIENT);
   assert.ok(!JSON.stringify(c).includes(API_KEY)&&!JSON.stringify(c).includes(WHSEC),'no secret reaches the browser');
   const made=lastCall('POST','/transactions'),owner=await custOf(ids.owner);
   assert.deepEqual(made.items,[{price_id:PRICES.DOMAIN,quantity:1}]);assert.equal(made.collection_mode,'automatic');assert.equal(made.customer_id,owner);
   const row=await db.billingCheckout.findUniqueOrThrow({where:{transactionId:c.transactionId}});
   assert.deepEqual(made.custom_data,{checkoutId:row.id,workspaceId:ws.id,product:'DOMAIN',purchasedBy:ids.owner});
   assert.deepEqual([row.workspaceId,row.purchaserUserId,row.product,row.priceId,row.environment,row.customerId,row.status,row.subscriptionId],[ws.id,ids.owner,'DOMAIN',PRICES.DOMAIN,'sandbox',owner,'OPEN',null]);
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:ws.id,action:'billing.checkout.started'}}));
   await good('owner',wp+'/billing/checkout','POST',{product:'GOOGLE',...ACCEPT});
   assert.equal(calls.filter(x=>x[0]==='POST'&&x[1]==='/customers'&&x[2].email==='bc-owner@example.test').length,1,'one Paddle customer per user');
   assert.equal(await db.paddleCustomer.count({where:{userId:ids.owner}}),1);
   assert.equal(txns.get(c.transactionId).status,'ready','a checkout for an unrelated plan leaves the first one open');
   assert.deepEqual(await methodsOf(ws.id),NONE,'opening checkout grants nothing');
   const view=await good('admin',wp+'/billing');assert.equal(view.canManage,false);assert.deepEqual(view.subscriptions,[]);
  });

  await t.test('B3 notifications: bad, missing or expired signatures store nothing; a paid checkout unlocks Domain + Google; duplicates are ignored',async()=>{
   dtx=await openTxn(ws.id,'DOMAIN');dsub=pay(dtx.id);
   const raw=JSON.stringify({event_id:pid('evt'),event_type:'transaction.completed',occurred_at:new Date().toISOString(),notification_id:pid('ntf'),data:dtx}),now=Math.floor(Date.now()/1000);
   const n0=await db.billingNotification.count();
   for(const [body,headers,why] of [[raw,{},'missing signature'],[raw,{'Paddle-Signature':sign(raw,'pdl_ntfset_'+'x'.repeat(30))},'wrong secret'],[raw,{'Paddle-Signature':sign(raw,WHSEC,now-301)},'expired timestamp'],[raw,{'Paddle-Signature':sign(raw,WHSEC,now+301)},'timestamp in the future'],[raw,{'Paddle-Signature':'ts=1;h1=00'},'malformed'],[raw.replace('"completed"','"canceled"'),{'Paddle-Signature':sign(raw)},'tampered body']])
    assert.equal((await post(body,headers)).status,400,why);
   await settle();assert.equal(await db.billingNotification.count(),n0,'nothing stored');assert.equal(await db.subscription.count(),0);
   const ok=await notify(dtx,'transaction.completed');
   assert.equal(ok.status,200);assert.deepEqual(ok.data,{received:true});
   const n=await db.billingNotification.findUniqueOrThrow({where:{id:ok.id}});
   assert.equal(n.transactionId,dtx.id);assert.equal(n.subscriptionId,dsub.id);assert.ok(n.processedAt,'processed');assert.equal(n.attempts,1);
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:true,MANAGED:false,GOOGLE:true});
   const row=await rowOf(dsub);
   assert.deepEqual([row.product,row.status,row.provider,row.livemode,row.purchasedByUserId,row.providerPriceId,row.billingCustomerId,row.workspaceId],['DOMAIN','ACTIVE','PADDLE',false,ids.owner,PRICES.DOMAIN,dtx.customer_id,ws.id]);
   assert.equal(row.currentPeriodEnd.toISOString(),dsub.current_billing_period.ends_at);assert.equal(row.cancelAtPeriodEnd,false);
   const ck=await db.billingCheckout.findUniqueOrThrow({where:{transactionId:dtx.id}});assert.equal(ck.status,'COMPLETED');assert.equal(ck.subscriptionId,dsub.id);
   assert.equal(await db.billingAuditEvent.count({where:{workspaceId:ws.id,action:'billing.checkout.completed'}}),1);
   const writes=await db.billingAuditEvent.count({where:{providerEventId:ok.id}});assert.ok(writes>=1);
   const again=await notify(dtx,'transaction.completed',{id:ok.id});
   assert.equal(again.status,200);assert.deepEqual(again.data,{received:true,duplicate:true});
   assert.equal(await db.billingAuditEvent.count({where:{providerEventId:ok.id}}),writes,'a duplicate delivery writes nothing');
   await notify(dsub,'subscription.created');await notify(dsub,'subscription.activated');
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:dsub.id}}),1);
   assert.equal(await db.billingAuditEvent.count({where:{workspaceId:ws.id,action:{in:['billing.subscription.created','billing.subscription.updated']}}}),1,'re-deliveries of the same state change nothing');
   status(await buy('owner',wp,'DOMAIN'),409,'ALREADY_SUBSCRIBED');
   const view=await good('owner',wp+'/billing');
   assert.deepEqual(view.entitlements.methods.GOOGLE.sources,[{kind:'INCLUDED',product:'DOMAIN',plan:'Domain Sending'}]);
  });

  await t.test('B4 out-of-order and stale notifications cannot move a subscription backwards',async()=>{
   const gt=await openTxn(ws.id,'GOOGLE'),g=pay(gt.id);endSub(g);
   // A late "created" notification (its payload still says active) arrives after the subscription was cancelled: the current state is applied.
   await notify({...g,status:'active'},'subscription.created');
   const row=await rowOf(g);assert.equal(row.status,'CANCELED');assert.ok(row.endedAt);
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:true,MANAGED:false,GOOGLE:true},'Google still comes from Domain');
  });

  await t.test('B5 failed renewal blocks immediately and is audited; recovery restores; renewal extends; standalone Google survives',async()=>{
   const gt=await bought('owner',wp,'GOOGLE');gsub=pay(gt.id);await notify(gt,'transaction.completed');
   dsub.status='past_due';const failed=renewal(dsub,'past_due');
   await notify(failed,'transaction.payment_failed');
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:false,MANAGED:false,GOOGLE:true},'PAST_DUE blocks Domain at once; standalone Google stays');
   const row=await rowOf(dsub);assert.equal(row.status,'PAST_DUE');assert.equal(row.latestInvoiceStatus,'payment_failed');
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:ws.id,action:'billing.payment.failed',subscriptionId:row.id,metadata:{path:['transactionId'],equals:failed.id}}}),'the failed payment is audited');
   const g=(await good('owner',wp+'/billing')).entitlements.methods.GOOGLE.sources;assert.deepEqual(g.map(x=>x.kind),['STANDALONE']);
   // Paddle's retry succeeds: the subscription is active again.
   dsub.status='active';failed.status='completed';await notify(failed,'transaction.completed');
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:true,MANAGED:false,GOOGLE:true});
   const both=(await good('owner',wp+'/billing')).entitlements.methods.GOOGLE.sources.map(x=>x.kind).sort();assert.deepEqual(both,['INCLUDED','STANDALONE'],'both Google sources shown');
   // Renewal: Paddle starts the next billing period and reports it with subscription.updated.
   const before=(await rowOf(dsub)).currentPeriodEnd,end=Date.parse(dsub.current_billing_period.ends_at);
   Object.assign(dsub,{current_billing_period:{starts_at:iso(end),ends_at:iso(end+30*DAYMS)},next_billed_at:iso(end+30*DAYMS)});renewal(dsub,'completed');
   await notify(dsub);
   const after=await rowOf(dsub);assert.ok(after.currentPeriodEnd>before,'renewal recorded');assert.equal(after.currentPeriodEnd.toISOString(),iso(end+30*DAYMS));
  });

  await t.test('B6 cancel from EmailGenZ keeps access until the paid-through date; resume withdraws it; the end removes only that source',async()=>{
   await resetLimits();
   const row=await rowOf(dsub),cancel=body=>request('owner',wp+'/billing/cancel','POST',body);
   status(await request('admin',wp+'/billing/cancel','POST',{subscriptionId:row.id}),403,'BILLING_OWNER_REQUIRED');
   status(await cancel({subscriptionId:'nope'}),400,'SUBSCRIPTION_INVALID');
   status(await cancel({subscriptionId:randomUUID()}),404,'SUBSCRIPTION_NOT_FOUND');
   let view=(await good('owner',wp+'/billing')).subscriptions.find(x=>x.id===row.id);assert.deepEqual(view.actions,['CANCEL','CHANGE_TO_GOOGLE']);
   assert.deepEqual((await good('admin',wp+'/billing')).subscriptions.find(x=>x.id===row.id).actions,[],'Admins view only');
   const c=await good('owner',wp+'/billing/cancel','POST',{subscriptionId:row.id});
   assert.equal(c.cancelAtPeriodEnd,true);assert.equal(new Date(c.cancelAt).toISOString(),dsub.current_billing_period.ends_at);
   assert.deepEqual(lastCall('POST','/subscriptions/'+dsub.id+'/cancel'),{effective_from:'next_billing_period'},'cancelled at the end of the period, never immediately');
   assert.equal(dsub.scheduled_change.action,'cancel');
   let stored=await rowOf(dsub);assert.equal(stored.cancelAtPeriodEnd,true);assert.equal(stored.status,'ACTIVE');assert.equal(stored.cancelAt.toISOString(),dsub.current_billing_period.ends_at);
   assert.equal((await methodsOf(ws.id)).DOMAIN,true,'still paid until the period ends');
   view=(await good('owner',wp+'/billing')).subscriptions.find(x=>x.id===row.id);assert.deepEqual(view.actions,['RESUME']);
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:ws.id,action:'billing.subscription.cancel_requested',subscriptionId:row.id}}));
   await notify(dsub);assert.equal((await rowOf(dsub)).cancelAtPeriodEnd,true,'Paddle\'s own notification of the change agrees');
   // Resume: the scheduled cancellation is withdrawn at Paddle.
   const r=await good('owner',wp+'/billing/resume','POST',{subscriptionId:row.id});assert.equal(r.cancelAtPeriodEnd,false);
   assert.deepEqual(lastCall('PATCH','/subscriptions/'+dsub.id),{scheduled_change:null});
   assert.equal(dsub.scheduled_change,null);stored=await rowOf(dsub);assert.equal(stored.cancelAtPeriodEnd,false);assert.equal(stored.cancelAt,null);
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:ws.id,action:'billing.subscription.resume_requested',subscriptionId:row.id}}));
   // Cancel again; the period ends and Paddle cancels the subscription.
   await good('owner',wp+'/billing/cancel','POST',{subscriptionId:row.id});
   endSub(dsub);await notify(dsub,'subscription.canceled');
   assert.deepEqual(await methodsOf(ws.id),{DOMAIN:false,MANAGED:false,GOOGLE:true},'cancelling Domain does not touch standalone Google');
   stored=await rowOf(dsub);assert.equal(stored.status,'CANCELED');assert.ok(stored.endedAt);
   status(await cancel({subscriptionId:row.id}),409,'SUBSCRIPTION_ENDED');
   endSub(gsub);await notify(gsub,'subscription.canceled');
   assert.deepEqual(await methodsOf(ws.id),NONE);
   assert.ok(await db.subscription.count({where:{workspaceId:ws.id}})>=3,'records are kept, never deleted');
  });

  await t.test('B7 unknown prices, extra items, unavailable or wrong-kind plans and foreign customers never grant anything',async()=>{
   // Each refused subscription is then ended at Paddle: while live it would (rightly) block buying Domain again (B26 L-5).
   let lastTx;const attempt=async(mutate)=>{const tx=lastTx=await bought('owner',wp,'DOMAIN'),s=pay(tx.id);mutate(s);await notify(s,'subscription.created');assert.equal(await db.subscription.count({where:{billingSubscriptionId:s.id}}),0);endSub(s);return s;};
   assert.ok(await ignored(await attempt(s=>{s.items[0].price={id:'pri_'+'u'.repeat(26)};}),'UNKNOWN_PRICE'));
   assert.ok(await ignored(await attempt(s=>{s.items.push({...s.items[0],price:priceOf(PRICES.GOOGLE)});}),'UNEXPECTED_ITEMS'),'a subscription with extra items is refused');
   assert.ok(await ignored(await attempt(s=>{s.items[0].price=priceOf(PRICES.MANAGED);}),'PLAN_NOT_AVAILABLE'),'Managed cannot be granted yet');
   assert.ok(await ignored(await attempt(s=>{s.items[0].price=priceOf(PRICES.COMPANY_STANDARD);}),'PLAN_NOT_FOR_WORKSPACE'),'a Company plan never applies to an individual workspace');
   // A subscription of another Paddle customer that names this workspace's checkout.
   assert.ok(await ignored(await attempt(s=>{s.customer_id=pid('ctm');}),'UNKNOWN_CHECKOUT'),'another customer');
   assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{transactionId:lastTx.id}})).subscriptionId,null,'never linked');
   lastTx.status='canceled'; // test cleanup: this impossible payment must not block the next checkout as "in progress"
   assert.deepEqual(await methodsOf(ws.id),NONE);
  });

  await t.test('B8 portal, invoices and sync: Owner manages, Admin views, only this workspace\'s Paddle documents; missed notifications repaired',async()=>{
   status(await request('admin',wp+'/billing/portal','POST'),403,'BILLING_OWNER_REQUIRED');
   const portal=await good('owner',wp+'/billing/portal','POST');assert.match(portal.url,/^https:\/\/customer-portal\.paddle\.com\//);
   assert.ok(calls.some(c=>c[0]==='POST'&&c[1]==='/customers/'+dtx.customer_id+'/portal-sessions'),'the portal of the subscription\'s own customer');
   for(const bad of ['https://evil.example/portal','https://paddle.com.evil.example/x','http://customer-portal.paddle.com/x','javascript:alert(1)','https://user:pw@customer-portal.paddle.com/x']){
    hook.portalUrl=bad;await resetLimits();try{status(await request('owner',wp+'/billing/portal','POST'),502,'PORTAL_UNAVAILABLE',bad);}finally{delete hook.portalUrl;}
   }
   // Billing history: transactions of this workspace's subscriptions only.
   const foreignSub=makeSub(pid('ctm'),'DOMAIN',{custom_data:{workspaceId:other.id}}),foreign=renewal(foreignSub,'completed'),unpaid=renewal(dsub,'ready');
   await resetLimits();const inv=(await good('admin',wp+'/billing/invoices')).invoices;
   const mine=(await db.subscription.findMany({where:{workspaceId:ws.id,provider:'PADDLE'}})).map(r=>r.billingSubscriptionId).sort();
   const asked=new URL('https://x'+calls.filter(c=>c[1].startsWith('/transactions?')).at(-1)[1]).searchParams.get('subscription_id').split(',').sort();
   assert.deepEqual(asked,mine,'only this workspace\'s subscriptions are asked for');
   assert.ok(!inv.some(i=>i.id===foreign.id));
   const first=inv.find(i=>i.id===dtx.id);assert.ok(first,'the first payment is listed');
   assert.deepEqual([first.invoiceAvailable,first.amount,first.currency,first.description,first.status],[true,2000,'usd','Domain Sending','completed']);
   const pdf=await good('admin',wp+'/billing/invoices/'+dtx.id+'/pdf');assert.match(pdf.url,/^https:\/\/sandbox-invoice-service\.paddle\.com\//);
   for(const [id,why] of [[foreign.id,'another workspace\'s transaction'],[unpaid.id,'not paid'],['txn_bad','not a transaction id'],['txn_'+'z'.repeat(26),'unknown to Paddle']])
    status(await request('admin',wp+'/billing/invoices/'+id+'/pdf'),404,'INVOICE_NOT_FOUND',why);
   status(await request('editor',wp+'/billing/invoices'),403,'BILLING_VIEW_NOT_ALLOWED');
   status(await request('outsider',wp+'/billing/invoices/'+dtx.id+'/pdf'),404);
   subs.delete(foreignSub.id);
   // Sync: a payment whose notification never arrived is repaired from Paddle.
   status(await request('admin',wp+'/billing/sync','POST'),403);
   dtx=await bought('owner',wp,'DOMAIN');dsub=pay(dtx.id);
   assert.equal((await methodsOf(ws.id)).DOMAIN,false,'no notification yet');
   const synced=await good('owner',wp+'/billing/sync','POST');assert.ok(synced.synced>=1);
   assert.equal((await methodsOf(ws.id)).DOMAIN,true,'a missed notification is repaired from Paddle');
   assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{transactionId:dtx.id}})).status,'COMPLETED');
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
  // A paid Paddle row written directly (sandbox, like every purchase in this suite).
  const paidRow=(w,product,extra={})=>db.subscription.create({data:{workspaceId:w,product,status:'ACTIVE',provider:'PADDLE',billingSubscriptionId:pid('sub'),currentPeriodStart:new Date(Date.now()-20*DAYMS),currentPeriodEnd:new Date(Date.now()+10*DAYMS),...extra}});
  const billingCodes=errs=>errs.filter(e=>/SUBSCRIPTION_REQUIRED|BILLING_|LEGACY_CONNECTION_RETIRED|PLAN_/.test(e));
  const envWith=async(changes,fn)=>{const saved={};for(const [k,v] of Object.entries(changes)){saved[k]=process.env[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}try{return await fn();}finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}};


  await t.test('B9 dispatch: Domain jobs need a paid Domain entitlement at every step, including the final provider check',async()=>{
   assert.ok(!(await errorsFor(wsJob.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'paid: no billing block');
   assert.ok((await errorsFor(wsJob.job.id)).includes('PLATFORM_SUSPENDED'),'the existing platform hold still applies');
   dsub.status='past_due';await notify(renewal(dsub,'past_due'),'transaction.payment_failed');
   for(const q of [true,false])assert.ok((await errorsFor(wsJob.job.id,q)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'checkQuota='+q);
   // Per-recipient claim: a queued job pauses on the billing reason (it is the first error for an individual workspace).
   await db.campaignRecipient.create({data:{workspaceId:ws.id,jobId:wsJob.job.id,email:'r@example.test',normalizedEmail:'r@example.test',destinationDomain:'example.test',messageId:randomUUID()+'@x'}});
   await sending['claim']();
   const paused=await db.campaignSendJob.findUniqueOrThrow({where:{id:wsJob.job.id}});
   assert.equal(paused.state,'PAUSED');assert.equal(paused.reason,'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');
   assert.equal(await db.campaignRecipient.count({where:{jobId:wsJob.job.id,state:{not:'QUEUED'}}}),0,'nothing was submitted');
   dsub.status='active';await notify(dsub);
   assert.ok(!(await errorsFor(wsJob.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'));
  });

  await t.test('B10 one method never unlocks another; legacy connections are retired; capture is never blocked',async()=>{
   const legacy=await fixture(ws.id,ids.owner,{binding:false});
   assert.ok((await errorsFor(legacy.job.id)).includes('LEGACY_CONNECTION_RETIRED'),'own Resend key');
   const smtp=await fixture(ws.id,ids.owner,{binding:false,mode:'SMTP'});
   assert.ok((await errorsFor(smtp.job.id)).includes('LEGACY_CONNECTION_RETIRED'),'customer SMTP');
   // Google-only workspace cannot send through Domain.
   const gws=(await good('outsider','/workspaces','POST',{name:'Google only'})).workspace,gt=await bought('outsider','/workspaces/'+gws.id,'GOOGLE');
   assert.equal(await custOf(ids.outsider),PRESEEDED,'an existing Paddle customer with the same email is reused, never duplicated');
   assert.ok(calls.some(c=>c[0]==='GET'&&c[1]==='/customers?email='+encodeURIComponent('bc-outsider@example.test')));
   pay(gt.id);await notify(gt,'transaction.completed');
   assert.deepEqual(await methodsOf(gws.id),{DOMAIN:false,MANAGED:false,GOOGLE:true});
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
  let costd;
  await t.test('B12 company billing: Owner-only purchase, Admin view, plan unlocks company features and Domain + Google',async()=>{
   status(await request('cowner',cp+'/invitations','POST',{email:'bc-cadmin@example.test',role:'ADMIN'}),403,'COMPANY_PLAN_REQUIRED','no plan: no invitations');
   status(await buy('cowner',cp,'DOMAIN'),409,'PLAN_NOT_FOR_WORKSPACE');
   const ct=await bought('cowner',cp,'COMPANY_STANDARD');costd=pay(ct.id);await notify(ct,'transaction.completed');
   assert.deepEqual(await methodsOf(company.id),{DOMAIN:true,MANAGED:false,GOOGLE:true},'Company includes Domain + Google, never Managed');
   status(await buy('cowner',cp,'COMPANY_UNLIMITED'),409,'ALREADY_SUBSCRIBED','tier changes use Change plan');
   const inv=await good('cowner',cp+'/invitations','POST',{email:'bc-cadmin@example.test',role:'ADMIN'});await good('cadmin','/invitations/accept','POST',{token:inv.developmentInviteToken});
   const view=await good('cadmin',cp+'/billing');assert.equal(view.canManage,false);assert.equal(view.entitlements.company.tier,'COMPANY_STANDARD');
   status(await buy('cadmin',cp,'COMPANY_UNLIMITED'),403,'BILLING_OWNER_REQUIRED');
   status(await request('cadmin',cp+'/billing/portal','POST'),403,'BILLING_OWNER_REQUIRED');
   status(await request('cadmin',cp+'/billing/change-plan','POST',{subscriptionId:(await rowOf(costd)).id,product:'COMPANY_UNLIMITED'}),403,'BILLING_OWNER_REQUIRED');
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
   // A tier switch reported by Paddle: Unlimited -> Standard while over 10 keeps everyone but blocks new invitations.
   costd.items[0].price=priceOf(PRICES.COMPANY_UNLIMITED);await notify(costd);
   assert.equal((await people()).maxPeople,null,'Unlimited has no member limit');
   for(let i=0;i<3;i++){await resetLimits();await good('cowner',cp+'/invitations','POST',{email:`unl${i}@example.test`});}
   costd.items[0].price=priceOf(PRICES.COMPANY_STANDARD);await notify(costd);
   const after=await people();assert.equal(after.maxPeople,10);assert.ok(after.seatsUsed>10);
   assert.ok(after.people.some(p=>p.userId===ids.cm),'nobody is removed');
   await resetLimits();status(await request('cowner',cp+'/invitations','POST',{email:'blocked@example.test'}),409,'PEOPLE_LIMIT_REACHED');
  });

  await t.test('B14 company plan lapse (paused) blocks company sending; the preview grant path still requires company.sending',async()=>{
   const cjob=await fixture(company.id,ids.cowner);
   const before=await errorsFor(cjob.job.id);assert.ok(!before.includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED')&&!before.includes('COMPANY_PLAN_REQUIRED'),before.join());
   costd.status='paused';costd.paused_at=iso(Date.now());await notify(costd,'subscription.paused');
   assert.equal((await rowOf(costd)).status,'UNPAID');
   const after=await errorsFor(cjob.job.id);assert.ok(after.includes('COMPANY_PLAN_REQUIRED')&&after.includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),after.join());
   costd.status='active';costd.paused_at=null;await notify(costd,'subscription.resumed');
   assert.equal((await rowOf(costd)).status,'ACTIVE');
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
    const idle=Number((await db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND xact_start IS NOT NULL AND pid<>pg_backend_pid() AND query NOT LIKE '%BillingNotification%'`)[0].n);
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
   try{
    const before=calls.length;
    const r=await good('staff','/platform/billing/readiness');
    assert.equal(r.paddle.mode,'TEST');assert.equal(r.paddle.environment,'sandbox');assert.equal(r.paddle.clientTokenConfigured,true);assert.equal(r.paddle.webhookSecretConfigured,true);
    assert.ok(r.paddle.prices.every(p=>p.matches),JSON.stringify(r.paddle.prices));
    assert.equal(r.paddle.webhook.found,true);assert.equal(r.paddle.webhook.ok,true);assert.deepEqual(r.paddle.webhook.missingEvents,[]);assert.equal(r.paddle.webhook.url,HOOK_URL);
    assert.deepEqual(r.paddle.notifications,{pending:0,failed:0});
    assert.equal(r.ready,true,JSON.stringify(r.blockers));
    assert.ok(r.manualChecks.some(c=>c.includes('https://app.example.test/billing/pay')),'the default payment link to set in Paddle');
    assert.equal(r.resend.capacity.state,'OK');assert.equal(r.resend.capacity.domainsInAccount,3);assert.equal(r.resend.capacity.available,2);
    assert.equal(r.safety.campaignSendingSuspended,true);assert.equal(r.managedSending.enabled,false);assert.equal(r.safety.enforcement.enforced,true);
    assert.ok(calls.slice(before).every(c=>c[0]==='GET'),'readiness changes nothing at Paddle');
    assert.ok(!JSON.stringify(r).includes(WHSEC)&&!JSON.stringify(r).includes(API_KEY),'no secrets (Paddle returns the destination secret; it is never passed on)');
    const w=await good('staff','/platform/billing/workspaces/'+ws.id);assert.ok(w.subscriptions.length&&w.audit.length&&w.checkouts.length);
   }finally{delete process.env.PLATFORM_ADMIN_USER_IDS;}
  });

  await t.test('B17 review fixes: earlier unpaid checkouts are superseded; refused updates revoke access; stale state is never written; retired relays stay retired',async()=>{
   const x=(await good('outsider','/workspaces','POST',{name:'Review fixes'})).workspace,xp='/workspaces/'+x.id;
   // L1: a second checkout for the same plan cancels the earlier unpaid transaction at Paddle first; another plan leaves it alone.
   const first=await bought('outsider',xp,'DOMAIN'),second=await bought('outsider',xp,'DOMAIN');
   assert.equal(first.status,'canceled','the earlier unpaid checkout is cancelled at Paddle');assert.deepEqual(lastCall('PATCH','/transactions/'+first.id),{status:'canceled'});
   assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{transactionId:first.id}})).status,'CANCELED');
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:x.id,action:'billing.checkout.superseded',metadata:{path:['transactionId'],equals:first.id}}}));
   await bought('outsider',xp,'GOOGLE');assert.equal(second.status,'ready','the open checkout of an unrelated plan is left alone (only conflicting plans are superseded)');
   // M1: a paid row whose subscription moves to an unknown or unavailable price stops counting immediately.
   const rev=pay(second.id);await notify(second,'transaction.completed');
   assert.equal((await methodsOf(x.id)).DOMAIN,true);
   rev.items[0].price={id:'pri_'+'r'.repeat(26)};await notify(rev);
   assert.deepEqual(await methodsOf(x.id),NONE,'refused update revokes the old paid state');
   assert.ok((await rowOf(rev)).endedAt);
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:x.id,action:'billing.subscription.revoked'}}));
   rev.items[0].price=priceOf(PRICES.MANAGED);await notify(rev);
   assert.deepEqual(await methodsOf(x.id),NONE,'Managed is not grantable yet');
   rev.items[0].price=priceOf(PRICES.DOMAIN);await notify(rev);
   assert.equal((await methodsOf(x.id)).DOMAIN,true,'a valid price restores access');
   // M2: state read from Paddle before the stored state is not written over it.
   const stored=await rowOf(rev),ck=await db.billingCheckout.findUniqueOrThrow({where:{subscriptionId:rev.id}});
   const old=structuredClone(rev);old.current_billing_period.ends_at=iso(Date.now()+90*DAYMS);
   const applied=await db.$transaction(tx=>billing.apply(tx,old,ck,{reason:'qa-stale',fetchedAt:new Date(stored.syncedAt.getTime()-60000)}));
   assert.equal(applied,null);assert.equal((await rowOf(rev)).currentPeriodEnd.getTime(),stored.currentPeriodEnd.getTime());
   assert.ok(await ignored(rev,'STALE_STATE'));
   rev.status='past_due';await notify(renewal(rev,'past_due'),'transaction.payment_failed');
   assert.equal((await methodsOf(x.id)).DOMAIN,false,'a newer state still applies');
   // L2: an empty mode cannot slip past the retired-connection check on an existing customer-key relay.
   const legacy=await fixture(x.id,ids.outsider,{binding:false});
   const relay=await db.smtpRelayConnection.findUniqueOrThrow({where:{id:legacy.job.relayId}});
   status(await request('outsider',xp+'/sending/relays/'+relay.id,'PATCH',{mode:'',version:relay.version,label:'changed'}),403,'LEGACY_CONNECTION_RETIRED');
   assert.equal((await db.smtpRelayConnection.findUniqueOrThrow({where:{id:relay.id}})).label,relay.label);
   // L3: no mailbox confirmation message goes through a retired relay.
   await assert.rejects(billing.setup.requestConfirmation(x.id,legacy.job.senderId,ids.outsider),e=>e.getResponse?.().code==='LEGACY_CONNECTION_RETIRED');
  });

  await t.test('B36 environments never mix: a production-mode row and a production checkout do not block a sandbox purchase',async()=>{
   const e=(await good('outsider','/workspaces','POST',{name:'Environment QA'})).workspace,ep='/workspaces/'+e.id;await resetLimits();
   await paidRow(e.id,'DOMAIN',{livemode:true});
   await db.billingCheckout.create({data:{id:require('node:crypto').randomUUID(),workspaceId:e.id,purchaserUserId:ids.outsider,product:'DOMAIN',priceId:process.env.PADDLE_PRICE_DOMAIN,environment:'production',customerId:pid('ctm'),transactionId:pid('txn')}});
   const before=calls.length;
   const r=await buy('outsider',ep,'DOMAIN');
   assert.equal(r.status,201,JSON.stringify(r.data));assert.match(r.data.transactionId,/^txn_[a-z0-9]{26}$/);assert.equal(r.data.environment,'sandbox');
   assert.ok(!calls.slice(before).some(c=>c[0]==='GET'&&/^\/transactions\/txn_/.test(c[1])),'the production checkout is never looked up with sandbox credentials');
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
   for(const env of [{PADDLE_WEBHOOK_SECRET:undefined},{PADDLE_CLIENT_TOKEN:undefined},{BILLING_LIVE_MODE:'true'}])await envWith(env,async()=>{
    assert.deepEqual(billingCodes(await errorsFor(dom.job.id)),['BILLING_ACTIVATION_INCOMPLETE'],'switched on, configuration incomplete '+JSON.stringify(env));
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
    assert.ok(calls.slice(before).every(c=>c[0]==='GET'),'changes nothing at Paddle');
    assert.ok(!JSON.stringify(r).includes(API_KEY)&&!JSON.stringify(r).includes(WHSEC),'no secrets');
    await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{const n=await good('staff','/platform/billing/activation-check');assert.equal(n.activation.state,'NOT_ACTIVATED');assert.match(n.consequence,/BILLING_NOT_ACTIVATED/);});
    await envWith({DOMAIN_DAILY_SEND_LIMIT:undefined},async()=>{const n=await good('staff','/platform/billing/activation-check');assert.equal(n.readyToActivate,false);assert.equal(n.activation.state,'ACTIVATION_INCOMPLETE');});
    await envWith({RESEND_DOMAIN_CAPACITY:undefined},async()=>{assert.equal((await good('staff','/platform/billing/activation-check')).readyToActivate,false,'unverified Resend capacity');});
    await envWith({PADDLE_ENVIRONMENT:'production'},async()=>{const n=await good('staff','/platform/billing/activation-check');assert.equal(n.readyToActivate,false,'environment and key disagree');assert.ok(n.checks.some(c=>!c.ok&&/PADDLE_ENVIRONMENT/.test(c.name)));});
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

  await t.test('B21 renewal grace: a late renewal notification keeps sending for up to 24 h; expiry, cancellation and failed payment do not',async()=>{
   const r=(await good('outsider','/workspaces','POST',{name:'Grace QA'})).workspace;
   const job=await fixture(r.id,ids.outsider);
   const row=await paidRow(r.id,'DOMAIN',{currentPeriodEnd:new Date(Date.now()+DAYMS)});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'normal renewal period');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()-3600000)}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'renewal notification 1 h late');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()-25*3600000)}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'],'expired: grace is bounded');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()-3600000),cancelAtPeriodEnd:true}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'],'cancelled at period end: no grace');
   await db.subscription.update({where:{id:row.id},data:{currentPeriodEnd:new Date(Date.now()+DAYMS),cancelAtPeriodEnd:false,status:'PAST_DUE'}});
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'],'failed payment: immediate');
   // Through Paddle as well: a period that just ended (renewal not yet reported) is applied with grace, and a failed renewal blocks.
   await db.subscription.delete({where:{id:row.id}});
   const tx=await bought('outsider','/workspaces/'+r.id,'DOMAIN'),s=pay(tx.id,{start:Date.now()-30*DAYMS-3600000,end:Date.now()-3600000});
   await notify(tx,'transaction.completed');
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),[],'stored period just ended, renewal pending');
   s.status='past_due';await notify(renewal(s,'past_due'),'transaction.payment_failed');
   assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED']);
  });

  await t.test('B22 checkout retries: one attempt at a time, one open transaction, Paddle consulted before notifications arrive',async()=>{
   const y=(await good('outsider','/workspaces','POST',{name:'Checkout retry QA'})).workspace,yp='/workspaces/'+y.id;await resetLimits();
   let active=0,peak=0,a,b;hook.beforeCreate=async()=>{active++;peak=Math.max(peak,active);await wait(200);active--;};
   try{[a,b]=await Promise.all([buy('outsider',yp,'DOMAIN'),buy('outsider',yp,'DOMAIN')]);}finally{delete hook.beforeCreate;}
   status(a,201);status(b,201);assert.equal(peak,1,'a double click never creates two transactions at once');
   const open=await db.billingCheckout.findMany({where:{workspaceId:y.id,status:'OPEN'}});assert.equal(open.length,1,'one open checkout');
   assert.deepEqual([a,b].map(r=>txns.get(r.data.transactionId).status).sort(),['canceled','ready'],'the earlier attempt was cancelled at Paddle');
   await bought('outsider',yp,'GOOGLE');assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{id:open[0].id}})).status,'OPEN','another plan leaves it open');
   // Paid at Paddle, notification not yet received: buying again is refused, and the subscription is recorded at once.
   const s=pay(open[0].transactionId);
   await resetLimits();status(await buy('outsider',yp,'DOMAIN'),409,'ALREADY_SUBSCRIBED','Paddle is consulted before the notification arrives');
   assert.equal((await rowOf(s)).status,'ACTIVE','recorded from Paddle at once');
   await envWith({PADDLE_WEBHOOK_SECRET:undefined},async()=>{await resetLimits();status(await buy('outsider',yp,'GOOGLE'),503,'BILLING_NOT_ACTIVATED','no checkout without the notification secret');});
   endSub(s);await notify(s,'subscription.canceled');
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

  await t.test('B24 earlier checkouts: unpaid ones are cancelled at Paddle and superseded; anything being paid blocks; unreadable state never cancels or creates',async()=>{
   const v=(await good('outsider','/workspaces','POST',{name:'Payment safety QA'})).workspace,vp='/workspaces/'+v.id;
   const count=(action,where={})=>db.billingAuditEvent.count({where:{workspaceId:v.id,action,...where}});
   async function scenario(name,{txnStatus='ready',withSub=false,cancelRefused=false,txnUnreadable=false,subsUnreadable=false,badTxn=false},expect){
    const tx=await bought('outsider',vp,'GOOGLE');tx.status=txnStatus;
    const s=withSub?pay(tx.id):null;if(s)tx.status=txnStatus;
    const inProgress0=await count('billing.checkout.payment_in_progress'),creates0=creates();
    Object.assign(hook,{cancelRefused,txnUnreadable,subsUnreadable,badTxn});
    let r;try{await resetLimits();r=await buy('outsider',vp,'GOOGLE');}finally{for(const k of ['cancelRefused','txnUnreadable','subsUnreadable','badTxn'])delete hook[k];}
    const cancelAttempts=calls.filter(c=>c[0]==='PATCH'&&c[1]==='/transactions/'+tx.id).length,row=await db.billingCheckout.findUniqueOrThrow({where:{transactionId:tx.id}});
    const superseded=await count('billing.checkout.superseded',{metadata:{path:['transactionId'],equals:tx.id}});
    if(expect==='IN_PROGRESS'){
     status(r,409,'PAYMENT_IN_PROGRESS',name);assert.match(r.data.message,/already being processed/);
     assert.equal(txns.get(tx.id).status,txnStatus,name+': unchanged at Paddle');assert.equal(row.status,'OPEN',name);
     assert.equal(creates(),creates0,name+': no new transaction');assert.equal(await count('billing.checkout.payment_in_progress'),inProgress0+1,name+': recorded');
    }else if(expect==='ALREADY'){status(r,409,'ALREADY_SUBSCRIBED',name);assert.equal(cancelAttempts,0);assert.equal(creates(),creates0);}
    else if(expect==='UNREADABLE'){status(r,503,'BILLING_PROVIDER_UNAVAILABLE',name);assert.equal(cancelAttempts,0,name+': never cancelled');assert.equal(creates(),creates0,name+': nothing created');assert.equal(row.status,'OPEN');}
    else if(expect==='SUPERSEDE'){status(r,201,undefined,name);assert.equal(cancelAttempts,1);assert.equal(txns.get(tx.id).status,'canceled');assert.equal(row.status,'CANCELED');assert.equal(superseded,1,name+': audited');assert.equal(creates(),creates0+1);}
    else if(expect==='ALREADY_CANCELED'){status(r,201,undefined,name);assert.equal(cancelAttempts,0,name+': nothing to cancel');assert.equal(row.status,'CANCELED');assert.equal(creates(),creates0+1);}
    else if(expect==='CANCEL_THEN_FAIL'){status(r,502,'CHECKOUT_UNAVAILABLE',name);assert.equal(row.status,'CANCELED');assert.equal(superseded,1,name+': the cancellation stays recorded');}
    // Leave nothing that blocks the next scenario.
    if(row.status==='OPEN')txns.get(tx.id).status='canceled';
    if(s){endSub(s);await notify(s,'subscription.canceled');}
    return r;
   }
   await scenario('draft transaction',{txnStatus:'draft'},'SUPERSEDE');
   await scenario('ready transaction',{txnStatus:'ready'},'SUPERSEDE');
   await scenario('already cancelled at Paddle',{txnStatus:'canceled'},'ALREADY_CANCELED');
   for(const st of ['paid','completed','billed','past_due','some_new_status'])await scenario('transaction '+st,{txnStatus:st},'IN_PROGRESS');
   await scenario('completed with its subscription already created',{txnStatus:'completed',withSub:true},'ALREADY');
   await scenario('transaction cannot be read',{txnUnreadable:true},'UNREADABLE');
   await scenario('subscriptions cannot be read',{subsUnreadable:true},'UNREADABLE');
   // A refusal raised just before the lease is released must be handled at once. The lease release is slowed down here so
   // the refusal always settles first (a bare `return inProgress(...)` inside try/finally produced an unhandled rejection).
   const unhandled=[],onUnhandled=e=>unhandled.push(String(e?.message||e));process.on('unhandledRejection',onUnhandled);
   const realLease=billing.checkoutLease;
   billing.checkoutLease=async function(w){const l=await realLease.call(this,w);return {...l,release:async()=>{await wait(300);await l.release();}};};
   try{
    await scenario('paid while the lease is released slowly',{txnStatus:'paid'},'IN_PROGRESS');
    // Paddle refuses to cancel (a payment got under way): nothing new is created, and the refusal is recorded.
    await scenario('cancel refused by Paddle',{cancelRefused:true},'IN_PROGRESS');
    assert.ok(await count('billing.checkout.payment_in_progress',{metadata:{path:['reason'],equals:'CANCEL_REFUSED'}}),'refusal recorded');
    await wait(50);
   }finally{billing.checkoutLease=realLease;process.off('unhandledRejection',onUnhandled);}
   assert.deepEqual(unhandled,[],'every refusal is handled before the lease is released');
   // A cancellation stays recorded even when the new transaction then fails.
   await scenario('superseded, then the new transaction fails',{badTxn:true},'CANCEL_THEN_FAIL');
   await resetLimits();
  });

  await t.test('B25 checkout concurrency: one attempt at a time, no transaction held during Paddle calls, crashed attempts expire, lists are paginated',async()=>{
   const q=(await good('outsider','/workspaces','POST',{name:'Checkout lease QA'})).workspace,qp='/workspaces/'+q.id;await resetLimits();
   const {checkoutTiming}=require('../dist/billing/billing.service');
   // While Paddle is being called, no database transaction is open (nothing sits "idle in transaction").
   const idle=[];let active=0,peak=0;
   hook.beforeCreate=async()=>{active++;peak=Math.max(peak,active);await wait(800);idle.push(Number((await db.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND xact_start IS NOT NULL AND now()-xact_start > interval '600 milliseconds' AND pid<>pg_backend_pid()`)[0].n));active--;};
   let results;
   try{results=await Promise.all([0,1,2].map(()=>buy('outsider',qp,'DOMAIN')));}finally{delete hook.beforeCreate;}
   assert.ok(results.every(r=>r.status===201),JSON.stringify(results.map(r=>r.status)));
   assert.equal(peak,1,'three tabs: never two transactions created at once');assert.deepEqual(idle,[0,0,0],'no transaction held open');
   const open=await db.billingCheckout.findMany({where:{workspaceId:q.id,status:'OPEN'}});assert.equal(open.length,1,'one open checkout');
   assert.equal(results.filter(r=>txns.get(r.data.transactionId).status==='ready').length,1,'the others were cancelled at Paddle');
   const key='billing-checkout-lease:'+q.id;
   assert.equal(await db.sendRateBucket.count({where:{key}}),0,'the lease is released');
   // A live lease held by another attempt: this one waits, then reports that checkout is already being opened.
   checkoutTiming.leaseWaitMs=600;await resetLimits();await db.sendRateBucket.create({data:{key,count:7,resetAt:new Date(Date.now()+60000)}});
   const creates0=creates();
   status(await buy('outsider',qp,'DOMAIN'),409,'CHECKOUT_IN_PROGRESS');assert.equal(creates(),creates0);
   // A crashed attempt's lease lapses and no longer blocks.
   await db.sendRateBucket.update({where:{key},data:{resetAt:new Date(Date.now()-1000)}});
   assert.equal((await buy('outsider',qp,'DOMAIN')).status,201,'expired lease');
   checkoutTiming.leaseWaitMs=25000;await resetLimits();
   // Subscription pagination: an active subscription of this workspace beyond the first page still blocks a duplicate purchase.
   const oc=await custOf(ids.outsider);hook.pageSize=25;
   const filler=Array.from({length:30},()=>makeSub(oc,'GOOGLE',{custom_data:{workspaceId:randomUUID(),product:'GOOGLE'}})),mine=makeSub(oc,'GOOGLE',{custom_data:{workspaceId:q.id,product:'GOOGLE'}});
   try{
    await resetLimits();status(await buy('outsider',qp,'GOOGLE'),409,'ALREADY_SUBSCRIBED','found on page 2');
    assert.ok(calls.some(c=>c[1].startsWith('/subscriptions?')&&c[1].includes('customer_id='+oc)&&c[1].includes('after=')),'the second page was read');
   }finally{delete hook.pageSize;for(const s of [...filler,mine])subs.delete(s.id);}
   // Public checkout: on sale with billed sending NOT activated (activation only governs sending); closed for everyone
   // only when the billing configuration is incomplete.
   await envWith({BILLING_SENDING_ACTIVATED:undefined},async()=>{
    await resetLimits();assert.match((await good('outsider',qp+'/billing/checkout','POST',{product:'GOOGLE',...ACCEPT})).transactionId,/^txn_/);
    assert.ok((await good('outsider','/billing/plans')).plans.some(p=>p.available===true),'plans shown as available');
   });
   await envWith({BILLING_SENDING_ACTIVATED:undefined,PADDLE_PRICE_DOMAIN:undefined},async()=>{
    await resetLimits();status(await buy('outsider',qp,'GOOGLE'),503,'BILLING_NOT_ACTIVATED','incomplete configuration');
    assert.ok((await good('outsider','/billing/plans')).plans.every(p=>p.available===false),'no plan shown as available');
   });
   await resetLimits();
  });
  // ---- Review round 4 ----

  await t.test('B26 company tiers re-checked; live Paddle readiness gates checkout; mispriced subscriptions still block; early access never sends',async()=>{
   // L-1: tab A is paying Company Standard while tab B asks for Company Unlimited.
   const co=await db.workspace.create({data:{name:'Tier race Co',slug:'tier-race-'+randomUUID().slice(0,8),kind:'COMPANY'}});
   const actor={userId:ids.cowner,workspaceId:co.id,kind:'COMPANY',role:'OWNER',canView:true,canManage:true};
   await resetLimits();const std=await billing.checkout(actor,{product:'COMPANY_STANDARD',...ACCEPT}),st=txns.get(std.transactionId);
   st.status='paid';const creates0=creates();
   await resetLimits();await assert.rejects(billing.checkout(actor,{product:'COMPANY_UNLIMITED',...ACCEPT}),e=>e.getResponse?.().code==='PAYMENT_IN_PROGRESS');
   assert.equal(creates(),creates0,'no second tier opened while the first is being paid');
   assert.ok(!calls.some(c=>c[0]==='PATCH'&&c[1]==='/transactions/'+st.id),'the payment in progress is not cancelled');
   // Once tab A's payment has completed (notification still pending), the other tier is refused as already subscribed.
   const s=pay(st.id);await resetLimits();
   await assert.rejects(billing.checkout(actor,{product:'COMPANY_UNLIMITED',...ACCEPT}),e=>e.getResponse?.().code==='ALREADY_SUBSCRIBED');
   endSub(s);await notify(s,'subscription.canceled');
   // L-4: checkout needs the live Paddle setup that lets a purchase grant access, not only the variables.
   const w=(await good('outsider','/workspaces','POST',{name:'Readiness QA'})).workspace,w2p='/workspaces/'+w.id;
   const notReady=async why=>{billing.checkoutReadyUntil.clear();await resetLimits();status(await buy('outsider',w2p,'DOMAIN'),503,'BILLING_NOT_READY',why);};
   const before=creates();
   try{
    for(const [settings,why] of [[[],'no notification destination'],[[{...SETTING,subscribed_events:[{name:'transaction.paid'}]}],'destination missing events'],[[{...SETTING,subscribed_events:SETTING.subscribed_events.filter(e=>e.name!=='transaction.payment_failed')}],'one event missing'],[[{...SETTING,active:false}],'destination inactive'],[[{...SETTING,destination:'https://other.example.test/hook'}],'destination elsewhere'],[[{...SETTING,type:'email'}],'not a URL destination']]){
     hook.settings=settings;await notReady(why);
    }
   }finally{delete hook.settings;}
   for(const [change,why] of [[p=>({...p,unit_price:{...p.unit_price,amount:'1'}}),'price amount differs'],[p=>({...p,unit_price:{...p.unit_price,currency_code:'EUR'}}),'currency differs'],[p=>({...p,billing_cycle:{interval:'year',frequency:1}}),'yearly'],[p=>({...p,billing_cycle:{interval:'month',frequency:3}}),'every 3 months'],[p=>({...p,trial_period:{interval:'day',frequency:14}}),'trial'],[p=>({...p,status:'archived'}),'archived']]){
    hook.price=change;try{await notReady(why);}finally{delete hook.price;}
   }
   assert.equal(creates(),before,'nothing created at Paddle while not ready');
   hook.settings=[{...SETTING,subscribed_events:SETTING.subscribed_events.map(e=>e.name)}];
   try{billing.checkoutReadyUntil.clear();await resetLimits();assert.equal((await buy('outsider',w2p,'DOMAIN')).status,201,'ready (events listed by name): checkout opens');}finally{delete hook.settings;}
   // L-5: a subscription whose price no longer matches the configuration still blocks buying the same plan again.
   const mis=makeSub(await custOf(ids.outsider),'DOMAIN',{custom_data:{workspaceId:w.id,product:'DOMAIN'}});mis.items[0].price={id:'pri_'+'r'.repeat(26)};
   try{await resetLimits();status(await buy('outsider',w2p,'DOMAIN'),409,'ALREADY_SUBSCRIBED','matched through its EmailGenZ product data');}finally{subs.delete(mis.id);}
   // M-C: a staff early-access grant is not a paid plan, so it never sends while billing is enforced.
   const job=await fixture(co.id,ids.cowner);
   await db.companyEntitlementGrant.create({data:{workspaceId:co.id,features:['company.sending'],grantedBy:ids.staff,reason:'QA early access',expiresAt:new Date(Date.now()+DAYMS)}});
   assert.ok(billingCodes(await errorsFor(job.job.id)).includes('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'),'early access alone cannot send');
   assert.deepEqual(await methodsOf(co.id),NONE);
   await resetLimits();
  });

  // ---------------------------------------------------------------------------------------------
  // B27 Company & Team purchase journey on production settings: the module is on for everyone (COMPANY_MODULE_ENABLED
  // unset), billed sending is not activated, the sending hold is on, and every signed-in customer may buy (Paddle
  // sandbox, no user list). The purchaser becomes Owner only when Paddle reports the Company plan paid.
  // ---------------------------------------------------------------------------------------------
  await t.test('B27 company purchase: visible to all, public sandbox checkout, Owner only after verified payment, roles, plan changes, failures and duplicates',async()=>{
   const who=['pown','padm','pcm','ped','pan','pout'];
   for(const a of who)await register(app,good,a,{email:'bc-'+a+'@example.test',password:pw,name:'QA '+a});
   for(const a of who)ids[a]=await userId('bc-'+a+'@example.test');
   const prod=fn=>envWith({BILLING_SENDING_ACTIVATED:undefined,COMPANY_MODULE_ENABLED:undefined,CAMPAIGN_SENDING_SUSPENDED:'true',BILLING_PILOT_USER_IDS:undefined},fn);
   const purchase=(actor,product,name='Pilot Co',extra=ACCEPT)=>request(actor,'/company/purchase','POST',{product,name,postalAddress:'1 Main Street, Springfield',...extra});
   const pendingOf=u=>db.companyPurchase.findMany({where:{purchaserUserId:u,status:'PENDING'}});
   await prod(async()=>{
    // 1. Company & Team is visible to every signed-in user, and plans are on sale to all of them (no user list).
    for(const a of ['pout','owner','pown']){const c=await good(a,'/company/context');assert.equal(c.enabled,true,a);assert.equal(c.canCreateDirectly,false,a);assert.equal(c.onSale,true,a);}
    assert.equal((await request('anon','/company/context')).status,401);
    for(const a of ['pout','pown'])status(await request(a,'/company','POST',{name:'Free Co'}),409,'COMPANY_PURCHASE_REQUIRED','no company without a confirmed payment');
    await resetLimits();
    status(await purchase('pown','DOMAIN'),400,'PLAN_INVALID');
    // An incomplete or mixed configuration closes checkout for everyone (sandbox and production never mix).
    for(const env of [{PADDLE_ENVIRONMENT:'production'},{BILLING_LIVE_MODE:'true'},{PADDLE_WEBHOOK_SECRET:undefined},{PADDLE_CLIENT_TOKEN:undefined},{PADDLE_CLIENT_TOKEN:LIVE.PADDLE_CLIENT_TOKEN},{BILLING_ENABLED:undefined},{PADDLE_PRICE_COMPANY_STANDARD:undefined},{COMPANY_MONTHLY_SEND_LIMIT:undefined},{PADDLE_API_KEY:undefined},{...LIVE,BILLING_LIVE_MODE:undefined}])
     for(const a of ['pout','pown'])await envWith(env,async()=>{status(await purchase(a,'COMPANY_STANDARD'),503,undefined,a+' '+JSON.stringify(env));assert.equal((await good(a,'/company/context')).onSale,false);});
    // Legal terms: refused before anything is created.
    status(await purchase('pown','COMPANY_STANDARD','Pilot Co',{}),400,undefined,'terms not accepted');
    status(await purchase('pown','COMPANY_STANDARD','Pilot Co',{acceptTerms:true,legalVersion:'2020-01-01'}),409,undefined,'stale terms');
    assert.equal((await pendingOf(ids.pout)).length+(await pendingOf(ids.pown)).length,0,'refused purchases leave nothing behind');
    // Individual plans: open to every customer too. A list of user IDs (the retired pilot setting) changes nothing.
    const pws=(await good('pown','/workspaces','POST',{name:'Buyer QA'})).workspace,nws=(await good('pout','/workspaces','POST',{name:'Ordinary QA'})).workspace;
    await envWith({BILLING_PILOT_USER_IDS:ids.pown},async()=>{
     assert.equal((await good('pown','/workspaces/'+pws.id+'/billing')).onSale,true);assert.equal((await good('pout','/workspaces/'+nws.id+'/billing')).onSale,true,'an unlisted customer');
     await resetLimits();assert.match((await good('pout','/workspaces/'+nws.id+'/billing/checkout','POST',{product:'DOMAIN',...ACCEPT})).transactionId,/^txn_/);
    });
    assert.deepEqual((await good('pout','/billing/plans')).plans.filter(p=>p.available).map(p=>p.product).sort(),['COMPANY_STANDARD','COMPANY_UNLIMITED','DOMAIN','GOOGLE'],'the four plans are on sale; Managed is not');
    // List prices are package information only: shown with no payment provider configured, and they never open checkout.
    await envWith({BILLING_ENABLED:undefined,PADDLE_API_KEY:undefined},async()=>{
     const cat=(await good('pout','/billing/plans')).plans;
     assert.deepEqual(Object.fromEntries(cat.map(p=>[p.product,p.listAmount])),{GOOGLE:1000,DOMAIN:2000,MANAGED:null,COMPANY_STANDARD:5000,COMPANY_UNLIMITED:10000});
     assert.ok(cat.every(p=>p.available===false),'billing off: nothing purchasable');
     assert.equal((await good('pout','/company/context')).onSale,false);
     await resetLimits();status(await purchase('pout','COMPANY_STANDARD'),503,undefined,'no provider: no company purchase');
    });
    assert.equal((await pendingOf(ids.pout)).length,0,'nothing left behind');

    // 2. Purchase: a pending company with no members; a repeated attempt replaces the unpaid transaction.
    await resetLimits();
    const first=await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Pilot Co',postalAddress:'1 Main Street, Springfield',...ACCEPT});
    assert.match(first.transactionId,/^txn_/);assert.equal(first.environment,'sandbox');assert.equal(first.clientToken,CLIENT);
    const [pend]=await pendingOf(ids.pown),coId=pend.workspaceId,pc='/company/'+coId;
    assert.equal(first.companyId,coId);
    assert.equal(await db.membership.count({where:{workspaceId:coId}}),0,'no Owner before payment');
    const made=lastCall('POST','/transactions'),ck=await db.billingCheckout.findUniqueOrThrow({where:{transactionId:first.transactionId}});
    assert.deepEqual(made.custom_data,{checkoutId:ck.id,workspaceId:coId,product:'COMPANY_STANDARD',purchasedBy:ids.pown});assert.deepEqual(made.items,[{price_id:PRICES.COMPANY_STANDARD,quantity:1}]);
    assert.equal(ck.purchaserUserId,ids.pown);assert.equal(ck.customerId,await custOf(ids.pown));
    assert.ok(await db.legalAcceptance.findFirst({where:{userId:ids.pown,context:'CHECKOUT',version:LEGAL_VERSION}}),'acceptance recorded at checkout');
    let ctx=await good('pown','/company/context');assert.deepEqual(ctx.companies,[]);assert.deepEqual(ctx.pending.map(p=>[p.id,p.name,p.product]),[[coId,'Pilot Co','COMPANY_STANDARD']]);
    for(const a of ['pown','pout'])status(await request(a,pc),404,undefined,'a pending company is not open to anyone');
    status(await request('pown',pc+'/billing'),404);
    assert.equal((await good('pout','/company/context')).pending.length,0,'nobody else sees it');
    await resetLimits();const again=await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Pilot Co',...ACCEPT});
    assert.notEqual(again.transactionId,first.transactionId);assert.equal(txns.get(first.transactionId).status,'canceled','same plan again: the unpaid transaction is cancelled at Paddle and replaced');
    await resetLimits();const other=await good('pown','/company/purchase','POST',{product:'COMPANY_UNLIMITED',name:'Pilot Company',...ACCEPT});assert.equal(txns.get(again.transactionId).status,'canceled');
    assert.equal((await pendingOf(ids.pown)).length,1,'one pending company per purchaser');assert.equal((await pendingOf(ids.pown))[0].product,'COMPANY_UNLIMITED');assert.equal(other.companyId,coId);
    assert.equal((await db.workspace.findUniqueOrThrow({where:{id:coId}})).name,'Pilot Company');
    await resetLimits();const latest=txns.get((await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Pilot Co',...ACCEPT})).transactionId);

    // 3. A failed first payment: Paddle creates no subscription; nobody becomes Owner. A subscription recorded for another
    // purchaser never makes them Owner.
    await notify(latest,'transaction.payment_failed');
    assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:coId,action:'billing.payment.failed'}}));
    assert.equal((await db.companyPurchase.findUniqueOrThrow({where:{workspaceId:coId}})).status,'PENDING');assert.equal(await db.membership.count({where:{workspaceId:coId}}),0);
    const poutCust=await custOf(ids.pout);
    const xs=makeSub(poutCust,'COMPANY_STANDARD',{custom_data:{workspaceId:coId,product:'COMPANY_STANDARD',purchasedBy:ids.pout}});
    const xck=await db.billingCheckout.create({data:{workspaceId:coId,purchaserUserId:ids.pout,product:'COMPANY_STANDARD',priceId:PRICES.COMPANY_STANDARD,environment:'sandbox',customerId:poutCust,transactionId:pid('txn'),subscriptionId:xs.id,status:'COMPLETED'}});
    await db.$transaction(tx=>billing.apply(tx,structuredClone(xs),xck,{reason:'qa-other-purchaser',fetchedAt:new Date()}));
    assert.equal(await db.membership.count({where:{workspaceId:coId}}),0,'purchaser mismatch: nobody becomes Owner');
    assert.equal((await db.billingAuditEvent.findFirstOrThrow({where:{workspaceId:coId,action:'company.purchase.not_activated'}})).metadata.reason,'PURCHASER_MISMATCH');
    endSub(xs);await db.$transaction(tx=>billing.apply(tx,structuredClone(xs),xck,{reason:'qa-other-purchaser',fetchedAt:new Date()}));

    // 4. Payment confirmed by a verified notification: the purchaser becomes Owner, exactly once.
    const forged=JSON.stringify({event_id:pid('evt'),event_type:'transaction.completed',data:{id:latest.id}});
    assert.equal((await post(forged,{'Paddle-Signature':'ts=1;h1='+'0'.repeat(64)})).status,400,'unsigned notifications are refused');
    const s=pay(latest.id),paidId=pid('evt');
    await notify(latest,'transaction.completed',{id:paidId});
    for(let i=0;i<2;i++)assert.deepEqual((await notify(latest,'transaction.completed',{id:paidId})).data,{received:true,duplicate:true});
    await notify(s,'subscription.created');await notify(s,'subscription.activated');
    const members=await db.membership.findMany({where:{workspaceId:coId}});
    assert.deepEqual(members.map(m=>[m.userId,m.role,m.status]),[[ids.pown,'OWNER','ACTIVE']],'the purchaser is the only member and the Owner');
    assert.equal(await db.auditEvent.count({where:{workspaceId:coId,action:'company.created'}}),1);assert.equal(await db.billingAuditEvent.count({where:{workspaceId:coId,action:'company.purchase.activated'}}),1);
    assert.equal((await db.companyPurchase.findUniqueOrThrow({where:{workspaceId:coId}})).status,'ACTIVATED');
    ctx=await good('pown','/company/context');assert.deepEqual(ctx.pending,[]);
    const mine=ctx.companies.find(c=>c.id===coId);assert.equal(mine.role,'OWNER');assert.equal(mine.access.active,true);assert.equal(mine.access.source,'PLAN');
    const ob=await good('pown',pc+'/billing');assert.equal(ob.canManage,true);assert.equal(ob.entitlements.company.tier,'COMPANY_STANDARD');
    const sumRow=ob.subscriptions.find(x=>x.product==='COMPANY_STANDARD'&&x.status==='ACTIVE');assert.equal(sumRow.paid,true);assert.deepEqual(sumRow.actions,['CANCEL','CHANGE_TO_COMPANY_UNLIMITED']);
    await resetLimits();assert.match((await good('pown',pc+'/billing/portal','POST')).url,/^https:\/\/customer-portal\.paddle\.com\//);
    status(await buy('pown',pc,'COMPANY_UNLIMITED'),409,'ALREADY_SUBSCRIBED','tier changes use Change plan');
    status(await request('pout','/company/purchases/'+coId+'/refresh','POST'),404);
    const rowId=(await rowOf(s)).id;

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
    for(const [a,route,method,code] of [['padm','/billing/checkout','POST','BILLING_OWNER_REQUIRED'],['padm','/billing/portal','POST','BILLING_OWNER_REQUIRED'],['padm','/billing/sync','POST','BILLING_OWNER_REQUIRED'],['padm','/billing/cancel','POST','BILLING_OWNER_REQUIRED'],['padm','/billing/change-plan','POST','BILLING_OWNER_REQUIRED'],['pcm','/billing','GET','BILLING_VIEW_NOT_ALLOWED'],['ped','/billing','GET','BILLING_VIEW_NOT_ALLOWED'],['pan','/billing','GET','BILLING_VIEW_NOT_ALLOWED'],['pan','/billing/checkout','POST','BILLING_OWNER_REQUIRED']])
     status(await request(a,pc+route,method,method==='POST'?{product:'COMPANY_UNLIMITED',subscriptionId:rowId,...ACCEPT}:undefined),403,code,a+' '+route);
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

    // 7. Upgrade and downgrade from EmailGenZ (Change plan): previewed, charged as Paddle prorates; limits follow; members are kept.
    const tier=async()=>(await good('pown',pc+'/billing')).entitlements.company;
    const change=(product,preview)=>good('pown',pc+'/billing/change-plan','POST',{subscriptionId:rowId,product,...(preview?{preview:true}:{})});
    await resetLimits();
    const pv=await change('COMPANY_UNLIMITED',true);
    assert.deepEqual(pv,{preview:true,product:'COMPANY_UNLIMITED',upgrade:true,currency:'usd',chargeNow:2500,nextAmount:10000,nextBilledAt:s.next_billed_at});
    assert.equal(lastCall('PATCH','/subscriptions/'+s.id+'/preview').proration_billing_mode,'prorated_immediately');
    assert.equal((await tier()).tier,'COMPANY_STANDARD','a preview changes nothing');
    assert.deepEqual(await change('COMPANY_UNLIMITED'),{preview:false,product:'COMPANY_UNLIMITED',upgrade:true});
    const up=lastCall('PATCH','/subscriptions/'+s.id);assert.equal(up.proration_billing_mode,'prorated_immediately');assert.deepEqual(up.items,[{price_id:PRICES.COMPANY_UNLIMITED,quantity:1}]);
    assert.deepEqual(up.custom_data,{...latest.custom_data,product:'COMPANY_UNLIMITED'},'our checkout reference is kept');
    assert.deepEqual(await tier(),{active:true,tier:'COMPANY_UNLIMITED',memberLimit:null,subscriptionId:(await tier()).subscriptionId});
    const dpv=await change('COMPANY_STANDARD',true);assert.equal(dpv.upgrade,false);assert.equal(dpv.chargeNow,0);assert.equal(dpv.nextAmount,5000);
    await change('COMPANY_STANDARD');assert.equal(lastCall('PATCH','/subscriptions/'+s.id).proration_billing_mode,'prorated_next_billing_period');
    assert.equal((await tier()).tier,'COMPANY_STANDARD');assert.equal((await tier()).memberLimit,10);
    assert.equal(await db.membership.count({where:{workspaceId:coId,status:'ACTIVE'}}),5,'downgrade keeps members');
    assert.equal(await db.billingAuditEvent.count({where:{workspaceId:coId,action:'billing.subscription.plan_changed'}}),2);

    // 8. Failed renewal payment locks company features at once; recovery restores them; the Owner stays Owner.
    s.status='past_due';const f=renewal(s,'past_due');await notify(f,'transaction.payment_failed');
    assert.equal((await good('pown','/company/context')).companies.find(c=>c.id===coId).access.active,false);
    status(await invite('pown','bc-pout@example.test','ANALYST'),403,'COMPANY_PLAN_REQUIRED');
    assert.ok((await errorsFor(job.job.id)).includes('COMPANY_PLAN_REQUIRED'));
    assert.equal((await db.membership.findFirstOrThrow({where:{workspaceId:coId,userId:ids.pown}})).role,'OWNER');
    await resetLimits();status(await request('pown',pc+'/billing/change-plan','POST',{subscriptionId:rowId,product:'COMPANY_UNLIMITED'}),409,'PLAN_CHANGE_NOT_ALLOWED','past due: no plan change');
    s.status='active';f.status='completed';await notify(f,'transaction.completed');
    assert.equal((await good('pown','/company/context')).companies.find(c=>c.id===coId).access.active,true);

    // 9. Cancellation: at period end keeps access until the paid-through date; ended removes it; the Owner can buy again.
    await resetLimits();assert.equal((await good('pown',pc+'/billing/cancel','POST',{subscriptionId:rowId})).cancelAtPeriodEnd,true);
    assert.equal((await tier()).active,true,'cancel at period end: access until the paid-through date');
    endSub(s);await notify(s,'subscription.canceled');
    assert.equal((await tier()).active,false);assert.ok((await errorsFor(job.job.id)).includes('COMPANY_PLAN_REQUIRED'));
    assert.equal((await db.membership.findFirstOrThrow({where:{workspaceId:coId,userId:ids.pown}})).role,'OWNER','the company and its Owner remain');
    await resetLimits();assert.match((await good('pown',pc+'/billing/checkout','POST',{product:'COMPANY_STANDARD',...ACCEPT})).transactionId,/^txn_/);

    // 10. A sandbox payment confirmed while production is configured makes nobody Owner; Refresh in the sandbox completes it.
    await resetLimits();await good('pown','/company/purchase','POST',{product:'COMPANY_UNLIMITED',name:'Second Co',...ACCEPT});
    const [p2]=await pendingOf(ids.pown),c2=p2.workspaceId,t2=await openTxn(c2,'COMPANY_UNLIMITED'),s2=pay(t2.id);
    await envWith(LIVE,async()=>{
     await notify(t2,'transaction.completed');
     assert.equal(await db.membership.count({where:{workspaceId:c2}}),0,'sandbox payment under production settings: no Owner');
     assert.ok(await ignored(s2,'UNKNOWN_CHECKOUT'),'a sandbox checkout is not honoured in production');
     assert.equal(await db.subscription.count({where:{billingSubscriptionId:s2.id}}),0);
    });
    status(await request('pout','/company/purchases/'+c2+'/refresh','POST'),404,undefined,'only the purchaser refreshes');
    await resetLimits();assert.equal((await good('pown','/company/purchases/'+c2+'/refresh','POST')).status,'ACTIVATED');
    assert.deepEqual((await db.membership.findMany({where:{workspaceId:c2}})).map(m=>[m.userId,m.role]),[[ids.pown,'OWNER']]);

    // 11. Sandbox subscriptions count the same for every customer while billing runs in the sandbox, and for nobody once
    // production is configured (or with no usable setup).
    const plain=await db.workspace.create({data:{name:'Ordinary Co',slug:'co-'+randomUUID().slice(0,12),kind:'COMPANY',members:{create:{userId:ids.pout,role:'OWNER'}}}});
    await paidRow(plain.id,'COMPANY_STANDARD');
    assert.equal((await good('pout','/company/context')).companies.find(c=>c.id===plain.id).access.active,true,'sandbox: sandbox rows count');
    for(const env of [LIVE,{...LIVE,BILLING_LIVE_MODE:undefined},{PADDLE_API_KEY:undefined},{BILLING_LIVE_MODE:'true'}])await envWith(env,async()=>{
     const t=JSON.stringify(env);
     assert.equal((await good('pout','/company/context')).companies.find(c=>c.id===plain.id).access.active,false,t+' sandbox rows grant nothing');
     assert.equal((await good('pown','/company/context')).companies.find(c=>c.id===c2).access.active,false,t);
     assert.deepEqual(await methodsOf(plain.id),NONE,t);
    });

    // 12a. Two different paid subscriptions confirmed at the same moment still make exactly one Owner: the first
    // transaction is held open while the second reads the purchase as PENDING and then waits on its row.
    await resetLimits();await good('pown','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Third Co',...ACCEPT});
    const [p3]=await pendingOf(ids.pown),c3=p3.workspaceId,c3cust=await custOf(ids.pown),m3={workspaceId:c3,product:'COMPANY_STANDARD',purchasedBy:ids.pown};
    const twin=async()=>{const x=makeSub(c3cust,'COMPANY_STANDARD',{custom_data:m3});return [structuredClone(x),await db.billingCheckout.create({data:{workspaceId:c3,purchaserUserId:ids.pown,product:'COMPANY_STANDARD',priceId:PRICES.COMPANY_STANDARD,environment:'sandbox',customerId:c3cust,transactionId:pid('txn'),subscriptionId:x.id,status:'COMPLETED'}})];};
    const [sa,ca]=await twin(),[sb,cb]=await twin();
    const raceA=db.$transaction(async tx=>{await billing.apply(tx,sa,ca,{reason:'race-a',fetchedAt:new Date()});await wait(1500);},{timeout:20000});
    await wait(300);
    const raceB=db.$transaction(async tx=>{await billing.apply(tx,sb,cb,{reason:'race-b',fetchedAt:new Date()});},{timeout:20000});
    await Promise.all([raceA,raceB]);
    assert.deepEqual((await db.membership.findMany({where:{workspaceId:c3}})).map(m=>[m.userId,m.role]),[[ids.pown,'OWNER']]);
    assert.equal(await db.auditEvent.count({where:{workspaceId:c3,action:'company.created'}}),1,'activated exactly once');
    assert.equal(await db.billingAuditEvent.count({where:{workspaceId:c3,action:'company.purchase.activated'}}),1);

    // 12. The emergency switch still turns the whole module off.
    await envWith({COMPANY_MODULE_ENABLED:'false'},async()=>{assert.equal((await good('pown','/company/context')).enabled,false);await resetLimits();status(await purchase('pown','COMPANY_STANDARD'),503,'COMPANY_MODULE_DISABLED');status(await request('pown',pc),503,'COMPANY_MODULE_DISABLED');});
   });
   await resetLimits();
  });

  // ---- Paddle-specific ----

  await t.test('B28 notifications: unknown event types are stored as processed; malformed ones refused; only IDs are kept',async()=>{
   const unk=await deliver('customer.updated',{id:pid('ctm'),email:'someone@example.test'});
   assert.equal(unk.status,200);assert.deepEqual(unk.data,{received:true});
   const row=await db.billingNotification.findUniqueOrThrow({where:{id:unk.id}});
   assert.ok(row.processedAt,'stored as already processed');assert.equal(row.attempts,0);assert.equal(row.subscriptionId,null);assert.equal(row.transactionId,null);assert.equal(row.eventType,'customer.updated');
   assert.deepEqual((await deliver('customer.updated',{id:pid('ctm')},{id:unk.id})).data,{received:true,duplicate:true});
   const n0=await db.billingNotification.count();
   for(const [raw,why] of [['not json','not JSON'],[JSON.stringify({event_id:'evt_1',event_type:'subscription.updated',data:{}}),'malformed event id'],[JSON.stringify({event_id:pid('evt'),data:{}}),'no event type'],[JSON.stringify({event_id:pid('evt'),event_type:'x'.repeat(81),data:{}}),'event type too long']])
    assert.equal((await post(raw,{'Paddle-Signature':sign(raw)})).status,400,why);
   assert.equal(await db.billingNotification.count(),n0,'nothing stored');
   // A subscription that did not come from one of our checkouts: stored, processed, grants nothing.
   const s=makeSub(pid('ctm'),'DOMAIN',{custom_data:{workspaceId:ws.id,product:'DOMAIN'}});
   const n=await notify(s,'subscription.created'),stored=await db.billingNotification.findUniqueOrThrow({where:{id:n.id}});
   assert.equal(stored.subscriptionId,s.id);assert.ok(stored.processedAt);assert.equal(await db.subscription.count({where:{billingSubscriptionId:s.id}}),0);assert.ok(await ignored(s,'UNKNOWN_CHECKOUT'));
   assert.deepEqual(Object.keys(stored).sort(),['acknowledgedAt','acknowledgedBy','attempts','eventType','failedAt','id','lastError','nextAttemptAt','processedAt','receivedAt','subscriptionId','transactionId'],'only IDs and processing state');
   await envWith({PADDLE_WEBHOOK_SECRET:undefined},async()=>assert.equal((await deliver('subscription.updated',s,{settled:false})).status,503,'no secret configured: refused'));
   subs.delete(s.id);
  });

  await t.test('B29 processing failures retry with backoff, then are marked failed, audited and reported by readiness',async()=>{
   const {NOTIFICATION_MAX_ATTEMPTS,notificationBackoffMs}=require('../dist/billing/billing.service');
   assert.equal(NOTIFICATION_MAX_ATTEMPTS,12);assert.equal(notificationBackoffMs(1),30000);assert.equal(notificationBackoffMs(2),60000);assert.equal(notificationBackoffMs(20),3600000);
   const s=makeSub(pid('ctm'),'DOMAIN');hook.subFails=s.id;
   const due=id=>db.billingNotification.update({where:{id},data:{nextAttemptAt:new Date(Date.now()-1000)}}),read=id=>db.billingNotification.findUniqueOrThrow({where:{id}});
   try{
    const t0=Date.now(),n=await notify(s);assert.equal(n.status,200,'answered at once although processing fails');
    let row=await read(n.id);
    assert.equal(row.attempts,1);assert.equal(row.processedAt,null);assert.equal(row.failedAt,null);assert.equal(row.lastError,'PADDLE_500_internal_error');
    assert.ok(row.nextAttemptAt.getTime()>=t0+25000&&row.nextAttemptAt.getTime()<=Date.now()+35000,'retried after the backoff: '+row.nextAttemptAt.toISOString());
    await settle();assert.equal((await read(n.id)).attempts,1,'not retried before its time');
    await db.billingNotification.update({where:{id:n.id},data:{attempts:NOTIFICATION_MAX_ATTEMPTS-2}});await due(n.id);await settle();
    row=await read(n.id);assert.equal(row.attempts,NOTIFICATION_MAX_ATTEMPTS-1);assert.equal(row.failedAt,null,'still retrying');
    assert.equal(await db.billingAuditEvent.count({where:{action:'billing.notification.failed',providerEventId:n.id}}),0);
    await due(n.id);await settle();
    row=await read(n.id);assert.equal(row.attempts,NOTIFICATION_MAX_ATTEMPTS);assert.ok(row.failedAt,'marked failed');
    const audit=await db.billingAuditEvent.findFirstOrThrow({where:{action:'billing.notification.failed',providerEventId:n.id}});
    assert.equal(audit.metadata.subscriptionId,s.id);assert.equal(audit.metadata.error,'PADDLE_500_internal_error');
    await due(n.id);await settle();assert.equal((await read(n.id)).attempts,NOTIFICATION_MAX_ATTEMPTS,'a failed notification is not retried');
    await envWith({PLATFORM_ADMIN_USER_IDS:ids.staff},async()=>{
     const r=await good('staff','/platform/billing/readiness');
     assert.equal(r.paddle.notifications.failed,1);assert.equal(r.ready,false);
     assert.ok(r.blockers.some(b=>/^1 Paddle notification\(s\) failed processing after 12 attempts and are not resolved/.test(b)),JSON.stringify(r.blockers));
     // Age never clears a failure: a month later it still blocks.
     await db.billingNotification.update({where:{id:n.id},data:{failedAt:new Date(Date.now()-30*DAYMS)}});
     assert.equal((await good('staff','/platform/billing/readiness')).paddle.notifications.failed,1,'an old unrepaired failure still blocks');
     // Repaired by a later successful read from Paddle: a failure on a subscription synced after it stops counting.
     const ws=(await good('outsider','/workspaces','POST',{name:'Notification repair QA'})).workspace;
     const row=await paidRow(ws.id,'DOMAIN',{syncedAt:new Date(Date.now()-2*3600000)});
     const ck=await db.billingCheckout.create({data:{id:randomUUID(),workspaceId:ws.id,purchaserUserId:ids.outsider,product:'DOMAIN',priceId:process.env.PADDLE_PRICE_DOMAIN,environment:'sandbox',customerId:pid('ctm'),transactionId:pid('txn'),subscriptionId:row.billingSubscriptionId,status:'COMPLETED'}});
     const bySub=pid('evt'),byTxn=pid('evt'),hour=new Date(Date.now()-3600000);
     await db.billingNotification.create({data:{id:bySub,eventType:'subscription.updated',subscriptionId:row.billingSubscriptionId,attempts:12,failedAt:hour,lastError:'PADDLE_500'}});
     await db.billingNotification.create({data:{id:byTxn,eventType:'transaction.completed',transactionId:ck.transactionId,attempts:12,failedAt:hour,lastError:'PADDLE_500'}});
     const listed=async()=>(await good('staff','/platform/billing/notifications/failed')).notifications.map(x=>x.id).sort();
     assert.deepEqual(await listed(),[n.id,bySub,byTxn].sort(),'the subscription was last synced before the failures');
     await db.subscription.update({where:{id:row.id},data:{syncedAt:new Date()}});
     assert.deepEqual(await listed(),[n.id],'a later successful sync resolves failures on that subscription, found directly or through its transaction');
     // Staff acknowledgement: staff only, origin-protected, a reason, once; audited; nothing deleted.
     const ack='/platform/billing/notifications/'+n.id+'/acknowledge';
     status(await request('owner',ack,'POST',{reason:'Checked in the Paddle dashboard.'}),403,'PLATFORM_ADMIN_REQUIRED');
     status(await request('staff',ack,'POST',{reason:'short'}),400,'REASON_REQUIRED');
     status(await request('staff','/platform/billing/notifications/'+pid('evt')+'/acknowledge','POST',{reason:'Checked in the Paddle dashboard.'}),404,'NOTIFICATION_NOT_FOUND');
     status(await request('staff','/platform/billing/notifications/evt_bad/acknowledge','POST',{reason:'Checked in the Paddle dashboard.'}),404,'NOTIFICATION_NOT_FOUND');
     const forged=await request('staff',ack,'POST',{reason:'Checked in the Paddle dashboard.'},{Origin:'https://evil.example'});assert.equal(forged.status,403,'cross-origin acknowledgement refused');
     assert.equal((await read(n.id)).acknowledgedAt,null);
     const done=await good('staff',ack,'POST',{reason:'Subscription belongs to no EmailGenZ checkout; checked in the Paddle dashboard.'});assert.equal(done.id,n.id);
     status(await request('staff',ack,'POST',{reason:'Checked in the Paddle dashboard again.'}),409,'ALREADY_ACKNOWLEDGED');
     const kept=await read(n.id);assert.ok(kept.failedAt&&kept.acknowledgedAt,'the failed row is kept');assert.equal(kept.acknowledgedBy,ids.staff);
     const note=await db.billingAuditEvent.findFirstOrThrow({where:{action:'billing.notification.acknowledged',providerEventId:n.id}});
     assert.equal(note.actorUserId,ids.staff);assert.match(note.metadata.reason,/no EmailGenZ checkout/);
     assert.equal(await db.billingAuditEvent.count({where:{action:'billing.notification.failed',providerEventId:n.id}}),1,'the failure stays in the audit log');
     const after=await good('staff','/platform/billing/readiness');assert.equal(after.paddle.notifications.failed,0);
     assert.ok(!after.blockers.some(b=>/notification\(s\) failed/.test(b)));
    });
   }finally{delete hook.subFails;subs.delete(s.id);await db.billingNotification.deleteMany({where:{failedAt:{not:null}}});}
  });

  await t.test('B30 ownership comes from our checkout record: another customer\'s checkout, a transaction that did not create the subscription and forged custom data grant nothing',async()=>{
   const o=(await good('owner','/workspaces','POST',{name:'Ownership QA'})).workspace,op='/workspaces/'+o.id;
   const ox=(await good('outsider','/workspaces','POST',{name:'Ownership other QA'})).workspace,oxp='/workspaces/'+ox.id;
   const mine=await bought('owner',op,'DOMAIN'),theirs=await bought('outsider',oxp,'DOMAIN');
   const ckMine=await db.billingCheckout.findUniqueOrThrow({where:{transactionId:mine.id}}),ckTheirs=await db.billingCheckout.findUniqueOrThrow({where:{transactionId:theirs.id}});
   // 1. The owner's Paddle customer, with custom_data naming the outsider's checkout.
   const s1=makeSub(mine.customer_id,'DOMAIN',{custom_data:{checkoutId:ckTheirs.id,workspaceId:ox.id,product:'DOMAIN',purchasedBy:ids.outsider}});
   await notify(s1,'subscription.created');
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:s1.id}}),0);assert.ok(await ignored(s1,'UNKNOWN_CHECKOUT'),'another customer\'s checkout');
   assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{id:ckTheirs.id}})).subscriptionId,null,'the foreign checkout is not linked');
   // 2. The right customer and checkout, but the checkout's transaction did not create this subscription.
   const s2=makeSub(mine.customer_id,'DOMAIN',{custom_data:{checkoutId:ckMine.id,workspaceId:o.id,product:'DOMAIN',purchasedBy:ids.owner}});
   await notify(s2,'subscription.created');
   assert.equal(await db.subscription.count({where:{billingSubscriptionId:s2.id}}),0);assert.ok(await ignored(s2,'UNKNOWN_CHECKOUT'),'transaction did not create it');
   assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{id:ckMine.id}})).subscriptionId,null);
   // 3. Not a checkout id at all.
   const s3=makeSub(mine.customer_id,'DOMAIN',{custom_data:{checkoutId:'not-a-uuid',workspaceId:o.id}});await notify(s3,'subscription.created');assert.ok(await ignored(s3,'UNKNOWN_CHECKOUT'));
   // 4. A real payment whose custom_data names another workspace and purchaser: credited to the checkout's own workspace.
   const s4=pay(mine.id);Object.assign(s4.custom_data,{workspaceId:ox.id,purchasedBy:ids.outsider});
   await notify(mine,'transaction.completed');
   const row=await rowOf(s4);assert.equal(row.workspaceId,o.id);assert.equal(row.purchasedByUserId,ids.owner);
   assert.equal((await methodsOf(ox.id)).DOMAIN,false,'never redirected');assert.equal((await methodsOf(o.id)).DOMAIN,true);
   // 5. A linked subscription cannot be moved to another checkout later.
   s4.custom_data.checkoutId=ckTheirs.id;s4.customer_id=theirs.customer_id;await notify(s4);
   assert.equal((await rowOf(s4)).workspaceId,o.id);assert.equal((await db.billingCheckout.findUniqueOrThrow({where:{id:ckTheirs.id}})).subscriptionId,null);
   assert.equal((await methodsOf(o.id)).DOMAIN,false,'a customer change on a linked subscription revokes it');assert.ok(await ignored(s4,'CUSTOMER_MISMATCH'));
   for(const x of [s1,s2,s3])subs.delete(x.id);
  });

  await t.test('B31 plan changes: preview amounts, upgrades charged now, downgrades from the next bill, refusals, member limit',async()=>{
   const pc=(await good('owner','/workspaces','POST',{name:'Plan change QA'})).workspace,pp='/workspaces/'+pc.id;
   const tx=await bought('owner',pp,'GOOGLE'),s=pay(tx.id);await notify(tx,'transaction.completed');
   const row=await rowOf(s),change=(body)=>request('owner',pp+'/billing/change-plan','POST',{subscriptionId:row.id,...body});
   assert.deepEqual((await good('owner',pp+'/billing')).subscriptions.find(x=>x.id===row.id).actions,['CANCEL','CHANGE_TO_DOMAIN']);
   await resetLimits();
   status(await change({product:'COMPANY_STANDARD'}),400,'PLAN_CHANGE_INVALID');status(await change({product:'MANAGED'}),400,'PLAN_CHANGE_INVALID');status(await change({product:'GOOGLE'}),400,'PLAN_CHANGE_INVALID');
   status(await change({subscriptionId:randomUUID(),product:'DOMAIN'}),404,'SUBSCRIPTION_NOT_FOUND');
   const patches=()=>calls.filter(c=>c[0]==='PATCH'&&c[1]==='/subscriptions/'+s.id).length,p0=patches();
   const p=await good('owner',pp+'/billing/change-plan','POST',{subscriptionId:row.id,product:'DOMAIN',preview:true});
   assert.deepEqual(p,{preview:true,product:'DOMAIN',upgrade:true,currency:'usd',chargeNow:500,nextAmount:2000,nextBilledAt:s.next_billed_at});
   const pb=lastCall('PATCH','/subscriptions/'+s.id+'/preview');assert.equal(pb.proration_billing_mode,'prorated_immediately');assert.deepEqual(pb.items,[{price_id:PRICES.DOMAIN,quantity:1}]);
   assert.equal(patches(),p0,'a preview changes nothing at Paddle');assert.equal((await rowOf(s)).product,'GOOGLE');
   assert.deepEqual(await good('owner',pp+'/billing/change-plan','POST',{subscriptionId:row.id,product:'DOMAIN'}),{preview:false,product:'DOMAIN',upgrade:true});
   const ub=lastCall('PATCH','/subscriptions/'+s.id);assert.equal(ub.proration_billing_mode,'prorated_immediately');assert.deepEqual(ub.custom_data,{...tx.custom_data,product:'DOMAIN'});
   assert.equal((await rowOf(s)).product,'DOMAIN');assert.deepEqual(await methodsOf(pc.id),{DOMAIN:true,MANAGED:false,GOOGLE:true});
   assert.ok(await db.billingAuditEvent.findFirst({where:{workspaceId:pc.id,action:'billing.subscription.plan_changed',metadata:{path:['to'],equals:'DOMAIN'}}}));
   const d=await good('owner',pp+'/billing/change-plan','POST',{subscriptionId:row.id,product:'GOOGLE',preview:true});
   assert.deepEqual([d.upgrade,d.chargeNow,d.nextAmount],[false,0,1000]);assert.equal(lastCall('PATCH','/subscriptions/'+s.id+'/preview').proration_billing_mode,'prorated_next_billing_period');
   await good('owner',pp+'/billing/change-plan','POST',{subscriptionId:row.id,product:'GOOGLE'});
   assert.equal(lastCall('PATCH','/subscriptions/'+s.id).proration_billing_mode,'prorated_next_billing_period');assert.equal((await rowOf(s)).product,'GOOGLE');
   // Refused while past due (Paddle refuses it too) and while a cancellation is scheduled.
   s.status='past_due';await notify(renewal(s,'past_due'),'transaction.payment_failed');
   const p1=patches();status(await change({product:'DOMAIN'}),409,'PLAN_CHANGE_NOT_ALLOWED','past due');status(await change({product:'DOMAIN',preview:true}),409,'PLAN_CHANGE_NOT_ALLOWED');assert.equal(patches(),p1);
   s.status='active';await notify(s);
   await good('owner',pp+'/billing/cancel','POST',{subscriptionId:row.id});
   status(await change({product:'DOMAIN'}),409,'PLAN_CHANGE_NOT_ALLOWED','cancellation scheduled');
   await good('owner',pp+'/billing/resume','POST',{subscriptionId:row.id});
   // The target plan is already owned: refused.
   const dt=await bought('owner',pp,'DOMAIN'),ds=pay(dt.id);await notify(dt,'transaction.completed');
   status(await change({product:'DOMAIN'}),409,'ALREADY_SUBSCRIBED');
   endSub(ds);await notify(ds,'subscription.canceled');endSub(s);await notify(s,'subscription.canceled');
   // Company Unlimited -> Standard is refused while more than 10 members are active.
   const big=await db.workspace.create({data:{name:'Big Co',slug:'big-'+randomUUID().slice(0,8),kind:'COMPANY',members:{create:{userId:ids.cowner,role:'OWNER'}}}}),bp='/company/'+big.id;
   const fillers=[];for(let i=0;i<10;i++){const u=await db.user.create({data:{email:`big${i}-${randomUUID().slice(0,8)}@example.test`,passwordHash:'not-a-real-hash'}});fillers.push(u.id);await db.membership.create({data:{workspaceId:big.id,userId:u.id,role:'CAMPAIGN_MANAGER'}});}
   const ut=await bought('cowner',bp,'COMPANY_UNLIMITED'),us=pay(ut.id);await notify(ut,'transaction.completed');
   const urow=await rowOf(us);await resetLimits();
   const r=await request('cowner',bp+'/billing/change-plan','POST',{subscriptionId:urow.id,product:'COMPANY_STANDARD',preview:true});status(r,409,'MEMBER_LIMIT_EXCEEDED','11 active members');assert.match(r.data.message,/up to 10 members; this company has 11/);
   await db.membership.update({where:{workspaceId_userId:{workspaceId:big.id,userId:fillers[0]}},data:{status:'SUSPENDED'}});
   assert.equal((await good('cowner',bp+'/billing/change-plan','POST',{subscriptionId:urow.id,product:'COMPANY_STANDARD',preview:true})).upgrade,false,'10 active members: allowed');
   endSub(us);await notify(us,'subscription.canceled');
  });

  await t.test('B32 legal terms are accepted at checkout: required, current version only, recorded with context CHECKOUT',async()=>{
   const l=(await good('outsider','/workspaces','POST',{name:'Legal QA'})).workspace,lp='/workspaces/'+l.id;
   const checkoutRows=()=>db.legalAcceptance.count({where:{userId:ids.outsider,context:'CHECKOUT'}}),rows0=await checkoutRows(),creates0=creates();
   for(const [extra,code,why] of [[{acceptTerms:undefined,legalVersion:undefined},400,'no acceptance'],[{acceptTerms:false},400,'declined'],[{acceptTerms:'true'},400,'not a boolean'],[{legalVersion:'2020-01-01'},409,'stale version'],[{legalVersion:undefined},409,'no version']]){
    await resetLimits();assert.equal((await request('outsider',lp+'/billing/checkout','POST',{product:'DOMAIN',...ACCEPT,...extra})).status,code,why);
   }
   assert.equal(creates(),creates0,'nothing created at Paddle');assert.equal(await checkoutRows(),rows0,'nothing recorded');
   const before=Date.now();await bought('outsider',lp,'DOMAIN');
   assert.equal(await checkoutRows(),rows0+1);
   const rec=await db.legalAcceptance.findFirstOrThrow({where:{userId:ids.outsider,context:'CHECKOUT'},orderBy:{acceptedAt:'desc'}});
   assert.equal(rec.version,LEGAL_VERSION);assert.ok(rec.acceptedAt.getTime()>=before-1000);
   const u=await db.user.findUniqueOrThrow({where:{id:ids.outsider}});assert.equal(u.legalVersion,LEGAL_VERSION);assert.equal(u.legalAcceptedAt.getTime(),rec.acceptedAt.getTime());
   // Company purchase: refused before any pending company is created.
   const pend0=await db.companyPurchase.count({where:{purchaserUserId:ids.outsider}});await resetLimits();
   assert.equal((await request('outsider','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'No Terms Co'})).status,400);
   assert.equal((await request('outsider','/company/purchase','POST',{product:'COMPANY_STANDARD',name:'Old Terms Co',acceptTerms:true,legalVersion:'2020-01-01'})).status,409);
   assert.equal(await db.companyPurchase.count({where:{purchaserUserId:ids.outsider}}),pend0,'no pending company left behind');
  });

  await t.test('B33 client config is public and shows the client token only while checkout is open; never a secret',async()=>{
   const r=await request('anon','/billing/client-config');assert.equal(r.status,200);assert.deepEqual(r.data,{available:true,environment:'sandbox',clientToken:CLIENT});
   for(const env of [{BILLING_ENABLED:undefined},{PADDLE_WEBHOOK_SECRET:undefined},{BILLING_LIVE_MODE:'true'},{PADDLE_PRICE_DOMAIN:undefined},{PADDLE_CLIENT_TOKEN:LIVE.PADDLE_CLIENT_TOKEN},{...LIVE,BILLING_LIVE_MODE:undefined}])
    await envWith(env,async()=>assert.deepEqual((await request('anon','/billing/client-config')).data,{available:false,environment:null,clientToken:null},JSON.stringify(env)));
   await envWith(LIVE,async()=>assert.deepEqual((await request('anon','/billing/client-config')).data,{available:true,environment:'production',clientToken:LIVE.PADDLE_CLIENT_TOKEN},'approved production'));
   assert.ok(!JSON.stringify(r.data).includes(API_KEY)&&!JSON.stringify(r.data).includes(WHSEC));
  });

  await t.test('B34 rows from the retired Stripe integration never grant access, are not listed and do not block buying',async()=>{
   const f=(await good('outsider','/workspaces','POST',{name:'Provider filter QA'})).workspace,fp='/workspaces/'+f.id;
   await paidRow(f.id,'DOMAIN',{provider:'STRIPE',livemode:true,billingSubscriptionId:'sub_stripe_'+randomUUID().slice(0,12)});
   assert.deepEqual(await methodsOf(f.id),NONE);
   const job=await fixture(f.id,ids.outsider);assert.deepEqual(billingCodes(await errorsFor(job.job.id)),['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED']);
   await envWith(LIVE,async()=>assert.deepEqual(await methodsOf(f.id),NONE,'not in production either'));
   assert.deepEqual((await good('outsider',fp+'/billing')).subscriptions,[],'not listed');
   await bought('outsider',fp,'DOMAIN');
   const co=await db.workspace.create({data:{name:'Stripe Co',slug:'stripe-'+randomUUID().slice(0,8),kind:'COMPANY',members:{create:{userId:ids.outsider,role:'OWNER'}}}});
   await paidRow(co.id,'COMPANY_UNLIMITED',{provider:'STRIPE',livemode:true});
   assert.equal((await good('outsider','/company/context')).companies.find(c=>c.id===co.id).access.active,false,'no company plan from a Stripe row');
   await paidRow(f.id,'DOMAIN');assert.equal((await methodsOf(f.id)).DOMAIN,true,'a Paddle row grants');
  });

  await t.test('B36 Managed Sending on sale: same checkout and webhook grant Managed + Google; switching it off keeps paid subscriptions and stops new sales',async()=>{
   const MON={MANAGED_SENDING_ENABLED:'true',MANAGED_DAILY_SEND_LIMIT:'100',MANAGED_MONTHLY_SEND_LIMIT:'1000',MANAGED_SENDING_DOMAIN:'send.emailgenz.test'};
   const m=(await good('outsider','/workspaces','POST',{name:'Managed buyer'})).workspace,mp='/workspaces/'+m.id;
   status(await buy('outsider',mp,'MANAGED'),409,'PLAN_NOT_AVAILABLE','not on sale while switched off');
   await envWith({...MON,MANAGED_SENDING_DOMAIN:undefined},async()=>status(await buy('outsider',mp,'MANAGED'),409,'PLAN_NOT_AVAILABLE','not on sale while its configuration is incomplete'));
   await envWith(MON,async()=>{
    const plan=(await good('outsider','/billing/plans')).plans.find(x=>x.product==='MANAGED');assert.equal(plan.comingSoon,false);assert.equal(plan.available,true);
    const tx=await bought('outsider',mp,'MANAGED'),s=pay(tx.id);
    assert.equal((await notify(tx,'transaction.completed')).status,200);
    assert.deepEqual(await methodsOf(m.id),{DOMAIN:false,MANAGED:true,GOOGLE:true},'Managed includes Google');
    const row=await rowOf(s);assert.deepEqual([row.product,row.status,row.providerPriceId],['MANAGED','ACTIVE',PRICES.MANAGED]);
    status(await buy('outsider',mp,'MANAGED'),409,'ALREADY_SUBSCRIBED');
    await envWith({MANAGED_SENDING_ENABLED:undefined},async()=>{
     assert.equal((await notify(s)).status,200);assert.equal((await methodsOf(m.id)).MANAGED,true,'a paid subscription is never revoked by switching sales off');
     const other=(await good('outsider','/workspaces','POST',{name:'Managed late buyer'})).workspace;status(await buy('outsider','/workspaces/'+other.id,'MANAGED'),409,'PLAN_NOT_AVAILABLE');
    });
   });
  });

  await t.test('B35 nothing reached Paddle outside the supported calls',async()=>{
   assert.deepEqual(unexpected,[]);
   assert.ok(calls.every(([method])=>['GET','POST','PATCH'].includes(method)));
  });
 }finally{await app.close();}
});
