
import type { NextConfig } from 'next';
import { apiOrigin } from './lib/server/api-origin.cjs';

const backendOrigin = apiOrigin();

const config: NextConfig = {
  outputFileTracingRoot: process.cwd(),

  distDir: process.env.NEXT_DIST_DIR || '.next',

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
