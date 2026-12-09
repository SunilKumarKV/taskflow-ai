import { defineConfig, devices } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const frontend = 'http://localhost:4173';
const api = 'http://localhost:4300';
const databaseUrl = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('Set E2E_DATABASE_URL to a migrated test database.');

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  use: { baseURL: frontend, actionTimeout: 8_000, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  webServer: [
    { command: 'node e2e/mailbox.mjs', url: 'http://127.0.0.1:4080/health' },
    {
      command: 'npm run build && node dist/main.js',
      cwd: '../api',
      url: api + '/health',
      env: {
        PORT: '4300', FRONTEND_ORIGIN: frontend,
        AUTH_JWT_SECRET: randomBytes(32).toString('hex'),
        AUTH_SMTP_URL: 'smtp://127.0.0.1:4025',
        AUTH_MAIL_FROM: 'TaskFlow E2E <taskflow@example.test>',
        DATABASE_URL: databaseUrl,
      },
    },
    {
      command: 'npm run dev -- --host localhost --port 4173 --strictPort',
      url: frontend,
      env: { VITE_API_URL: api },
    },
  ],
});
