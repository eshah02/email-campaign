import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Database } from '../database';
import { buildSegmentWhere } from '../saas.controller';
import { parseImportFile } from '../import-file';
import { classify, DomainEvidence, DomainLists, parseAddress, Signals, SmtpEvidence } from './verification-core';
import { queryDomain } from './verification-core';
import { numberSetting, resolvePublicHost, SmtpCapacity, smtpConfiguration, smtpSession } from './smtp';

const terminal=['VALID','INVALID','RISKY','UNKNOWN','ERROR'];
const fail=(message:string):never=>{throw new BadRequestException(message);};
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export const jobSelect={id:true,workspaceId:true,filename:true,sourceType:true,depth:true,state:true,total:true,processed:true,valid:true,invalid:true,risky:true,unknown:true,errors:true,duplicates:true,createdAt:true,startedAt:true,completedAt:true};

@Injectable()
export class VerificationService implements OnModuleInit,OnModuleDestroy {
  private timer?:ReturnType<typeof setInterval>;
  private active=new Map<string,AbortController>();
  private claiming=false;
  private lists=new DomainLists();
  readonly capacity:SmtpCapacity;
  private domains=new Map<string,Promise<DomainEvidence>>();
  constructor(private readonly db:Database){this.capacity=new SmtpCapacity(db);}
  onModuleInit(){this.timer=setInterval(()=>{void this.tick().catch(()=>{});},500);}
  async onModuleDestroy(){if(this.timer)clearInterval(this.timer);for(const controller of this.active.values())controller.abort();}

  async settings(workspaceId:string){
    const config=smtpConfiguration();const stored=await this.db.verificationSetting.findUnique({where:{workspaceId}});
    return{smtpEnabled:stored?.smtpEnabled||false,infrastructureEnabled:config.enabled,requireTls:config.requireTls,allowedDomains:config.allowed,blockedDomains:config.blocked,catchAllEvidence:stored?.catchAllEvidence||{},datasetVersion:this.lists.version,limits:{batch:10000,concurrency:numberSetting('VERIFY_WORKERS',8,1,16),globalSmtp:numberSetting('VERIFY_SMTP_GLOBAL_LIMIT',10,1,10)},limitations:'Basic checks verify syntax and mail routing, not mailbox existence. SMTP acceptance is not proof of delivery. No message body or random catch-all recipient is sent.'};
  }
  async updateSettings(workspaceId:string,body:any){
    if(typeof body?.smtpEnabled!=='boolean')fail('smtpEnabled must be boolean');
    if(body.smtpEnabled&&(!smtpConfiguration().enabled||body.operatorAuthorized!==true))fail('Configure authorized SMTP infrastructure and explicitly confirm authorization first');
    let evidence:Record<string,unknown>|undefined;
    if(body.catchAllEvidence!==undefined){
      if(!body.catchAllEvidence||typeof body.catchAllEvidence!=='object'||Array.isArray(body.catchAllEvidence)||Object.keys(body.catchAllEvidence).length>100)fail('Invalid catch-all evidence');
      evidence={};
      for(const [domain,raw]of Object.entries(body.catchAllEvidence)){
        const item=raw as any;
        if(parseAddress(`operator@${domain}`).domain!==domain||!['YES','NO','UNKNOWN'].includes(item?.status)||typeof item.reference!=='string'||!item.reference.trim()||item.reference.length>300||!Number.isFinite(Date.parse(item.expiresAt))||Date.parse(item.expiresAt)<=Date.now()||Date.parse(item.expiresAt)>Date.now()+7*86400000||body.operatorAuthorized!==true)fail('Catch-all evidence requires a canonical domain, status, reference, authorization, and expiry within seven days');
        evidence[domain]={status:item.status,reference:item.reference,expiresAt:item.expiresAt,source:'operator_attestation'};
      }
    }
    await this.db.verificationSetting.upsert({where:{workspaceId},create:{workspaceId,smtpEnabled:body.smtpEnabled,...(evidence?{catchAllEvidence:json(evidence)}:{})},update:{smtpEnabled:body.smtpEnabled,...(evidence?{catchAllEvidence:json(evidence)}:{})}});
    return this.settings(workspaceId);
  }
  async upload(body:any){const parsed=await parseImportFile(body?.filename,body?.file);return{...parsed,rows:parsed.rows.slice(0,5),total:parsed.rows.length};}

