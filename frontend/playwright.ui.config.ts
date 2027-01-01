import { defineConfig } from '@playwright/test';
import auth from './playwright.auth.config';
// Brand, sending infrastructure, Contacts, dialogs, selects and sidebar UI checks against a production build with mocked APIs.
// Scrollbars are shown (Playwright hides them by default in headless Chromium) so sidebar scrollbar checks are real.
export default defineConfig({...auth,testMatch:['ui-refinement.spec.ts','ui-followup.spec.ts','brand.spec.ts','auth-muted.spec.ts','navigation.spec.ts','member-sender-admin.spec.ts','legal.spec.ts','landing.spec.ts','auth-flow.spec.ts'],outputDir:'./test-results/ui-refinement',use:{...auth.use,launchOptions:{ignoreDefaultArgs:['--hide-scrollbars']}}});
