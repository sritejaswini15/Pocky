import { defineConfig, devices } from '@playwright/test'
import { readLocalStack } from './tests/support/local-stack'

/**
 * End-to-end tests drive the real app in a browser against the real local Supabase stack.
 * Requires `npm run db:start`. SMS codes come from the in-memory test sink (tests/support/sms-sink.ts).
 */
const stack = readLocalStack()
const PORT = 5174

export default defineConfig({
  testDir: 'tests/e2e',
  // One worker: the SMS sink listens on a fixed port and GoTrue rate-limits by IP.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    // Mobile-first: the full auth journeys and the phone navigation run on a phone viewport.
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /(auth|shell|groups|members|expenses|ledger|debts|settle-up|receipts|receipt-split|approvals|budgets|insights|inbox|journeys)\.spec\.ts/ },
    // Desktop: sidebar navigation and layout checks, and two members in two browsers (realtime).
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testMatch: /(layout|shell|groups|members|realtime|expenses|ledger|debts|settle-up|receipts|receipt-split|approvals|budgets|insights|inbox|journeys)\.spec\.ts/ },
  ],
  webServer: {
    // --bypass-lock: Vite 8 otherwise refuses to start while `npm run dev` is running for this
    // project. The e2e server is separate on purpose (own port, always the local stack).
    command: `npx vite --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      VITE_SUPABASE_URL: stack.apiUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
      VITE_OTP_EXPIRY_SECONDS: '300',
      VITE_OTP_RESEND_SECONDS: '60',
    },
  },
})
