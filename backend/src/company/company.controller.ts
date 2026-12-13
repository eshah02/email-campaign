import { Body, Controller, Get, HttpException, Param, Patch, Post, Query, Req, Res, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { planExport, writeExport } from './report-export';
import { protectOrigin, session } from '../auth/request-security';
import { SendingSetupService } from '../sending/sending-setup.service';
import { isPlatformAdmin } from '../sending/sending-policy';
import { CompanyService } from './company.service';
import { CompanyDomainsService } from './domains.service';
import { CompanyAddressesService } from './addresses.service';
import { CompanyEmployeesService } from './employees.service';
import { CompanyCampaignsService } from './campaigns.service';
import { CompanyInsightsService } from './insights.service';
import { CompanyContactsService } from './contacts.service';
import { CompanyPlainErrors } from './plain-errors';
import { activityFeed } from './activity';
import { requireAdmin } from './company-access';
import { companyCopy } from './copy';
import { bad } from './validate';

// Company Campaign Sending API. Every company route resolves the caller's membership in a COMPANY
// workspace first (CompanyService.context); legacy /api/workspaces/:id routes are closed to company
// workspaces by the AuthGuard.
@UseInterceptors(CompanyPlainErrors)
@Controller()
export class CompanyController {
  constructor(private readonly company: CompanyService, private readonly domains: CompanyDomainsService, private readonly addresses: CompanyAddressesService, private readonly employees: CompanyEmployeesService, private readonly campaigns: CompanyCampaignsService, private readonly insights: CompanyInsightsService, private readonly contacts: CompanyContactsService, private readonly setup: SendingSetupService) {}

  private async ctx(req: Request, c: string, write: boolean) { return this.company.context(c, this.actor(req, write)); }

  private actor(req: Request, write: boolean) { if (write) protectOrigin(req); return session(req).sub; }
  private async staff(req: Request, write: boolean) {
    const actor = this.actor(req, write);
    if (!isPlatformAdmin(actor)) bad(companyCopy.platformOnly, 403, 'PLATFORM_ADMIN_REQUIRED');
    await this.setup.limit('company-platform:' + actor + ':' + (write ? 'write' : 'read'), write ? 20 : 120, 60000);
    return actor;
  }

  @Get('company/context') contextRoute(@Req() req: Request) { return this.company.overview(this.actor(req, false)); }

  @Post('company') async create(@Req() req: Request, @Body() b: unknown) {
    const actor = this.actor(req, true);
    await this.setup.limit('company-create:' + actor, 10, 60 * 60 * 1000);
    return this.company.create(actor, b);
  }

  @Get('company/:c') async detail(@Req() req: Request, @Param('c') c: string) { return this.company.detail(await this.company.context(c, this.actor(req, false))); }

  @Patch('company/:c/profile') async profile(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) {
    const actor = this.actor(req, true);
    return this.company.updateProfile(await this.company.context(c, actor), b);
  }

  // A2 Domain Connection (admins only; plan-gated actions).
  @Get('company/:c/domains') async domainList(@Req() req: Request, @Param('c') c: string) { return this.domains.list(await this.ctx(req, c, false)); }
  @Post('company/:c/domains') async domainAdd(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.domains.add(await this.ctx(req, c, true), b); }
  @Post('company/:c/sending-permission') async allowSending(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.domains.allowSending(await this.ctx(req, c, true), b); }
  @Get('company/:c/domains/:id') async domainDetail(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.domains.detail(await this.ctx(req, c, false), id); }
  @Post('company/:c/domains/:id/check') async domainCheck(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.domains.check(await this.ctx(req, c, true), id); }
  @Post('company/:c/domains/:id/disconnect') async domainDisconnect(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.domains.disconnect(await this.ctx(req, c, true), id); }
  @Post('company/:c/domains/:id/reconnect') async domainReconnect(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.domains.reconnect(await this.ctx(req, c, true), id); }

  // A3 Sender addresses (admins manage; employees see only their own usable addresses).
  @Get('company/:c/addresses') async addressList(@Req() req: Request, @Param('c') c: string) { return this.addresses.list(await this.ctx(req, c, false)); }
  @Post('company/:c/addresses') async addressCreate(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.addresses.create(await this.ctx(req, c, true), b); }
  @Post('company/:c/addresses/:id/send-confirmation') async addressConfirm(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.addresses.sendConfirmation(await this.ctx(req, c, true), id); }
  @Post('company/:c/addresses/:id/assign') async addressAssign(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.addresses.assign(await this.ctx(req, c, true), id, b); }
  @Post('company/:c/addresses/:id/unassign') async addressUnassign(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.addresses.unassign(await this.ctx(req, c, true), id, b); }
  @Post('company/:c/addresses/:id/disable') async addressDisable(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.addresses.setEnabled(await this.ctx(req, c, true), id, false); }
  @Post('company/:c/addresses/:id/enable') async addressEnable(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.addresses.setEnabled(await this.ctx(req, c, true), id, true); }

  // A4 Employees and permissions (admins only; OD-14 owner-only rules enforced in the service).
  @Get('company/:c/employees') async people(@Req() req: Request, @Param('c') c: string) { return this.employees.list(await this.ctx(req, c, false)); }
  @Post('company/:c/invitations') async invite(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.employees.invite(await this.ctx(req, c, true), b); }
  @Post('company/:c/invitations/:id/cancel') async cancelInvite(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.employees.cancelInvitation(await this.ctx(req, c, true), id); }
  @Patch('company/:c/employees/:userId/permissions') async permissions(@Req() req: Request, @Param('c') c: string, @Param('userId') u: string, @Body() b: unknown) { return this.employees.updatePermissions(await this.ctx(req, c, true), u, b); }
  @Post('company/:c/employees/:userId/role') async role(@Req() req: Request, @Param('c') c: string, @Param('userId') u: string, @Body() b: unknown) { return this.employees.changeRole(await this.ctx(req, c, true), u, b); }
  @Post('company/:c/employees/:userId/suspend') async suspend(@Req() req: Request, @Param('c') c: string, @Param('userId') u: string) { return this.employees.setStatus(await this.ctx(req, c, true), u, 'SUSPENDED'); }
  @Post('company/:c/employees/:userId/reactivate') async reactivate(@Req() req: Request, @Param('c') c: string, @Param('userId') u: string) { return this.employees.setStatus(await this.ctx(req, c, true), u, 'ACTIVE'); }
  @Get('company/:c/employees/:userId/removal-impact') async removalImpact(@Req() req: Request, @Param('c') c: string, @Param('userId') u: string) { return this.employees.removalImpact(await this.ctx(req, c, false), u); }
  @Post('company/:c/employees/:userId/remove') async remove(@Req() req: Request, @Param('c') c: string, @Param('userId') u: string, @Body() b: unknown) { return this.employees.remove(await this.ctx(req, c, true), u, b); }
  // D-C6: locked contacts of removed members (counts only); release is Owner-only, explicit and audited.
  @Get('company/:c/contact-locks') async contactLocks(@Req() req: Request, @Param('c') c: string) { return this.employees.contactLocks(await this.ctx(req, c, false)); }
  @Post('company/:c/contact-locks/:id/release') async releaseContactLock(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.employees.releaseContactLock(await this.ctx(req, c, true), id, b); }
  @Post('company/:c/contact-locks/:id/resolve-duplicates') async resolveContactLockDuplicates(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.employees.resolveContactLockDuplicates(await this.ctx(req, c, true), id, b); }
  @Get('company/:c/policy') async policy(@Req() req: Request, @Param('c') c: string) { return this.employees.getPolicy(await this.ctx(req, c, false)); }
  @Patch('company/:c/policy') async updatePolicy(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.employees.updatePolicy(await this.ctx(req, c, true), b); }
  @Get('company/:c/activity') async activity(@Req() req: Request, @Param('c') c: string) { const ctx = await this.ctx(req, c, false); requireAdmin(ctx); return { items: await activityFeed(this.company.db, ctx.workspaceId) }; }

  // A5 Campaigns, recipient lists and approvals (every member; rights decided per campaign in the service).
  @Get('company/:c/campaigns') async campaignList(@Req() req: Request, @Param('c') c: string, @Query() q: Record<string, string>) { return this.campaigns.list(await this.ctx(req, c, false), q); }
  @Post('company/:c/campaigns') async campaignCreate(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.campaigns.create(await this.ctx(req, c, true), b); }
  @Get('company/:c/campaign-options') async campaignOptions(@Req() req: Request, @Param('c') c: string) { return this.campaigns.options(await this.ctx(req, c, false)); }
  @Get('company/:c/approvals') async approvals(@Req() req: Request, @Param('c') c: string) { return this.campaigns.approvals(await this.ctx(req, c, false)); }
  @Get('company/:c/campaigns/:id/preview') async campaignPreview(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.campaigns.preview(await this.ctx(req, c, false), id); }
  @Get('company/:c/campaigns/:id') async campaignDetail(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.campaigns.detail(await this.ctx(req, c, false), id); }
  @Patch('company/:c/campaigns/:id') async campaignUpdate(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.campaigns.update(await this.ctx(req, c, true), id, b); }
  @Post('company/:c/campaigns/:id/visibility') async campaignVisibility(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.campaigns.setVisibility(await this.ctx(req, c, true), id, b); }
  @Post('company/:c/campaigns/:id/collaborators') async addCollaborator(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.campaigns.assign(await this.ctx(req, c, true), id, b, true); }
  @Post('company/:c/campaigns/:id/collaborators/remove') async removeCollaborator(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.campaigns.assign(await this.ctx(req, c, true), id, b, false); }
  @Post('company/:c/campaigns/:id/:action') async campaignAction(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Param('action') action: string, @Body() b: unknown) { return this.campaigns.action(await this.ctx(req, c, true), id, action, b); }
  @Get('company/:c/lists') async lists(@Req() req: Request, @Param('c') c: string) { return this.campaigns.lists(await this.ctx(req, c, false)); }
  @Post('company/:c/lists') async listCreate(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.campaigns.createList(await this.ctx(req, c, true), b); }
  @Post('company/:c/lists/:id/visibility') async listVisibility(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.campaigns.setListVisibility(await this.ctx(req, c, true), id, b); }

  // Contacts (private to each member), manual list membership and the company-wide do-not-email list.
  // R-14: a member shares or stops sharing their own private contacts (nobody else can change it).
  @Post('company/:c/contacts/sharing') async contactSharing(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.contacts.setSharing(await this.ctx(req, c, true), b); }
  // F3: sharing (view only) and campaign use are separate. A member explicitly lets a named colleague send the member's
  // own campaigns to one of the member's lists, and can withdraw it at any time.
  @Get('company/:c/contacts/campaign-use') async campaignUse(@Req() req: Request, @Param('c') c: string) { return this.contacts.campaignUse(await this.ctx(req, c, false)); }
  @Post('company/:c/contacts/campaign-use') async campaignUseGrant(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.contacts.grantCampaignUse(await this.ctx(req, c, true), b); }
  @Post('company/:c/contacts/campaign-use/:id/revoke') async campaignUseRevoke(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.contacts.revokeCampaignUse(await this.ctx(req, c, true), id); }
  @Get('company/:c/contacts') async contactList(@Req() req: Request, @Param('c') c: string, @Query() q: Record<string, string>) { return this.contacts.list(await this.ctx(req, c, false), q); }
  @Post('company/:c/contacts') async contactAdd(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { const ctx = await this.ctx(req, c, true); await this.setup.limit('company-contact-add:' + ctx.userId, 300, 60 * 60 * 1000); return this.contacts.add(ctx, b); }
  @Post('company/:c/contacts/import/preview') async contactImportPreview(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { const ctx = await this.ctx(req, c, true); await this.setup.limit('company-import-preview:' + ctx.userId, 60, 60 * 60 * 1000); return this.contacts.importPreview(ctx, b); }
  @Post('company/:c/contacts/import') async contactImport(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { const ctx = await this.ctx(req, c, true); await this.setup.limit('company-import:' + ctx.userId, 20, 60 * 60 * 1000); return this.contacts.importFile(ctx, b); }
  @Patch('company/:c/contacts/:id') async contactUpdate(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.contacts.update(await this.ctx(req, c, true), id, b); }
  @Post('company/:c/contacts/:id/remove') async contactRemove(@Req() req: Request, @Param('c') c: string, @Param('id') id: string) { return this.contacts.remove(await this.ctx(req, c, true), id); }
  @Post('company/:c/lists/:id/contacts') async listAdd(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.contacts.listMembers(await this.ctx(req, c, true), id, b, true); }
  @Post('company/:c/lists/:id/contacts/remove') async listRemove(@Req() req: Request, @Param('c') c: string, @Param('id') id: string, @Body() b: unknown) { return this.contacts.listMembers(await this.ctx(req, c, true), id, b, false); }
  @Get('company/:c/do-not-email') async suppressionList(@Req() req: Request, @Param('c') c: string, @Query() q: Record<string, string>) { return this.contacts.suppressions(await this.ctx(req, c, false), q); }
  @Post('company/:c/do-not-email') async suppressionAdd(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { const ctx = await this.ctx(req, c, true); await this.setup.limit('company-suppress:' + ctx.userId, 120, 60 * 60 * 1000); return this.contacts.suppress(ctx, b); }
  @Post('company/:c/do-not-email/remove') async suppressionRemove(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.contacts.unsuppress(await this.ctx(req, c, true), b); }

  // A6 Admin overview, reports and audit log.
  @Get('company/:c/overview') async overview(@Req() req: Request, @Param('c') c: string) { return this.insights.overview(await this.ctx(req, c, false)); }
  @Get('company/:c/me') async me(@Req() req: Request, @Param('c') c: string) { return this.insights.me(await this.ctx(req, c, false)); }
  @Get('company/:c/reports') async reports(@Req() req: Request, @Param('c') c: string, @Query() q: Record<string, string>) { return this.insights.reports(await this.ctx(req, c, false), q); }
  // D-C5: CSV export of the reports this person may see. Checked and audited before the first byte is sent.
  @Get('company/:c/reports/export') async reportExport(@Req() req: Request, @Res() res: Response, @Param('c') c: string, @Query() q: Record<string, string>) {
    // Security review L2: a download is a GET with the session cookie; refuse requests started by another site.
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') throw new HttpException({ message: companyCopy.invalidRequest, code: 'CROSS_SITE_REFUSED' }, 403);
    const ctx = await this.ctx(req, c, false);
    const plan = await planExport(this.company.db, ctx, q);
    await this.setup.limit('company-report-export:' + ctx.userId, 30, 60 * 60 * 1000);
    await this.company.audit(this.company.db, ctx.workspaceId, ctx.userId, 'report.exported', { type: plan.type, scope: plan.company ? 'company' : 'mine', ...(plan.campaignId ? { campaignId: plan.campaignId } : { days: plan.days }) });
    try { await writeExport(this.company.db, plan, res); }
    catch (e) { if (!res.headersSent) throw e; res.destroy(); }
  }
  @Get('company/:c/audit') async auditLog(@Req() req: Request, @Param('c') c: string, @Query() q: Record<string, string>) { return this.insights.audit(await this.ctx(req, c, false), q); }

  // Platform staff only (PLATFORM_ADMIN_USER_IDS): early-access grants.
  @Get('platform/company-grants') async grants(@Req() req: Request, @Query() q: any) { await this.staff(req, false); return this.company.listGrants(q); }
  @Post('platform/company-grants') async grant(@Req() req: Request, @Body() b: unknown) { return this.company.grant(await this.staff(req, true), b); }
  @Post('platform/company-grants/:id/revoke') async revoke(@Req() req: Request, @Param('id') id: string, @Body() b: unknown) { return this.company.revokeGrant(await this.staff(req, true), id, b); }
  // Staging only, off by default (COMPANY_STAFF_SENDER_CONFIRMATION): staff record a sender confirmation without an email.
  @Post('platform/company-addresses/:id/confirm') async staffAddressConfirm(@Req() req: Request, @Param('id') id: string, @Body() b: unknown) { return this.addresses.staffConfirm(await this.staff(req, true), id, b); }
}
