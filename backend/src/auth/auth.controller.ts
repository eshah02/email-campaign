import { Body,Controller,Delete,Get,HttpException,Logger,Param,Post,Req,Res } from '@nestjs/common';
import type { Request,Response } from 'express';
import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AuthService } from './auth.service';
import { deny } from './crypto';
import { protectOrigin,session } from './request-security';
@Controller('auth')
export class AuthController {
  private readonly logger=new Logger(AuthController.name);
  constructor(private readonly auth:AuthService){}
  private async consistent<T>(action:()=>Promise<T>,minimum=400){
    const start=Date.now(),floor=minimum+randomInt(100);
    try{return await action();}
    catch(error){
      // Log only an allowlisted availability code. Prisma messages/metadata can
      // contain connection details or query arguments. Never retry a login here:
      // a lost connection can leave the outcome of a write unknown.
      const value=error as {code?:unknown;errorCode?:unknown};
      const code=value?.code??value?.errorCode;
      if(typeof code==='string'&&['P1001','P1002','P1017','P2024'].includes(code)){
        this.logger.warn(`Authentication database unavailable (${code}).`);
        throw new HttpException({message:'Authentication temporarily unavailable. Try again later.',code:'AUTH_TEMPORARILY_UNAVAILABLE'},503);
      }
      throw error;
    }finally{await delay(Math.max(0,floor-(Date.now()-start)));}
  }
  @Get('config') config(){return this.auth.config();}
  @Post('signup') signup(@Req()r:Request,@Body()b:any){protectOrigin(r);return this.consistent(()=>this.auth.signup(r,b));}
  @Post('login') login(@Req()r:Request,@Body()b:any,@Res({passthrough:true})res:Response){protectOrigin(r);return this.consistent(()=>this.auth.login(r,b,res),600);}
  @Get('me') me(@Req()r:Request){return this.auth.me(session(r));}
  @Post('logout') async logout(@Req()r:Request,@Res({passthrough:true})res:Response){protectOrigin(r);const actor=session(r);await this.auth.revoke(actor,actor.sid);this.auth.clearCookie(res);return{ok:true};}
  @Post('forgot-password') forgot(@Req()r:Request,@Body()b:any){protectOrigin(r);return this.consistent(()=>this.auth.requestEmail(r,b?.email,'RESET'));}
  @Post('resend-verification') resend(@Req()r:Request,@Body()b:any){protectOrigin(r);return this.consistent(()=>this.auth.requestEmail(r,b?.email,'VERIFY'));}
  @Post('reset-password') reset(@Req()r:Request,@Body()b:any,@Res({passthrough:true})res:Response){protectOrigin(r);return this.auth.consumeToken(r,b,'RESET').then(result=>{this.auth.clearCookie(res);return result;});}
  @Post('verify-email') verify(@Req()r:Request,@Body()b:any){protectOrigin(r);return this.auth.consumeToken(r,b,'VERIFY');}
  @Get('sessions') sessions(@Req()r:Request){return this.auth.sessions(session(r));}
  @Get('security') security(@Req()r:Request){return this.auth.activity(session(r));}
  @Post('legal/accept') acceptLegal(@Req()r:Request,@Body()b:any){protectOrigin(r);return this.auth.acceptLegal(session(r),b);}
  @Post('change-password') changePassword(@Req()r:Request,@Body()b:any,@Res({passthrough:true})res:Response){protectOrigin(r);return this.auth.changePassword(r,session(r),b,res);}
  @Get('workspaces/:id/policy') policy(@Req()r:Request,@Param('id')id:string){return this.auth.workspacePolicy(session(r),id);}
  @Post('workspaces/:id/policy') setPolicy(@Req()r:Request,@Param('id')id:string,@Body()b:any){protectOrigin(r);return this.auth.setWorkspacePolicy(r,session(r),id,b);}
  @Delete('sessions/:id') revoke(@Req()r:Request,@Param('id')id:string){protectOrigin(r);return this.auth.revoke(session(r),id);}
  @Post('logout-all') all(@Req()r:Request,@Res({passthrough:true})res:Response){protectOrigin(r);return this.auth.revokeAll(session(r),res);}
  @Post('mfa/setup') setup(@Req()r:Request,@Body()b:any){protectOrigin(r);return this.auth.mfaSetup(r,session(r),b);}
  @Post('mfa/:action') change(@Req()r:Request,@Param('action')action:string,@Body()b:any,@Res({passthrough:true})res:Response){protectOrigin(r);if(!['enable','disable','recover'].includes(action))deny('Unknown authenticator action',404);return this.auth.mfaChange(r,session(r),b,action as 'enable'|'disable'|'recover',res);}
}
