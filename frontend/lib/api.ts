/** An API failure. The message is unchanged; `status` and the machine-readable `code` (when the server gave one) let screens react, e.g. to a missing subscription. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); this.name = 'ApiError'; }
}
const codeOf = (data: any): string | undefined => {
  if (typeof data?.code === 'string') return data.code;
  const first = Array.isArray(data?.errors) ? data.errors.find((item: any) => typeof item?.code === 'string') : null;
  return first ? first.code : undefined;
};
export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {...options, redirect:'error', credentials:'same-origin', headers:{'Content-Type':'application/json',...options.headers}});
  const data = await response.json().catch(()=>null);
  if (!response.ok) {
    // Proxy errors often have no NestJS message. Never echo arbitrary HTML/error bodies.
    if (response.status === 404) throw new ApiError('API route unavailable (HTTP 404). Contact the administrator.', 404, codeOf(data));
    if ([502, 503, 504].includes(response.status)) throw new ApiError(`Service unavailable (HTTP ${response.status}). Try again later.`, response.status, codeOf(data));
    const message = Array.isArray(data?.message) ? data.message.filter((item: unknown) => typeof item === 'string').join(', ') : data?.message;
    throw new ApiError(typeof message === 'string' && message.length <= 500 ? message : `Request failed (HTTP ${response.status}).`, response.status, codeOf(data));
  }
  if (data === null) throw new Error('The API returned an invalid response. Contact the administrator.');
  return data as T;
}
export const errorCode = (e: unknown): string | undefined => (e as { code?: unknown } | null)?.code as string | undefined;
