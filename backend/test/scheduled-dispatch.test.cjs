const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),{randomUUID}=require('node:crypto');
const src=p=>fs.readFileSync(path.join(__dirname,'../src',p),'utf8');
const {deliveryState}=require('../dist/sending/delivery-state');

test('delivery state distinguishes saved schedule, armed job, sending and outcomes',()=>{
 const now=Date.parse('2026-11-22T16:00:00Z'),future='2026-11-22T17:00:00Z',past='2026-11-22T15:00:00Z',s=x=>deliveryState(x,now).state;
 assert.equal(s({status:'APPROVED',scheduledAt:null}),'NOT_SCHEDULED');
 assert.equal(s({status:'SCHEDULED',scheduledAt:future}),'SCHEDULE_SAVED_NOT_ARMED');
 assert.equal(s({status:'SCHEDULED',scheduledAt:past}),'SCHEDULE_OVERDUE_NOT_ARMED');
 assert.equal(s({status:'SCHEDULED',scheduledAt:future,job:{state:'PREPARING',dueAt:future}}),'ARMED_WAITING');
 assert.equal(s({status:'SCHEDULED',scheduledAt:past,job:{state:'PREPARING',dueAt:past}}),'SENDING');
 for(const state of ['QUEUED','RUNNING'])assert.equal(s({status:'SENDING',scheduledAt:null,job:{state,dueAt:past}}),'SENDING');
 assert.equal(s({status:'PAUSED',scheduledAt:past,job:{state:'PAUSED',dueAt:past}}),'PAUSED');
 assert.equal(s({status:'APPROVED',scheduledAt:null,job:{state:'CANCELLED',dueAt:past}}),'CANCELLED');
 assert.equal(s({status:'COMPLETED',scheduledAt:null,job:{state:'COMPLETED',dueAt:past}}),'COMPLETED');
 assert.equal(s({status:'COMPLETED',scheduledAt:null,job:{state:'COMPLETED',dueAt:past},outcome:{total:1,accepted:0,captured:0,uncertain:0}}),'FAILED');
 assert.equal(s({status:'COMPLETED',scheduledAt:null,job:{state:'COMPLETED',dueAt:past},outcome:{total:1,accepted:0,captured:0,uncertain:1}}),'COMPLETED','uncertain submissions are not reported as failed');
 // A new saved schedule after a finished job is shown as the schedule, not the old outcome.
 assert.equal(s({status:'SCHEDULED',scheduledAt:future,job:{state:'COMPLETED',dueAt:past}}),'SCHEDULE_SAVED_NOT_ARMED');
 // Legacy rows: a scheduled job that already ran for exactly the saved time shows its outcome.
 assert.equal(s({status:'SCHEDULED',scheduledAt:past,job:{state:'COMPLETED',dueAt:past}}),'COMPLETED');
 assert.equal(s({status:'SCHEDULED',scheduledAt:past,job:{state:'CANCELLED',dueAt:past}}),'CANCELLED');
 assert.equal(deliveryState({status:'SCHEDULED',scheduledAt:past},now).label,'Schedule passed · not armed · nothing sent');
});

