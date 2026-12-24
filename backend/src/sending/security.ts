import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, hkdfSync, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { HttpException } from '@nestjs/common';
import { getDomain as getRegistrableDomain, parse as parseDomain } from 'tldts';
import { managedSharedDomain } from '../billing/catalog';
export function fail(message:string,status=400):never{throw new HttpException({message},status);}
export const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
export function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
export function object(value:unknown,allowed:string[]){if(!value||typeof value!=='object'||Array.isArray(value))fail('Invalid request');const b=value as Record<string,any>;if(Object.keys(b).some(k=>!allowed.includes(k)))fail('Unsupported request field');return b;}
export function clean(value:unknown,label:string,max=200,required=false){if(typeof value!=='string'||value.length>max||/[\u0000-\u001f\u007f]/.test(value)||required&&!value.trim())fail(`Invalid ${label}`);return (value as string).trim();}
export function integer(value:unknown,fallback:number,min:number,max:number){if(value===undefined)return fallback;if(!Number.isInteger(value)||Number(value)<min||Number(value)>max)fail(`Expected an integer between ${min} and ${max}`);return Number(value);}
export function boolean(value:unknown,fallback=false){if(value===undefined)return fallback;if(typeof value!=='boolean')fail('Expected a boolean');return value as boolean;}
export function domainName(value:unknown){const raw=clean(value,'domain',253,true).toLowerCase().replace(/\.$/,'');const d=domainToASCII(raw);if(!d||d.length>253||isIP(d)||!d.includes('.')||d.split('.').some(s=>!s||s.length>63||!(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s))))fail('Use a valid DNS hostname');return d;}
export function mailbox(value:unknown){const s=clean(value,'email',254,true).toLowerCase();if(!/^[a-z0-9.!#$%&'*+\-/=?^_`{|}~]+@[a-z0-9.-]+$/i.test(s))fail('Use a valid ASCII mailbox');const [local,d]=s.split('@');if(!local||local.length>64||local.startsWith('.')||local.endsWith('.')||local.includes('..')||domainName(d)!==d)fail('Use a valid ASCII mailbox');return s;}
function keyRing(){let raw:Record<string,string>;try{raw=JSON.parse(process.env.SMTP_CREDENTIAL_KEYS||'{}');}catch{throw new Error('SMTP credential key configuration is invalid');}const result=new Map<string,Buffer>();for(const [id,value]of Object.entries(raw)){if(!/^[a-zA-Z0-9_-]{1,40}$/.test(id)||typeof value!=='string')throw new Error('SMTP credential key configuration is invalid');const key=Buffer.from(value,'base64');if(key.length!==32)throw new Error('SMTP credential keys must decode to 32 bytes');result.set(id,key);}return result;}
export function encryptionConfigured(){try{return !!keyRing().get(process.env.SMTP_ACTIVE_KEY_ID||'');}catch{return false;}}
export function encryptCredentials(workspaceId:string,relayId:string,value:Record<string,string>){const id=process.env.SMTP_ACTIVE_KEY_ID||'',key=keyRing().get(id);if(!key)fail('Configure SMTP_CREDENTIAL_KEYS and SMTP_ACTIVE_KEY_ID on the backend before saving credentials',503);const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key!,iv);cipher.setAAD(Buffer.from(workspaceId+':smtp-relay:'+relayId));const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);return ['v1',id,iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),body.toString('base64url')].join('.');}
export function decryptCredentials(workspaceId:string,relayId:string,value:string):Record<string,string>{try{const [v,id,iv,tag,body,...rest]=value.split('.'),key=keyRing().get(id);if(v!=='v1'||rest.length||!key)throw new Error();const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64url'));decipher.setAAD(Buffer.from(workspaceId+':smtp-relay:'+relayId));decipher.setAuthTag(Buffer.from(tag,'base64url'));return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body,'base64url')),decipher.final()]).toString('utf8'));}catch{throw new Error('SMTP_CREDENTIAL_UNAVAILABLE');}}
export function tokenFor(id:string){const configured=process.env.UNSUBSCRIBE_SIGNING_KEY;const key=configured?Buffer.from(configured,'base64'):Buffer.from(hkdfSync('sha256',process.env.JWT_SECRET||'','campaignos','unsubscribe-capture-v1',32));if(key.length!==32)throw new Error('Invalid unsubscribe signing key');return 'v1.'+id+'.'+createHmac('sha256',key).update('campaignos-unsubscribe:'+id).digest('base64url');}
export function publicBase(mode:string){const value=process.env.SENDING_PUBLIC_BASE_URL||'http://localhost:3000';let url:URL;try{url=new URL(value);}catch{fail('Configure a valid SENDING_PUBLIC_BASE_URL',503);}if(url!.username||url!.password||url!.search||url!.hash||url!.pathname!=='/'||mode!=='CAPTURE'&&url!.protocol!=='https:'||!['http:','https:'].includes(url!.protocol))fail('Sending requires an HTTPS public origin for unsubscribe links',503);return url!.origin;}
export function sendingConfigured(){return process.env.ENABLE_CAMPAIGN_SENDING==='true'&&encryptionConfigured()&&Buffer.from(process.env.UNSUBSCRIBE_SIGNING_KEY||'','base64').length===32;}
export function signatureValid(provider:string,key:string,raw:Buffer,timestamp:string,signature:string,now=Date.now()){
  if(!/^\d{10}$/.test(timestamp)||Math.abs(now-Number(timestamp)*1000)>300000||raw.length>262144)return false;
  try{if(provider==='signed')return equal(createHmac('sha256',key).update(timestamp+'.').update(raw).digest('hex'),signature.replace(/^sha256=/,''));if(provider==='sendgrid'){const publicKey=key.includes('BEGIN PUBLIC KEY')?createPublicKey(key):createPublicKey({key:Buffer.from(key,'base64'),format:'der',type:'spki'});if(publicKey.asymmetricKeyType!=='ec')return false;return verify('sha256',Buffer.concat([Buffer.from(timestamp),raw]),publicKey,Buffer.from(signature,'base64'));}return false;}catch{return false;}
}
// Phase 7B: policy for NEW sending domains only. Existing rows are never re-validated.
// Public Suffix List data comes from the pinned tldts dependency (private suffixes included,
// so github.io or vercel.app are refused while shop.myshopify.com is allowed).
const freeMailDomains=new Set(['gmail.com','googlemail.com','outlook.com','live.com','msn.com','ymail.com','aol.com','icloud.com','me.com','mac.com','proton.me','protonmail.com','pm.me','mail.com','zoho.com','zohomail.com','qq.com','163.com','126.com','gmx.com','gmx.net','yandex.com','fastmail.com','tutanota.com','hey.com','mail.ru']);
// Brand families registered under many country endings (hotmail.co.uk, yahoo.fr, gmx.de, yandex.ru).
const freeMailFamilies=new Set(['hotmail','yahoo','gmx','yandex','outlook','live','web']);
export function sendingDomainIssue(name:string):{code:string,message:string}|null{
  // Managed Sending: EmailGenZ's shared sending domain (and anything under it) is never a customer domain.
  const shared=managedSharedDomain();if(shared&&(name===shared||name.endsWith('.'+shared)))return {code:'DOMAIN_RESERVED',message:'That domain belongs to EmailGenZ and cannot be added. Enter a domain your business owns.'};
  const parsed=parseDomain(name,{allowPrivateDomains:true});
  if(!parsed.domain||!parsed.publicSuffix||parsed.publicSuffix===parsed.hostname)return {code:'DOMAIN_PUBLIC_SUFFIX',message:'That is a shared public domain ending (like co.uk), not your own domain. Enter your domain, for example company.co.uk.'};
  const registrable=getRegistrableDomain(name)||parsed.domain;
  const icann=parseDomain(name);
  // Families apply only to ICANN endings with no extra label in front (hotmail.co.uk, not hotmail.company.com).
  const family=!!icann.domain&&icann.domain===registrable&&!!icann.domainWithoutSuffix&&freeMailFamilies.has(icann.domainWithoutSuffix)&&!(icann.domainWithoutSuffix==='web'&&icann.publicSuffix!=='de');
  if(freeMailDomains.has(registrable)||family)return {code:'DOMAIN_FREEMAIL',message:'Free email domains like gmail.com cannot be used. Use a domain your business owns.'};
  return null;
}
export function validateSendingDomain(name:string){const issue=sendingDomainIssue(name);if(issue)throw new HttpException(issue,400);return name;}
// Onboarding entry: explain common paste mistakes before the generic hostname rule.
export function onboardingDomainName(value:unknown){
  if(typeof value==='string'){const v=value.trim();
    if(v.includes('@'))throw new HttpException({code:'DOMAIN_LOOKS_LIKE_EMAIL',message:'That looks like an email address. Enter only the part after the @, for example company.com.'},400);
    if(/^[a-z][a-z0-9+.-]*:\/\//i.test(v)||v.includes('/'))throw new HttpException({code:'DOMAIN_LOOKS_LIKE_URL',message:'That looks like a web address. Enter only the domain, for example company.com, without https:// or a path.'},400);
  }
  // Syntax only: the new-domain policy is applied by the caller, so resuming an
  // existing reservation is never blocked by a policy introduced later.
  try{return domainName(value)}catch{throw new HttpException({code:'DOMAIN_INVALID',message:'Enter a valid domain, for example company.com or news.company.com.'},400)}
}
