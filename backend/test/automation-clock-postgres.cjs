require('./local-qa-only.cjs');
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process'),{PrismaClient}=require('@prisma/client');
const {NestFactory}=require('@nestjs/core'),{register}=require('./auth-fixtures.cjs');

test('committed tag events are admitted immediately using the database clock',{timeout:180000},async()=>{
 const target=new URL(process.env.DATABASE_URL),expected=process.env.CAMPAIGNOS_ISOLATED_DATABASE;
 assert.match(expected||'',/^campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,'5432');assert.equal(target.pathname,'/'+expected);
 Object.assign(process.env,{AUTOMATION_ENGINE_ENABLED:'false',ENABLE_CAMPAIGN_SENDING:'false',GOOGLE_GMAIL_SENDING_ENABLED:'false',ANALYTICS_AUTOMATIC_ENABLED:'false',APP_ORIGIN:'http://localhost:3000'});
 const root=new PrismaClient();
 const [identity]=await root.$queryRaw`SELECT current_database() AS database,inet_server_port() AS port`;
 assert.equal(identity.database,expected);assert.equal(identity.port,5432);
 const schema='campaignos_clock_'+Date.now();
 await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();
 target.searchParams.set('schema',schema);process.env.DATABASE_URL=target.href;
 const migration=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});
 assert.equal(migration.status,0,'Isolated clock-test migrations must succeed');
 const {AppModule}=require('../dist/module'),{Database}=require('../dist/database');
 const {AutomationEngine}=require('../dist/automation/automation.engine'),{SendingService}=require('../dist/sending/sending.service');
 const {ApiErrors}=require('../dist/api-errors'),{starterJourney}=require('../dist/automation/workflow');
 const app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());
 await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(Database),engine=app.get(AutomationEngine);
 engine.stopPolling();app.get(SendingService).stopPolling();process.env.AUTOMATION_ENGINE_ENABLED='true';
 let cookie;
 async function good(actor,route,method='GET',body){
  const response=await fetch(base+'/api'+route,{method,headers:{'Content-Type':'application/json',Origin:'http://localhost:3000',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
  const data=await response.json();assert.ok(response.status<300,'Clock fixture API request failed: '+response.status);return data;
 }
 try{
  await register(app,good,'owner',{email:'clock-owner@example.test',password:'TestPassword!123',name:'Clock fixture'});
  const workspace=(await good('owner','/workspaces','POST',{name:'Isolated event-clock regression'})).workspace.id;
  const tag=await good('owner',`/workspaces/${workspace}/tags`,'POST',{name:'Clock event',color:'#5795ff'});
  const prefix=`/workspaces/${workspace}/automations`,graph={nodes:[{id:'start',type:'trigger',position:{x:0,y:0},data:{label:'Start',config:{event:'TAG_ADDED',tagId:tag.id}}},{id:'finish',type:'end',position:{x:0,y:200},data:{label:'Finish',config:{}}}],edges:[{id:'next',source:'start',target:'finish',sourceHandle:'next'}],settings:{...starterJourney().settings,maxConcurrent:10000}};
  const flow=await good('owner',prefix,'POST',{name:'Immediate admission',graph});
  const published=await good('owner',prefix+'/'+flow.id+'/publish','POST',{draftRevision:flow.draftRevision});
  await good('owner',prefix+'/'+flow.id+'/activate','POST',{version:published.version});
  for(let i=0;i<100;i++){
   const result=await good('owner',`/workspaces/${workspace}/contacts`,'POST',{email:`clock-${i}@example.test`,status:'SUBSCRIBED',consent:{source:'Isolated event-clock opt-in',occurredAt:new Date(Date.now()-1000).toISOString()}}),contact=result.contact||result;
   await db.contactTag.create({data:{workspaceId:workspace,contactId:contact.id,tagId:tag.id}});
   await engine.events();
   assert.equal(await db.automationEnrollment.count({where:{workflowId:flow.id,contactId:contact.id}}),1,'A committed tag event must be admitted on its first processing call');
  }
  assert.equal(await db.campaignSendJob.count({where:{workspaceId:workspace}}),0,'Clock regression must not create any dispatch job');
 }finally{await app.close();}
});
