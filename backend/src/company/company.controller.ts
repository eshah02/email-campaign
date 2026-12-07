import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { protectOrigin, session } from '../auth/request-security';
import { SendingSetupService } from '../sending/sending-setup.service';
import { isPlatformAdmin } from '../sending/sending-policy';
import { CompanyService } from './company.service';
import { CompanyDomainsService } from './domains.service';
import { CompanyAddressesService } from './addresses.service';
import { companyCopy } from './copy';
import { bad } from './validate';

// Company Campaign Sending API. Every company route resolves the caller's membership in a COMPANY
// workspace first (CompanyService.context); legacy /api/workspaces/:id routes are closed to company
// workspaces by the AuthGuard.
@Controller()
export class CompanyController {
  constructor(private readonly company: CompanyService, private readonly domains: CompanyDomainsService, private readonly addresses: CompanyAddressesService, private readonly setup: SendingSetupService) {}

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

  // Platform staff only (PLATFORM_ADMIN_USER_IDS): early-access grants.
  @Get('platform/company-grants') async grants(@Req() req: Request, @Query() q: any) { await this.staff(req, false); return this.company.listGrants(q); }
  @Post('platform/company-grants') async grant(@Req() req: Request, @Body() b: unknown) { return this.company.grant(await this.staff(req, true), b); }
  @Post('platform/company-grants/:id/revoke') async revoke(@Req() req: Request, @Param('id') id: string, @Body() b: unknown) { return this.company.revokeGrant(await this.staff(req, true), id, b); }
}
