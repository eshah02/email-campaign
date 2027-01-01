import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Database } from '../database';
import { digest, randomToken } from './crypto';
import { extensionsEnabled, openMail, outboxConfigured, sealMail } from './security-settings';
import { countResendAccountUnit } from '../sending/resend-account-limits';
export function appOrigin(){const u=new URL(process.env.APP_ORIGIN||'http://localhost:3000');if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(u.protocol==='https:'||process.env.NODE_ENV!=='production'&&u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)))throw Error('Valid APP_ORIGIN required');return u.origin;}
type Message={to:string;subject:string;text:string;from?:string};
/** Verification links work for 24 hours; password reset links for 30 minutes. */
export const VERIFY_TTL_MS=24*3600000,RESET_TTL_MS=1800000;
const ttl=(kind:string)=>kind==='RESET'?RESET_TTL_MS:VERIFY_TTL_MS;
// Customer-facing brand for account emails. Display text only: sender address, idempotency keys,
// token handling and URLs are unaffected.
export const AUTH_EMAIL_BRAND='EmailGenZ';
const FOOTER=`\n\n— ${AUTH_EMAIL_BRAND}`;
export const authEmailSubjects={VERIFY:`Verify your ${AUTH_EMAIL_BRAND} email`,RESET:`Reset your ${AUTH_EMAIL_BRAND} password`,SECURITY:`${AUTH_EMAIL_BRAND} account security changed`,INVITE:`Your ${AUTH_EMAIL_BRAND} workspace invitation`} as const;
type Payload={message:Message;authVersion:number;invitationId?:string};
export class MailFailure extends Error {
  constructor(readonly retryable:boolean,readonly ambiguous:boolean,readonly retryAfterMs=60000){super('TRANSACTIONAL_EMAIL_FAILED');}
}
@Injectable()
export class TransactionalEmail implements OnModuleInit,OnModuleDestroy {
  readonly captures:Message[]=[];
  private captured=new Set<string>();
  private timer?:ReturnType<typeof setInterval>;
  private busy=false;
  private active?:Promise<void>;
  fetcher:typeof fetch=fetch;
  constructor(private readonly db:Database){}
  mode(){
    if(extensionsEnabled()&&outboxConfigured()&&process.env.AUTH_EMAIL_MODE==='capture'&&process.env.NODE_ENV!=='production'&&process.env.AUTH_EMAIL_CAPTURE_ENABLED==='true')return 'capture';
    // No unsafe fallback to the former retry implementation.
    if(extensionsEnabled()&&outboxConfigured()&&process.env.AUTH_EMAIL_MODE==='resend'&&process.env.AUTH_EMAIL_DELIVERY_ENABLED==='true'&&process.env.AUTH_EMAIL_API_KEY&&/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(process.env.AUTH_EMAIL_FROM||'')){try{appOrigin();return 'resend';}catch{}}
    return 'off';
  }
  onModuleInit(){this.timer=setInterval(()=>{if(!this.active)this.active=this.tick().catch(()=>{/* No links, provider bodies or addresses in logs. */}).finally(()=>{this.active=undefined;});},2000);this.timer.unref();}
  async onModuleDestroy(){if(this.timer)clearInterval(this.timer);await this.active;}
  async send(message:Message,id:string):Promise<string|undefined>{
    if(this.mode()==='capture'){
      if(!this.captured.has(id)){this.captures.push(message);this.captured.add(id);if(this.captures.length>20)this.captures.shift();if(this.captured.size>1000)this.captured.delete(this.captured.values().next().value!);}
      return;
    }
    if(this.mode()!=='resend')throw new MailFailure(false,false);
    let response:Response;
    try{response=await this.fetcher('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:`Bearer ${process.env.AUTH_EMAIL_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':id},body:JSON.stringify({from:message.from,to:[message.to],subject:message.subject,text:message.text})});}
    catch{throw new MailFailure(true,true);}
    if(!response.ok){
      const delay=response.headers.get('retry-after'),seconds=delay&&/^\d+$/.test(delay)?Number(delay):60;
      await response.body?.cancel();
      throw new MailFailure(response.status===429||response.status>=500,response.status===409||response.status>=500,Math.min(3600000,Math.max(60000,seconds*1000)));
    }
    // Shared Resend account allowance: account emails count towards it (never blocked by it).
    await countResendAccountUnit(this.db);
    try{const result=await response.json();return typeof result?.id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(result.id)?result.id:undefined;}catch{return;}
  }
  async enqueue(tx:any,userId:string,kind:string){return tx.authMail.create({data:{userId,kind}});}
  async enqueueInvitation(tx:any,userId:string,invitationId:string,to:string,token:string,expiresAt:Date){
    const user=await tx.user.findUniqueOrThrow({where:{id:userId},select:{authVersion:true}});
    const job=await tx.authMail.create({data:{userId,kind:'INVITE'}});
    const payload:Payload={authVersion:user.authVersion,invitationId,message:{to,from:process.env.AUTH_EMAIL_FROM||'capture@example.test',subject:authEmailSubjects.INVITE,text:`You have been invited to a ${AUTH_EMAIL_BRAND} workspace. Sign in or create your own account at ${appOrigin()}. Open Workspaces and paste this invitation code:\n${token}\n\nThis code expires in seven days and works only for the email address receiving this message. Never share it. ${AUTH_EMAIL_BRAND} will never ask for your password by email.${FOOTER}`}};
    await tx.authMailEnvelope.create({data:{jobId:job.id,payloadCiphertext:sealMail(job.id,payload),expiresAt}});
    return job;
  }
  async prepare(job:{id:string;userId:string;kind:string;createdAt:Date;attempts:number}){
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'auth:'+job.userId}))`;
      const claim=await tx.authMail.findUnique({where:{id:job.id},select:{state:true,attempts:true}});
      if(!claim||claim.state!=='RUNNING'||claim.attempts!==job.attempts+1)return null;
      const user=await tx.user.findUniqueOrThrow({where:{id:job.userId}});
      const existing=await tx.authMailEnvelope.findUnique({where:{jobId:job.id}});
      if(existing){
        const payload=openMail<Payload>(job.id,existing.payloadCiphertext);
        if(job.kind==='INVITE'){
          if(typeof payload.invitationId!=='string')throw new MailFailure(false,false);
          const invitation=await tx.invitation.findUnique({where:{id:payload.invitationId}});
          if(!invitation||invitation.acceptedAt||invitation.expiresAt<=new Date()||invitation.email!==payload.message.to)return null;
          const member=await tx.membership.findUnique({where:{workspaceId_userId:{workspaceId:invitation.workspaceId,userId:job.userId}}});
          if(!member||member.status!=='ACTIVE'||!['OWNER','ADMIN'].includes(member.role)||member.role==='ADMIN'&&invitation.role==='ADMIN')return null;
        }
        return existing.expiresAt>new Date()&&payload.authVersion===user.authVersion?{...existing,payload}:null;
      }
      // Invitations must have their original encrypted payload, created atomically
      // with the invitation. Never mint a replacement token or use the security-mail fallback.
      if(job.kind==='INVITE')throw new MailFailure(false,false);
      // Old per-attempt jobs (or a crash before preparation) have no recoverable
      // provider payload. Quarantine rather than risk a second accepted message.
      if(job.attempts>0)throw new MailFailure(false,true);
      if(job.kind==='VERIFY'&&user.emailVerifiedAt)return null;
      const expiresAt=new Date(Math.min(job.createdAt.getTime()+VERIFY_TTL_MS,Date.now()+ttl(job.kind)));
      if(expiresAt<=new Date())return null;
      let message:Message;
      if(['VERIFY','RESET'].includes(job.kind)){
        const token=randomToken();
        // One token and encrypted payload per logical job (a delivery retry reuses the envelope above and
        // never mints a new token). A new email replaces the links from earlier ones of the same kind.
        await tx.authToken.updateMany({where:{userId:user.id,purpose:job.kind,consumedAt:null},data:{consumedAt:new Date()}});
        await tx.authToken.create({data:{userId:user.id,purpose:job.kind,tokenHash:digest(token),authVersion:user.authVersion,expiresAt}});
        const url=`${appOrigin()}/auth/${job.kind==='RESET'?'reset-password':'verify-email'}#token=${token}`;
        message={to:user.email,subject:job.kind==='RESET'?authEmailSubjects.RESET:authEmailSubjects.VERIFY,text:`${job.kind==='RESET'?`Reset your ${AUTH_EMAIL_BRAND} password within 30 minutes`:`Verify your ${AUTH_EMAIL_BRAND} email within 24 hours`}:\n${url}\n\nIf you did not request this, ignore this message. Never share this link.${FOOTER}`};
      }else message={to:user.email,subject:authEmailSubjects.SECURITY,text:`Your ${AUTH_EMAIL_BRAND} password, authenticator or account sessions were changed. If this was not you, recover your account or contact your service administrator. ${AUTH_EMAIL_BRAND} will never ask for your password by email.${FOOTER}`};
      message.from=process.env.AUTH_EMAIL_FROM||'capture@example.test';
      const payload:Payload={message,authVersion:user.authVersion};
      const envelope=await tx.authMailEnvelope.create({data:{jobId:job.id,payloadCiphertext:sealMail(job.id,payload),expiresAt}});
      return {...envelope,payload};
    });
  }
  async tick(){
    if(this.busy||this.mode()==='off'||!extensionsEnabled()||!outboxConfigured())return;
    this.busy=true;
    try{
      const now=new Date();
      const job=await this.db.authMail.findFirst({where:{attempts:{lt:3},nextAttemptAt:{lte:now},OR:[{state:'PENDING'},{state:'RUNNING',leaseUntil:{lt:now}}]},orderBy:{createdAt:'asc'}});
      if(!job)return;
      const fence={id:job.id,attempts:job.attempts+1,state:'RUNNING'};
      const claimed=await this.db.authMail.updateMany({where:{id:job.id,attempts:job.attempts,OR:[{state:'PENDING'},{state:'RUNNING',leaseUntil:{lt:now}}]},data:{state:'RUNNING',attempts:{increment:1},leaseUntil:new Date(Date.now()+60000)}});
      if(!claimed.count)return;
      if(Date.now()-job.createdAt.getTime()>ttl(job.kind)){
        await this.db.authMail.updateMany({where:fence,data:{state:job.attempts?'UNCERTAIN':'EXPIRED',leaseUntil:null}});return;
      }
      let submitted=false;
      try{
        const prepared=await this.prepare(job);
        if(!prepared){await this.db.authMail.updateMany({where:fence,data:{state:'EXPIRED',leaseUntil:null}});return;}
        const id=await this.send(prepared.payload.message,'campaignos-auth/'+job.id);
        submitted=true;
        if(id)await this.db.authMailEnvelope.update({where:{jobId:job.id},data:{providerMessageId:id}});
        await this.db.authMail.updateMany({where:fence,data:{state:'DONE',leaseUntil:null}});
      }catch(error){
        const failure=error instanceof MailFailure?error:new MailFailure(submitted,submitted),retry=failure.retryable&&job.attempts<2;
        await this.db.authMail.updateMany({where:fence,data:{state:retry?'PENDING':failure.ambiguous?'UNCERTAIN':'FAILED',nextAttemptAt:new Date(Date.now()+failure.retryAfterMs),leaseUntil:null}});
        await this.db.authSecurityEvent.create({data:{userId:job.userId,kind:failure.ambiguous?'EMAIL_DELIVERY_UNCERTAIN':'EMAIL_DELIVERY_FAILED'}});
      }
    }finally{this.busy=false;}
  }
}
