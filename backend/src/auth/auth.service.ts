import { LEGAL_VERSION, legalState, requireLegalAcceptance } from '../legal/legal';
import { HttpException, Injectable } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { Database } from '../database';
import { TransactionalEmail } from './transactional-email';
import { base32,checkPassword,decryptMfa,deny,digest,email,encryptMfa,hashPassword,mfaConfigured,password,randomToken,recoveryHash,totpStep } from './crypto';
// Display label shown by authenticator apps for NEW enrollments only. It is not stored and not part of
// TOTP verification (secret + time step only), so entries enrolled under the former label keep working.
export const MFA_ISSUER='EmailGenZ';
import { cookieValue,Session,setAuthenticated } from './request-security';
import { extensionsEnabled } from './security-settings';
type Tx=Prisma.TransactionClient;
const neutral={message:'If the account is eligible and email delivery is available, a link will be sent. Check your inbox and spam folder.'};
// Account emails (verification, password reset) may be requested once per address per minute.
export const EMAIL_COOLDOWN_MS=60000;
/** An error the sign-in screens can react to: `code` is machine-readable, `message` is shown to the user. */
function fail(message:string,status:number,code:string):never{throw new HttpException({message,code},status);}
const publicUser=(u:User)=>({id:u.id,email:u.email,displayName:u.displayName,emailVerified:!!u.emailVerifiedAt,legacyAccount:u.legacyAccount,mfaEnabled:!!u.mfaEnabledAt,legal:legalState(u)});
@Injectable()
export class AuthService {
  private dummy?:Promise<string>;
  constructor(readonly db:Database,readonly mail:TransactionalEmail){}
  async assertExtensionsReady(){
    if(!extensionsEnabled())return;
    const rows=await this.db.$queryRaw<{count:bigint}[]>`SELECT count(*) AS count FROM pg_tables WHERE schemaname=current_schema() AND tablename IN ('AuthMailEnvelope','AuthPasswordHistory','WorkspaceAuthPolicy')`;
    if(Number(rows[0]?.count)!==3)throw Error('Reviewed auth completion migration required before AUTH_SECURITY_EXTENSIONS_ENABLED');
  }
  config(){return{legalVersion:LEGAL_VERSION,registrationMode:this.registrationMode(),emailDeliveryAvailable:this.mail.mode()!=='off',mfaAvailable:mfaConfigured(),workspaceMfaPolicyAvailable:extensionsEnabled()};}
  registrationMode(){const mode=process.env.AUTH_REGISTRATION_MODE||'closed';return mode==='allowlist'?'allowlist':mode==='open'&&(process.env.NODE_ENV!=='production'||process.env.AUTH_SECURITY_REVIEW_APPROVED==='true')?'open':'closed';}
  async lock(tx:Tx,id:string){await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'auth:'+id}))`;}
  async event(kind:string,userId?:string,subjectHash?:string){await this.db.authSecurityEvent.create({data:{kind,userId,subjectHash}});}
  async limit(key:string,max:number,windowMs:number,progressive=false,cooldown?:{message:string;code:string}){
    const id=digest('auth-limit:'+key);
    const rows=await this.db.$queryRaw<{count:number}[]>`INSERT INTO "AuthRateBucket" ("id","count","expiresAt") VALUES (${id},1,${new Date(Date.now()+windowMs)}) ON CONFLICT ("id") DO UPDATE SET "count"=CASE WHEN "AuthRateBucket"."expiresAt" < NOW() THEN 1 ELSE "AuthRateBucket"."count"+1 END,"expiresAt"=CASE WHEN "AuthRateBucket"."expiresAt" < NOW() THEN EXCLUDED."expiresAt" ELSE "AuthRateBucket"."expiresAt" END RETURNING "count"`;
    if(rows[0].count>max){
      if(cooldown)fail(cooldown.message,429,cooldown.code);
      await this.event('AUTH_THROTTLED',undefined,id);deny('Too many attempts. Try again later.',429);
    }
    if(progressive&&rows[0].count>3)await new Promise(resolve=>setTimeout(resolve,Math.min(1500,100*2**(rows[0].count-4))));
  }
  /** One account email per address per minute. The first request (or signup) starts the minute. */
  async emailCooldown(kind:'VERIFY'|'RESET',address:string){await this.limit(`email-cooldown:${kind}:${address}`,1,EMAIL_COOLDOWN_MS,false,{message:'Please wait a minute before requesting another email.',code:'EMAIL_COOLDOWN'});}
  async limits(req:Request,operation:string,address?:string){await this.limit(`${operation}:network:${req.ip||req.socket?.remoteAddress||'unknown'}`,process.env.NODE_ENV==='production'?60:600,60000);if(address)await this.limit(`${operation}:subject:${address}`,operation==='login'?10:5,900000,operation==='login');}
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
    requireLegalAcceptance(b);
    const address=email(b?.email),secret=password(b?.password);
    if(b?.name!==undefined&&(typeof b.name!=='string'||b.name.length>100))deny('Name must be at most 100 characters',400);
    await this.limits(req,'signup',address);
    const allowed=this.registrationMode()==='open'||(process.env.AUTH_REGISTRATION_EMAILS||'').split(',').map(v=>v.trim().toLowerCase()).includes(address);
    const hashed=await hashPassword(secret);
    if(!allowed)return neutral;
    const created=await this.db.$transaction(async tx=>{
      await this.lock(tx,address);
      // Never a second record and never a silent no-op: the earlier behaviour returned the same "link sent" answer,
      // so people who signed up again with a new password later could not sign in with it.
      if(await tx.user.findUnique({where:{email:address}}))return false;
      const accepted=new Date();
      const user=await tx.user.create({data:{email:address,displayName:b.name?.trim()||null,passwordHash:hashed,legacyAccount:false,legalVersion:LEGAL_VERSION,legalAcceptedAt:accepted}});
      await tx.legalAcceptance.create({data:{userId:user.id,version:LEGAL_VERSION,context:'REGISTRATION',acceptedAt:accepted}});
      await this.mail.enqueue(tx,user.id,'VERIFY');
      await tx.authSecurityEvent.create({data:{userId:user.id,kind:'REGISTRATION_CREATED'}});
      return true;
    });
    if(!created)fail("An account with this email already exists. Please sign in or reset your password if you've forgotten it.",409,'ACCOUNT_EXISTS');
    // The signup email counts as the first send, so an immediate "resend" does not duplicate it.
    await this.emailCooldown('VERIFY',address).catch(()=>{});
    return{status:'CREATED',message:`Account created. We sent a verification link to ${address}. Open it within 24 hours, then sign in.`};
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
        if(!current.legacyAccount&&!current.emailVerifiedAt)fail('Verify your email before signing in. Check your inbox or resend the verification email.',403,'EMAIL_NOT_VERIFIED');
        await this.secondFactor(tx,current,b?.code);
        const token=await this.issue(tx,current,req);
        await tx.authSecurityEvent.create({data:{userId:current.id,kind:'LOGIN_SUCCEEDED'}});
        return{token,user:publicUser(current)};
      });
      this.setCookie(res,result.token);return{user:result.user};
    }catch(error){await this.event('LOGIN_REJECTED',undefined,digest(address));throw error;}
  }
  async me(actor:Session){const u=await this.db.user.findUnique({where:{id:actor.sub}});if(!u)deny();return{user:publicUser(u)};}
  // Existing users (and everyone after a version change) accept the current legal set from inside the app.
  async acceptLegal(actor:Session,b:any){requireLegalAcceptance(b);const accepted=new Date();return this.db.$transaction(async tx=>{
    const u=await tx.user.findUnique({where:{id:actor.sub}});if(!u)deny();
    if(u.legalVersion===LEGAL_VERSION)return{legal:legalState(u)};
    const updated=await tx.user.update({where:{id:u.id},data:{legalVersion:LEGAL_VERSION,legalAcceptedAt:accepted}});
    await tx.legalAcceptance.create({data:{userId:u.id,version:LEGAL_VERSION,context:'UPDATED_TERMS',acceptedAt:accepted}});
    return{legal:legalState(updated)};
  });}
  async requestEmail(req:Request,raw:unknown,kind:'VERIFY'|'RESET'){
    const address=email(raw);await this.limits(req,kind.toLowerCase(),address);
    await this.emailCooldown(kind,address);
    const user=await this.db.user.findUnique({where:{email:address}});
    if(kind==='VERIFY'&&user?.emailVerifiedAt)return{status:'ALREADY_VERIFIED',message:'This email is already verified. You can sign in.'};
    if(user)await this.mail.enqueue(this.db,user.id,kind);
    // Same answer whether or not an account exists (no account discovery through these forms).
    return kind==='VERIFY'
      ?{status:'SENT',message:'If this email has an account waiting for verification, a new verification link is on its way. It can take a minute to arrive; check your spam folder too.'}
      :neutral;
  }
  async consumeToken(req:Request,b:any,purpose:'RESET'|'VERIFY'){
    await this.limits(req,'confirm');
    const invalid=()=>fail(purpose==='VERIFY'?'This verification link is invalid. Request a new verification email.':'This link is invalid or expired',400,'LINK_INVALID');
    if(typeof b?.token!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(b.token))invalid();
    const token=await this.db.authToken.findUnique({where:{tokenHash:digest(b.token)}});
    if(!token||token.purpose!==purpose)invalid();
    const hashed=purpose==='RESET'?await hashPassword(password(b.password)):null;
    const outcome=await this.db.$transaction(async tx=>{
      await this.lock(tx,token!.userId);
      const user=await tx.user.findUniqueOrThrow({where:{id:token!.userId}});
      // A verification link opened again after it worked (or after the address was verified another way) is not an error.
      if(purpose==='VERIFY'&&user.emailVerifiedAt)return 'ALREADY_VERIFIED';
      const current=await tx.authToken.findUniqueOrThrow({where:{id:token!.id}});
      if(purpose==='VERIFY'){
        if(current.consumedAt)fail('This verification link was replaced by a newer one. Use the link in the most recent email, or request a new one.',410,'LINK_REPLACED');
        if(current.expiresAt<=new Date()||current.authVersion!==user.authVersion)fail('This verification link has expired. Request a new verification email.',410,'LINK_EXPIRED');
      }
      if(token!.authVersion!==user.authVersion)deny('This link is invalid or expired',400);
      const used=await tx.authToken.updateMany({where:{id:token!.id,consumedAt:null,expiresAt:{gt:new Date()}},data:{consumedAt:new Date()}});
      if(!used.count)deny('This link is invalid or expired',400);
      if(purpose==='RESET'){
        // Password recovery never bypasses or disables an existing second factor.
        await this.secondFactor(tx,user,b.code);
        await this.assertNewPassword(tx,user,b.password);
        await this.rememberPassword(tx,user);
        // Completing a reset proves control of the mailbox, so an unverified address becomes verified.
        await tx.user.update({where:{id:user.id},data:{passwordHash:hashed!,authVersion:{increment:1},...(user.emailVerifiedAt?{}:{emailVerifiedAt:new Date()})}});
        await tx.authSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
        await tx.authToken.updateMany({where:{userId:user.id,consumedAt:null},data:{consumedAt:new Date()}});
        await this.mail.enqueue(tx,user.id,'SECURITY');
      }else await tx.user.update({where:{id:user.id},data:{emailVerifiedAt:new Date()}});
      await tx.authSecurityEvent.create({data:{userId:user.id,kind:purpose==='RESET'?'PASSWORD_RESET':'EMAIL_VERIFIED'}});
      return purpose==='RESET'?'PASSWORD_RESET':'VERIFIED';
    });
    if(outcome==='ALREADY_VERIFIED')return{status:outcome,message:'Your email is already verified.'};
    return outcome==='PASSWORD_RESET'
      ?{status:outcome,message:'Password updated. Sign in with your new password. Other devices have been signed out.'}
      :{status:outcome,message:'Email verified successfully. You can now sign in.'};
  }
  async sessions(actor:Session){return{sessions:(await this.db.authSession.findMany({where:{userId:actor.sub,revokedAt:null,expiresAt:{gt:new Date()}},select:{id:true,createdAt:true,lastSeenAt:true,expiresAt:true,userAgent:true},orderBy:{createdAt:'desc'},take:100})).map(row=>({...row,current:row.id===actor.sid}))};}
  async assertNewPassword(tx:Tx,user:User,value:string){
    if(await checkPassword(value,user.passwordHash))deny('Choose a password you have not used recently',400);
    if(extensionsEnabled()){
      const history=await tx.authPasswordHistory.findMany({where:{userId:user.id},orderBy:[{createdAt:'desc'},{id:'desc'}],take:5,select:{passwordHash:true}});
      for(const old of history)if(await checkPassword(value,old.passwordHash))deny('Choose a password you have not used recently',400);
    }
  }
  async rememberPassword(tx:Tx,user:User){if(extensionsEnabled())await tx.authPasswordHistory.create({data:{userId:user.id,passwordHash:user.passwordHash}});}
  async changePassword(req:Request,actor:Session,b:any,res:Response){
    await this.limits(req,'change-password',actor.sub);
    const value=password(b?.newPassword);
    if(value!==b?.confirmPassword)deny('New passwords must match',400);
    const hashed=await hashPassword(value);
    await this.db.$transaction(async tx=>{
      await this.lock(tx,actor.sub);const user=await tx.user.findUniqueOrThrow({where:{id:actor.sub}});
      await this.reauthenticate(tx,user,{password:b?.currentPassword,code:b?.code});
      await this.assertNewPassword(tx,user,value);await this.rememberPassword(tx,user);
      await tx.user.update({where:{id:user.id},data:{passwordHash:hashed,authVersion:{increment:1}}});
      await tx.authSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
      await tx.authToken.updateMany({where:{userId:user.id,consumedAt:null},data:{consumedAt:new Date()}});
      await this.mail.enqueue(tx,user.id,'SECURITY');
      await tx.authSecurityEvent.create({data:{userId:user.id,kind:'PASSWORD_CHANGED'}});
    });this.clearCookie(res);return{message:'Password changed. Sign in again on every device.'};
  }
  async activity(actor:Session){
    const user=await this.db.user.findUniqueOrThrow({where:{id:actor.sub}});
    const days=Number(process.env.AUTH_SECURITY_RETENTION_DAYS||90);
    const visibilityDays=Number.isInteger(days)&&days>=30&&days<=365?days:90;
    const events=await this.db.authSecurityEvent.findMany({where:{createdAt:{gte:new Date(Date.now()-visibilityDays*86400000)},OR:[{userId:user.id},{subjectHash:digest(user.email),kind:{in:['LOGIN_FAILED','LOGIN_REJECTED']}}]},select:{id:true,kind:true,createdAt:true},orderBy:[{createdAt:'desc'},{id:'desc'}],take:50});
    return{events,visibilityDays};
  }
  async workspacePolicy(actor:Session,workspaceId:string){
    if(!extensionsEnabled())deny('Workspace MFA policy awaits the reviewed security migration',503);
    const member=await this.db.membership.findUnique({where:{workspaceId_userId:{workspaceId,userId:actor.sub}}});
    if(!member||member.status!=='ACTIVE')deny('Workspace unavailable',403);
    const policy=await this.db.workspaceAuthPolicy.findUnique({where:{workspaceId}});
    return{requireMfa:policy?.requireMfa||false,enforceAfter:policy?.enforceAfter||null,canManage:member.role==='OWNER'};
  }
  async setWorkspacePolicy(req:Request,actor:Session,workspaceId:string,b:any){
    if(!extensionsEnabled())deny('Workspace MFA policy awaits the reviewed security migration',503);
    if(typeof b?.requireMfa!=='boolean')deny('Choose an MFA policy',400);
    await this.limits(req,'workspace-policy',actor.sub);
    return this.db.$transaction(async tx=>{
      await this.lock(tx,actor.sub);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'auth-policy:'+workspaceId}))`;
      const member=await tx.membership.findUnique({where:{workspaceId_userId:{workspaceId,userId:actor.sub}}});
      if(!member||member.status!=='ACTIVE'||member.role!=='OWNER')deny('Workspace owner required',403);
      const user=await tx.user.findUniqueOrThrow({where:{id:actor.sub}});await this.reauthenticate(tx,user,b);
      if(!user.mfaEnabledAt)deny('Enroll an authenticator before managing this policy',403);
      if(b.requireMfa){
        const owners=await tx.membership.findMany({where:{workspaceId,status:'ACTIVE',role:'OWNER'},select:{user:{select:{mfaEnabledAt:true}}}});
        if(owners.some(owner=>!owner.user.mfaEnabledAt))deny('Every active owner must enroll before requiring MFA',409);
      }
      const current=await tx.workspaceAuthPolicy.findUnique({where:{workspaceId}});
      const enforceAfter=b.requireMfa?(current?.requireMfa?current.enforceAfter:new Date(Date.now()+7*86400000)):null;
      const result=await tx.workspaceAuthPolicy.upsert({where:{workspaceId},create:{workspaceId,requireMfa:b.requireMfa,enforceAfter},update:{requireMfa:b.requireMfa,enforceAfter}});
      await tx.authSecurityEvent.create({data:{userId:actor.sub,kind:b.requireMfa?'WORKSPACE_MFA_REQUIRED':'WORKSPACE_MFA_OPTIONAL'}});
      return{requireMfa:result.requireMfa,enforceAfter:result.enforceAfter,canManage:true};
    });
  }
  async enforceWorkspace(actor:Session,workspaceId:string){
    if(!extensionsEnabled())return;
    const policy=await this.db.workspaceAuthPolicy.findUnique({where:{workspaceId}});
    if(policy?.requireMfa&&policy.enforceAfter&&policy.enforceAfter<=new Date()){
      const user=await this.db.user.findUniqueOrThrow({where:{id:actor.sub}});
      if(!user.mfaEnabledAt)deny('This workspace requires an authenticator. Enroll in Account security to continue.',403);
    }
  }
  async revoke(actor:Session,id:string){const result=await this.db.authSession.updateMany({where:{userId:actor.sub,id,revokedAt:null},data:{revokedAt:new Date()}});if(!result.count)deny('Session unavailable',404);await this.event('SESSION_REVOKED',actor.sub);return{ok:true};}
  async revokeAll(actor:Session,res:Response){await this.db.$transaction(async tx=>{await this.lock(tx,actor.sub);await tx.user.update({where:{id:actor.sub},data:{authVersion:{increment:1}}});await tx.authSession.updateMany({where:{userId:actor.sub,revokedAt:null},data:{revokedAt:new Date()}});await tx.authToken.updateMany({where:{userId:actor.sub,purpose:'MFA_LOGIN',consumedAt:null},data:{consumedAt:new Date()}});await tx.authSecurityEvent.create({data:{userId:actor.sub,kind:'ALL_SESSIONS_REVOKED'}});});this.clearCookie(res);return{ok:true};}
  async reauthenticate(tx:Tx,user:User,b:any){if(!await checkPassword(b?.password,user.passwordHash))deny('Unable to authenticate');await this.secondFactor(tx,user,b?.code);}
  async mfaSetup(req:Request,actor:Session,b:any){
    await this.limits(req,'mfa',actor.sub);if(!mfaConfigured())deny('Authenticator setup is unavailable',503);
    return this.db.$transaction(async tx=>{await this.lock(tx,actor.sub);const user=await tx.user.findUniqueOrThrow({where:{id:actor.sub}});await this.reauthenticate(tx,user,b);if(!user.emailVerifiedAt)deny('Verify your email before enabling an authenticator',403);if(user.mfaEnabledAt)deny('Authenticator is already enabled',409);const secret=base32(randomBytes(20));await tx.user.update({where:{id:user.id},data:{mfaPendingSecret:encryptMfa(user.id,secret),mfaPendingUntil:new Date(Date.now()+600000)}});return{secret,uri:`otpauth://totp/${encodeURIComponent(MFA_ISSUER+':'+user.email)}?secret=${secret}&issuer=${encodeURIComponent(MFA_ISSUER)}&algorithm=SHA1&digits=6&period=30`,expiresIn:600};});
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
      }else{if(!user.mfaEnabledAt)deny('Authenticator is not enabled',400);await this.reauthenticate(tx,user,b);if(action==='disable'){
        if(extensionsEnabled()){
          const memberships=await tx.membership.findMany({where:{userId:user.id,status:'ACTIVE'},select:{workspaceId:true},orderBy:{workspaceId:'asc'}});
          for(const member of memberships)await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'auth-policy:'+member.workspaceId}))`;
        }
        if(extensionsEnabled()&&await tx.workspaceAuthPolicy.count({where:{requireMfa:true,workspace:{members:{some:{userId:user.id,status:'ACTIVE'}}}}}))deny('A workspace requires MFA. Ask an enrolled owner to change its policy first.',409);
        await tx.user.update({where:{id:user.id},data:{mfaSecret:null,mfaEnabledAt:null,mfaPendingSecret:null,mfaPendingUntil:null,mfaLastStep:-1n}});
      }}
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
