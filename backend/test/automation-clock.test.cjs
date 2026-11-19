require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {AutomationEngine}=require('../dist/automation/automation.engine');
test('event admission uses PostgreSQL UTC time instead of a lagging application clock',async()=>{
 const old=process.env.AUTOMATION_ENGINE_ENABLED;process.env.AUTOMATION_ENGINE_ENABLED='true';
 try{
  const databaseTime=new Date(Date.now()+3600000),queries=[];let filter;
  const tx={$queryRaw:async parts=>{const text=parts.join('');queries.push(text);return text.includes('pg_try_advisory')?[{ok:true}]:[{now:databaseTime}];},automationEvent:{findMany:async args=>{filter=args.where;return [];}}};
  const engine=new AutomationEngine({$transaction:async action=>action(tx)},null,null);
  assert.equal(await engine.events(),0);assert.equal(filter.nextAttemptAt.lte,databaseTime);
  assert.equal(filter.processedAt,null);assert.match(queries[1],/clock_timestamp\(\).*AT TIME ZONE 'UTC'.*timestamp\(3\)/);
 }finally{if(old===undefined)delete process.env.AUTOMATION_ENGINE_ENABLED;else process.env.AUTOMATION_ENGINE_ENABLED=old;}
});
test('event admission retains nonblocking locking and fails closed on database clock failure',async()=>{
 const old=process.env.AUTOMATION_ENGINE_ENABLED;process.env.AUTOMATION_ENGINE_ENABLED='true';
 try{
  let reads=0,queries=0;const tx={$queryRaw:async()=>{queries++;return [{ok:false}];},automationEvent:{findMany:async()=>{reads++;return [];}}};
  const engine=new AutomationEngine({$transaction:async action=>action(tx)},null,null);
  assert.equal(await engine.events(),0);assert.equal(queries,1);assert.equal(reads,0);
  tx.$queryRaw=async parts=>{if(parts.join('').includes('pg_try_advisory'))return [{ok:true}];throw Error('Synthetic database clock unavailable');};
  await assert.rejects(()=>engine.events(),/Synthetic database clock unavailable/);assert.equal(reads,0);
 }finally{if(old===undefined)delete process.env.AUTOMATION_ENGINE_ENABLED;else process.env.AUTOMATION_ENGINE_ENABLED=old;}
});
