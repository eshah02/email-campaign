import { Resolver } from 'node:dns/promises';
import { domainName } from './security';

const providers=[
  {id:'cloudflare',name:'Cloudflare',suffix:'.ns.cloudflare.com',url:'https://dash.cloudflare.com/'},
  {id:'godaddy',name:'GoDaddy',suffix:'.domaincontrol.com',url:'https://dcc.godaddy.com/'},
  {id:'route53',name:'Amazon Route 53',suffix:'.awsdns-',url:'https://console.aws.amazon.com/route53/'},
  {id:'namecheap',name:'Namecheap',suffix:'.registrar-servers.com',url:'https://ap.www.namecheap.com/'},
  {id:'vercel',name:'Vercel',suffix:'.vercel-dns.com',url:'https://vercel.com/dashboard/domains'},
  // Phase 7B additions (guidance only; still never an automatic connection).
  {id:'hostinger',name:'Hostinger',suffix:'.dns-parking.com',suffixes:['.dns-parking.com','.hostinger.com'],url:'https://hpanel.hostinger.com/'},
  {id:'squarespace',name:'Squarespace Domains (formerly Google Domains)',suffix:'.googledomains.com',url:'https://account.squarespace.com/domains'},
];
export function dnsProvider(names:string[]){
  const safe=names.map(n=>n.toLowerCase().replace(/\.$/,''));
  const known=providers.find(p=>safe.some(n=>p.id==='route53'?/\.awsdns-[0-9]+\.(?:com|net|org|co\.uk)$/.test(n):((p as any).suffixes||[p.suffix]).some((x:string)=>n.endsWith(x))));
  return {id:known?.id||'other',name:known?.name||'Your DNS provider',url:known?.url||null,automaticAvailable:false,method:'GUIDED',nameservers:safe};
}
export async function discoverDnsProvider(domain:string){
  const resolver=new Resolver({timeout:1500,tries:1});const parts=domainName(domain).split('.');
  for(let n=0;n<Math.min(parts.length-1,5);n++){try{const names=await resolver.resolveNs(parts.slice(n).join('.'));if(names.length)return dnsProvider(names.slice(0,12));}catch(e){if(!['ENODATA','ENOTFOUND'].includes((e as any).code))break}}
  return dnsProvider([]);
}
export function publicDnsRecords(value:unknown){
  if(!Array.isArray(value))return [];
  return value.slice(0,30).filter(r=>r&&r.record!=='Receiving'&&r.purpose!=='Receiving'&&['TXT','MX','CNAME'].includes(r.type)&&typeof r.name==='string'&&typeof r.value==='string'&&r.name.length<=253&&r.value.length<=4096&&!/[\r\n\0]/.test(r.name+r.value)).map(r=>({type:r.type,name:r.name,value:r.value,priority:Number.isInteger(r.priority)?r.priority:null,status:['verified','pending','failed','temporary_failure','not_started'].includes(r.status)?r.status:'pending',purpose:['SPF','DKIM'].includes(r.record)?r.record:['SPF','DKIM'].includes(r.purpose)?r.purpose:'Email authentication'}));
}
