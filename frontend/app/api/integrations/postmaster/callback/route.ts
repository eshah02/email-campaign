import { oauthCallback } from '../../../../../lib/server/oauth-callback';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = (request: Request) => oauthCallback(request, 'postmaster');
