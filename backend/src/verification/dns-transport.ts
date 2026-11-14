import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
export function systemResolver(timeout:number){
  const resolver=new Resolver({timeout,tries:1});
  if(process.env.VERIFY_DNS_SERVERS)resolver.setServers(process.env.VERIFY_DNS_SERVERS.split(',').map(v=>v.trim()));
  return resolver;
}
const dnsError=(code:string)=>Object.assign(new Error(code),{code});
// Fixed public DNS endpoint, not a mailbox-verification API. Only the DNS name
// is sent; never a recipient local part. HTTPS redirects and custom URLs are disallowed.
export class HttpsDnsResolver {
  private controller=new AbortController();
  ttl=300;
  cancel(){this.controller.abort();}
  private async query(domain:string,type:number){
    const response=await fetch(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}&edns_client_subnet=0.0.0.0%2F0`,{headers:{Accept:'application/dns-json'},redirect:'error',signal:this.controller.signal});
    if(!response.ok)throw dnsError('DNS_HTTPS_ERROR');
    const reader=response.body?.getReader();if(!reader)throw dnsError('DNS_HTTPS_ERROR');
    let length=0;const chunks:Uint8Array[]=[];
    try{while(true){const item=await reader.read();if(item.done)break;length+=item.value.length;if(length>65536){await reader.cancel();throw dnsError('DNS_RESPONSE_LIMIT');}chunks.push(item.value);}}
    finally{reader.releaseLock();}
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(data.TC||!Number.isInteger(data.Status))throw dnsError('DNS_MALFORMED');
    if(data.Status===3)throw dnsError('ENOTFOUND');if(data.Status!==0)throw dnsError(data.Status===2?'ESERVFAIL':'EREFUSED');
    const answer=Array.isArray(data.Answer)?data.Answer.filter((r:any)=>r.type===type):[];
    if(answer.length>100||answer.some((r:any)=>typeof r.data!=='string'||!Number.isFinite(r.TTL)||r.TTL<0))throw dnsError('DNS_MALFORMED');
    if(!answer.length)throw dnsError('ENODATA');this.ttl=Math.min(this.ttl,...answer.map((r:any)=>r.TTL));return answer;
  }
  async resolveMx(domain:string){return(await this.query(domain,15)).map((r:any)=>{const match=/^(\d{1,5})\s+([^\s]+)$/.exec(r.data);if(!match||Number(match[1])>65535)throw dnsError('DNS_MALFORMED');return{priority:Number(match[1]),exchange:match[2]};});}
  async resolve4(domain:string,options?:{ttl:boolean}){return(await this.query(domain,1)).map((r:any)=>{if(isIP(r.data)!==4)throw dnsError('DNS_MALFORMED');return options?.ttl?{address:r.data,ttl:r.TTL}:r.data;});}
  async resolve6(domain:string,options?:{ttl:boolean}){return(await this.query(domain,28)).map((r:any)=>{if(isIP(r.data)!==6)throw dnsError('DNS_MALFORMED');return options?.ttl?{address:r.data,ttl:r.TTL}:r.data;});}
}