  async create(workspaceId:string,actor:string,body:any){
    if(!body||!['basic','deep'].includes(body.depth))fail('Select basic or deep verification');
    const setting=await this.settings(workspaceId);
    if(body.depth==='deep'&&(!setting.smtpEnabled||!setting.infrastructureEnabled))fail('Deep verification is disabled; basic mode remains available');
    let inputs:{email:string;contactId?:string}[]=[],sourceType='paste',filename='Pasted addresses';
    if(body.file!==undefined){
      const parsed=await parseImportFile(body.filename,body.file);const column=parsed.headers.indexOf(body.emailColumn);
      if(column<0)fail('Map the email column');inputs=parsed.rows.map(row=>({email:row[column]}));sourceType='upload';filename=body.filename;
    }else if(body.contactIds!==undefined||body.segmentId!==undefined||body.staleBefore!==undefined){
      let where:Prisma.ContactWhereInput={workspaceId};
      if(body.segmentId){const segment=await this.db.segment.findFirst({where:{id:String(body.segmentId),workspaceId}});if(!segment)throw new NotFoundException('Segment not found');where=segment!.filterJson?buildSegmentWhere(segment!.filterJson,workspaceId):{workspaceId,segmentMembers:{some:{workspaceId,segmentId:segment!.id}}};sourceType='segment';}
      else if(body.staleBefore!==undefined){if(typeof body.staleBefore!=='string'||!Number.isFinite(Date.parse(body.staleBefore)))fail('Invalid stale cutoff');where.OR=[{verifiedAt:null},{verifiedAt:{lt:new Date(body.staleBefore)}}];sourceType='stale_contacts';}
      else{if(!Array.isArray(body.contactIds)||!body.contactIds.length||body.contactIds.length>10000||body.contactIds.some((v:unknown)=>typeof v!=='string'||v.length>100))fail('Select 1–10,000 contacts');where.id={in:body.contactIds};sourceType='contacts';}
      const contacts=await this.db.contact.findMany({where,select:{id:true,email:true},take:10001,orderBy:{id:'asc'}});
      if(sourceType==='contacts'&&contacts.length!==new Set(body.contactIds).size)fail('One or more contacts are unavailable in this workspace');
      inputs=contacts.map(contact=>({email:contact.email,contactId:contact.id}));filename=sourceType==='segment'?'Audience segment':'Workspace contacts';
    }else{
      if(!Array.isArray(body.emails)||body.emails.some((v:unknown)=>typeof v!=='string'||v.length>1000))fail('emails must be an array of mailbox strings');
      inputs=body.emails.map((email:string)=>({email}));
    }
    if(!inputs.length||inputs.length>10000)fail('A job requires 1–10,000 addresses');
    const unique=new Map<string,{email:string;contactId?:string;normalizedEmail?:string;domain?:string}>();
    for(const input of inputs){const parsed=parseAddress(input.email);const key=parsed.valid?parsed.email:input.email.trim();if(!unique.has(key))unique.set(key,{...input,email:input.email.trim(),...(parsed.valid?{normalizedEmail:parsed.email,domain:parsed.domain}:{})});}
    return this.db.$transaction(async tx=>{
      // Serialize enqueue quotas across API processes for this workspace.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}))`;
      if(await tx.verificationJob.count({where:{workspaceId,state:{in:['pending','running','paused']}}})>=5)fail('At most five unfinished verification jobs per workspace');
      const job=await tx.verificationJob.create({data:{workspaceId,createdBy:actor,sourceType,filename,depth:body.depth,total:unique.size,duplicates:inputs.length-unique.size}});
      const rows=[...unique.values()];for(let i=0;i<rows.length;i+=500)await tx.emailRecord.createMany({data:rows.slice(i,i+500).map(row=>({...row,...(row.contactId?{contactWorkspaceId:workspaceId}:{}),workspaceId,jobId:job.id}))});
      return tx.verificationJob.findUniqueOrThrow({where:{id:job.id},select:jobSelect});
    },{timeout:30000});
  }
  async job(workspaceId:string,id:string){const job=await this.db.verificationJob.findFirst({where:{id,workspaceId},select:jobSelect});if(!job)throw new NotFoundException('Verification job not found');return job;}
  async list(workspaceId:string,page=1){const where={workspaceId};const [items,total]=await Promise.all([this.db.verificationJob.findMany({where,select:jobSelect,orderBy:{createdAt:'desc'},take:20,skip:(page-1)*20}),this.db.verificationJob.count({where})]);return{items,total,page,pageSize:20};}
  async summary(workspaceId:string){
    const [totals,recent,trend]=await Promise.all([this.db.verificationJob.aggregate({where:{workspaceId},_sum:{total:true,processed:true,valid:true,invalid:true,risky:true,unknown:true,errors:true}}),this.list(workspaceId),this.db.verificationJob.findMany({where:{workspaceId,createdAt:{gte:new Date(Date.now()-7*86400000)}},select:{createdAt:true,processed:true},orderBy:{createdAt:'asc'},take:1000})]);
    const days=Array.from({length:7},(_,i)=>({day:new Date(Date.now()-(6-i)*86400000).toISOString().slice(0,10),processed:0}));for(const job of trend){const day=days.find(d=>d.day===job.createdAt.toISOString().slice(0,10));if(day)day.processed+=job.processed;}
    return{...Object.fromEntries(Object.entries(totals._sum).map(([key,value])=>[key,value||0])),recentJobs:recent.items,trend:days};
  }
  resultsWhere(workspaceId:string,id:string,query:Record<string,string>):Prisma.EmailRecordWhereInput{
    const where:Prisma.EmailRecordWhereInput={workspaceId,jobId:id};if(query.status){if(!terminal.includes(query.status))fail('Invalid result status');where.status=query.status as any;}
    if(query.search)where.email={contains:query.search.slice(0,120),mode:'insensitive'};return where;
  }
  async results(workspaceId:string,id:string,query:Record<string,string>){
    await this.job(workspaceId,id);const page=Math.max(1,Math.min(10000,parseInt(query.page)||1)),pageSize=Math.max(1,Math.min(100,parseInt(query.pageSize)||25));
    const where=this.resultsWhere(workspaceId,id,query),sort=['email','status','confidence','verifiedAt'].includes(query.sort)?query.sort:'email';
    const [items,total]=await Promise.all([this.db.emailRecord.findMany({where,orderBy:[{[sort]:query.direction==='desc'?'desc':'asc'},{id:'asc'}],take:pageSize,skip:(page-1)*pageSize}),this.db.emailRecord.count({where})]);return{items,total,page,pageSize};
  }
  async detail(workspaceId:string,jobId:string,id:string){const record=await this.db.emailRecord.findFirst({where:{id,jobId,workspaceId},include:{attemptHistory:{orderBy:{attempt:'asc'}}}});if(!record)throw new NotFoundException('Result not found');return record;}
  async action(workspaceId:string,id:string,action:string){
    await this.job(workspaceId,id);
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
      const job=await tx.verificationJob.findUniqueOrThrow({where:{id}});
      if(['completed','cancelled'].includes(job.state))fail('This job has already reached a terminal state');
      if(action==='cancel'){
        await tx.emailRecord.updateMany({where:{jobId:id,workspaceId,state:{notIn:['done','cancelled']}},data:{state:'cancelled',status:'UNKNOWN',reasonCode:'CANCELLED',reason:'Cancelled by a workspace operator',verifiedAt:null,leaseToken:null,leaseUntil:null}});
        await tx.verificationJob.update({where:{id},data:{state:'cancelled',completedAt:new Date()}});
        for(const [recordId,controller]of this.active){const record=await tx.emailRecord.findFirst({where:{id:recordId,jobId:id},select:{id:true}});if(record)controller.abort();}
      }else await tx.verificationJob.update({where:{id},data:{state:action==='pause'?'paused':'pending'}});
      return tx.verificationJob.findUniqueOrThrow({where:{id},select:jobSelect});
    });
  }

  private async domain(domain:string):Promise<DomainEvidence>{
    const cached=await this.db.domainVerificationCache.findUnique({where:{domain}});if(cached&&cached.expiresAt>new Date())return cached.evidence as unknown as DomainEvidence;
    if(this.domains.has(domain))return this.domains.get(domain)!;
    const pending=queryDomain(domain,numberSetting('VERIFY_DNS_TIMEOUT_MS',3000)).then(async result=>{await this.db.domainVerificationCache.upsert({where:{domain},create:{domain,evidence:json(result),expiresAt:new Date(Date.now()+result.ttl*1000)},update:{evidence:json(result),expiresAt:new Date(Date.now()+result.ttl*1000),checkedAt:new Date()}});return result;}).finally(()=>this.domains.delete(domain));
    this.domains.set(domain,pending);return pending;
  }
  async verify(email:string,workspaceId:string,depth:string,signal:AbortSignal):Promise<Signals>{
    const address=parseAddress(email);if(!address.valid)return classify(address,undefined,this.lists);
    const dns=await this.domain(address.domain!);let smtp:SmtpEvidence|undefined;
    const settings=await this.db.verificationSetting.findUnique({where:{workspaceId}}),config=smtpConfiguration();
    const evidence=(settings?.catchAllEvidence as any)?.[address.domain!];const catchAll=evidence&&Date.parse(evidence.expiresAt)>Date.now()?evidence.status:'NOT_TESTED';
    if(depth==='deep'&&dns.mx.length&&!dns.error&&!dns.nullMx){
      if(!config.enabled||!settings?.smtpEnabled||!config.allowed.includes(address.domain!)||config.blocked.includes(address.domain!))smtp={smtpChecked:false,smtpAccepted:null,smtpState:'POLICY_BLOCKED',reasonCode:'OPERATOR_POLICY',retryable:false};
      else{
        // Try MX hosts in preference order only after transient infrastructure
        // failures; never continue probing after a policy reply or RCPT evidence.
        for(const mx of dns.mx.slice(0,3)){
          if(signal.aborted)break;
          const blocked=await this.db.verificationDestination.findMany({where:{key:{in:[`domain:${address.domain}`,`mx:${mx.exchange}`]},policyBlocked:true}});
          if(blocked.length){smtp={smtpChecked:false,smtpAccepted:null,smtpState:'POLICY_BLOCKED',reasonCode:'DESTINATION_POLICY',retryable:false};break;}
          let ip:string;
          try{ip=await resolvePublicHost(mx.exchange,numberSetting('VERIFY_DNS_TIMEOUT_MS',3000));}catch(error){smtp={smtpChecked:false,smtpAccepted:null,smtpState:(error as Error).message==='UNSAFE_TARGET'?'POLICY_BLOCKED':'TEMPORARY_FAILURE',reasonCode:(error as Error).message,retryable:(error as Error).message!=='UNSAFE_TARGET'};continue;}
          const lease=await this.capacity.acquire(address.domain!,mx.exchange);
          if(!lease){smtp={smtpChecked:false,smtpAccepted:null,smtpState:'TEMPORARY_FAILURE',reasonCode:'CAPACITY_WAIT',retryable:true};break;}
          let outcome:SmtpEvidence={smtpChecked:false,smtpAccepted:null,smtpState:'UNKNOWN',reasonCode:'SESSION_FAILED',retryable:false};
          try{outcome=await smtpSession({address:address.email,host:mx.exchange,ip,ehlo:config.ehlo,sender:config.sender,requireTls:config.requireTls,signal});smtp={...outcome,mxHost:mx.exchange};}
          finally{await this.capacity.release(lease,address.domain!,mx.exchange,outcome);}
          if(smtp.smtpChecked||smtp.smtpState!=='TEMPORARY_FAILURE')break;
        }
      }
    }
    const result=classify(address,dns,this.lists,smtp,catchAll);result.evidence={...result.evidence,smtp:smtp||null,catchAll:evidence&&catchAll!=='NOT_TESTED'?evidence:null};return result;
  }

  async tick(){
    if(this.claiming)return;this.claiming=true;
    try{
      const slots=numberSetting('VERIFY_WORKERS',8,1,16)-this.active.size;if(slots<=0)return;
      const claimed=await this.db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(718032)`;
        const now=new Date();
        // Expired record leases are reclaimable after process failure. Attempts
        // are capped; a crash cannot leave a record or job permanently active.
        const candidates=await tx.emailRecord.findMany({where:{job:{state:{in:['pending','running']}},OR:[{state:{in:['queued','retry']},nextAttemptAt:{lte:now}},{state:'processing',leaseUntil:{lt:now}}]},orderBy:[{nextAttemptAt:'asc'},{id:'asc'}],take:slots});
        const ids:string[]=[];
        for(const record of candidates){
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${record.jobId}))`;
          const job=await tx.verificationJob.findUniqueOrThrow({where:{id:record.jobId}});
          if(!['pending','running'].includes(job.state))continue;
          const leaseMs=Math.max(120000,3*(numberSetting('VERIFY_SESSION_TIMEOUT_MS',20000)+numberSetting('VERIFY_DNS_TIMEOUT_MS',3000))+30000);
          await tx.emailRecord.update({where:{id:record.id},data:{state:'processing',leaseToken:randomUUID(),leaseUntil:new Date(Date.now()+leaseMs)}});
          await tx.verificationJob.update({where:{id:record.jobId},data:{state:'running',startedAt:job.startedAt||new Date()}});ids.push(record.id);
        }
        return tx.emailRecord.findMany({where:{id:{in:ids}},include:{job:{select:{depth:true}}}});
      });
      for(const record of claimed){const controller=new AbortController();this.active.set(record.id,controller);void this.process(record,controller).finally(()=>this.active.delete(record.id));}
    }finally{this.claiming=false;}
  }
  private async process(record:any,controller:AbortController){
    const start=Date.now();
    const monitor=setInterval(()=>{void this.db.verificationJob.findUnique({where:{id:record.jobId},select:{state:true}}).then(job=>{if(!job||job.state==='cancelled')controller.abort();}).catch(()=>{});},1000);
    try{
      let result:Signals;
      try{result=await this.verify(record.email,record.workspaceId,record.job.depth,controller.signal);}catch{result={...classify(parseAddress(record.email),undefined,this.lists),status:'ERROR',reasonCode:'ENGINE_ERROR',reason:'An internal verification error occurred; no mailbox conclusion was drawn.',retryable:true};}
      const capacityWait=result.reasonCode==='CAPACITY_WAIT';const attempt=record.attempts+(capacityWait?0:1);
      const retry=result.retryable&&(capacityWait||attempt<numberSetting('VERIFY_MAX_ATTEMPTS',3,1,3))&&!controller.signal.aborted;
      await this.db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${record.jobId}))`;
        const current=await tx.emailRecord.findUniqueOrThrow({where:{id:record.id}}),job=await tx.verificationJob.findUniqueOrThrow({where:{id:record.jobId}});
        if(current.leaseToken!==record.leaseToken||job.state==='cancelled')return;
        const delay=capacityWait?5000:Math.min(60000,2000*2**Math.max(0,attempt-1))+Math.floor(Math.random()*1000);
        const data={status:result.status,reason:result.reason,reasonCode:result.reasonCode,confidence:result.confidence,syntaxValid:result.syntaxValid,domainExists:result.domainExists,mxFound:result.mxFound,nullMx:result.nullMx,isDisposable:result.isDisposable,isRoleBased:result.isRoleBased,smtpChecked:result.smtpChecked,smtpAccepted:result.smtpAccepted,smtpCode:result.smtpCode??null,smtpEnhancedCode:result.smtpEnhancedCode??null,smtpState:result.smtpState,catchAllStatus:result.catchAllStatus,mxHost:result.mxHost||null,evidence:json(result.evidence),attempts:attempt,leaseToken:null,leaseUntil:null};
        await tx.emailRecord.update({where:{id:record.id},data:{...data,state:retry?'retry':'done',nextAttemptAt:new Date(Date.now()+delay),verifiedAt:retry?null:new Date()}});
        if(!capacityWait)await tx.verificationAttempt.upsert({where:{recordId_attempt:{recordId:record.id,attempt}},create:{workspaceId:record.workspaceId,recordId:record.id,attempt,mxHost:result.mxHost,smtpCode:result.smtpCode,enhancedCode:result.smtpEnhancedCode,errorType:result.reasonCode,duration:Date.now()-start},update:{}});
        if(!retry){
          if(record.contactId)await tx.contact.updateMany({where:{id:record.contactId,workspaceId:record.workspaceId,email:record.email,OR:[{verifiedAt:null},{verifiedAt:{lt:job.createdAt}}]},data:{verificationStatus:result.status,verifiedAt:new Date(),verificationEvidence:json({...result,jobId:record.jobId,recordId:record.id})}});
          const counter={VALID:'valid',INVALID:'invalid',RISKY:'risky',UNKNOWN:'unknown',ERROR:'errors'}[result.status];
          const complete=job.processed+1===job.total && await tx.emailRecord.count({where:{jobId:record.jobId,state:{notIn:['done','cancelled']}}})===0;
          await tx.verificationJob.update({where:{id:record.jobId},data:{processed:{increment:1},[counter]:{increment:1},...(complete?{state:'completed',completedAt:new Date()}:{})}});
        }
      },{timeout:15000});
    }catch{/* A failed commit leaves a reclaimable lease; it never counts as done. */}
    finally{clearInterval(monitor);}
  }
}
