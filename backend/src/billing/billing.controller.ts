import { Body, Controller, Get, Headers, HttpCode, HttpException, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { protectOrigin, session } from '../auth/request-security';
import { isPlatformAdmin } from '../sending/sending-policy';
import { CompanyService } from '../company/company.service';
import { requireModule } from '../company/company-access';
import { Database } from '../database';
import { BillingService, type BillingActor } from './billing.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new HttpException({ message: 'Workspace not found' }, 404);

// Billing API (PR1). Billing belongs to a workspace. Individual workspaces: Owner buys and cancels, Owner and Admin
// view. Company workspaces: only the company Owner buys or cancels; Admins view. Every route checks this on the server.
@Controller()
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly company: CompanyService, private readonly db: Database) {}

  private user(req: Request, write: boolean) { if (write) protectOrigin(req); return session(req).sub; }

  private async individual(req: Request, w: string, write: boolean): Promise<BillingActor> {
    const userId = this.user(req, write);
    if (!UUID.test(w)) throw notFound();
    const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId } }, include: { workspace: { select: { kind: true } } } });
    if (!m || m.status !== 'ACTIVE' || m.workspace.kind !== 'INDIVIDUAL') throw notFound();
    return { userId, workspaceId: w, kind: 'INDIVIDUAL', role: m.role, canView: ['OWNER', 'ADMIN'].includes(m.role), canManage: m.role === 'OWNER' };
  }
  private async companyActor(req: Request, c: string, write: boolean): Promise<BillingActor> {
    const userId = this.user(req, write);
    const ctx = await this.company.context(c, userId);
    return { userId, workspaceId: ctx.workspaceId, kind: 'COMPANY', role: ctx.role, canView: ctx.isAdmin, canManage: ctx.isOwner };
  }
  private async staff(req: Request) {
    const actor = this.user(req, false);
    if (!isPlatformAdmin(actor)) throw new HttpException({ message: 'EmailGenZ staff only.', code: 'PLATFORM_ADMIN_REQUIRED' }, 403);
    await this.billing.setup.limit('billing-platform:' + actor, 60, 60000);
    return actor;
  }

  @Get('billing/plans') async plans(@Req() req: Request) { this.user(req, false); return this.billing.plans(); }

  // Individual workspaces
  @Get('workspaces/:w/billing') async summary(@Req() req: Request, @Param('w') w: string) { return this.billing.summary(await this.individual(req, w, false)); }
  /** Sending entitlements only (no billing details), for any active member: drives the "subscription required" prompts. */
  @Get('workspaces/:w/billing/entitlements') async entitlements(@Req() req: Request, @Param('w') w: string) { const a = await this.individual(req, w, false); return this.billing.entitlementView(await this.billing.entitlements(a.workspaceId)); }
  @Post('workspaces/:w/billing/checkout') async checkout(@Req() req: Request, @Param('w') w: string, @Body() b: unknown) { return this.billing.checkout(await this.individual(req, w, true), b); }
  @Post('workspaces/:w/billing/portal') async portal(@Req() req: Request, @Param('w') w: string) { return this.billing.portal(await this.individual(req, w, true)); }
  @Get('workspaces/:w/billing/invoices') async invoices(@Req() req: Request, @Param('w') w: string) { return this.billing.invoices(await this.individual(req, w, false)); }
  @Post('workspaces/:w/billing/sync') async sync(@Req() req: Request, @Param('w') w: string) { return this.billing.sync(await this.individual(req, w, true)); }

  // Company workspaces
  @Get('company/:c/billing') async companySummary(@Req() req: Request, @Param('c') c: string) { return this.billing.summary(await this.companyActor(req, c, false)); }
  @Get('company/:c/billing/entitlements') async companyEntitlements(@Req() req: Request, @Param('c') c: string) { const a = await this.companyActor(req, c, false); return this.billing.entitlementView(await this.billing.entitlements(a.workspaceId)); }
  @Post('company/:c/billing/checkout') async companyCheckout(@Req() req: Request, @Param('c') c: string, @Body() b: unknown) { return this.billing.checkout(await this.companyActor(req, c, true), b); }
  @Post('company/:c/billing/portal') async companyPortal(@Req() req: Request, @Param('c') c: string) { return this.billing.portal(await this.companyActor(req, c, true)); }
  @Get('company/:c/billing/invoices') async companyInvoices(@Req() req: Request, @Param('c') c: string) { return this.billing.invoices(await this.companyActor(req, c, false)); }
  @Post('company/:c/billing/sync') async companySync(@Req() req: Request, @Param('c') c: string) { return this.billing.sync(await this.companyActor(req, c, true)); }

  // Company & Team purchase journey: buy a Company plan before the company exists. The company is created with no
  // members and the purchaser becomes its Owner only when Stripe confirms the payment (BillingService.apply).
  @Post('company/purchase') async companyPurchase(@Req() req: Request, @Body() b: unknown) {
    const userId = this.user(req, true);
    const product = await this.billing.purchaseGate(userId, (b as any)?.product);
    const workspaceId = await this.company.preparePurchase(userId, b, product);
    return this.billing.checkout({ userId, workspaceId, kind: 'COMPANY', role: 'OWNER', canView: true, canManage: true }, { product });
  }
  /** The purchaser re-reads the pending company's subscription from Stripe (repairs a missed webhook). */
  @Post('company/purchases/:c/refresh') async companyPurchaseRefresh(@Req() req: Request, @Param('c') c: string) {
    const userId = this.user(req, true);
    requireModule();
    if (!UUID.test(c)) throw notFound();
    const purchase = await this.db.companyPurchase.findUnique({ where: { workspaceId: c } });
    if (!purchase || purchase.purchaserUserId !== userId) throw notFound();
    if (purchase.status === 'PENDING') await this.billing.sync({ userId, workspaceId: c, kind: 'COMPANY', role: 'OWNER', canView: true, canManage: true });
    return { status: (await this.db.companyPurchase.findUniqueOrThrow({ where: { workspaceId: c } })).status };
  }

  // Stripe webhook: authenticated by its signature over the raw body (see http-parsers.ts).
  @Post('webhooks/billing/stripe') @HttpCode(200) async webhook(@Req() req: Request, @Headers('stripe-signature') signature: string) { return this.billing.webhook((req as any).body, signature); }

  // Staff diagnostics (read only)
  @Get('platform/billing/readiness') async readiness(@Req() req: Request) { await this.staff(req); return this.billing.readiness(); }
  /** H1: the explicit pre-activation check. Read-only; says whether BILLING_SENDING_ACTIVATED may be turned on. */
  @Get('platform/billing/activation-check') async activationCheck(@Req() req: Request) { await this.staff(req); return this.billing.activationCheck(); }
  @Get('platform/billing/workspaces/:w') async staffWorkspace(@Req() req: Request, @Param('w') w: string) { await this.staff(req); if (!UUID.test(w)) throw notFound(); return this.billing.staffWorkspace(w); }
}
