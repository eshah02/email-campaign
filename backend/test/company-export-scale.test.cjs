// D-C5 scale check for the CSV report export, with a counting in-memory database (no PostgreSQL, no network).
// Measures what the production code does at 10,000 deliveries: database round trips per batch (no N+1),
// streaming (rows leave before the last batch is read) and the shape of the output.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {writeExport}=require('../dist/company/report-export');

function fakeDb(total){
 const jobs=Array.from({length:total},(_,i)=>({id:String(i).padStart(8,'0'),state:'COMPLETED',createdAt:new Date(Date.UTC(2026,11,1)),actorUserId:'u'+(i%25),campaign:{id:'c'+i,name:'Campaign '+i,status:'COMPLETED',ownerUserId:'u'+(i%25)}}));
 const calls={jobs:0,groupBy:0,events:0,users:0};
 return {calls,db:{
  campaignSendJob:{findMany:async({take,cursor,skip})=>{calls.jobs++;const start=cursor?jobs.findIndex(j=>j.id===cursor.id)+(skip||0):0;return jobs.slice(start,start+take);}},
  campaignRecipient:{groupBy:async({where})=>{calls.groupBy++;return where.jobId.in.map(jobId=>({jobId,_count:{_all:10}}));}},
  analyticsEvent:{groupBy:async()=>{calls.events++;return [];}},
  user:{findMany:async({where})=>{calls.users++;return where.id.in.map(id=>({id,displayName:'Person '+id}));}},
 }};
}
function fakeRes(){const r={chunks:[],headers:{},status(){return r;},setHeader(k,v){r.headers[k]=v;},write(c){r.chunks.push(c);return true;},end(){r.ended=true;}};return r;}

test('export of 10,000 deliveries: fixed queries per 200-row batch, streamed, every row written',async()=>{
 const {db,calls}=fakeDb(10000),res=fakeRes();
 let firstWriteBeforeLastRead=false;const orig=db.campaignSendJob.findMany;
 db.campaignSendJob.findMany=async a=>{const r=await orig(a);if(calls.jobs===50&&res.chunks.length>200)firstWriteBeforeLastRead=true;return r;};
 const t0=process.hrtime.bigint(),heap0=process.memoryUsage().heapUsed;
 await writeExport(db,{type:'campaigns',days:30,since:new Date(0),company:true,campaignId:null,where:{workspaceId:'w'},filename:'x.csv'},res);
 const ms=Number(process.hrtime.bigint()-t0)/1e6;
 const lines=res.chunks.join('').split('\r\n').filter(Boolean);
 assert.equal(lines.length,1+10000,'header plus one row per delivery');
 assert.equal(calls.jobs,51,'50 full batches plus the empty read that ends the loop');
 assert.equal(calls.groupBy,50*6,'six grouped counts per batch, never one query per delivery');
 assert.equal(calls.events,50);assert.equal(calls.users,50);
 assert.ok(firstWriteBeforeLastRead,'rows are written while later batches are still being read (streaming)');
 console.log(`# export scale: 10000 rows, ${calls.jobs+calls.groupBy+calls.events+calls.users} queries, ${ms.toFixed(0)} ms, heap delta ${((process.memoryUsage().heapUsed-heap0)/1048576).toFixed(1)} MB (in-memory database; measures code path, not PostgreSQL)`);
});
