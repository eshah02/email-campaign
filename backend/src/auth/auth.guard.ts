import { CanActivate,ExecutionContext,HttpException,Injectable } from '@nestjs/common';
import { COMPANY_LEGACY_ROUTE_MESSAGE,isCompanyWorkspace } from '../company/legacy-guard';
import { AuthService } from './auth.service';
import { deny } from './crypto';
import { protectOrigin } from './request-security';
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth:AuthService){}
  async canActivate(context:ExecutionContext){
    const req=context.switchToHttp().getRequest(),res=context.switchToHttp().getResponse();
    res.setHeader('Cache-Control','private, no-store');
    if(req.path.toLowerCase().startsWith('/api/auth/')&& !['GET','HEAD','OPTIONS'].includes(req.method)){
      if(!req.headers.origin)deny('Request origin required',403);
      protectOrigin(req);
    }
    await this.auth.authenticate(req);
    const workspace=req.path.match(/^\/api\/workspaces\/([^/]+)(?:\/|$)/i);
    if(workspace){let id:string;try{id=decodeURIComponent(workspace[1]);}catch{deny('Invalid workspace path',400);}if(await isCompanyWorkspace(this.auth.db,id!))throw new HttpException({message:COMPANY_LEGACY_ROUTE_MESSAGE,code:'COMPANY_WORKSPACE_ROUTE'},404);const {session}=await import('./request-security');await this.auth.enforceWorkspace(session(req),id!);}
    // Phase B: a company's "require an authenticator" policy applies to every company route too.
    // req.path is still percent-encoded while the route parameter is decoded, so decode before matching
    // (otherwise "/api/company/%61bc…" would reach the controller without the policy check).
    const companySegment=req.path.match(/^\/api\/company\/([^/]+)(?:\/|$)/i);
    if(companySegment){let id='';try{id=decodeURIComponent(companySegment[1]);}catch{deny('Invalid company path',400);}
      if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){const {session}=await import('./request-security');await this.auth.enforceWorkspace(session(req),id.toLowerCase());}}
    // New grants to Google require actual email verification, including legacy accounts.
    if(req.method==='POST'&&/^\/api\/workspaces\/[^/]+\/(?:integrations\/google(?:\/[^/]+)?\/(?:connect|reconnect)|deliverability\/postmaster\/[^/]+\/connect)$/i.test(req.path)){
      const {session}=await import('./request-security');const u=await this.auth.db.user.findUnique({where:{id:session(req).sub}});
      if(!u?.emailVerifiedAt)deny('Verify your email before connecting an external account',403);
    }
    return true;
  }
}
