import type { Request } from 'express';
import { deny } from './crypto';
export type Session={sub:string;sid:string;purpose:'session'};
const authenticated=new WeakMap<Request,Session>();
export function setAuthenticated(req:Request,value:Session){authenticated.set(req,value);}
export function session(req:Request):Session {const value=authenticated.get(req);if(!value)deny('Sign in required');return value;}
export function cookieValue(req:Request,key:string){const item=req.headers.cookie?.split(';').find(x=>x.trim().startsWith(key+'='));try{return item?decodeURIComponent(item.trim().slice(key.length+1)):undefined;}catch{return undefined;}}
export function protectOrigin(req:Request):void{
  let allowed=new Set(['http://localhost:3000','http://127.0.0.1:3000']);
  if(process.env.APP_ORIGIN){try{const u=new URL(process.env.APP_ORIGIN);if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||!['https:','http:'].includes(u.protocol)||process.env.NODE_ENV==='production'&&u.protocol!=='https:')throw Error();allowed=new Set([u.origin]);}catch{deny('Configure a valid exact APP_ORIGIN',503);}}
  else if(process.env.NODE_ENV==='production')deny('Configure APP_ORIGIN for production',503);
  if(req.headers.origin&&!allowed.has(req.headers.origin)||req.headers['sec-fetch-site']==='cross-site')deny('Request origin denied',403);
}
