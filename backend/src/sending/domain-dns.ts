import { Resolver } from 'node:dns/promises';
import { createPublicKey } from 'node:crypto';
import { isIP } from 'node:net';
import { equal, hash } from './security';
import { getDomain } from 'tldts';
export async function dnsTxt(name:string):Promise<string[]>{
  const resolver=new Resolver({timeout:1800,tries:1});let timer:ReturnType<typeof setTimeout>|undefined;
  try{return(await Promise.race([resolver.resolveTxt(name),new Promise<string[][]>((_,reject)=>{timer=setTimeout(()=>{resolver.cancel();reject(new Error('DNS_TIMEOUT'));},2200);})])).map(v=>v.join(''));}
  catch(e){if(['ENODATA','ENOTFOUND'].includes((e as any).code))return [];const controller=new AbortController();const abort=setTimeout(()=>controller.abort(),2500);try{const response=await fetch('https://dns.google/resolve?type=16&name='+encodeURIComponent(name),{redirect:'error',signal:controller.signal});if(!response.ok)throw Error('DNS_UNAVAILABLE');const reader=response.body?.getReader();if(!reader)throw Error('DNS_UNAVAILABLE');const chunks:Uint8Array[]=[];let size=0;try{while(true){const v=await reader.read();if(v.done)break;size+=v.value.length;if(size>65536){await reader.cancel();throw Error('DNS_LIMIT');}chunks.push(v.value);}}finally{reader.releaseLock();}const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(data.Status===3)return [];if(data.Status!==0||data.TC)throw Error('DNS_UNAVAILABLE');return (data.Answer||[]).filter((r:any)=>r.type===16).slice(0,100).map((r:any)=>{const chunks=String(r.data).match(/"(?:[^"\\]|\\.)*"/g);if(!chunks)throw Error('DNS_MALFORMED');return chunks.map(c=>JSON.parse(c)).join('');});}finally{clearTimeout(abort);}}
  finally{if(timer)clearTimeout(timer);}
}
function tags(record:string){const result:Record<string,string>={};for(const part of record.split(';').map(p=>p.trim()).filter(Boolean)){const at=part.indexOf('=');if(at<1)throw Error();const key=part.slice(0,at).toLowerCase(),value=part.slice(at+1).trim();if(key in result)throw Error();result[key]=value;}return result;}
function validSpfTerm(term:string){const s=term.replace(/^[+?~-]/,'');if(/^ip[46]:/i.test(s)){const family=s.slice(0,3).toLowerCase()==='ip4'?4:6;const [address,prefix,...rest]=s.slice(4).split('/');return !rest.length&&isIP(address)===family&&(prefix===undefined||/^\d{1,3}$/.test(prefix)&&Number(prefix)<=(family===4?32:128));}if(/^(?:a|mx)(?:\/|$)/i.test(s)){const [name,prefix]=s.split('/');return prefix===undefined||/^\d{1,2}$/.test(prefix)&&Number(prefix)<=32;}return true;}
export function authenticationReport(ownership:string[],challengeHash:string,spf:string[],dkim:string[],dmarc:string[]){
  const owned=ownership.some(r=>equal(hash(r),challengeHash));
  const spfRecords=spf.filter(r=>/^v=spf1(?:\s|$)/i.test(r));let spfStatus='MISSING',spfNote='No SPF record found';
  if(spfRecords.length){const mechanisms=spfRecords[0].split(/\s+/).slice(1),lookups=mechanisms.filter(m=>/^[+?~-]?(include:|a(?::|\/|$)|mx(?::|\/|$)|ptr(?::|$)|exists:)|^redirect=/i.test(m)).length;const syntax=mechanisms.length&&mechanisms.every(m=>validSpfTerm(m)&&/^(?:[+?~-]?(?:all|(?:include|ip4|ip6|exists):[^\s]+|(?:a|mx|ptr)(?::[^\s]+|\/\d{1,3})?)|(?:redirect|exp)=[^\s]+)$/i.test(m));spfStatus=spfRecords.length!==1||!syntax||lookups>10?'INVALID':'PUBLISHED_NOT_EVALUATED';spfNote=spfStatus==='INVALID'?'Multiple records, malformed mechanisms, or excessive direct DNS lookups':'Syntax inspected only. Nested lookups, relay IP authorization, and alignment require provider validation.';}
  let dkimStatus='MISSING',dkimNote='No DKIM key found';const keys=dkim.filter(r=>/(?:^|;)\s*p=/i.test(r));if(keys.length){try{if(keys.length!==1)throw Error();const t=tags(keys[0]);if(t.v&&t.v!=='DKIM1'||!t.p||!/^[-+/=a-z0-9\s]+$/i.test(t.p))throw Error();const kind=t.k||'rsa';if(!['rsa','ed25519'].includes(kind))throw Error();const data=Buffer.from(t.p.replace(/\s/g,''),'base64');if(kind==='rsa'){const key=createPublicKey({key:data,type:'spki',format:'der'});if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength||0)<1024)throw Error();}else if(data.length!==32)throw Error();dkimStatus='KEY_PUBLISHED';dkimNote='A usable public key is published; actual signing and From/header coverage are not proven by DNS.';}catch{dkimStatus='INVALID';dkimNote='DKIM key is malformed, revoked, weak, or ambiguous';}}
  let dmarcStatus='MISSING',dmarcNote='No DMARC policy found';const policies=dmarc.filter(r=>/^v=DMARC1(?:;|$)/i.test(r));if(policies.length){try{if(policies.length!==1)throw Error();const t=tags(policies[0]);if(t.v!=='DMARC1'||!['none','quarantine','reject'].includes(t.p)||t.pct!==undefined&&(!/^\d{1,3}$/.test(t.pct)||Number(t.pct)>100)||t.adkim&&!['r','s'].includes(t.adkim)||t.aspf&&!['r','s'].includes(t.aspf))throw Error();dmarcStatus='POLICY_PUBLISHED';dmarcNote=`Policy ${t.p}; delivery authentication and alignment still depend on the actual message.`;}catch{dmarcStatus='INVALID';dmarcNote='DMARC policy is malformed or ambiguous';}}
  return {owned,spfStatus,dkimStatus,dmarcStatus,spfNote,dkimNote,dmarcNote};
}
export async function inspectDomain(domain:string,challengeHash:string,selector:string,lookup=dnsTxt){
  const read=async(name:string)=>{try{return {rows:await lookup(name),unavailable:false}}catch{return {rows:[] as string[],unavailable:true}}};
  const [ownership,spf,dkim,direct]=await Promise.all([read('_campaignos.'+domain),read(domain),read(selector+'._domainkey.'+domain),read('_dmarc.'+domain)]);
  // Ownership must be independently established, even if every provider is verified.
  if(ownership.unavailable)throw Error('OWNERSHIP_DNS_UNAVAILABLE');
  let policy=direct,policyDomain=domain;
  const organizationalDomain=getDomain(domain,{allowPrivateDomains:true});
  // Never hide a malformed/duplicate child policy or a failed lookup by falling back.
  if(!direct.unavailable&&!direct.rows.some(r=>/^v=DMARC1(?:;|$)/i.test(r))&&organizationalDomain&&organizationalDomain!==domain){policy=await read('_dmarc.'+organizationalDomain);policyDomain=organizationalDomain;}
  const report=authenticationReport(ownership.rows,challengeHash,spf.rows,dkim.rows,policy.rows);
  for(const [kind,result] of [['spf',spf],['dkim',dkim],['dmarc',policy]] as const){if(result.unavailable){(report as any)[kind+'Status']='INCONCLUSIVE';(report as any)[kind+'Note']='DNS lookup unavailable; authentication was not evaluated.'}}
  let dmarcPolicy:any=null;
  if(report.dmarcStatus==='POLICY_PUBLISHED'){
    const t=tags(policy.rows.find(r=>/^v=DMARC1(?:;|$)/i.test(r))!);
    if(t.sp&&!['none','quarantine','reject'].includes(t.sp)){report.dmarcStatus='INVALID';report.dmarcNote='DMARC subdomain policy is invalid';}
    else dmarcPolicy={discoveryMethod:'RFC7489_PSL',domain:policyDomain,inherited:policyDomain!==domain,policy:policyDomain!==domain?t.sp||t.p:t.p,spfAlignment:t.aspf||'r',dkimAlignment:t.adkim||'r',messageAlignment:'NOT_EVALUATED'};
  }
  return {...report,dmarcPolicy,probeNames:{spf:domain,dkim:selector+'._domainkey.'+domain,dmarc:'_dmarc.'+policyDomain},checkedAt:new Date().toISOString(),selector};
}
