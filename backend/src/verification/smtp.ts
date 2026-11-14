import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { Database } from '../database';
import { parseAddress, publicAddress, SmtpEvidence } from './verification-core';
import { HttpsDnsResolver, systemResolver } from './dns-transport';

export const numberSetting=(name:string,fallback:number,min=1,max=60000)=>{const value=Number(process.env[name]||fallback);return Number.isFinite(value)?Math.max(min,Math.min(max,Math.floor(value))):fallback;};
export function smtpConfiguration(){
  const ehlo=process.env.VERIFY_SMTP_EHLO||'',sender=process.env.VERIFY_SMTP_MAIL_FROM||'';
  const parsed=parseAddress(sender);
  const allowed=(process.env.VERIFY_SMTP_ALLOWED_DOMAINS||'').split(',').map(d=>d.trim().toLowerCase()).filter(Boolean);
  const blocked=(process.env.VERIFY_SMTP_BLOCKED_DOMAINS||'').split(',').map(d=>d.trim().toLowerCase()).filter(Boolean);
  const identity=parsed.valid&&parseAddress(`operator@${ehlo}`).valid&&ehlo===ehlo.toLowerCase()&&!/\.(?:test|invalid|localhost|example)$/.test(ehlo)&&!/(?:^|\.)example\.(?:com|net|org)$/.test(ehlo)&&!/(?:^|\.)example\.(?:com|net|org)$/.test(parsed.domain||'');
  return{enabled:process.env.VERIFY_SMTP_ENABLED==='true'&&!!identity&&allowed.length>0,ehlo,sender:parsed.email,allowed,blocked,requireTls:process.env.VERIFY_SMTP_REQUIRE_TLS!=='false'};
}

export type Reply={code:number;lines:string[];enhanced?:string};
export class ReplyReader {
  private buffer='';private lines:string[]=[];private code?:number;private queue:Reply[]=[];
  private waiter?:{resolve:(r:Reply)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>};
  private error?:Error;
  constructor(private socket:net.Socket){socket.on('data',this.data);socket.on('error',this.failed);socket.on('close',this.closed);}
  private failed=(error:Error)=>{this.error=error;if(this.waiter){clearTimeout(this.waiter.timer);this.waiter.reject(error);this.waiter=undefined;}};
  private closed=()=>this.failed(new Error('SMTP_CLOSED'));
  private data=(chunk:Buffer)=>{
    this.buffer+=chunk.toString('utf8');
    if(this.buffer.length>16384)return this.failed(new Error('SMTP_PROTOCOL_LIMIT'));
    let end:number;
    while((end=this.buffer.indexOf('\r\n'))>=0){
      const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+2);
      const match=/^(\d{3})([- ])(.*)$/.exec(line);
      if(!match||line.length>2048||this.lines.length>=50)return this.failed(new Error('SMTP_PROTOCOL'));
      const code=Number(match[1]);if(this.code!==undefined&&this.code!==code)return this.failed(new Error('SMTP_PROTOCOL'));
      this.code=code;this.lines.push(match[3]);
      if(match[2]===' '){const reply={code,lines:this.lines,enhanced:this.lines.join(' ').match(/\b([245]\.\d{1,3}\.\d{1,3})\b/)?.[1]};this.lines=[];this.code=undefined;
        if(this.waiter){clearTimeout(this.waiter.timer);this.waiter.resolve(reply);this.waiter=undefined;}else{if(this.queue.length>4)return this.failed(new Error('SMTP_PROTOCOL'));this.queue.push(reply);}
      }
    }
  };
  read(timeout:number):Promise<Reply>{
    if(this.error)return Promise.reject(this.error);const queued=this.queue.shift();if(queued)return Promise.resolve(queued);
    return new Promise((resolve,reject)=>{this.waiter={resolve,reject,timer:setTimeout(()=>{this.waiter=undefined;reject(new Error('SMTP_TIMEOUT'));},timeout)};});
  }
  detach(){this.socket.off('data',this.data);this.socket.off('error',this.failed);this.socket.off('close',this.closed);if(this.waiter){clearTimeout(this.waiter.timer);this.waiter.reject(new Error('SMTP_CLOSED'));this.waiter=undefined;}}
}

export function replyEvidence(reply:Reply,stage:string):SmtpEvidence {
  const policy=reply.enhanced?.startsWith('5.7.')||reply.enhanced?.startsWith('4.7.')||/\b(policy|spam|blocked|blacklist|probing|verification prohibited|rate limit|access denied)\b/i.test(reply.lines.join(' '));
  const common={smtpChecked:stage==='rcpt',smtpAccepted:null,smtpCode:reply.code,smtpEnhancedCode:reply.enhanced,stage,retryable:false};
  if(policy)return{...common,smtpState:'POLICY_BLOCKED',reasonCode:'SMTP_POLICY'};
  if(reply.code>=400&&reply.code<500)return{...common,smtpState:'TEMPORARY_FAILURE',reasonCode:reply.code===421?'SMTP_UNAVAILABLE':'SMTP_TEMPORARY',retryable:true};
  if(stage==='rcpt'&&[250,251].includes(reply.code))return{...common,smtpAccepted:true,smtpState:'ACCEPTED',reasonCode:'SMTP_ACCEPTED'};
  if(stage==='rcpt'&&[550,554].includes(reply.code)&&reply.enhanced==='5.1.1')return{...common,smtpAccepted:false,smtpState:'REJECTED',reasonCode:'MAILBOX_NOT_FOUND'};
  return{...common,smtpState:'UNKNOWN',reasonCode:`SMTP_${reply.code}`};
}

