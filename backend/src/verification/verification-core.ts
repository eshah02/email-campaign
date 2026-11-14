import { domainToASCII } from 'node:url';
import { Resolver } from 'node:dns/promises';
import { isIP, BlockList } from 'node:net';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HttpsDnsResolver, systemResolver } from './dns-transport';

export type FinalStatus='VALID'|'INVALID'|'RISKY'|'UNKNOWN'|'ERROR';
export type DomainEvidence={domainExists:boolean|null;mxFound:boolean;nullMx:boolean;mx:{exchange:string;priority:number}[];fallback:boolean;error?:string;ttl:number;resolver?:string};
export type SmtpEvidence={smtpChecked:boolean;smtpAccepted:boolean|null;smtpCode?:number;smtpEnhancedCode?:string;smtpState:string;reasonCode:string;retryable:boolean;mxHost?:string;tls?:boolean;stage?:string};
export type Signals={syntaxValid:boolean;domainExists:boolean|null;mxFound:boolean;nullMx:boolean;isDisposable:boolean;isRoleBased:boolean;smtpChecked:boolean;smtpAccepted:boolean|null;smtpCode?:number;smtpEnhancedCode?:string;smtpState:string;catchAllStatus:string;reasonCode:string;confidence:number;status:FinalStatus;reason:string;domain?:string;normalizedEmail?:string;evidence:Record<string,unknown>;retryable:boolean;mxHost?:string};

export function parseAddress(input:unknown):{valid:boolean;email:string;domain?:string;reason?:string;unsupported?:boolean} {
  if(typeof input!=='string')return{valid:false,email:'',reason:'Address must be text'};
  const email=input.trim();
  if(Buffer.byteLength(email)>254 || /[\r\n\x00-\x1f\x7f]/.test(email))return{valid:false,email,reason:'Invalid address length or control characters'};
  // One mailbox only. Preserve local-part case; convert only the DNS name to
  // IDNA ASCII. Quoted local parts are supported, SMTPUTF8 is reported separately.
  const match=email.match(/^("(?:[^"\\\r\n]|\\[\x20-\x7e])+"|[^@]+)@([^@]+)$/);
  if(!match)return{valid:false,email,reason:'Expected a single mailbox address'};
  const local=match[1],domain=domainToASCII(match[2]).toLowerCase();
  const atom=/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
  if(/[^\x20-\x7e]/.test(local))return{valid:false,email,unsupported:true,reason:'Internationalized local parts require SMTPUTF8, which this engine does not probe'};
  if(Buffer.byteLength(local)>64 || !(local.startsWith('"') || atom.test(local)))return{valid:false,email,reason:'Malformed local part'};
  if(!domain || domain.length>253 || !domain.includes('.') || isIP(domain) || domain.split('.').some(label=>!label || label.length>63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)))return{valid:false,email,reason:'Invalid public DNS domain'};
  return{valid:true,email:`${local}@${domain}`,domain};
}

export function publicAddress(ip:string):boolean {
  if(isIP(ip)===4){const [a,b,c]=ip.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===2)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);}
  // IPv6 SMTP targets are conservatively limited to ordinary global unicast.
  // This excludes mapped IPv4, NAT64, ULA, link-local, multicast and loopback.
  if(isIP(ip)===6){const blocked=new BlockList();for(const [network,prefix]of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as const)blocked.addSubnet(network,prefix,'ipv6');const global=new BlockList();global.addSubnet('2000::',3,'ipv6');return global.check(ip,'ipv6')&&!blocked.check(ip,'ipv6');}
  return false;
}

