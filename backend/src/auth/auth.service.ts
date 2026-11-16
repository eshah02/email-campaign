import { Injectable } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { Database } from '../database';
import { TransactionalEmail } from './transactional-email';
import { base32,checkPassword,decryptMfa,deny,digest,email,encryptMfa,hashPassword,mfaConfigured,password,randomToken,recoveryHash,totpStep } from './crypto';
import { cookieValue,Session,setAuthenticated } from './request-security';
type Tx=Prisma.TransactionClient;
const neutral={message:'If the account is eligible and email delivery is available, a link will be sent. Check your inbox and spam folder.'};
const publicUser=(u:User)=>({id:u.id,email:u.email,displayName:u.displayName,emailVerified:!!u.emailVerifiedAt,legacyAccount:u.legacyAccount,mfaEnabled:!!u.mfaEnabledAt});
@Injectable()
export class AuthService {
  private dummy?:Promise<string>;
  constructor(readonly db:Database,readonly mail:TransactionalEmail){}
  config(){return{registrationMode:this.registrationMode(),emailDeliveryAvailable:this.mail.mode()!=='off',mfaAvailable:mfaConfigured()};}
  registrationMode(){const mode=process.env.AUTH_REGISTRATION_MODE||'closed';return mode==='allowlist'?'allowlist':mode==='open'&&(process.env.NODE_ENV!=='production'||process.env.AUTH_SECURITY_REVIEW_APPROVED==='true')?'open':'closed';}
  async lock(tx:Tx,id:string){await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'auth:'+id}))`;}
  async event(kind:string,userId?:string,subjectHash?:string){await this.db.authSecurityEvent.create({data:{kind,userId,subjectHash}});}
  async limit(key:string,max:number,windowMs:number){
    const id=digest('auth-limit:'+key);
    const rows=await this.db.$queryRaw<{count:number}[]>`INSERT INTO "AuthRateBucket" ("id","count","expiresAt") VALUES (${id},1,${new Date(Date.now()+windowMs)}) ON CONFLICT ("id") DO UPDATE SET "count"=CASE WHEN "AuthRateBucket"."expiresAt" < NOW() THEN 1 ELSE "AuthRateBucket"."count"+1 END,"expiresAt"=CASE WHEN "AuthRateBucket"."expiresAt" < NOW() THEN EXCLUDED."expiresAt" ELSE "AuthRateBucket"."expiresAt" END RETURNING "count"`;
    if(rows[0].count>max){await this.event('AUTH_THROTTLED',undefined,id);deny('Too many attempts. Try again later.',429);}
  }
  async limits(req:Request,operation:string,address?:string){await this.limit(`${operation}:network:${req.ip||req.socket?.remoteAddress||'unknown'}`,process.env.NODE_ENV==='production'?60:600,60000);if(address)await this.limit(`${operation}:subject:${address}`,operation==='login'?10:5,900000);}
  async authenticate(req:Request){
    const token=cookieValue(req,'saas_session');if(!token)return;
    let claims:Session;
    try{claims=jwt.verify(token,process.env.JWT_SECRET!,{algorithms:['HS256'],issuer:'email-saas'}) as Session;if(claims.purpose!=='session'||typeof claims.sub!=='string'||typeof claims.sid!=='string')return;}catch{return;}
    const row=await this.db.authSession.findUnique({where:{id:claims.sid},include:{user:true}});
    if(!row||row.userId!==claims.sub||row.revokedAt||row.expiresAt<=new Date()||row.tokenHash!==digest(token)||row.authVersion!==row.user.authVersion)return;
    setAuthenticated(req,claims);
    if(Date.now()-row.lastSeenAt.getTime()>600000)await this.db.authSession.updateMany({where:{id:row.id,revokedAt:null},data:{lastSeenAt:new Date()}});
  }
  async issue(tx:Tx,user:User,req:Request){
    const sid=randomUUID(),expiresAt=new Date(Date.now()+8*3600000);
    const token=jwt.sign({sub:user.id,sid,purpose:'session'},process.env.JWT_SECRET!,{algorithm:'HS256',expiresIn:'8h',issuer:'email-saas'});
    const older=await tx.authSession.findMany({where:{userId:user.id,revokedAt:null,expiresAt:{gt:new Date()}},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:19,select:{id:true}});
    if(older.length)await tx.authSession.updateMany({where:{id:{in:older.map(row=>row.id)},userId:user.id},data:{revokedAt:new Date()}});
    await tx.authSession.create({data:{id:sid,userId:user.id,tokenHash:digest(token),authVersion:user.authVersion,expiresAt,userAgent:(req.headers['user-agent']||'Unknown browser').replace(/[\x00-\x1f\x7f]/g,'').slice(0,200)}});
    return token;
  }
  setCookie(res:Response,token:string){res.cookie('saas_session',token,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/',maxAge:8*3600000});}
  clearCookie(res:Response){res.clearCookie('saas_session',{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/'});}
  async signup(req:Request,b:any){
    if(this.registrationMode()==='closed')deny('Public registration is unavailable',403);
    if(this.mail.mode()==='off')deny('Account email delivery is unavailable',503);
    const address=email(b?.email),secret=password(b?.password);
    if(b?.name!==undefined&&(typeof b.name!=='string'||b.name.length>100))deny('Name must be at most 100 characters',400);
    await this.limits(req,'signup',address);
    const allowed=this.registrationMode()==='open'||(process.env.AUTH_REGISTRATION_EMAILS||'').split(',').map(v=>v.trim().toLowerCase()).includes(address);
    const hashed=await hashPassword(secret);
    if(!allowed)return neutral;
    await this.db.$transaction(async tx=>{
      await this.lock(tx,address);
      if(await tx.user.findUnique({where:{email:address}}))return;
      const user=await tx.user.create({data:{email:address,displayName:b.name?.trim()||null,passwordHash:hashed,legacyAccount:false}});
      await this.mail.enqueue(tx,user.id,'VERIFY');
      await tx.authSecurityEvent.create({data:{userId:user.id,kind:'REGISTRATION_CREATED'}});
    });
    return neutral;
  }
  async secondFactor(tx:Tx,u:User,code:unknown){
    if(!u.mfaEnabledAt)return;
    if(typeof code==='string'&&/^[a-zA-Z0-9\s-]{16,64}$/.test(code)){
      const used=await tx.authRecoveryCode.updateMany({where:{userId:u.id,codeHash:recoveryHash(u.id,code),consumedAt:null},data:{consumedAt:new Date()}});if(used.count)return;
    }
    if(typeof code==='string'&&/^\d{6}$/.test(code)){
      const step=totpStep(decryptMfa(u.id,u.mfaSecret!),code,u.mfaLastStep);
      if(step!==null){const updated=await tx.user.updateMany({where:{id:u.id,mfaLastStep:{lt:step}},data:{mfaLastStep:step}});if(updated.count)return;}
    }
    deny('Unable to authenticate. Check your credentials and authenticator code.');
  }
  async login(req:Request,b:any,res:Response){
    const address=email(b?.email);await this.limits(req,'login',address);
    const user=await this.db.user.findUnique({where:{email:address}});
    this.dummy??=hashPassword(randomToken());
    const valid=await checkPassword(b?.password,user?.passwordHash||await this.dummy);
    if(!user||!valid){await this.event('LOGIN_FAILED',undefined,digest(address));deny('Unable to authenticate. Check your credentials and authenticator code.');}
    try{
      const result=await this.db.$transaction(async tx=>{
        await this.lock(tx,user!.id);const current=await tx.user.findUniqueOrThrow({where:{id:user!.id}});
        if(current.authVersion!==user!.authVersion||current.passwordHash!==user!.passwordHash)deny();
        if(!current.legacyAccount&&!current.emailVerifiedAt)deny('Verify your email before signing in',403);
        await this.secondFactor(tx,current,b?.code);
        const token=await this.issue(tx,current,req);
        await tx.authSecurityEvent.create({data:{userId:current.id,kind:'LOGIN_SUCCEEDED'}});
        return{token,user:publicUser(current)};
      });
      this.setCookie(res,result.token);return{user:result.user};
    }catch(error){await this.event('LOGIN_REJECTED',undefined,digest(address));throw error;}
  }
  async me(actor:Session){const u=await this.db.user.findUnique({where:{id:actor.sub}});if(!u)deny();return{user:publicUser(u)};}
  async requestEmail(req:Request,raw:unknown,kind:'VERIFY'|'RESET'){
    const address=email(raw);await this.limits(req,kind.toLowerCase(),address);
    const user=await this.db.user.findUnique({where:{email:address}});
    if(user&&(kind==='RESET'||!user.emailVerifiedAt))await this.mail.enqueue(this.db,user.id,kind);
    return neutral;
  }
  async consumeToken(req:Request,b:any,purpose:'RESET'|'VERIFY'){
    await this.limits(req,'confirm');
    if(typeof b?.token!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(b.token))deny('This link is invalid or expired',400);
    const token=await this.db.authToken.findUnique({where:{tokenHash:digest(b.token)}});
    if(!token||token.purpose!==purpose)deny('This link is invalid or expired',400);
    const hashed=purpose==='RESET'?await hashPassword(password(b.password)):null;
    await this.db.$transaction(async tx=>{
      await this.lock(tx,token!.userId);
      const user=await tx.user.findUniqueOrThrow({where:{id:token!.userId}});
      if(token!.authVersion!==user.authVersion)deny('This link is invalid or expired',400);
      const used=await tx.authToken.updateMany({where:{id:token!.id,consumedAt:null,expiresAt:{gt:new Date()}},data:{consumedAt:new Date()}});
      if(!used.count)deny('This link is invalid or expired',400);
      if(purpose==='RESET'){
        // Password recovery never bypasses or disables an existing second factor.
        await this.secondFactor(tx,user,b.code);
        await tx.user.update({where:{id:user.id},data:{passwordHash:hashed!,authVersion:{increment:1}}});
        await tx.authSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
        await tx.authToken.updateMany({where:{userId:user.id,consumedAt:null},data:{consumedAt:new Date()}});
        await this.mail.enqueue(tx,user.id,'SECURITY');
      }else await tx.user.update({where:{id:user.id},data:{emailVerifiedAt:new Date()}});
      await tx.authSecurityEvent.create({data:{userId:user.id,kind:purpose==='RESET'?'PASSWORD_RESET':'EMAIL_VERIFIED'}});
    });
    return{message:purpose==='RESET'?'Password updated. Sign in again on each device.':'Email verified. You can now sign in.'};
  }
  async sessions(actor:Session){return{sessions:(await this.db.authSession.findMany({where:{userId:actor.sub,revokedAt:null,expiresAt:{gt:new Date()}},select:{id:true,createdAt:true,lastSeenAt:true,expiresAt:true,userAgent:true},orderBy:{createdAt:'desc'},take:100})).map(row=>({...row,current:row.id===actor.sid}))};}
  async revoke(actor:Session,id:string){const result=await this.db.authSession.updateMany({where:{userId:actor.sub,id,revokedAt:null},data:{revokedAt:new Date()}});if(!result.count)deny('Session unavailable',404);await this.event('SESSION_REVOKED',actor.sub);return{ok:true};}
  async revokeAll(actor:Session,res:Response){await this.db.$transaction(async tx=>{await this.lock(tx,actor.sub);await tx.user.update({where:{id:actor.sub},data:{authVersion:{increment:1}}});await tx.authSession.updateMany({where:{userId:actor.sub,revokedAt:null},data:{revokedAt:new Date()}});await tx.authToken.updateMany({where:{userId:actor.sub,purpose:'MFA_LOGIN',consumedAt:null},data:{consumedAt:new Date()}});await tx.authSecurityEvent.create({data:{userId:actor.sub,kind:'ALL_SESSIONS_REVOKED'}});});this.clearCookie(res);return{ok:true};}
  async reauthenticate(tx:Tx,user:User,b:any){if(!await checkPassword(b?.password,user.passwordHash))deny('Unable to authenticate');await this.secondFactor(tx,user,b?.code);}
  async mfaSetup(req:Request,actor:Session,b:any){
    await this.limits(req,'mfa',actor.sub);if(!mfaConfigured())deny('Authenticator setup is unavailable',503);
    return this.db.$transaction(async tx=>{await this.lock(tx,actor.sub);const user=await tx.user.findUniqueOrThrow({where:{id:actor.sub}});await this.reauthenticate(tx,user,b);if(!user.emailVerifiedAt)deny('Verify your email before enabling an authenticator',403);if(user.mfaEnabledAt)deny('Authenticator is already enabled',409);const secret=base32(randomBytes(20));await tx.user.update({where:{id:user.id},data:{mfaPendingSecret:encryptMfa(user.id,secret),mfaPendingUntil:new Date(Date.now()+600000)}});return{secret,uri:`otpauth://totp/${encodeURIComponent('CampaignOS:'+user.email)}?secret=${secret}&issuer=CampaignOS&algorithm=SHA1&digits=6&period=30`,expiresIn:600};});
  }
  async mfaChange(req:Request,actor:Session,b:any,action:'enable'|'disable'|'recover',res:Response){
    await this.limits(req,'mfa',actor.sub);
    const result=await this.db.$transaction(async tx=>{
      await this.lock(tx,actor.sub);const user=await tx.user.findUniqueOrThrow({where:{id:actor.sub}});
      if(action==='enable'){
        if(user.mfaEnabledAt||!user.mfaPendingSecret||!user.mfaPendingUntil||user.mfaPendingUntil<=new Date())deny('Start authenticator setup again',400);
        if(!await checkPassword(b?.password,user.passwordHash))deny();
        const secret=decryptMfa(user.id,user.mfaPendingSecret),step=totpStep(secret,b.code,-1n);if(step===null)deny('Check your authenticator code',400);
        await tx.user.update({where:{id:user.id},data:{mfaSecret:user.mfaPendingSecret,mfaEnabledAt:new Date(),mfaPendingSecret:null,mfaPendingUntil:null,mfaLastStep:step}});
      }else{if(!user.mfaEnabledAt)deny('Authenticator is not enabled',400);await this.reauthenticate(tx,user,b);if(action==='disable')await tx.user.update({where:{id:user.id},data:{mfaSecret:null,mfaEnabledAt:null,mfaPendingSecret:null,mfaPendingUntil:null,mfaLastStep:-1n}});}
      await tx.authRecoveryCode.updateMany({where:{userId:user.id,consumedAt:null},data:{consumedAt:new Date()}});
      const codes=action==='disable'?[]:Array.from({length:10},()=>randomBytes(10).toString('hex'));
      if(codes.length)await tx.authRecoveryCode.createMany({data:codes.map(code=>({userId:user.id,codeHash:recoveryHash(user.id,code)}))});
      const updated=await tx.user.update({where:{id:user.id},data:{authVersion:{increment:1}}});
      await tx.authSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
      await tx.authToken.updateMany({where:{userId:user.id,consumedAt:null},data:{consumedAt:new Date()}});
      const token=await this.issue(tx,updated,req);
      await this.mail.enqueue(tx,user.id,'SECURITY');
      await tx.authSecurityEvent.create({data:{userId:user.id,kind:'MFA_'+action.toUpperCase()}});
      return{recoveryCodes:codes,token};
    });this.setCookie(res,result.token);return{recoveryCodes:result.recoveryCodes};
  }
}
