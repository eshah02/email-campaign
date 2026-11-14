import { AudienceService } from './audience/audience.service';
import { compileRules as buildSegmentWhere } from './audience/rules';
import { Body, Controller, Delete, Get, HttpException, HttpStatus, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { Database } from './database';
import { ContactImportService } from './contact-import.service';
import { ContactStatus, Prisma, WorkspaceRole } from '@prisma/client';

type Session = { sub: string; purpose: 'session' };
const ROLES: WorkspaceRole[] = ['OWNER','ADMIN','CAMPAIGN_MANAGER','EDITOR','ANALYST'];
const MAY_INVITE: WorkspaceRole[] = ['OWNER','ADMIN'];
function fail(status: number, message: string): never { throw new HttpException({message}, status); }
function cleanEmail(email: unknown): string {
  if (typeof email !== 'string') return fail(400,'Email required');
  const result=email.trim().toLowerCase();
  if (result.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400,'Invalid email');
  return result;
}
function getString(value: unknown, label: string, max=120): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400,`${label} required (max ${max})`);
  return (value as string).trim();
}
function cookieValue(req: Request, key: string): string | undefined {
  const all=req.headers.cookie?.split(';') || [];
  const item=all.find(x=>x.trim().startsWith(key+'='));
  return item ? decodeURIComponent(item.trim().slice(key.length+1)) : undefined;
}
export function session(req: Request): Session {
  const token=cookieValue(req,'saas_session');
  if (!token) return fail(401,'Sign in required');
  try {
    const payload=jwt.verify(token, process.env.JWT_SECRET!, {algorithms:['HS256'],issuer:'email-saas'}) as Session;
    if (payload.purpose !== 'session') fail(401,'Invalid session');
    return payload;
  } catch { return fail(401,'Invalid or expired session'); }
}
export function protectOrigin(req: Request): void {
  const origin=req.headers.origin;
  let allowed=new Set(['http://localhost:3000','http://127.0.0.1:3000']);
  if(process.env.APP_ORIGIN){try{const configured=new URL(process.env.APP_ORIGIN);if(configured.username||configured.password||configured.pathname!=='/'||configured.search||configured.hash||!['https:','http:'].includes(configured.protocol)||process.env.NODE_ENV==='production'&&configured.protocol!=='https:')throw Error();allowed=new Set([configured.origin]);}catch{fail(503,'Configure a valid exact APP_ORIGIN');}}
  else if(process.env.NODE_ENV==='production')fail(503,'Configure APP_ORIGIN for production');
  if (origin && !allowed.has(origin)) fail(403,'Invalid origin');
  const site=req.headers['sec-fetch-site'];
  if (site === 'cross-site') fail(403,'Cross-site request denied');
}
function tokenHash(token: string): string { return createHash('sha256').update(token).digest('hex'); }
const CONTACT_STATUSES: ContactStatus[] = ['SUBSCRIBED','UNSUBSCRIBED','PENDING','BOUNCED','COMPLAINED'];
const CONTACT_EDITORS: WorkspaceRole[] = ['OWNER','ADMIN','CAMPAIGN_MANAGER','EDITOR'];
const IMPORTERS: WorkspaceRole[] = ['OWNER','ADMIN','CAMPAIGN_MANAGER'];
const CONTACT_SELECT = {tags:{include:{tag:true}}} satisfies Prisma.ContactInclude;
type ImportRow = Record<string, unknown>;

export function normalizedEmail(value: unknown): string {
  const email=cleanEmail(value);
  return email.toLowerCase();
}

function optionalText(value: unknown, label: string, max=200): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max) fail(400,`${label} must be at most ${max} characters`);
  return value.trim();
}

function contactStatus(value: unknown, fallback: ContactStatus): ContactStatus {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !CONTACT_STATUSES.includes(value as ContactStatus)) fail(400,'Invalid contact status');
  return value as ContactStatus;
}

export { compileRules as buildSegmentWhere } from './audience/rules';

