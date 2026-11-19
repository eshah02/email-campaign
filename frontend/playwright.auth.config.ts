import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'./test',testMatch:'auth-security.spec.ts',workers:1,timeout:30000,
  outputDir:'./test-results/auth-security',reporter:'list',
  use:{baseURL:'http://127.0.0.1:3105',serviceWorkers:'block',trace:'off'},
  webServer:{command:'node node_modules/next/dist/bin/next start -p 3105 -H 127.0.0.1',url:'http://127.0.0.1:3105',reuseExistingServer:process.env.AUTH_QA_EXTERNAL_SERVER==='true',env:{NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1',API_PROXY_ORIGIN:'http://127.0.0.1:9'}},
});
