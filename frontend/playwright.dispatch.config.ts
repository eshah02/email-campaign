import { defineConfig } from '@playwright/test';
import auth from './playwright.auth.config';
export default defineConfig({...auth,testMatch:['auth-security.spec.ts','campaign-dispatch.spec.ts'],outputDir:'./test-results/dispatch-security'});
