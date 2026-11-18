import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { HttpException } from '@nestjs/common';
export function deny(message='Unable to authenticate',status=401):never { throw new HttpException({message},status); }
export const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
export const randomToken=()=>randomBytes(32).toString('base64url');
export function email(value:unknown){if(typeof value!=='string')deny('Provide a valid email address',400);const result=value.trim().toLowerCase();if(result.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result))deny('Provide a valid email address',400);return result;}
const commonPasswords=new Set(['password1234','123456789012','qwerty123456','passwordpassword','password12345','password123456','1234567890123','12345678901234','123456789012345','1234567890123456','qwertyuiop123','qwertyuiopasdf','letmeinletmein','welcome12345','welcome123456','administrator','iloveyou12345','changeme12345','abc123abc123','asdfghjkl123','111111111111','000000000000','123123123123']);
export function password(value:unknown){if(typeof value!=='string'||value.length<12||value.length>128||commonPasswords.has(value.trim().toLowerCase()))deny('Use 12–128 characters and avoid common passwords',400);return value;}
let passwordWorkers=0;
const passwordQueue:Array<()=>void>=[];
const derive=async(value:string,salt:Buffer)=>{
  if(passwordWorkers>=2){if(passwordQueue.length>=16)deny('Authentication busy. Try again shortly.',503);await new Promise<void>(resolve=>passwordQueue.push(resolve));}
  else passwordWorkers++;
  try{return await new Promise<Buffer>((resolve,reject)=>scrypt(value,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024},(error,key)=>error?reject(error):resolve(key)));}
  finally{const next=passwordQueue.shift();if(next)next();else passwordWorkers--;}
};
export async function hashPassword(value:string){const salt=randomBytes(16);return `scrypt$v1$${salt.toString('hex')}$${(await derive(value,salt)).toString('hex')}`;}
export async function checkPassword(value:unknown,hash:string){if(typeof value!=='string'||value.length>128)return false;if(hash.startsWith('$2'))return bcrypt.compare(value,hash);const [kind,v,salt,key,...rest]=hash.split('$');if(kind!=='scrypt'||v!=='v1'||rest.length||!/^[0-9a-f]{32}$/.test(salt)||!/^[0-9a-f]{64}$/.test(key))return false;return timingSafeEqual(await derive(value,Buffer.from(salt,'hex')),Buffer.from(key,'hex'));}
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buffer:Buffer){let bits=0,value=0,result='';for(const byte of buffer){value=(value<<8)|byte;bits+=8;while(bits>=5){bits-=5;result+=alphabet[(value>>>bits)&31];}}if(bits)result+=alphabet[(value<<(5-bits))&31];return result;}
function decode32(secret:string){let bits=0,value=0;const bytes=[];for(const char of secret){const n=alphabet.indexOf(char);if(n<0)deny('Authenticator unavailable',503);value=(value<<5)|n;bits+=5;if(bits>=8){bits-=8;bytes.push((value>>>bits)&255);}}return Buffer.from(bytes);}
export function totp(secret:string,step:number,digits=6){const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));const h=createHmac('sha1',decode32(secret)).update(counter).digest(),offset=h[h.length-1]&15;return String((h.readUInt32BE(offset)&0x7fffffff)%10**digits).padStart(digits,'0');}
export function totpStep(secret:string,code:unknown,lastStep:bigint,now=Date.now()){if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;const current=Math.floor(now/30000);for(const step of [current,current-1,current+1])if(BigInt(step)>lastStep&&timingSafeEqual(Buffer.from(totp(secret,step)),Buffer.from(code)))return BigInt(step);return null;}
function keys(){let ring:Record<string,string>;try{ring=JSON.parse(process.env.AUTH_MFA_KEYS||'{}');}catch{deny('MFA key configuration unavailable',503);}const id=process.env.AUTH_MFA_ACTIVE_KEY_ID||'';if(!/^[a-zA-Z0-9_-]{1,40}$/.test(id)||typeof ring![id]!=='string'||Buffer.from(ring![id],'base64').length!==32)deny('MFA key configuration unavailable',503);return{ring:ring!,id};}
export function mfaConfigured(){try{keys();return true;}catch{return false;}}
export function encryptMfa(userId:string,secret:string){const {ring,id}=keys(),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(ring[id],'base64'),iv);cipher.setAAD(Buffer.from(`campaignos:mfa:v1:${userId}`));const body=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);return ['v1',id,iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),body.toString('base64url')].join('.');}
export function decryptMfa(userId:string,value:string){try{const {ring}=keys(),[v,id,iv,tag,body,...rest]=value.split('.');if(v!=='v1'||rest.length||Buffer.from(ring[id]||'','base64').length!==32)throw Error();const decipher=createDecipheriv('aes-256-gcm',Buffer.from(ring[id],'base64'),Buffer.from(iv,'base64url'));decipher.setAAD(Buffer.from(`campaignos:mfa:v1:${userId}`));decipher.setAuthTag(Buffer.from(tag,'base64url'));return Buffer.concat([decipher.update(Buffer.from(body,'base64url')),decipher.final()]).toString('utf8');}catch{deny('Authenticator unavailable; contact your administrator',503);}}
export function recoveryHash(userId:string,value:string){return digest(`campaignos:recovery:v1:${userId}:${value.replace(/[\s-]/g,'').toLowerCase()}`);}
