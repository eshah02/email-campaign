
import type { NextConfig } from 'next';
import { apiOrigin } from './lib/server/api-origin.cjs';

const backendOrigin = apiOrigin();

const config: NextConfig = {
  outputFileTracingRoot: process.cwd(),

  distDir: process.env.NEXT_DIST_DIR || '.next',

  async headers() {
    // Next hydrates with inline scripts/styles. A nonce-based script policy needs
    // middleware; do not break hydration with an untested script-src directive.
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      { key: 'Content-Security-Policy', value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'" },
    ] }];
  },

  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${backendOrigin}/api/:path*`,
      },
    ];
  },
};

export default config;