// Dependencies for loopback mock tests are supplied only by test code, never by
// an API parameter or environment switch. Production always uses pinned public IPs.
export async function smtpSession(options:{address:string;host:string;ip:string;port?:number;ehlo:string;sender:string;requireTls:boolean;signal?:AbortSignal;testOnlyAllowPrivate?:boolean;testOnlySocketFactory?:()=>net.Socket;timeouts?:Partial<Record<'connect'|'greeting'|'command'|'recipient'|'session',number>>}):Promise<SmtpEvidence>{
  if(!options.testOnlyAllowPrivate&&!publicAddress(options.ip))return{smtpChecked:false,smtpAccepted:null,smtpState:'POLICY_BLOCKED',reasonCode:'UNSAFE_TARGET',retryable:false};
  if(!parseAddress(options.address).valid||!parseAddress(options.sender).valid||!parseAddress(`operator@${options.ehlo}`).valid)throw new Error('SMTP_IDENTITY');
  const limits={connect:numberSetting('VERIFY_TCP_TIMEOUT_MS',5000),greeting:numberSetting('VERIFY_GREETING_TIMEOUT_MS',5000),command:numberSetting('VERIFY_COMMAND_TIMEOUT_MS',5000),recipient:numberSetting('VERIFY_RECIPIENT_TIMEOUT_MS',8000),session:numberSetting('VERIFY_SESSION_TIMEOUT_MS',20000),...options.timeouts};
  let socket:net.Socket|tls.TLSSocket=options.testOnlySocketFactory?.()||new net.Socket(),reader:ReplyReader|undefined,stage='connect',secure=false,expired=false;
  // Keep error listeners present through TLS wrapping and socket destruction.
  socket.on('error',()=>{});
  const stop=()=>{expired=true;socket.destroy(new Error(options.signal?.aborted?'CANCELLED':'SMTP_TIMEOUT'));};
  const timer=setTimeout(stop,limits.session);options.signal?.addEventListener('abort',stop,{once:true});
  try{
    if(options.signal?.aborted)throw new Error('CANCELLED');
    reader=new ReplyReader(socket);
    await new Promise<void>((resolve,reject)=>{
      const timeout=setTimeout(()=>{cleanup();reject(new Error('TCP_TIMEOUT'));},limits.connect);
      const cleanup=()=>{clearTimeout(timeout);socket.off('connect',ok);socket.off('error',bad);};
      const ok=()=>{cleanup();resolve();};const bad=(e:Error)=>{cleanup();reject(e);};
      socket.once('connect',ok);socket.once('error',bad);socket.connect(options.port||25,options.ip);
    });
    stage='greeting';let reply=await reader.read(limits.greeting);if(reply.code!==220)return replyEvidence(reply,stage);
    const command=async(value:string,timeout=limits.command)=>{socket.write(value+'\r\n');return reader!.read(timeout);};
    stage='ehlo';reply=await command(`EHLO ${options.ehlo}`);if(reply.code!==250)return replyEvidence(reply,stage);
    const starttls=reply.lines.some(line=>/^STARTTLS(?:\s|$)/i.test(line));
    if(starttls){
      stage='starttls';reply=await command('STARTTLS');if(reply.code!==220)return replyEvidence(reply,stage);
      reader.detach();reader=undefined;
      const plain=socket;
      socket=tls.connect({socket:plain,servername:options.host,rejectUnauthorized:true,minVersion:'TLSv1.2'});socket.on('error',()=>{});
      await new Promise<void>((resolve,reject)=>{const timeout=setTimeout(()=>{cleanup();reject(new Error('TLS_TIMEOUT'));},limits.command);const cleanup=()=>{clearTimeout(timeout);socket.off('secureConnect',ok);socket.off('error',bad);};const ok=()=>{cleanup();resolve();};const bad=(e:Error)=>{cleanup();reject(e);};socket.once('secureConnect',ok);socket.once('error',bad);});
      secure=true;reader=new ReplyReader(socket);stage='ehlo_tls';reply=await command(`EHLO ${options.ehlo}`);if(reply.code!==250)return replyEvidence(reply,stage);
    }else if(options.requireTls)return{smtpChecked:false,smtpAccepted:null,smtpState:'UNKNOWN',reasonCode:'TLS_REQUIRED',retryable:false};
    stage='mail';reply=await command(`MAIL FROM:<${options.sender}>`);if(reply.code!==250)return replyEvidence(reply,stage);
    stage='rcpt';reply=await command(`RCPT TO:<${options.address}>`,limits.recipient);
    const result=replyEvidence(reply,stage);
    // Finish sequentially even if PIPELINING was not advertised. Closing-stage
    // failures do not erase recipient evidence already received.
    try{await command('RSET');await command('QUIT');}catch{}
    return{...result,tls:secure};
  }catch(error){const code=expired?'SMTP_TIMEOUT':(error as NodeJS.ErrnoException).code||(error as Error).message;return{smtpChecked:stage==='rcpt',smtpAccepted:null,smtpState:stage==='starttls'?'UNKNOWN':'TEMPORARY_FAILURE',reasonCode:options.signal?.aborted?'CANCELLED':stage==='starttls'?'TLS_FAILED':String(code).slice(0,60),retryable:!options.signal?.aborted&&stage!=='starttls',stage,tls:secure};}
  finally{clearTimeout(timer);options.signal?.removeEventListener('abort',stop);reader?.detach();socket.destroy();}
}

