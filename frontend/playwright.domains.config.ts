import { defineConfig } from '@playwright/test';
// Marketing / workspace domain split (lib/site-hosts.ts, middleware.ts) against its own production build,
// with three test host names that Chromium resolves to 127.0.0.1. Mocked APIs only; nothing leaves the machine.
const PORT = 3107;
export const HOSTS = { marketing: `site.emailgenz.test:${PORT}`, workspace: `workspace.emailgenz.test:${PORT}`, legacy: `legacy.test:${PORT}` };
const next = 'node node_modules/next/dist/bin/next';
export default defineConfig({
  testDir: './test', testMatch: 'domain-split.spec.ts', workers: 1, timeout: 30000,
  outputDir: './test-results/domain-split', reporter: 'list',
  use: { serviceWorkers: 'block', trace: 'off', launchOptions: { args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] } },
  webServer: {
    command: `${next} build && ${next} start -p ${PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/favicon.ico`, timeout: 600000, reuseExistingServer: false,
    env: {
      NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NEXT_DIST_DIR: '.next-qa', API_PROXY_ORIGIN: 'http://127.0.0.1:9',
      NEXT_PUBLIC_MARKETING_URL: `http://${HOSTS.marketing}`, NEXT_PUBLIC_WORKSPACE_URL: `http://${HOSTS.workspace}`,
    },
  },
});
