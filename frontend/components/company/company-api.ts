// API helper for the Company Campaign Sending module. Unlike lib/api.ts it keeps the server's plain
// English message for 404 responses (for example "We could not find this company") and exposes the
// machine-readable code so screens can show the right state (for example COMPANY_PLAN_REQUIRED).
export class CompanyApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

const GENERIC = 'Something went wrong. Please try again.';
const UNAVAILABLE = 'EmailGenZ is temporarily unavailable. Please try again in a few minutes.';

export async function companyApi<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...options, redirect: 'error', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...options.headers } });
  } catch { throw new CompanyApiError(UNAVAILABLE, 0); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if ([502, 503, 504].includes(response.status) && !data?.code) throw new CompanyApiError(UNAVAILABLE, response.status);
    const message = typeof data?.message === 'string' && data.message.length <= 500 ? data.message : GENERIC;
    throw new CompanyApiError(message, response.status, typeof data?.code === 'string' ? data.code : undefined);
  }
  if (data === null) throw new CompanyApiError(GENERIC, response.status);
  return data as T;
}

export const send = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
export const errorText = (e: unknown) => e instanceof Error ? e.message : GENERIC;
