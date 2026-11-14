import { defineConfig } from '@playwright/test';
export default defineConfig({testDir:'./test',timeout:60000,use:{baseURL:'http://localhost:3001',viewport:{width:1440,height:1000}},workers:1,reporter:'list'});
