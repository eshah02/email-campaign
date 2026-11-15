
import type { NextConfig } from 'next';

const apiOrigin =
  process.env.API_PROXY_ORIGIN ||
  'http://127.0.0.1:4000';

const config: NextConfig = {
  outputFileTracingRoot: process.cwd(),

  distDir: process.env.NEXT_DIST_DIR || '.next',

  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default config;
