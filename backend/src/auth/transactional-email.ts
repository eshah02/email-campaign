import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Database } from '../database';
import { digest, randomToken } from './crypto';

export function appOrigin(){const u=new URL(process.env.APP_ORIGIN||'http://localhost:3000');if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(u.protocol==='https:'||process.env.NODE_ENV!=='production'&&u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)))throw Error('Valid APP_ORIGIN required');return u.origin;}
type Message={to:string;subject:string;text:string};
@Injectable()
export class TransactionalEmail implements OnModuleInit,OnModuleDestroy {
  // Memory-only local test sink. No capture HTTP endpoint, file, URL query or logs.
  readonly captures:Message[]=[];
  private timer?:ReturnType<typeof setInterval>;
  private busy=false;
  private active?:Promise<void>;
  fetcher:typeof fetch=fetch;
  constructor(private readonly db:Database){}
  mode(){if(process.env.AUTH_EMAIL_MODE==='capture'&&process.env.NODE_ENV!=='production'&&process.env.AUTH_EMAIL_CAPTURE_ENABLED==='true')return 'capture';if(process.env.AUTH_EMAIL_MODE==='resend'&&process.env.AUTH_EMAIL_DELIVERY_ENABLED==='true'&&process.env.AUTH_EMAIL_API_KEY&&/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(process.env.AUTH_EMAIL_FROM||'')){try{appOrigin();return 'resend';}catch{}}return 'off';}
  onModuleInit(){this.timer=setInterval(()=>{if(!this.active)this.active=this.tick().catch(()=>{/* Never log provider bodies, links or addresses. */}).finally(()=>{this.active=undefined;});},2000);this.timer.unref();}
  async onModuleDestroy(){if(this.timer)clearInterval(this.timer);await this.active;}
  async send(message:Message,id:string){
    if(this.mode()==='capture'){this.captures.push(message);if(this.captures.length>20)this.captures.shift();return;}
    if(this.mode()!=='resend')throw Error('TRANSACTIONAL_EMAIL_UNAVAILABLE');
    const response=await this.fetcher('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:`Bearer ${process.env.AUTH_EMAIL_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':id},body:JSON.stringify({from:process.env.AUTH_EMAIL_FROM,to:[message.to],subject:message.subject,text:message.text})});
    await response.body?.cancel();if(!response.ok)throw Error('TRANSACTIONAL_EMAIL_FAILED');
  }
  async enqueue(tx:any,userId:string,kind:string){return tx.authMail.create({data:{userId,kind}});}
  async tick(){
    if(this.busy||this.mode()==='off')return;
    this.busy=true;
    try{
      const now=new Date();
      const job=await this.db.authMail.findFirst({where:{attempts:{lt:3},nextAttemptAt:{lte:now},OR:[{state:'PENDING'},{state:'RUNNING',leaseUntil:{lt:now}}]},orderBy:{createdAt:'asc'}});
      if(!job)return;
      const claimed=await this.db.authMail.updateMany({where:{id:job.id,attempts:job.attempts,OR:[{state:'PENDING'},{state:'RUNNING',leaseUntil:{lt:now}}]},data:{state:'RUNNING',attempts:{increment:1},leaseUntil:new Date(Date.now()+60000)}});
      if(!claimed.count)return;
      if(Date.now()-job.createdAt.getTime()>(job.kind==='RESET'?1800000:86400000)){
        await this.db.authMail.updateMany({where:{id:job.id,attempts:job.attempts+1},data:{state:'EXPIRED',leaseUntil:null}});return;
      }
      try{
        const item=await this.db.$transaction(async tx=>{
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'auth:'+job.userId}))`;
          const user=await tx.user.findUniqueOrThrow({where:{id:job.userId}});
          if(job.kind==='VERIFY'&&user.emailVerifiedAt)return null;
          if(['VERIFY','RESET'].includes(job.kind)){
            const token=randomToken();
            await tx.authToken.updateMany({where:{userId:user.id,purpose:job.kind,consumedAt:null},data:{consumedAt:new Date()}});
            await tx.authToken.create({data:{userId:user.id,purpose:job.kind,tokenHash:digest(token),authVersion:user.authVersion,expiresAt:new Date(Date.now()+(job.kind==='RESET'?1800000:86400000))}});
            // Fragment is never sent in HTTP requests/referrers. Confirmation requires an explicit POST.
            const url=`${appOrigin()}/auth/${job.kind==='RESET'?'reset-password':'verify-email'}#token=${token}`;
            return{to:user.email,subject:job.kind==='RESET'?'Reset your CampaignOS password':'Verify your CampaignOS email',text:`${job.kind==='RESET'?'Reset your password within 30 minutes':'Verify your email within 24 hours'}:\n${url}\n\nIf you did not request this, you can ignore this message. Never share this link.`};
          }
          return{to:user.email,subject:'CampaignOS account security changed',text:'Your CampaignOS password, authenticator or account sessions were changed. If this was not you, recover your account or contact your service administrator. CampaignOS will never ask for your password by email.'};
        });
        if(item)await this.send(item,job.id+'-'+(job.attempts+1));
        await this.db.authMail.updateMany({where:{id:job.id,attempts:job.attempts+1,state:'RUNNING'},data:{state:'DONE',leaseUntil:null}});
      }catch{
        await this.db.authMail.updateMany({where:{id:job.id,attempts:job.attempts+1,state:'RUNNING'},data:{state:job.attempts>=2?'FAILED':'PENDING',nextAttemptAt:new Date(Date.now()+60000),leaseUntil:null}});
        await this.db.authSecurityEvent.create({data:{userId:job.userId,kind:'EMAIL_DELIVERY_FAILED'}});
      }
    }finally{this.busy=false;}
  }
}