export async function queryDomain(domain:string,timeout=3000,resolver?:any):Promise<DomainEvidence> {
  if(!resolver){
    const mode=process.env.VERIFY_DNS_TRANSPORT||'auto',begin=Date.now();
    if(mode==='doh')return{...await queryDomain(domain,timeout,new HttpsDnsResolver()),resolver:'Google Public DNS over HTTPS'};
    const first=await queryDomain(domain,mode==='system'?timeout:Math.max(1,Math.floor(timeout/2)),systemResolver(timeout));
    if(mode==='system'||!first.error||['NXDOMAIN','NO_MAIL_ROUTE','MALFORMED_MX'].includes(first.error))return{...first,resolver:'system'};
    return{...await queryDomain(domain,Math.max(1,timeout-(Date.now()-begin)),new HttpsDnsResolver()),resolver:'Google Public DNS over HTTPS'};
  }
  const dns=resolver;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const task=async():Promise<DomainEvidence>=>{
    try{
      const mx=await dns.resolveMx(domain);
      if(!mx.length)throw Object.assign(new Error('No MX'),{code:'ENODATA'});
      const nullMx=mx.length===1&&mx[0].priority===0&&['','.'].includes(mx[0].exchange);
      if(mx.some((r:any)=>['','.'].includes(r.exchange))&&!nullMx)return{domainExists:true,mxFound:false,nullMx:false,mx:[],fallback:false,error:'MALFORMED_MX',ttl:60};
      return{domainExists:true,mxFound:mx.length>0&&!nullMx,nullMx,mx:mx.filter((r:any)=>r.exchange&&r.exchange!=='.').map((r:any)=>({...r,exchange:r.exchange.replace(/\.$/,'').toLowerCase()})).sort((a:any,b:any)=>a.priority-b.priority),fallback:false,ttl:Math.min(300,dns.ttl??300)};
    }catch(error){
      const code=(error as NodeJS.ErrnoException).code;
      if(code==='ENOTFOUND')return{domainExists:false,mxFound:false,nullMx:false,mx:[],fallback:false,error:'NXDOMAIN',ttl:60};
      if(code!=='ENODATA')return{domainExists:null,mxFound:false,nullMx:false,mx:[],fallback:false,error:code||'DNS_ERROR',ttl:1};
      const answers=await Promise.allSettled([dns.resolve4(domain,{ttl:true}),dns.resolve6(domain,{ttl:true})]);
      const records=answers.flatMap(r=>r.status==='fulfilled'?r.value:[]) as {address:string;ttl:number}[];
      if(records.length)return{domainExists:true,mxFound:false,nullMx:false,mx:[{exchange:domain,priority:0}],fallback:true,ttl:Math.max(15,Math.min(300,...records.map(r=>r.ttl)))};
      const failures=answers.filter(r=>r.status==='rejected').map(r=>(r as PromiseRejectedResult).reason.code);
      const transient=failures.some(c=>!['ENODATA','ENOTFOUND'].includes(c));
      return{domainExists:transient?null:true,mxFound:false,nullMx:false,mx:[],fallback:false,error:transient?'DNS_TEMPORARY':'NO_MAIL_ROUTE',ttl:transient?1:60};
    }
  };
  try{return await Promise.race([task(),new Promise<DomainEvidence>(resolve=>{timer=setTimeout(()=>{dns.cancel?.();resolve({domainExists:null,mxFound:false,nullMx:false,mx:[],fallback:false,error:'DNS_TIMEOUT',ttl:1});},timeout);})]);}
  finally{if(timer)clearTimeout(timer);}
}

export class DomainLists {
  readonly version:string;
  private domains:Set<string>;
  private exclusions:Set<string>;
  constructor(data?:{version:string;domains:string[];exclusions?:string[]}){
    const dataset=data||JSON.parse(readFileSync(resolve(__dirname,'../../data/disposable-domains.json'),'utf8'));
    const overrides=data?{version:'',add:[],remove:[]}:JSON.parse(readFileSync(resolve(__dirname,'../../data/disposable-overrides.json'),'utf8'));
    this.version=dataset.version+(overrides.version?`+${overrides.version}`:'');this.domains=new Set([...dataset.domains,...overrides.add]);this.exclusions=new Set([...(dataset.exclusions||[]),...overrides.remove]);
  }
  disposable(domain:string){return !this.exclusions.has(domain)&&this.domains.has(domain);}
  role(email:string){return /^(info|support|admin|sales|billing|contact|help|noreply|no-reply|postmaster|abuse|webmaster|office|hello)(?:\+[^@]*)?$/i.test(email.slice(0,email.lastIndexOf('@')));}
}

