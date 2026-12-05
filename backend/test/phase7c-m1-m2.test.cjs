require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {evaluateSpf,SPF_BUDGET_MS}=require('../dist/sending/spf-evaluator');
const {WebhookRateLimiter,MAX_CLIENTS}=require('../dist/sending/webhook-rate-limit');
const {SendingService}=require('../dist/sending/sending.service');
// Phase 7C review findings M1 (slow tenant DNS must not hold up dispatch) and M2 (webhook
// rate-limiter memory and per-request work must be bounded).

const zone=(records,delayMs=0)=>async name=>{if(delayMs)await new Promise(r=>setTimeout(r,delayMs));const v=records[name];if(v===undefined)return [];if(v==='HANG')return new Promise(()=>{});return v;};

test('M1: SPF evaluation has one overall time budget; a hung lookup returns TEMPERROR instead of blocking',async()=>{
  assert.equal(SPF_BUDGET_MS,5000);
  const started=Date.now();
  const e=await evaluateSpf('x.test',zone({'x.test':['v=spf1 include:hang.test -all'],'hang.test':'HANG'}),{budgetMs:100});
  assert.equal(e.result,'TEMPERROR');assert.match(e.reason,/took too long/);assert.ok(Date.now()-started<1000,'returned within the budget');
});

test('M1: many slow sequential lookups stop at the budget, not at 10 x the per-lookup timeout',async()=>{
  const recs={'x.test':['v=spf1 include:a1.test -all']};for(let i=1;i<9;i++)recs[`a${i}.test`]=[`v=spf1 include:a${i+1}.test -all`];recs['a9.test']=['v=spf1 -all'];
  const started=Date.now(),e=await evaluateSpf('x.test',zone(recs,40),{budgetMs:150});
  assert.equal(e.result,'TEMPERROR');assert.match(e.reason,/took too long/);assert.ok(Date.now()-started<1000);assert.ok(e.lookups<9,'stopped part-way');
  const full=await evaluateSpf('x.test',zone(recs,1));assert.equal(full.result,'VALID','the same record evaluates normally when DNS is fast');
});

function service(){
  const svc=new SendingService({},{},{},{},{},{}),calls={prepare:0,claim:0,refresh:0};
  let release;const hung=new Promise(r=>{release=r;});
  Object.assign(svc,{recover:async()=>{},finalize:async()=>{},safeguards:async()=>{},prepare:async()=>{calls.prepare++;},claim:async()=>{calls.claim++;return null;},process:async()=>{},refreshDispatchEvidence:()=>{calls.refresh++;return hung.then(()=>0);}});
  return {svc,calls,release:()=>release()};
}

test('M1: tick() prepares and claims without waiting for the DNS/provider evidence refresh, and runs one refresh at a time',async()=>{
  const {svc,calls,release}=service();
  const started=Date.now();await svc.tick();assert.ok(Date.now()-started<1000,'tick returned while the refresh is still running');
  await Promise.all([...svc.active.values()]);
  assert.equal(calls.refresh,1);assert.equal(calls.prepare,1);assert.ok(calls.claim>=1,'workers claimed while the refresh was pending');
  svc.maintenanceAt=0;await svc.tick();await Promise.all([...svc.active.values()]);
  assert.equal(calls.refresh,1,'no second refresh while one is in flight');assert.equal(calls.prepare,2);
  release();await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
  svc.maintenanceAt=0;await svc.tick();await Promise.all([...svc.active.values()]);assert.equal(calls.refresh,2,'the next cycle starts a new refresh');
  release();await svc.onModuleDestroy();
});

test('M1: one refresh cycle stops starting new domain checks after its budget',async()=>{
  const original=SendingService.REFRESH_BUDGET_MS;SendingService.REFRESH_BUDGET_MS=50;
  try{
    const domain=i=>({id:'d'+i,workspaceId:'w',disabledAt:null,lastCheckedAt:null,dnsEvidence:null});
    const jobs=[0,1,2,3].map(i=>({workspaceId:'w',sender:{sendingDomain:domain(i)},relay:{mode:'SMTP',workspaceId:'w'}}));
    const db={platformSendingControl:{findUnique:async()=>null},campaignSendJob:{findMany:async()=>jobs}};
    const verified=[],setup={verifyDomain:async(w,id)=>{verified.push(id);await new Promise(r=>setTimeout(r,80));},refreshConnection:async()=>{}};
    const svc=new SendingService(db,{},setup,{},{},{});
    assert.equal(await svc.refreshDispatchEvidence(),1);assert.deepEqual(verified,['d0'],'only the first check fits in the budget; the rest wait for the next cycle');
  }finally{SendingService.REFRESH_BUDGET_MS=original;}
});

test('M2: the limiter never tracks more than MAX_CLIENTS clients, even under a flood of new addresses',()=>{
  let now=1_000_000;const limiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'100000',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'1000000'},()=>now);
  for(let i=0;i<MAX_CLIENTS*2.5;i++)limiter.take('resend','2001:db8::'+i.toString(16));
  assert.equal(MAX_CLIENTS,10000);assert.ok(limiter.size<=MAX_CLIENTS,'bounded: '+limiter.size);
});

test('M2: requests over the global limit are rejected without creating client entries',()=>{
  let now=1_000_000;const limiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'15'},()=>now);
  for(let i=0;i<15;i++)limiter.take('resend','client-'+i);
  const before=limiter.size;
  for(let i=0;i<1000;i++)assert.throws(()=>limiter.take('resend','flood-'+i),e=>e.getStatus()===429);
  assert.equal(limiter.size,before,'no entries for rejected new clients');
});

test('M2: expired windows are swept, and an evicted client is not locked out',()=>{
  let now=1_000_000;const limiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'10',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'1000000'},()=>now);
  for(let i=0;i<5000;i++)limiter.take('resend','old-'+i);
  now+=61_000;limiter.take('resend','fresh');assert.equal(limiter.size,1,'all expired windows removed when a new client arrives');
  // Fill the map so the oldest live entry is evicted; that client simply starts a new window.
  for(let i=0;i<10;i++)limiter.take('resend','resend');
  assert.throws(()=>limiter.take('resend','resend'),e=>e.getStatus()===429,'per-client limit still applies');
  for(let i=0;i<MAX_CLIENTS;i++)limiter.take('resend','filler-'+i);
  assert.ok(limiter.size<=MAX_CLIENTS);
  limiter.take('resend','resend');// evicted earlier, so it is admitted with a new window rather than refused
});

test('M2: per-request work stays small when the map is full (no full scan per request)',()=>{
  let now=1_000_000;const limiter=new WebhookRateLimiter({WEBHOOK_RATE_LIMIT_PER_MINUTE:'100000',WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE:'1000000'},()=>now);
  for(let i=0;i<MAX_CLIENTS;i++)limiter.take('resend','seed-'+i);
  const started=process.hrtime.bigint();for(let i=0;i<50000;i++)limiter.take('resend','flood-'+i);
  const ms=Number(process.hrtime.bigint()-started)/1e6;
  assert.ok(ms<3000,'50,000 requests against a full map took '+ms.toFixed(0)+' ms');assert.ok(limiter.size<=MAX_CLIENTS);
});
