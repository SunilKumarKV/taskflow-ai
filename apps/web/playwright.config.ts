import { defineConfig, devices } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const frontend = 'http://localhost:4173';
const api = 'http://localhost:4300';
const databaseUrl = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
const redisUrl = process.env.E2E_REDIS_URL ?? process.env.REDIS_URL;
if (!redisUrl) throw new Error('Set E2E_REDIS_URL to a test Redis instance.');
if (!databaseUrl) throw new Error('Set E2E_DATABASE_URL to a migrated test database.');

const serviceEnv = {
  NODE_ENV: 'test',
  PORT: '4300',
  FRONTEND_ORIGIN: frontend,
  AUTH_JWT_SECRET: randomBytes(32).toString('hex'),
  AUTH_SMTP_URL: 'smtp://127.0.0.1:4025',
  AUTH_MAIL_FROM: 'TaskFlow E2E <taskflow@example.test>',
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  REALTIME_DATABASE_URL: '',
  AI_DAILY_LIMIT: '',
  AI_QUEUE_PREFIX: 'e2e-' + randomBytes(8).toString('hex'),
  SENTRY_DSN: '',
};

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: frontend, actionTimeout: 8_000, trace: 'retain-on-failure',
    video: process.env.PORTFOLIO_VIDEO === '1' ? 'on' : 'off',
  },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  webServer: [
    { command: 'node e2e/mailbox.mjs', url: 'http://127.0.0.1:4080/health' },
    {
      command: 'node ../web/e2e/start-service.mjs api',
      cwd: '../api',
      url: api + '/health/ready',
      env: serviceEnv,
    },
    {
      command: 'node ../web/e2e/start-service.mjs worker',
      cwd: '../api',
      wait: { stdout: /"event":"worker_started"/ },
      env: serviceEnv,
    },
    {
      command: 'npm run dev -- --host localhost --port 4173 --strictPort',
      url: frontend,
      env: { VITE_API_URL: api, VITE_SUPPORT_EMAIL: 'pilot@example.test' },
    },
  ],
});
