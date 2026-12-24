import { defineConfig } from '@playwright/test';
import auth from './playwright.auth.config';
// Company Campaign Sending screens against a production build with mocked APIs.
export default defineConfig({...auth,testMatch:['company-module.spec.ts','billing.spec.ts','managed-sending.spec.ts'],outputDir:'./test-results/company-module'});
