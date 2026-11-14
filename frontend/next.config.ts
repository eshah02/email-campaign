import type { NextConfig } from 'next';
const config: NextConfig = {
  outputFileTracingRoot: process.cwd(),
  distDir: process.env.NEXT_DIST_DIR || '.next',
  async rewrites() { return [{source:'/api/:path*',destination:'http://127.0.0.1:4000/api/:path*'}]; }
};
export default config;