export function classify(address:ReturnType<typeof parseAddress>,dns:DomainEvidence|undefined,lists:DomainLists,smtp?:SmtpEvidence,catchAll='NOT_TESTED'):Signals {
  const result:Signals={syntaxValid:address.valid,domainExists:dns?.domainExists??null,mxFound:dns?.mxFound||false,nullMx:dns?.nullMx||false,isDisposable:address.domain?lists.disposable(address.domain):false,isRoleBased:lists.role(address.email),smtpChecked:false,smtpAccepted:null,smtpState:'NOT_CHECKED',catchAllStatus:catchAll,reasonCode:'MX_ONLY',confidence:35,status:'UNKNOWN',reason:'A mail route exists, but individual mailbox acceptance has not been established.',domain:address.domain,normalizedEmail:address.valid?address.email:undefined,evidence:{datasetVersion:lists.version,dns:dns||null},mxHost:dns?.mx[0]?.exchange,retryable:false,...smtp};
  const set=(status:FinalStatus,reasonCode:string,confidence:number,reason:string,retryable=false)=>Object.assign(result,{status,reasonCode,confidence,reason,retryable});
  if(address.unsupported)return set('UNKNOWN','SMTPUTF8_UNSUPPORTED',0,address.reason||'Unsupported internationalized local part');
  if(!address.valid)return set('INVALID','SYNTAX',99,address.reason||'Malformed mailbox');
  if(dns?.nullMx)return set('INVALID','NULL_MX',99,'The domain explicitly advertises that it accepts no mail.');
  if(dns?.error==='NXDOMAIN')return set('INVALID','NXDOMAIN',98,'DNS reports that this domain does not exist.');
  if(dns?.error==='NO_MAIL_ROUTE')return set('INVALID','NO_MAIL_ROUTE',95,'The domain has neither MX nor the standards-defined address fallback.');
  if(!dns||dns.error)return set('UNKNOWN',dns?.error||'DNS_ERROR',10,'Domain checks were inconclusive; temporary DNS failures do not prove invalidity.',true);
  if(smtp?.smtpState==='POLICY_BLOCKED')return set('UNKNOWN',smtp.reasonCode,15,'SMTP checking was blocked by operator or receiving-server policy.');
  if(smtp?.smtpState==='TEMPORARY_FAILURE')return set('UNKNOWN',smtp.reasonCode,15,'SMTP checking was temporarily unavailable or timed out.',smtp.retryable);
  if(smtp?.smtpState==='REJECTED'&&smtp.smtpEnhancedCode==='5.1.1')return set('INVALID','MAILBOX_NOT_FOUND',90,'The receiving server returned an explicit recipient-not-found enhanced reply. This is time-specific evidence.');
  if(result.isDisposable)return set('RISKY','DISPOSABLE',75,'The domain is on the local disposable-domain list; this does not establish mailbox invalidity.');
  if(result.isRoleBased)return set('RISKY','ROLE_ADDRESS',65,'This is a role-based address; it may be deliverable but is not an individual mailbox.');
  if(catchAll==='YES')return set('RISKY','CATCH_ALL',55,'Operator-attested evidence indicates catch-all behavior; individual mailbox validity is uncertain.');
  if(smtp?.smtpAccepted&&catchAll==='NO')return set('VALID','SMTP_ACCEPTED',85,'Recipient accepted by SMTP and non-catch-all evidence is recorded. Acceptance is not proof of inbox delivery.');
  if(smtp?.smtpAccepted)return set('UNKNOWN','ACCEPTED_CATCH_ALL_UNCERTAIN',55,'SMTP accepted this recipient, but catch-all behavior remains unestablished.');
  if(smtp)return set('UNKNOWN',smtp.reasonCode,20,'The SMTP response does not establish whether this mailbox exists.');
  return result;
}
