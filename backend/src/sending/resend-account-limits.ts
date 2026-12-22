// Account-wide limits of EmailGenZ's shared Resend account (all customers together).
//
// Resend's plan allowance (RESEND_ACCOUNT_DAILY_LIMIT / RESEND_ACCOUNT_MONTHLY_LIMIT, e.g. 100 per day and
// 3,000 per month on the Free plan) is shared by every workspace, so it is enforced on one aggregate counter
// per UTC day and per UTC calendar month, in addition to each workspace's own plan and rate limits.
// Each campaign message reserves one unit atomically before it is submitted, so concurrent workers can never
// take more than the allowance together. Account emails (verification, password reset, invitations) sent
// through Resend are counted too; they are never blocked by this counter.
//
// Unset or invalid limits: with billing enforced, campaign sending through Resend fails closed
// (RESEND_ACCOUNT_LIMITS_NOT_CONFIGURED). Without billing enforcement (local development), no account limit.

export type AccountLimits = { daily: number; monthly: number };

const parse = (v: string | undefined) => { const s = (v || '').trim(); if (!/^\d{1,9}$/.test(s)) return null; const n = Number(s); return n >= 1 ? n : null; };

export function resendAccountLimits(env: NodeJS.ProcessEnv = process.env): AccountLimits | null {
  const daily = parse(env.RESEND_ACCOUNT_DAILY_LIMIT), monthly = parse(env.RESEND_ACCOUNT_MONTHLY_LIMIT);
  return daily !== null && monthly !== null ? { daily, monthly } : null;
}

/** Calendar windows in UTC: the counter key names the period, so a new day or month starts at zero. */
export function accountWindows(now = new Date()) {
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    day: { key: `delivery:resend-account-day:${y}-${pad(m + 1)}-${pad(d)}`, resetAt: new Date(Date.UTC(y, m, d + 1)) },
    month: { key: `delivery:resend-account-month:${y}-${pad(m + 1)}`, resetAt: new Date(Date.UTC(y, m + 1, 1)) },
  };
}

/** Units used and left in the current UTC day and month. */
export async function resendAccountUsage(tx: any, now = new Date(), env: NodeJS.ProcessEnv = process.env) {
  const limits = resendAccountLimits(env), w = accountWindows(now);
  const [day, month] = await Promise.all([w.day.key, w.month.key].map(key => tx.sendRateBucket.findUnique({ where: { key } })));
  const used = { day: day?.count ?? 0, month: month?.count ?? 0 };
  return { limits, used, remaining: limits ? Math.max(0, Math.min(limits.daily - used.day, limits.monthly - used.month)) : null, resetAt: { day: w.day.resetAt, month: w.month.resetAt } };
}

/** Dispatch check codes for a Resend job (no writes). */
export async function resendAccountProblems(tx: any, billingEnforced: boolean, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const usage = await resendAccountUsage(tx, now, env);
  if (!usage.limits) return billingEnforced ? ['RESEND_ACCOUNT_LIMITS_NOT_CONFIGURED'] : [];
  const errors: string[] = [];
  if (usage.used.day >= usage.limits.daily) errors.push('RESEND_ACCOUNT_DAILY_LIMIT_REACHED');
  if (usage.used.month >= usage.limits.monthly) errors.push('RESEND_ACCOUNT_MONTHLY_LIMIT_REACHED');
  return errors;
}

/** Atomically takes one unit from both the day and the month counter, or nothing. The conditional
 *  increments only apply while the counter is below its limit, so two workers can never both take the
 *  last unit. Returns false (and takes nothing) when either allowance is used up. */
export async function reserveResendAccountUnit(tx: any, billingEnforced: boolean, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const limits = resendAccountLimits(env);
  if (!limits) return !billingEnforced;
  const w = accountWindows(now);
  // INSERT ... ON CONFLICT DO NOTHING: safe when several workers open a new day or month at the same time.
  await tx.sendRateBucket.createMany({ data: [w.day, w.month].map(b => ({ key: b.key, count: 0, resetAt: b.resetAt })), skipDuplicates: true });
  const day = await tx.sendRateBucket.updateMany({ where: { key: w.day.key, count: { lt: limits.daily } }, data: { count: { increment: 1 } } });
  if (!day.count) return false;
  const month = await tx.sendRateBucket.updateMany({ where: { key: w.month.key, count: { lt: limits.monthly } }, data: { count: { increment: 1 } } });
  if (!month.count) { await tx.sendRateBucket.updateMany({ where: { key: w.day.key, count: { gt: 0 } }, data: { count: { decrement: 1 } } }); return false; }
  return true;
}

/** Counts a message that was sent through the shared account outside campaign dispatch (account emails).
 *  Never blocks and never throws: the account email has already been accepted by Resend. */
export async function countResendAccountUnit(db: any, now = new Date()) {
  try {
    const w = accountWindows(now);
    await db.sendRateBucket.createMany({ data: [w.day, w.month].map(b => ({ key: b.key, count: 0, resetAt: b.resetAt })), skipDuplicates: true });
    await db.sendRateBucket.updateMany({ where: { key: { in: [w.day.key, w.month.key] } }, data: { count: { increment: 1 } } });
  } catch { /* counting must never affect account emails */ }
}
