// Legacy-route guard: a COMPANY workspace is operated only through /api/company. Every
// /api/workspaces/:id/... route is closed to it for every role, which keeps the employee visibility
// rules and the Company Plan gates from being bypassed through the individual-workspace API.
// A workspace's kind is fixed at creation and never changes, so lookups are cached.
const cache = new Map<string, boolean>();
const MAX_CACHE = 5000;

export async function isCompanyWorkspace(db: any, workspaceId: string): Promise<boolean> {
  const hit = cache.get(workspaceId);
  if (hit !== undefined) return hit;
  if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) return false;
  const row = await db.workspace.findUnique({ where: { id: workspaceId }, select: { kind: true } });
  if (!row) return false;
  const company = row.kind === 'COMPANY';
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(workspaceId, company);
  return company;
}

export const COMPANY_LEGACY_ROUTE_MESSAGE = 'This company is managed from Company Campaign Sending.';
