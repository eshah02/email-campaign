import { api } from '../../lib/api';
// Error codes (EMAIL_COOLDOWN, ACCOUNT_EXISTS, LINK_EXPIRED...) for the auth screens, which import only this module.
export { errorCode } from '../../lib/api';

// Account credentials must never be replayed to a redirect target. Vercel's
// internal HTTPS rewrite remains same-origin from the browser's perspective.
export function authApi<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  return api<T>(path, {
    ...options,
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
  });
}