export function csvCell(value: unknown): string {
  let text=value === null || value === undefined ? '' : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text="'"+text;
  return '"'+text.replace(/"/g,'""')+'"';
}

@Controller()
export class SaaSController {
  constructor(private readonly db: Database, private readonly importer: ContactImportService, private readonly audiences: AudienceService) {}

  private async member(req: Request, workspaceId: string, permitted?: WorkspaceRole[]) {
    const actor=session(req);
    const membership=await this.db.membership.findUnique({where:{workspaceId_userId:{workspaceId,userId:actor.sub}}});
    if (!membership || membership.status !== 'ACTIVE') fail(403,'Workspace access denied');
    if (permitted && !permitted.includes(membership.role)) fail(403,'Permission denied');
    return membership;
  }

  @Get('health') health() {return {ok:true,service:'email-saas-api'};}

  @Post('auth/signup')
  async signup(@Req() req: Request, @Body() body: any, @Res({passthrough:true}) res: Response) {
    protectOrigin(req);
    const email=cleanEmail(body?.email);
    const password=getString(body?.password,'Password',128);
    if (password.length < 12) fail(400,'Password must be at least 12 characters');
    const displayName=typeof body?.name==='string' ? body.name.trim().slice(0,100) : null;
    // Public registration needs email ownership verification + anti-abuse controls before launch.
    const existing=await this.db.user.findUnique({where:{email}});
    if (existing) fail(409,'An account already uses this email');
    const passwordHash=await bcrypt.hash(password,12);
    const user=await this.db.user.create({data:{email,displayName,passwordHash}});
    this.setSession(res,user.id);
    return {user:{id:user.id,email:user.email,displayName:user.displayName}};
  }

  @Post('auth/login')
  async login(@Req() req: Request,@Body() body: any,@Res({passthrough:true}) res: Response) {
    protectOrigin(req);
    const email=cleanEmail(body?.email);
    const password=typeof body?.password==='string' ? body.password : '';
    const user=await this.db.user.findUnique({where:{email}});
    if (!user || !(await bcrypt.compare(password,user.passwordHash))) fail(401,'Invalid credentials');
    this.setSession(res,user.id);
    return {user:{id:user.id,email:user.email,displayName:user.displayName}};
  }

  @Post('auth/logout')
  logout(@Req() req: Request,@Res({passthrough:true}) res: Response) {
    protectOrigin(req);res.clearCookie('saas_session',{path:'/'});return {ok:true};
  }

  private setSession(res: Response, userId: string) {
    const token=jwt.sign({sub:userId,purpose:'session'},process.env.JWT_SECRET!,{
      algorithm:'HS256',expiresIn:'8h',issuer:'email-saas'
    });
    res.cookie('saas_session',token,{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',path:'/',maxAge:8*60*60*1000});
  }

  @Get('auth/me')
  async me(@Req() req: Request) {
    const {sub}=session(req);
    const user=await this.db.user.findUnique({where:{id:sub},select:{id:true,email:true,displayName:true}});
    if (!user) fail(401,'User no longer exists');
    return {user};
  }

  @Get('workspaces')
  async workspaces(@Req() req: Request) {
    const {sub}=session(req);
    return this.db.membership.findMany({where:{userId:sub,status:'ACTIVE'},select:{role:true,workspace:{select:{id:true,name:true,slug:true,createdAt:true}}},orderBy:{joinedAt:'asc'}});
  }

  @Post('workspaces')
  async createWorkspace(@Req() req: Request,@Body() body: any) {
    protectOrigin(req);
    const {sub}=session(req);
    const name=getString(body?.name,'Workspace name',80);
    const slug='ws-'+randomBytes(9).toString('hex');
    const workspace=await this.db.workspace.create({data:{name,slug,members:{create:{userId:sub,role:'OWNER'}}},select:{id:true,name:true,slug:true}});
    return {workspace};
  }

  @Get('workspaces/:workspaceId')
  async workspace(@Req() req: Request,@Param('workspaceId') id: string) {
    const membership=await this.member(req,id);
    const workspace=await this.db.workspace.findUnique({where:{id},select:{id:true,name:true,slug:true,createdAt:true}});
    return {workspace,role:membership.role};
  }

  @Get('workspaces/:workspaceId/members')
  async members(@Req() req: Request,@Param('workspaceId') id: string) {
    await this.member(req,id);
    return this.db.membership.findMany({where:{workspaceId:id},select:{id:true,role:true,status:true,joinedAt:true,user:{select:{id:true,email:true,displayName:true}}},orderBy:{joinedAt:'asc'}});
  }

  @Get('workspaces/:workspaceId/summary')
  async summary(@Req() req: Request,@Param('workspaceId') id: string) {
    await this.member(req,id);
    const [members,contacts,subscribed,unsubscribed,segments,campaigns,domains,recentImports,recentContacts,recentImportJobs]=await Promise.all([
      this.db.membership.count({where:{workspaceId:id,status:'ACTIVE'}}),
      this.db.contact.count({where:{workspaceId:id}}),
      this.db.contact.count({where:{workspaceId:id,status:'SUBSCRIBED'}}),
      this.db.contact.count({where:{workspaceId:id,status:'UNSUBSCRIBED'}}),
      this.db.segment.count({where:{workspaceId:id}}),
      this.db.campaign.count({where:{workspaceId:id}}),
      this.db.sendingDomain.count({where:{workspaceId:id}}),
      this.db.contactImportJob.count({where:{workspaceId:id,createdAt:{gte:new Date(Date.now()-30*24*60*60*1000)}}}),
      this.db.contact.findMany({where:{workspaceId:id},select:{id:true,email:true,firstName:true,lastName:true,status:true,createdAt:true},orderBy:{createdAt:'desc'},take:5}),
      this.db.contactImportJob.findMany({where:{workspaceId:id},select:{id:true,filename:true,state:true,total:true,createdAt:true},orderBy:{createdAt:'desc'},take:3})
    ]);
    return {members,contacts,subscribed,unsubscribed,segments,campaigns,domains,recentImports,recentContacts,recentImportJobs};
  }

  @Post('workspaces/:workspaceId/invitations')
  async invite(@Req() req: Request,@Param('workspaceId') id: string,@Body() body: any) {
    protectOrigin(req);
    const actor=await this.member(req,id,MAY_INVITE);
    const email=cleanEmail(body?.email);
    const role=body?.role as WorkspaceRole;
    if (!ROLES.includes(role) || role === 'OWNER') fail(400,'Invalid invite role');
    if (actor.role==='ADMIN' && role==='ADMIN') fail(403,'Only owner can invite an admin');
    const existing=await this.db.user.findUnique({where:{email}});
    if (existing && await this.db.membership.findUnique({where:{workspaceId_userId:{workspaceId:id,userId:existing.id}}})) fail(409,'User already belongs to workspace');
    const rawToken=randomBytes(32).toString('hex');
    const expiresAt=new Date(Date.now()+7*24*60*60*1000);
    const invitation=await this.db.invitation.create({data:{workspaceId:id,email,role,tokenHash:tokenHash(rawToken),expiresAt},select:{id:true,email:true,role:true,expiresAt:true}});
    // DEV ONLY: return token to inviter. Production must deliver via verified email and avoid exposing tokens in response/logs.
    return {...invitation,developmentInviteToken:rawToken};
  }

  @Post('invitations/accept')
  async accept(@Req() req: Request,@Body() body: any) {
    protectOrigin(req);
    const {sub}=session(req);
    const raw=getString(body?.token,'Invitation token',128);
    const invite=await this.db.invitation.findUnique({where:{tokenHash:tokenHash(raw)}});
    const user=await this.db.user.findUnique({where:{id:sub}});
    if (!invite || invite.acceptedAt || invite.expiresAt < new Date() || !user || invite.email!==user.email) fail(400,'Invalid, expired or mismatched invitation');
    // Transaction ensures that concurrent acceptance doesn't grant extra memberships.
    await this.db.$transaction(async tx=>{
      const updated=await tx.invitation.updateMany({where:{id:invite.id,acceptedAt:null,expiresAt:{gt:new Date()}},data:{acceptedAt:new Date()}});
      if(updated.count!==1) fail(409,'Invitation already used');
      await tx.membership.create({data:{workspaceId:invite.workspaceId,userId:sub,role:invite.role}});
    });
    return {ok:true,workspaceId:invite.workspaceId};
  }

  @Get('workspaces/:workspaceId/contacts')
  async listContacts(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Query() query: Record<string,string>) {
    await this.member(req,workspaceId);
    const page=Math.max(1,Math.min(100000,Number.parseInt(query.page || '1',10) || 1));
    const pageSize=Math.max(1,Math.min(100,Number.parseInt(query.pageSize || '25',10) || 25));
    const sortFields=['email','firstName','lastName','company','status','createdAt'] as const;
    const sortField=sortFields.includes(query.sort as typeof sortFields[number]) ? query.sort as typeof sortFields[number] : 'createdAt';
    const direction=query.direction === 'asc' ? 'asc' : 'desc';
    const where: Prisma.ContactWhereInput={workspaceId};
    if(query.verificationStatus){
      if(!['PENDING','VALID','INVALID','RISKY','UNKNOWN','ERROR','SYNTAX_INVALID','DNS_INVALID','SMTP_ACCEPTED','SMTP_REJECTED'].includes(query.verificationStatus))fail(400,'Invalid verification filter');
      where.verificationStatus=query.verificationStatus as any;
    }
    if (query.status) {
      if (!CONTACT_STATUSES.includes(query.status as ContactStatus)) fail(400,'Invalid status filter');
      where.status=query.status as ContactStatus;
    }
    if (query.tagId) where.tags={some:{tagId:query.tagId,workspaceId}};
    if (query.search?.trim()) {
      const search=query.search.trim().slice(0,120);
      where.OR=['email','firstName','lastName','company'].map(field=>({[field]:{contains:search,mode:'insensitive'}})) as Prisma.ContactWhereInput[];
    }
    const [items,total]=await Promise.all([
      this.db.contact.findMany({where,include:CONTACT_SELECT,orderBy:[{[sortField]:direction},{id:'asc'}],skip:(page-1)*pageSize,take:pageSize}),
      this.db.contact.count({where})
    ]);
    return {items,total,page,pageSize,pages:Math.ceil(total/pageSize)};
  }

  @Get('workspaces/:workspaceId/contacts/export')
  async exportContacts(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Res() res: Response) {
    await this.member(req,workspaceId);
    res.setHeader('Content-Type','text/csv; charset=utf-8');
    res.setHeader('Content-Disposition','attachment; filename="campaignos-contacts.csv"');
    res.write('\uFEFF'+['email','first_name','last_name','company','phone','status','source','date_added'].map(csvCell).join(',')+'\r\n');
    let cursor: string | undefined;
    while (true) {
      const batch=await this.db.contact.findMany({
        where:{workspaceId,...(cursor ? {id:{gt:cursor}} : {})},
        orderBy:{id:'asc'},take:500
      });
      if (!batch.length) break;
      for (const contact of batch) {
        if(res.destroyed) return;
        if(!res.write([contact.email,contact.firstName,contact.lastName,contact.company,contact.phone,contact.status,contact.source,contact.createdAt.toISOString()].map(csvCell).join(',')+'\r\n')) {
          const controller=new AbortController();
          const closed=()=>controller.abort(); res.once('close',closed);
          try { await once(res,'drain',{signal:controller.signal}); }
          catch { return; }
          finally { res.off('close',closed); }
        }
      }
      cursor=batch[batch.length-1].id;
    }
    res.end();
  }

  @Get('workspaces/:workspaceId/contacts/imports')
  async listContactImports(@Req() req: Request,@Param('workspaceId') workspaceId: string) {
    await this.member(req,workspaceId);
    return this.db.contactImportJob.findMany({
      where:{workspaceId},orderBy:{createdAt:'desc'},take:50,
      select:{id:true,filename:true,mode:true,state:true,total:true,processed:true,accepted:true,duplicates:true,invalid:true,skipped:true,updated:true,createdAt:true,completedAt:true,errors:{orderBy:{rowNumber:'asc'},take:100}}
    });
  }

  @Post('workspaces/:workspaceId/contacts/import')
  async importContacts(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,IMPORTERS);
    return this.importer.upload(workspaceId,body);
  }

  @Post('workspaces/:workspaceId/contacts/imports/:jobId/preview')
  async previewImport(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('jobId') jobId: string,@Body() body: any) {
    protectOrigin(req); await this.member(req,workspaceId,IMPORTERS);
    return this.importer.preview(workspaceId,jobId,body);
  }

  @Post('workspaces/:workspaceId/contacts/imports/:jobId/confirm')
  async confirmImport(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('jobId') jobId: string) {
    protectOrigin(req); await this.member(req,workspaceId,IMPORTERS);
    return this.importer.start(workspaceId,jobId);
  }

  @Get('workspaces/:workspaceId/contacts/imports/:jobId')
  async importReport(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('jobId') jobId: string) {
    await this.member(req,workspaceId); return this.importer.report(workspaceId,jobId);
  }

  @Get('workspaces/:workspaceId/contacts/:contactId')
  async getContact(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('contactId') contactId: string) {
    await this.member(req,workspaceId);
    const contact=await this.db.contact.findFirst({where:{id:contactId,workspaceId},include:{...CONTACT_SELECT,consentEvents:{orderBy:{occurredAt:'desc'},take:100}}});
    if (!contact) fail(404,'Contact not found');
    return contact;
  }

  @Post('workspaces/:workspaceId/contacts')
  async createContact(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const email=normalizedEmail(body?.email);
    if (await this.db.contact.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}},select:{id:true}})) fail(409,'A contact with this email already exists in this workspace');
    const requestedStatus=contactStatus(body?.status,'PENDING');
    let status=requestedStatus;
    const consent=body?.consent;
    if (consent) { getString(consent.source,'Consent source',120); if (typeof consent.occurredAt!=='string' || Number.isNaN(Date.parse(consent.occurredAt)) || Date.parse(consent.occurredAt)>Date.now()) fail(400,'Consent timestamp must be valid and not in the future'); optionalText(consent.proof,'Consent proof',500); }
    if (status==='SUBSCRIBED' && (!consent || typeof consent.source!=='string' || !consent.source.trim() || !consent.occurredAt || Number.isNaN(new Date(consent.occurredAt).getTime()))) fail(400,'Subscription requires consent source and timestamp');
    const suppression=await this.db.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}}});
    if (suppression && status==='SUBSCRIBED') fail(409,'This email is suppressed and cannot be subscribed');
    if (suppression) status=suppression.reason==='complaint' ? 'COMPLAINED' : suppression.reason==='hard_bounce' ? 'BOUNCED' : 'UNSUBSCRIBED';
    const tagIds=this.validateTagIds(body?.tagIds);
    await this.validateTags(workspaceId,tagIds);
    const data={
      workspaceId,email,normalizedEmail:email,status,
      firstName:optionalText(body?.firstName,'First name',100) ?? null,
      lastName:optionalText(body?.lastName,'Last name',100) ?? null,
      phone:optionalText(body?.phone,'Phone',40) ?? null,
      company:optionalText(body?.company,'Company',160) ?? null,
      country:optionalText(body?.country,'Country',100) ?? null,
      source:optionalText(body?.source,'Source',100) ?? 'manual',
      customFields:this.customFields(body?.customFields),
      ...(status==='SUBSCRIBED' ? {consentAt:new Date(consent.occurredAt),consentSource:consent.source.trim().slice(0,120)} : {})
    };
    const contact=await this.db.$transaction(async tx=>{
      const protectedAddress=await tx.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}}});
      if (protectedAddress && status==='SUBSCRIBED') fail(409,'This email is suppressed and cannot be subscribed');
      if (protectedAddress) data.status=protectedAddress.reason==='complaint' ? 'COMPLAINED' : protectedAddress.reason==='hard_bounce' ? 'BOUNCED' : 'UNSUBSCRIBED';
      const created=await tx.contact.create({data});
      if (tagIds.length) await tx.contactTag.createMany({data:tagIds.map(tagId=>({workspaceId,contactId:created.id,tagId}))});
      if (status==='SUBSCRIBED' || status==='UNSUBSCRIBED') await tx.consentEvent.create({data:{
        workspaceId,contactId:created.id,status,source:status==='SUBSCRIBED' ? consent.source.trim().slice(0,120) : 'manual',
        proof:status==='SUBSCRIBED' ? optionalText(consent.proof,'Consent proof',500) ?? null : null,
        ...(status==='SUBSCRIBED' ? {occurredAt:new Date(consent.occurredAt)} : {})
      }});
      if (['UNSUBSCRIBED','BOUNCED','COMPLAINED'].includes(status)) await tx.suppression.upsert({
        where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}},
        create:{workspaceId,normalizedEmail:email,email,reason:status==='UNSUBSCRIBED'?'unsubscribed':status==='BOUNCED'?'hard_bounce':'complaint',source:'contact_form'},
        update:{}
      });
      return tx.contact.findUniqueOrThrow({where:{id:created.id},include:CONTACT_SELECT});
    },{isolationLevel:'Serializable'});
    return {contact};
  }

  @Patch('workspaces/:workspaceId/contacts/:contactId')
  async updateContact(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('contactId') contactId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const current=await this.db.contact.findFirst({where:{id:contactId,workspaceId}});
    if (!current) fail(404,'Contact not found');
    const email=body?.email === undefined ? current.email : normalizedEmail(body.email);
    if (email.toLowerCase()!==current.normalizedEmail && await this.db.contact.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}},select:{id:true}})) fail(409,'A contact with this email already exists in this workspace');
    if (email!==current.normalizedEmail && ['UNSUBSCRIBED','BOUNCED','COMPLAINED'].includes(current.status)) fail(409,'A protected contact email cannot be changed');
    const status=contactStatus(body?.status,current.status);
    const suppression=await this.db.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}}});
    if ((suppression && (status==='SUBSCRIBED' || status!==current.status)) || (['UNSUBSCRIBED','BOUNCED','COMPLAINED'].includes(current.status) && status!==current.status)) fail(409,'Suppression prevents changing this contact status');
    const consent=body?.consent;
    if (consent) { getString(consent.source,'Consent source',120); if (typeof consent.occurredAt!=='string' || Number.isNaN(Date.parse(consent.occurredAt)) || Date.parse(consent.occurredAt)>Date.now()) fail(400,'Consent timestamp must be valid and not in the future'); optionalText(consent.proof,'Consent proof',500); }
    if (status==='SUBSCRIBED' && current.status!=='SUBSCRIBED' && (!consent || typeof consent.source!=='string' || !consent.source.trim() || !consent.occurredAt || Number.isNaN(new Date(consent.occurredAt).getTime()))) fail(400,'Subscription requires consent source and timestamp');
    const tagIds=body?.tagIds === undefined ? undefined : this.validateTagIds(body.tagIds);
    if (tagIds) await this.validateTags(workspaceId,tagIds);
    const data: Prisma.ContactUpdateInput={
      email,normalizedEmail:email,status,
      ...(body?.firstName!==undefined ? {firstName:optionalText(body.firstName,'First name',100)} : {}),
      ...(body?.lastName!==undefined ? {lastName:optionalText(body.lastName,'Last name',100)} : {}),
      ...(body?.phone!==undefined ? {phone:optionalText(body.phone,'Phone',40)} : {}),
      ...(body?.company!==undefined ? {company:optionalText(body.company,'Company',160)} : {}),
      ...(body?.country!==undefined ? {country:optionalText(body.country,'Country',100)} : {}),
      ...(body?.source!==undefined ? {source:optionalText(body.source,'Source',100)} : {}),
      ...(body?.customFields!==undefined ? {customFields:this.customFields(body.customFields)} : {}),
      ...(status==='SUBSCRIBED' && consent ? {consentAt:new Date(consent.occurredAt),consentSource:consent.source.trim().slice(0,120)} : {})
    };
    const updated=await this.db.$transaction(async tx=>{
      const latest=await tx.contact.findFirst({where:{id:contactId,workspaceId}});
      const protectedAddress=await tx.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}}});
      if (!latest) fail(404,'Contact not found');
      if (latest.updatedAt.getTime()!==current.updatedAt.getTime()) fail(409,'Contact changed; reload before editing');
      if (protectedAddress && status==='SUBSCRIBED') fail(409,'This email is suppressed and cannot be subscribed');
      await tx.contact.update({where:{id:contactId},data});
      if (tagIds) {
        await tx.contactTag.deleteMany({where:{workspaceId,contactId}});
        if (tagIds.length) await tx.contactTag.createMany({data:tagIds.map(tagId=>({workspaceId,contactId,tagId}))});
      }
      if (status!==current.status && ['SUBSCRIBED','UNSUBSCRIBED'].includes(status)) await tx.consentEvent.create({data:{
        workspaceId,contactId,status,source:status==='SUBSCRIBED' ? consent.source.trim().slice(0,120) : 'manual',
        proof:status==='SUBSCRIBED' ? optionalText(consent.proof,'Consent proof',500) ?? null : null,
        ...(status==='SUBSCRIBED' ? {occurredAt:new Date(consent.occurredAt)} : {})
      }});
      if (status!==current.status && ['UNSUBSCRIBED','BOUNCED','COMPLAINED'].includes(status)) await tx.suppression.upsert({
        where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}},
        create:{workspaceId,normalizedEmail:email,email,reason:status==='UNSUBSCRIBED'?'unsubscribed':status==='BOUNCED'?'hard_bounce':'complaint',source:'contact_form'},
        update:{}
      });
      return tx.contact.findUniqueOrThrow({where:{id:contactId},include:CONTACT_SELECT});
    },{isolationLevel:'Serializable'});
    return updated;
  }

  @Delete('workspaces/:workspaceId/contacts/:contactId')
  async deleteContact(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('contactId') contactId: string) {
    protectOrigin(req);
    await this.member(req,workspaceId,IMPORTERS);
    const deleted=await this.db.$transaction(async tx=>{const contact=await tx.contact.findFirst({where:{id:contactId,workspaceId},select:{normalizedEmail:true}});if(!contact)fail(404,'Contact not found');await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workspaceId+':'+contact.normalizedEmail}))`;return tx.contact.deleteMany({where:{id:contactId,workspaceId}});});
    if (!deleted.count) fail(404,'Contact not found');
    return {ok:true};
  }

  @Post('workspaces/:workspaceId/contacts/bulk-tags')
  async bulkTagContacts(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const contactIds=this.stringIds(body?.contactIds,'contactIds');
    const tagIds=this.stringIds(body?.tagIds,'tagIds');
    if (contactIds.length>500 || tagIds.length>100) fail(400,'Bulk operation limit exceeded');
    await this.validateTags(workspaceId,tagIds);
    const contacts=await this.db.contact.findMany({where:{workspaceId,id:{in:contactIds}},select:{id:true}});
    if (contacts.length!==contactIds.length) fail(404,'One or more contacts were not found in this workspace');
    const remove=body?.operation==='remove';
    if (!remove && body?.operation!=='add') fail(400,'Operation must be add or remove');
    if (remove) await this.db.contactTag.deleteMany({where:{workspaceId,contactId:{in:contactIds},tagId:{in:tagIds}}});
    else await this.db.contactTag.createMany({data:contactIds.flatMap(contactId=>tagIds.map(tagId=>({workspaceId,contactId,tagId}))),skipDuplicates:true});
    return {ok:true};
  }

  @Get('workspaces/:workspaceId/tags')
  async listTags(@Req() req: Request,@Param('workspaceId') workspaceId: string) {
    await this.member(req,workspaceId);
    return this.db.tag.findMany({where:{workspaceId},orderBy:{name:'asc'},include:{_count:{select:{contacts:true}}}});
  }

  @Post('workspaces/:workspaceId/tags')
  async createTag(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const name=getString(body?.name,'Tag name',60);
    const color=body?.color ?? '#64748B';
    if (typeof color!=='string' || !/^#[0-9a-fA-F]{6}$/.test(color)) fail(400,'Tag color must be a six-digit hex value');
    return this.db.tag.create({data:{workspaceId,name,normalizedName:name.toLowerCase(),color}});
  }

  @Patch('workspaces/:workspaceId/tags/:tagId')
  async updateTag(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('tagId') tagId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const data: Prisma.TagUpdateInput={};
    if (body?.name!==undefined) {
      const name=getString(body.name,'Tag name',60);
      data.name=name;data.normalizedName=name.toLowerCase();
    }
    if (body?.color!==undefined) {
      if (typeof body.color!=='string' || !/^#[0-9a-fA-F]{6}$/.test(body.color)) fail(400,'Tag color must be a six-digit hex value');
      data.color=body.color;
    }
    const updated=await this.db.tag.updateMany({where:{id:tagId,workspaceId},data});
    if (!updated.count) fail(404,'Tag not found');
    return this.db.tag.findFirst({where:{id:tagId,workspaceId}});
  }

  @Delete('workspaces/:workspaceId/tags/:tagId')
  async deleteTag(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('tagId') tagId: string) {
    protectOrigin(req);
    await this.member(req,workspaceId,IMPORTERS);
    const deleted=await this.db.tag.deleteMany({where:{id:tagId,workspaceId}});
    if (!deleted.count) fail(404,'Tag not found');
    return {ok:true};
  }

  @Get('workspaces/:workspaceId/segments')
  async listSegments(@Req() req: Request,@Param('workspaceId') workspaceId: string) {
    await this.member(req,workspaceId);
    const segments=await this.db.segment.findMany({where:{workspaceId},orderBy:{updatedAt:'desc'},take:100});
    return Promise.all(segments.map(async segment=>({
      ...segment,
      estimatedContacts:await this.db.contact.count({where:segment.filterJson?buildSegmentWhere(segment.filterJson,workspaceId):{workspaceId,segmentMembers:{some:{workspaceId,segmentId:segment.id}}}})
    })));
  }

  @Post('workspaces/:workspaceId/segments/preview')
  async previewSegment(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    await this.member(req,workspaceId);
    protectOrigin(req);
    return this.audiences.preview(workspaceId,{filter:body?.filter,page:body?.page??1});
  }

  @Post('workspaces/:workspaceId/segments')
  async createSegment(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const name=getString(body?.name,'Segment name',100);
    const description=optionalText(body?.description,'Description',500) ?? null;
    await this.audiences.references(workspaceId,body?.filter);
    return this.db.segment.create({data:{workspaceId,name,description,filterJson:body.filter as Prisma.InputJsonValue}});
  }

  @Patch('workspaces/:workspaceId/segments/:segmentId')
  async updateSegment(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('segmentId') segmentId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,CONTACT_EDITORS);
    const data: Prisma.SegmentUpdateInput={};
    if (body?.name!==undefined) data.name=getString(body.name,'Segment name',100);
    if (body?.description!==undefined) data.description=optionalText(body.description,'Description',500);
    if (body?.filter!==undefined) {
      await this.audiences.references(workspaceId,body.filter);
      data.filterJson=body.filter as Prisma.InputJsonValue;
    }
    const updated=await this.db.segment.updateMany({where:{id:segmentId,workspaceId},data});
    if (!updated.count) fail(404,'Segment not found');
    return this.db.segment.findFirst({where:{id:segmentId,workspaceId}});
  }

  @Delete('workspaces/:workspaceId/segments/:segmentId')
  async deleteSegment(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Param('segmentId') segmentId: string) {
    protectOrigin(req);
    await this.member(req,workspaceId,IMPORTERS);
    const deleted=await this.db.segment.deleteMany({where:{id:segmentId,workspaceId}});
    if (!deleted.count) fail(404,'Segment not found');
    return {ok:true};
  }

  @Get('workspaces/:workspaceId/suppressions')
  async listSuppressions(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Query('page') rawPage?: string) {
    await this.member(req,workspaceId);
    const page=Math.max(1,Number.parseInt(rawPage || '1',10) || 1);
    const pageSize=50;
    const [items,total]=await Promise.all([
      this.db.suppression.findMany({where:{workspaceId},orderBy:{createdAt:'desc'},skip:(page-1)*pageSize,take:pageSize}),
      this.db.suppression.count({where:{workspaceId}})
    ]);
    return {items,total,page,pageSize,pages:Math.ceil(total/pageSize)};
  }

  @Post('workspaces/:workspaceId/suppressions')
  async createSuppression(@Req() req: Request,@Param('workspaceId') workspaceId: string,@Body() body: any) {
    protectOrigin(req);
    await this.member(req,workspaceId,IMPORTERS);
    const email=normalizedEmail(body?.email);
    const allowedReasons=['unsubscribed','hard_bounce','complaint','manual'];
    const reason=typeof body?.reason==='string' ? body.reason : '';
    if (!allowedReasons.includes(reason)) fail(400,'Invalid suppression reason');
    const source=optionalText(body?.source,'Source',120) ?? 'manual';
    return this.db.$transaction(async tx=>{
      const suppression=await tx.suppression.upsert({
        where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}},
        create:{workspaceId,normalizedEmail:email,email,reason,source},
        update:{}
      });
      const status: ContactStatus=suppression.reason==='complaint' ? 'COMPLAINED' : suppression.reason==='hard_bounce' ? 'BOUNCED' : 'UNSUBSCRIBED';
      const contact=await tx.contact.findUnique({where:{workspaceId_normalizedEmail:{workspaceId,normalizedEmail:email}}});
      if (contact && contact.status!==status) await tx.consentEvent.create({data:{workspaceId,contactId:contact.id,status,source}});
      await tx.contact.updateMany({where:{workspaceId,normalizedEmail:email,status:{not:status}},data:{status}});
      return suppression;
    },{isolationLevel:'Serializable'});
  }

  private stringIds(value: unknown,label: string): string[] {
    if (!Array.isArray(value) || value.some(id=>typeof id!=='string' || !id || id.length>100)) fail(400,`${label} must be an array of IDs`);
    return [...new Set(value as string[])];
  }

  private async validateTags(workspaceId: string,tagIds: string[]) {
    const tags=await this.db.tag.findMany({where:{workspaceId,id:{in:tagIds}},select:{id:true}});
    if (tags.length!==tagIds.length) fail(404,'One or more tags were not found in this workspace');
  }

  private validateTagIds(value: unknown): string[] {
    return this.stringIds(value ?? [],'tagIds');
  }

  private customFields(value: unknown): Prisma.InputJsonObject {
    if (value===undefined || value===null) return {};
    if (typeof value!=='object' || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value),'utf8')>16000) fail(400,'Custom fields must be an object under 16 KB');
    const entries=Object.entries(value as Record<string,unknown>);
    if (entries.length>50 || entries.some(([key,item])=>key.length>80 || !['string','number','boolean'].includes(typeof item) && item!==null || typeof item==='string' && item.length>500)) fail(400,'Invalid custom fields');
    return value as Prisma.InputJsonObject;
  }
}