test('only an explicit dispatch action creates campaign jobs; saved schedules are never read by the worker',()=>{
 assert.doesNotMatch(src('campaigns/campaign.service.ts'),/campaignSendJob\.create/);
 const sending=src('sending/sending.service.ts');assert.equal((sending.match(/campaignSendJob\.create\(/g)||[]).length,1);
 assert.doesNotMatch(sending,/campaignSchedule\.find/);
 for(const f of ['analytics/analytics.service.ts','analytics/intelligence.service.ts'])assert.doesNotMatch(src(f),/campaignSendJob\.create|campaignSchedule\.find/);
 // The worker only picks up armed jobs.
 assert.match(sending,/WHERE state='PREPARING' AND "dueAt" <= /);
 // The suspension gate is unchanged and still applies to dispatch.
 assert.match(sending,/if\(process\.env\.CAMPAIGN_SENDING_SUSPENDED==='true'\|\|platform\?\.suspended\)errors\.push\('PLATFORM_SUSPENDED'\)/);
});

test('freshness refresh is read-only, armed-jobs-only and skipped while suspended',async()=>{
 const {SendingService}=require('../dist/sending/sending.service');const calls=[];
 const svc=Object.create(SendingService.prototype);svc.refreshedAt=new Map();
 svc.setup={verifyDomain:async(...a)=>calls.push(['dns',...a]),refreshConnection:async(...a)=>calls.push(['relay',...a])};
 let platform=null,query=null;const stale=new Date(Date.now()-30*3600000);
 svc.db={platformSendingControl:{findUnique:async()=>platform},campaignSendJob:{findMany:async q=>{query=q;return [{workspaceId:'w',sender:{sendingDomain:{id:'d',workspaceId:'w',disabledAt:null,lastCheckedAt:stale,dnsEvidence:{}}},relay:{id:'r',workspaceId:'w',mode:'RESEND',enabled:true,status:'CONNECTED',testedVersion:2,version:2,lastSuccessAt:stale}}]}}};
 process.env.CAMPAIGN_SENDING_SUSPENDED='true';try{assert.equal(await svc.refreshDispatchEvidence(),0);assert.equal(query,null)}finally{delete process.env.CAMPAIGN_SENDING_SUSPENDED}
 platform={suspended:true};assert.equal(await svc.refreshDispatchEvidence(),0);platform=null;
 assert.equal(await svc.refreshDispatchEvidence(),2);assert.deepEqual(calls.map(c=>c[0]),['dns','relay']);assert.deepEqual(calls[0].slice(1),['w','d',undefined,false]);
 assert.deepEqual(query.where.OR[1],{state:{in:['QUEUED','RUNNING']}});assert.equal(query.where.OR[0].state,'PREPARING');assert.ok(!JSON.stringify(query.where).includes('PAUSED'));
 assert.equal(await svc.refreshDispatchEvidence(),0,'throttled per domain/relay');
 // The connection refresh never sends: it only reads the provider domain and webhook.
 const setup=src('sending/sending-setup.service.ts'),body=setup.slice(setup.indexOf('async refreshConnection('),setup.indexOf('async identities('));assert.match(body,/this\.resend\.test\(relay\)/);assert.doesNotMatch(body,/deliver|confirm\(|emails/);
});

// Render the real Delivery component with a minimal React stand-in.
function harness(data,campaign={id:'c',version:3,scheduledAt:null},onReschedule){
 const states=[],refs=[],requests=[];let si=0,ri=0;
 const react={useState(initial){const n=si++;if(!(n in states))states[n]=n===0?data:initial;return [states[n],v=>{states[n]=typeof v==='function'?v(states[n]):v;}];},useRef(initial){const n=ri++;return refs[n]??(refs[n]={current:initial});},useEffect(){},useCallback:fn=>fn};
 const element=(type,props)=>({type,props}),module={exports:{}},code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../../frontend/components/sending/campaign-delivery.tsx'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const requireMock=name=>{if(name==='react')return react;if(name==='react/jsx-runtime')return{jsx:element,jsxs:element};if(name==='../../lib/api')return{api:async(url,options)=>{requests.push({url,...JSON.parse(options.body)});throw Error('synthetic failure');},errorCode:e=>e&&e.code};if(name==='../billing/subscription-prompt')return{ViewPlans:'viewplans'};if(name==='./sending-dashboard')return{human:x=>x,time:x=>'T('+x+')'};if(name==='../ui/primitives')return{Badge:'badge',EmptyState:'empty',Icon:'icon'};if(name==='../ui/dialog')return{Dialog:'dialog'};throw Error('Unexpected dependency '+name);};
 vm.runInNewContext(code,{module,exports:module.exports,require:requireMock,crypto:{randomUUID},URLSearchParams,Date});
 const render=()=>{si=ri=0;return module.exports.CampaignDelivery({workspaceId:'w',campaign,dirty:false,onChange:async()=>{},onReschedule});};
 const nodes=v=>Array.isArray(v)?v.flatMap(nodes):!v||typeof v!=='object'?[]:[v,...nodes(v.props?.children)];
 const text=v=>Array.isArray(v)?v.map(text).join(''):v&&typeof v==='object'?text(v.props?.children):v===false||v==null?'':String(v);
 const buttons=()=>nodes(render()).filter(n=>n.type==='button').map(n=>({label:text(n).trim(),disabled:!!n.props.disabled,described:n.props['aria-describedby'],click:n.props.onClick}));
 return {render,nodes,text,buttons,requests};
}
const view=(over={})=>({connectionMode:'RESEND',externalEnabled:true,blockers:[],readinessDetails:[],job:null,jobs:[],counts:{},facts:{},items:[],recentEvents:[],total:0,observability:'',...over});

test('Delivery UI: saved schedule shows explicit Arm and Send-now actions with distinct intents',async()=>{
 const at='2027-01-01T10:00:00Z',h=harness(view({deliveryState:{state:'SCHEDULE_SAVED_NOT_ARMED',label:'Schedule saved · not armed'},schedule:{scheduledAt:at,overdue:false},actions:{start:true,startEligible:true}}),{id:'c',version:3,scheduledAt:at});
 const page=h.text(h.render());assert.match(page,/Schedule saved · not armed/);assert.match(page,/Nothing will be sent at the scheduled time unless you arm it/);
 const b=h.buttons();const arm=b.find(x=>x.label.startsWith('Arm scheduled send for'));assert.ok(arm&&!arm.disabled);assert.ok(b.find(x=>x.label==='Send now instead'));
 arm.click();let tree=h.render();assert.match(h.text(tree),/Arm this scheduled send\?/);h.nodes(tree).find(n=>n.type==='button'&&h.text(n)==='Confirm arm').props.onClick();await new Promise(r=>setImmediate(r));
 h.buttons().find(x=>x.label==='Back').click();h.buttons().find(x=>x.label==='Send now instead').click();tree=h.render();assert.match(h.text(tree),/Send this approved campaign now\?/);assert.match(h.text(tree),/saved schedule is replaced/);h.nodes(tree).find(n=>n.type==='button'&&h.text(n)==='Confirm dispatch').props.onClick();await new Promise(r=>setImmediate(r));
 assert.equal(h.requests[0].scheduled,true);assert.equal(h.requests[1].scheduled,false);assert.notEqual(h.requests[0].idempotencyKey,h.requests[1].idempotencyKey);
});

test('Delivery UI: blockers sit beside visible, disabled controls instead of hiding the required step',()=>{
 const at='2027-01-01T10:00:00Z',h=harness(view({deliveryState:{state:'SCHEDULE_SAVED_NOT_ARMED',label:'Schedule saved · not armed'},schedule:{scheduledAt:at,overdue:false},blockers:['PLATFORM_SUSPENDED','DNS_RECHECK_REQUIRED'],readinessDetails:[{code:'PLATFORM_SUSPENDED',message:'Sending is suspended platform-wide.'}],actions:{start:false,startEligible:true}}),{id:'c',version:3,scheduledAt:at});
 const tree=h.render(),b=h.buttons(),arm=b.find(x=>x.label.startsWith('Arm scheduled send'));assert.ok(arm.disabled);assert.equal(arm.described,'dispatch-blockers');
 const panel=h.nodes(tree).find(n=>n.props?.id==='dispatch-blockers');assert.ok(panel);assert.match(h.text(panel),/Resolve before dispatch/);assert.match(h.text(panel),/Sending is suspended platform-wide\./);assert.match(h.text(panel),/DNS_RECHECK_REQUIRED/);
 assert.equal(h.nodes(tree).filter(n=>h.text(n).startsWith('Readiness checks')).length,0,'blockers are not duplicated away from the controls');
});

test('Delivery UI: overdue unarmed schedule says nothing was sent and offers Reschedule or Send now',()=>{
 let rescheduled=0;const at='2026-11-22T16:48:00Z',h=harness(view({deliveryState:{state:'SCHEDULE_OVERDUE_NOT_ARMED',label:'Schedule passed · not armed · nothing sent'},schedule:{scheduledAt:at,overdue:true},actions:{start:true,startEligible:true}}),{id:'c',version:9,scheduledAt:at},()=>rescheduled++);
 const tree=h.render(),alert=h.nodes(tree).find(n=>n.props?.role==='alert');assert.match(h.text(alert),/passed without being armed\. Nothing was sent\./);
 const b=h.buttons();assert.equal(b.some(x=>x.label.startsWith('Arm scheduled send')),false);b.find(x=>x.label==='Reschedule').click();assert.equal(rescheduled,1);assert.ok(b.find(x=>x.label==='Send now'));
});

test('Delivery UI: job states are labeled from the real job, not the saved schedule',()=>{
 for(const [state,label,job] of [['ARMED_WAITING','Armed · waiting for due time','PREPARING'],['SENDING','Sending','RUNNING'],['PAUSED','Paused','PAUSED'],['COMPLETED','Completed','COMPLETED'],['FAILED','Failed','COMPLETED'],['CANCELLED','Cancelled','CANCELLED']]){
  const j={id:'j',state:job,mode:'RESEND',reason:null,total:1,processed:0,dueAt:'2027-01-01T10:00:00Z'};const h=harness(view({deliveryState:{state,label},job:j,jobs:[j],actions:{start:false,startEligible:false,pause:false,resume:false,cancel:false}}));
  const page=h.text(h.render());assert.ok(page.includes(label),state);assert.equal(h.buttons().some(x=>/Send|Arm/.test(x.label)),false,state+' offers no new dispatch');
 }
});
