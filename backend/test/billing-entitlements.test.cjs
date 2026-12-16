const {test}=require('node:test'),assert=require('node:assert/strict');
const E=require('../dist/billing/entitlements.js'),C=require('../dist/billing/catalog.js'),S=require('../dist/billing/stripe-client.js'),B=require('../dist/billing/billing.service.js');
const now=new Date('2027-01-15T00:00:00Z'),future=new Date('2027-02-15T00:00:00Z'),past=new Date('2027-01-01T00:00:00Z');
let n=0;const sub=(product,extra={})=>({id:'s'+(++n),product,status:'ACTIVE',currentPeriodEnd:future,endedAt:null,...extra});
const methods=subs=>{const e=E.calculateEntitlements(subs,now);return Object.fromEntries(['DOMAIN','MANAGED','GOOGLE'].map(m=>[m,e.methods[m].active]));};
const on=(...m)=>({DOMAIN:m.includes('DOMAIN'),MANAGED:m.includes('MANAGED'),GOOGLE:m.includes('GOOGLE')});

test('permission matrix: each combination unlocks exactly its methods, Google included with any main plan',()=>{
  const rows=[
    [[],on()],
    [['GOOGLE'],on('GOOGLE')],
    [['DOMAIN'],on('DOMAIN','GOOGLE')],
    [['MANAGED'],on('MANAGED','GOOGLE')],
    [['COMPANY_STANDARD'],on('DOMAIN','GOOGLE')],
    [['COMPANY_UNLIMITED'],on('DOMAIN','GOOGLE')],
    [['DOMAIN','MANAGED'],on('DOMAIN','MANAGED','GOOGLE')],
    [['GOOGLE','DOMAIN'],on('DOMAIN','GOOGLE')],
    [['GOOGLE','MANAGED'],on('MANAGED','GOOGLE')],
    [['GOOGLE','DOMAIN','MANAGED'],on('DOMAIN','MANAGED','GOOGLE')],
  ];
  for(const [products,expected] of rows)assert.deepEqual(methods(products.map(p=>sub(p))),expected,products.join('+')||'none');
});
test('standalone Google never unlocks Domain or Managed; Managed is never included in a Company plan',()=>{
  assert.deepEqual(methods([sub('GOOGLE')]),on('GOOGLE'));
  assert.equal(methods([sub('COMPANY_STANDARD'),sub('COMPANY_UNLIMITED')]).MANAGED,false);
});
test('Google sources are tracked independently and labelled standalone or included',()=>{
  const e=E.calculateEntitlements([sub('GOOGLE'),sub('DOMAIN'),sub('MANAGED')],now);
  assert.deepEqual(e.methods.GOOGLE.sources.map(s=>[s.kind,s.product]).sort(),[['INCLUDED','DOMAIN'],['INCLUDED','MANAGED'],['STANDALONE','GOOGLE']]);
  assert.deepEqual(e.methods.DOMAIN.sources.map(s=>s.kind),['STANDALONE']);
  const company=E.calculateEntitlements([sub('COMPANY_STANDARD')],now);
  assert.deepEqual(company.methods.DOMAIN.sources.map(s=>[s.kind,s.product]),[['INCLUDED','COMPANY_STANDARD']]);
});
test('Google bonus: losing one source keeps access while another valid source remains',()=>{
  const canceled={status:'CANCELED',endedAt:past};
  assert.equal(methods([sub('DOMAIN',canceled),sub('MANAGED')]).GOOGLE,true,'another main plan preserves Google');
  assert.equal(methods([sub('DOMAIN',canceled),sub('GOOGLE')]).GOOGLE,true,'standalone Google survives main-plan expiry');
  assert.equal(methods([sub('GOOGLE',canceled),sub('DOMAIN')]).GOOGLE,true,'cancelling standalone Google keeps the bonus');
  assert.deepEqual(methods([sub('DOMAIN',canceled),sub('MANAGED',canceled),sub('GOOGLE')]),on('GOOGLE'),'example 5');
  assert.deepEqual(methods([sub('DOMAIN',canceled)]),on(),'expiry removes the bonus with its plan');
});
test('paid means ACTIVE or TRIALING with a paid-through date ahead; PAST_DUE and the rest block immediately',()=>{
  for(const status of ['PAST_DUE','UNPAID','INCOMPLETE','CANCELED'])assert.equal(E.isPaid(sub('DOMAIN',{status}),now),false,status);
  assert.equal(E.isPaid(sub('DOMAIN',{status:'TRIALING'}),now),true);
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:past}),now),false,'period ended');
  assert.equal(E.isPaid(sub('DOMAIN',{currentPeriodEnd:null}),now),false,'unknown period');
  assert.equal(E.isPaid(sub('DOMAIN',{cancelAtPeriodEnd:true}),now),true,'cancel at period end keeps access until then');
  assert.equal(E.isPaid(sub('DOMAIN',{endedAt:past}),now),false);
  assert.deepEqual(methods([sub('DOMAIN',{status:'PAST_DUE'}),sub('GOOGLE')]),on('GOOGLE'),'a failed payment only blocks that source');
  assert.deepEqual(methods([sub('BOGUS'),sub(null)]),on(),'unknown products grant nothing');
});
test('company tier: member limit 10 for Standard, none for Unlimited; both at once gives Unlimited',()=>{
  assert.deepEqual(E.calculateEntitlements([sub('COMPANY_STANDARD')],now).company.memberLimit,10);
  const u=E.calculateEntitlements([sub('COMPANY_UNLIMITED')],now).company;assert.equal(u.tier,'COMPANY_UNLIMITED');assert.equal(u.memberLimit,null);
  assert.equal(E.calculateEntitlements([sub('COMPANY_STANDARD'),sub('COMPANY_UNLIMITED')],now).company.tier,'COMPANY_UNLIMITED');
  assert.equal(E.calculateEntitlements([sub('DOMAIN')],now).company.active,false);
});
test('early-access company grant counts as a Domain and Google source, labelled EARLY_ACCESS',()=>{
  const e=E.calculateEntitlements([],now,{companySending:true});
  assert.equal(e.methods.DOMAIN.active,true);assert.equal(e.methods.DOMAIN.sources[0].kind,'EARLY_ACCESS');assert.equal(e.methods.MANAGED.active,false);
});
test('enforcement is on by default and the off switch is refused in production',()=>{
  assert.equal(E.billingEnforced({}),true);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',NODE_ENV:'test'}),false);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'staging',NODE_ENV:'production'}),false);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',RAILWAY_ENVIRONMENT_NAME:'production',NODE_ENV:'production'}),true);
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'off',NODE_ENV:'production'}),true,'cannot prove non-production');
  assert.deepEqual(E.enforcementState({BILLING_ENFORCEMENT:'OFF',RAILWAY_ENVIRONMENT_NAME:'production'}),{enforced:true,overrideRequested:true,overrideRefused:true});
  assert.equal(E.billingEnforced({BILLING_ENFORCEMENT:'false',NODE_ENV:'test'}),true,'only "off" is recognised');
});
test('sending method is derived from the connection; legacy connections are retired; capture is never blocked',async()=>{
  const tx=binding=>({managedSendingDomain:{findFirst:async()=>binding}});
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'GMAIL',relayId:'r',relay:{mode:'GMAIL'}}),'GOOGLE');
  assert.equal(await E.jobSendingMethod(tx({phase:'ACTIVE'}),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'DOMAIN');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'RESEND'}}),'LEGACY','own Resend key');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'SMTP',relayId:'r',relay:{mode:'SMTP'}}),'LEGACY');
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'CAPTURE',relayId:'r',relay:{mode:'CAPTURE'}}),null);
  assert.equal(await E.jobSendingMethod(tx(null),{workspaceId:'w',mode:'RESEND',relayId:'r',relay:{mode:'SMTP'}}),'LEGACY','a relay changed under a frozen job');
});
test('catalogue: prices come only from env price IDs; unknown or ambiguous prices map to nothing',()=>{
  const env={STRIPE_PRICE_GOOGLE:'price_google123',STRIPE_PRICE_DOMAIN:'price_domain123',STRIPE_PRICE_COMPANY_STANDARD:'price_same999',STRIPE_PRICE_COMPANY_UNLIMITED:'price_same999'};
  assert.equal(C.productForPrice('price_google123',env),'GOOGLE');
  assert.equal(C.productForPrice('price_other123',env),null);
  assert.equal(C.productForPrice('price_same999',env),null,'two products sharing a price grant nothing');
  assert.equal(C.priceId('DOMAIN',{STRIPE_PRICE_DOMAIN:'not-a-price'}),null);
  assert.deepEqual(Object.values(C.PLANS).map(p=>p.expectedMonthlyCents),[1000,2000,3000,5000,10000]);
  assert.equal(C.PLANS.MANAGED.unavailable,true,'Managed Sending cannot be bought until PR3');
});
test('sending caps are never invented: unset or invalid caps are reported unconfigured',()=>{
  assert.equal(C.sendingCaps('DOMAIN',{}).configured,false);
  assert.equal(C.sendingCaps('DOMAIN',{DOMAIN_DAILY_SEND_LIMIT:'100'}).configured,false);
  assert.deepEqual(C.sendingCaps('DOMAIN',{DOMAIN_DAILY_SEND_LIMIT:'100',DOMAIN_MONTHLY_SEND_LIMIT:'2000'}).daily,100);
  for(const bad of ['0','-1','1.5','abc',' '])assert.equal(C.configuredLimit('X',{X:bad}),null,bad);
});
test('Stripe keys: only test mode is used unless live mode is explicitly allowed',()=>{
  assert.equal(S.stripeKeyMode({}),'MISSING');
  assert.equal(S.stripeKeyMode({STRIPE_SECRET_KEY:'sk_test_abcdefghijkl'}),'TEST');
  assert.equal(S.stripeKeyMode({STRIPE_SECRET_KEY:'sk_live_abcdefghijkl'}),'LIVE');
  assert.equal(S.createStripe({STRIPE_SECRET_KEY:'sk_live_abcdefghijkl'}),null,'live key refused without approval');
  assert.ok(S.createStripe({STRIPE_SECRET_KEY:'sk_test_abcdefghijkl'}));
  assert.equal(S.appPublicUrl({APP_PUBLIC_URL:'http://evil.example'}),null);
  assert.equal(S.appPublicUrl({APP_PUBLIC_URL:'https://app.example.com/'}),'https://app.example.com');
  assert.equal(S.appPublicUrl({APP_PUBLIC_URL:'http://127.0.0.1:3000',NODE_ENV:'production'}),null);
});
test('Stripe status mapping: only active and trialing are paid statuses',()=>{
  const m={active:'ACTIVE',trialing:'TRIALING',past_due:'PAST_DUE',unpaid:'UNPAID',paused:'UNPAID',canceled:'CANCELED',incomplete_expired:'CANCELED',incomplete:'INCOMPLETE',something_new:'INCOMPLETE'};
  for(const [k,v] of Object.entries(m))assert.equal(B.mapStatus(k),v,k);
});
test('webhook signatures: valid accepted, tampered or wrong-secret rejected',()=>{
  const Stripe=require('stripe');const s=new (Stripe.default||Stripe)('sk_test_x');const secret='whsec_'+Buffer.from('a'.repeat(32)).toString('base64');
  const payload=JSON.stringify({id:'evt_1',object:'event',type:'invoice.paid',data:{object:{}}});
  const header=s.webhooks.generateTestHeaderString({payload,secret});
  assert.equal(S.verifyWebhook(Buffer.from(payload),header,secret).id,'evt_1');
  assert.throws(()=>S.verifyWebhook(Buffer.from(payload.replace('evt_1','evt_2')),header,secret));
  assert.throws(()=>S.verifyWebhook(Buffer.from(payload),header,'whsec_'+Buffer.from('b'.repeat(32)).toString('base64')));
});
