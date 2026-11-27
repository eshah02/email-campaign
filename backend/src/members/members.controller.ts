import { Body, Controller, Get, HttpException, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Database } from '../database';
import { AuthService } from '../auth/auth.service';
import { GoogleService } from '../google/google.service';
import { protectOrigin, session } from '../auth/request-security';
import { MemberAdmin } from './member-admin';

const deny = (status: number, message: string): never => { throw new HttpException({ message }, status); };

/** Owner/Admin member administration. Every route is workspace-scoped and administrator-only. */
@Controller()
export class MembersController {
  constructor(readonly db: Database, readonly auth: AuthService, readonly google: GoogleService) {}
  private get admin() { return new MemberAdmin(this.db, this.google); }
  private async administrator(req: Request, w: string, write: boolean) {
    if (write) protectOrigin(req);
    const actor = session(req);
    req.res?.setHeader('Cache-Control', 'private, no-store');
    const member = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: actor.sub } } });
    if (!member || member.status !== 'ACTIVE' || !['OWNER', 'ADMIN'].includes(member.role)) deny(403, 'Only workspace Owners and Admins can manage members.');
    if (write) await this.auth.limit('member-admin:' + w + ':' + actor.sub, 30, 60000);
    return member!;
  }
  @Get('workspaces/:workspaceId/member-admin') async overview(@Req() r: Request, @Param('workspaceId') w: string) { const m = await this.administrator(r, w, false); return this.admin.overview(w, m.role, m.userId); }
  @Post('workspaces/:workspaceId/members/:memberId/role') async role(@Req() r: Request, @Param('workspaceId') w: string, @Param('memberId') id: string, @Body() b: unknown) { const m = await this.administrator(r, w, true); return this.admin.changeRole(w, m.userId, id, b); }
  @Post('workspaces/:workspaceId/members/:memberId/suspend') async suspend(@Req() r: Request, @Param('workspaceId') w: string, @Param('memberId') id: string) { const m = await this.administrator(r, w, true); return this.admin.setStatus(w, m.userId, id, 'SUSPENDED'); }
  @Post('workspaces/:workspaceId/members/:memberId/reactivate') async reactivate(@Req() r: Request, @Param('workspaceId') w: string, @Param('memberId') id: string) { const m = await this.administrator(r, w, true); return this.admin.setStatus(w, m.userId, id, 'ACTIVE'); }
  @Post('workspaces/:workspaceId/members/:memberId/remove') async remove(@Req() r: Request, @Param('workspaceId') w: string, @Param('memberId') id: string, @Body() b: unknown) { const m = await this.administrator(r, w, true); return this.admin.remove(w, m.userId, id, b); }
  @Post('workspaces/:workspaceId/invitations/:invitationId/revoke') async revokeInvitation(@Req() r: Request, @Param('workspaceId') w: string, @Param('invitationId') id: string) { const m = await this.administrator(r, w, true); return this.admin.revokeInvitation(w, m.userId, id); }
}
