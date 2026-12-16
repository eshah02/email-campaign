// API helper for the Company Campaign Sending module. Unlike lib/api.ts it keeps the server's plain
// English message for 404 responses (for example "We could not find this company") and exposes the
// machine-readable code so screens can show the right state (for example COMPANY_PLAN_REQUIRED).
export class CompanyApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

const GENERIC = 'Something went wrong. Please try again.';
const UNAVAILABLE = 'EmailGenZ is temporarily unavailable. Please try again in a few minutes.';
export const SESSION_ENDED = 'Your session has ended. Sign in again to continue.';

export async function companyApi<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...options, redirect: 'error', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...options.headers } });
  } catch { throw new CompanyApiError(UNAVAILABLE, 0); }
  const data = await response.json().catch(() => null);
  if (!response.ok) refuse(response.status, data);
  if (data === null) throw new CompanyApiError(GENERIC, response.status);
  return data as T;
}

function refuse(status: number, data: any): never {
  // An expired or revoked session gets one plain message (and the screens offer a sign-in link), not the raw server text.
  if (status === 401) throw new CompanyApiError(SESSION_ENDED, 401, 'SESSION_ENDED');
  if ([502, 503, 504].includes(status) && !data?.code) throw new CompanyApiError(UNAVAILABLE, status);
  const message = typeof data?.message === 'string' && data.message.length <= 500 ? data.message : GENERIC;
  const nested = Array.isArray(data?.errors) ? data.errors.find((item: any) => typeof item?.code === 'string')?.code : undefined;
  throw new CompanyApiError(message, status, typeof data?.code === 'string' ? data.code : nested);
}

/** Downloads a file (for example a CSV report) and saves it with the server's file name. Returns that name. */
export async function companyDownload(path: string, fallbackName: string): Promise<string> {
  let response: Response;
  try { response = await fetch(`/api${path}`, { redirect: 'error', credentials: 'same-origin' }); } catch { throw new CompanyApiError(UNAVAILABLE, 0); }
  if (!response.ok) refuse(response.status, await response.json().catch(() => null));
  const blob = await response.blob();
  const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

export const send = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
export const errorText = (e: unknown) => e instanceof Error ? e.message : GENERIC;
