import { defineConfig } from '@playwright/test';
import auth from './playwright.auth.config';
// Sending infrastructure + Contacts UI checks against a production build with mocked APIs.
export default defineConfig({...auth,testMatch:['ui-refinement.spec.ts'],outputDir:'./test-results/ui-refinement'});
