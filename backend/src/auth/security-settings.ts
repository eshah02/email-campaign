import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
export const extensionsEnabled=()=>process.env.AUTH_SECURITY_EXTENSIONS_ENABLED==='true';
function mailKeys(){
  const ring=JSON.parse(process.env.AUTH_EMAIL_KEYS||'{}') as Record<string,string>;
  const id=process.env.AUTH_EMAIL_ACTIVE_KEY_ID||'';
  if(!/^[a-zA-Z0-9_-]{1,40}$/.test(id)||typeof ring[id]!=='string'||Buffer.from(ring[id],'base64').length!==32)throw Error('AUTH_OUTBOX_KEY_UNAVAILABLE');
  return {ring,id};
}
export function outboxConfigured(){try{mailKeys();return true;}catch{return false;}}
export function sealMail(jobId:string,payload:unknown){
  const {ring,id}=mailKeys(),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(ring[id],'base64'),iv);
  cipher.setAAD(Buffer.from('campaignos:auth-mail:v1:'+jobId));
  const body=Buffer.concat([cipher.update(JSON.stringify(payload),'utf8'),cipher.final()]);
  return ['v1',id,iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),body.toString('base64url')].join('.');
}
export function openMail<T>(jobId:string,value:string):T{
  try{const {ring}=mailKeys(),[v,id,iv,tag,body,...rest]=value.split('.');
    if(v!=='v1'||rest.length||Buffer.from(ring[id]||'','base64').length!==32)throw Error();
    const decipher=createDecipheriv('aes-256-gcm',Buffer.from(ring[id],'base64'),Buffer.from(iv,'base64url'));
    decipher.setAAD(Buffer.from('campaignos:auth-mail:v1:'+jobId));decipher.setAuthTag(Buffer.from(tag,'base64url'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body,'base64url')),decipher.final()]).toString('utf8'));
  }catch{throw Error('AUTH_OUTBOX_DECRYPTION_FAILED');}
}