export class SmtpCapacity {
  constructor(private db:Database){}
  async acquire(domain:string,mxHost:string){
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(718031)`;
      const now=new Date();await tx.smtpLease.deleteMany({where:{expiresAt:{lt:now}}});
      const destinations=await tx.verificationDestination.findMany({where:{key:{in:[`domain:${domain}`,`mx:${mxHost}`,'global']}}});
      if(destinations.some(d=>d.policyBlocked||d.cooldownUntil>now||d.nextStartAt>now))return null;
      const [global,domainCount,mxCount]=await Promise.all([tx.smtpLease.count(),tx.smtpLease.count({where:{domain}}),tx.smtpLease.count({where:{mxHost}})]);
      if(global>=numberSetting('VERIFY_SMTP_GLOBAL_LIMIT',10,1,10)||domainCount>=numberSetting('VERIFY_SMTP_DOMAIN_LIMIT',1,1,2)||mxCount>=numberSetting('VERIFY_SMTP_MX_LIMIT',1,1,2))return null;
      const id=randomUUID();await tx.smtpLease.create({data:{id,domain,mxHost,expiresAt:new Date(Date.now()+numberSetting('VERIFY_SESSION_TIMEOUT_MS',20000)+10000)}});
      for(const key of [`domain:${domain}`,`mx:${mxHost}`,'global']){const nextStartAt=new Date(Date.now()+numberSetting(key==='global'?'VERIFY_SMTP_GLOBAL_INTERVAL_MS':'VERIFY_SMTP_INTERVAL_MS',key==='global'?500:5000));await tx.verificationDestination.upsert({where:{key},create:{key,nextStartAt},update:{nextStartAt}});}
      return id;
    });
  }
  async release(id:string,domain:string,mxHost:string,result:SmtpEvidence){
    await this.db.smtpLease.deleteMany({where:{id}});
    if(result.smtpState==='POLICY_BLOCKED'||result.smtpState==='TEMPORARY_FAILURE'){
      for(const key of [`domain:${domain}`,`mx:${mxHost}`]){
        const current=await this.db.verificationDestination.findUnique({where:{key}});
        const cooldownUntil=new Date(Date.now()+((current?.failures||0)>=2?15*60000:60000));
        await this.db.verificationDestination.upsert({where:{key},create:{key,policyBlocked:result.smtpState==='POLICY_BLOCKED',failures:1,cooldownUntil},update:{...(result.smtpState==='POLICY_BLOCKED'?{policyBlocked:true}:{}),failures:{increment:1},cooldownUntil}});
      }
    }else if(result.smtpState==='ACCEPTED'){
      await this.db.verificationDestination.updateMany({where:{key:{in:[`domain:${domain}`,`mx:${mxHost}`]}},data:{failures:0}});
    }
  }
}

export async function resolvePublicHost(host:string,timeout=3000,testResolver?:any){
  if(!parseAddress(`operator@${host}`).valid)throw new Error('UNSAFE_TARGET');
  const begin=Date.now(),mode=process.env.VERIFY_DNS_TRANSPORT||'auto';
  const resolver=testResolver||(mode==='doh'?new HttpsDnsResolver():systemResolver(timeout));let timer:ReturnType<typeof setTimeout>|undefined;
  const budget=!testResolver&&mode==='auto'?Math.max(1,Math.floor(timeout/2)):timeout;
  try{
    const addresses=await Promise.race([Promise.allSettled([resolver.resolve4(host),resolver.resolve6(host)]).then(results=>results.flatMap(r=>r.status==='fulfilled'?r.value:[])),new Promise<string[]>((_,reject)=>{timer=setTimeout(()=>{resolver.cancel();reject(new Error('DNS_TIMEOUT'));},budget);})]);
    if(!addresses.length)throw new Error('DNS_NO_ADDRESS');
    if(addresses.some(ip=>!publicAddress(ip)))throw new Error('UNSAFE_TARGET');
    return addresses[0];
  }catch(error){
    if(!testResolver&&mode==='auto'&&(error as Error).message!=='UNSAFE_TARGET')return resolvePublicHost(host,Math.max(1,timeout-(Date.now()-begin)),new HttpsDnsResolver());
    throw error;
  }finally{if(timer)clearTimeout(timer);}
}
