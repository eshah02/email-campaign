import { Body, Controller, Get, HttpException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import { once } from 'node:events';
import { Database } from '../database';
import { csvCell, protectOrigin, session } from '../saas.controller';
import { VerificationService } from './verification.service';

const operators=['OWNER','ADMIN','CAMPAIGN_MANAGER'];
const exporters=[...operators,'ANALYST'];
@Controller('workspaces/:workspaceId/verification')
export class VerificationController {
  constructor(private readonly db:Database,private readonly verifier:VerificationService){}
  private async access(req:Request,workspaceId:string,roles?:string[],write=false){
    if(write)protectOrigin(req);const actor=session(req);
    req.res?.setHeader('Cache-Control','private, no-store');
    const member=await this.db.membership.findUnique({where:{workspaceId_userId:{workspaceId,userId:actor.sub}}});
    if(!member||member.status!=='ACTIVE'||roles&&!roles.includes(member.role))throw new HttpException({message:'Verification access denied'},403);
    // Fixed-window API limits coordinated through PostgreSQL across processes.
    const window=60000,bucket=Math.floor(Date.now()/window),key=`api:${workspaceId}:${actor.sub}:${write?'write':'read'}:${bucket}`;
    await this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      const limit=write?20:240;
      const current=await tx.verificationDestination.upsert({where:{key},create:{key,failures:1},update:{failures:{increment:1}}});
      if(current.failures>limit)throw new HttpException({message:'Verification request limit reached; retry in one minute'},429);
      // Only obsolete rate-limit buckets are removed; provider policy/cooldowns remain.
      await tx.verificationDestination.deleteMany({where:{key:{startsWith:'api:'},nextStartAt:{lt:new Date(Date.now()-3600000)}}});
    });return actor;
  }
  @Get('summary')async summary(@Req() req:Request,@Param('workspaceId') w:string){await this.access(req,w);return this.verifier.summary(w);}
  @Get('settings')async settings(@Req() req:Request,@Param('workspaceId') w:string){await this.access(req,w);return this.verifier.settings(w);}
  @Patch('settings')async updateSettings(@Req() req:Request,@Param('workspaceId') w:string,@Body() body:any){await this.access(req,w,['OWNER','ADMIN'],true);return this.verifier.updateSettings(w,body);}
  @Post('preview')async preview(@Req() req:Request,@Param('workspaceId') w:string,@Body() body:any){await this.access(req,w,operators,true);return this.verifier.upload(body);}
  @Post('jobs')async create(@Req() req:Request,@Param('workspaceId') w:string,@Body() body:any){const actor=await this.access(req,w,operators,true);return this.verifier.create(w,actor.sub,body);}
  @Post('contacts')async contacts(@Req() req:Request,@Param('workspaceId') w:string,@Body() body:any){const actor=await this.access(req,w,operators,true);if(!body?.contactIds&&!body?.segmentId&&!body?.staleBefore)throw new HttpException({message:'Select contacts, a segment, or a stale cutoff'},400);return this.verifier.create(w,actor.sub,body);}
  @Get('jobs')async list(@Req() req:Request,@Param('workspaceId') w:string,@Query('page') page?:string){await this.access(req,w);return this.verifier.list(w,Math.max(1,Math.min(10000,parseInt(page||'1')||1)));}
  @Get('jobs/:jobId')async job(@Req() req:Request,@Param('workspaceId') w:string,@Param('jobId') id:string){await this.access(req,w);return this.verifier.job(w,id);}
  @Get('jobs/:jobId/results')async results(@Req() req:Request,@Param('workspaceId') w:string,@Param('jobId') id:string,@Query() query:Record<string,string>){await this.access(req,w);return this.verifier.results(w,id,query);}
  @Get('jobs/:jobId/results/:recordId')async detail(@Req() req:Request,@Param('workspaceId') w:string,@Param('jobId') id:string,@Param('recordId') record:string){await this.access(req,w);return this.verifier.detail(w,id,record);}
  @Post('jobs/:jobId/pause')async pause(@Req() req:Request,@Param('workspaceId') w:string,@Param('jobId') id:string){await this.access(req,w,operators,true);return this.verifier.action(w,id,'pause');}
  @Post('jobs/:jobId/resume')async resume(@Req() req:Request,@Param('workspaceId') w:string,@Param('jobId') id:string){await this.access(req,w,operators,true);return this.verifier.action(w,id,'resume');}
  @Post('jobs/:jobId/cancel')async cancel(@Req() req:Request,@Param('workspaceId') w:string,@Param('jobId') id:string){await this.access(req,w,operators,true);return this.verifier.action(w,id,'cancel');}
  @Get('jobs/:jobId/export')async export(@Req() req:Request,@Res() res:Response,@Param('workspaceId') w:string,@Param('jobId') id:string,@Query() query:Record<string,string>){
    await this.access(req,w,exporters);await this.verifier.job(w,id);
    const xlsx=query.format==='xlsx',where=this.verifier.resultsWhere(w,id,query);
    const headers=['Email','Status','Confidence','Domain','MX host','SMTP state','SMTP code','Enhanced code','Disposable','Role based','Catch all','Reason','Verified at'];
    res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Disposition',`attachment; filename="verification-${id.replace(/[^a-zA-Z0-9-]/g,'')}.${xlsx?'xlsx':'csv'}"`);
    res.setHeader('Content-Type',xlsx?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv; charset=utf-8');
    const workbook=xlsx?new ExcelJS.stream.xlsx.WorkbookWriter({stream:res,useStyles:false,useSharedStrings:false}):undefined;
    const sheet=workbook?.addWorksheet('Verification results');sheet?.addRow(headers).commit();
    const write=async(text:string)=>{if(res.destroyed)return false;if(!res.write(text)){const abort=new AbortController();const closed=()=>abort.abort();res.once('close',closed);try{await once(res,'drain',{signal:abort.signal});}catch{return false;}finally{res.off('close',closed);}}return true;};
    if(!xlsx)await write('\uFEFF'+headers.map(csvCell).join(',')+'\r\n');
    let cursor:string|undefined;
    while(!res.destroyed){const batch=await this.db.emailRecord.findMany({where:{...where,...(cursor?{id:{gt:cursor}}:{})},orderBy:{id:'asc'},take:250});if(!batch.length)break;
      for(const r of batch){const values=[r.email,r.status,r.confidence,r.domain,r.mxHost,r.smtpState,r.smtpCode,r.smtpEnhancedCode,r.isDisposable,r.isRoleBased,r.catchAllStatus,r.reason,r.verifiedAt?.toISOString()];if(sheet){sheet.addRow(values.map(value=>value===null||value===undefined?'':typeof value==='string'?value:String(value))).commit();}else if(!await write(values.map(csvCell).join(',')+'\r\n'))return;}
      cursor=batch[batch.length-1].id;
    }
    if(workbook){sheet!.commit();await workbook.commit();}else res.end();
  }
}
