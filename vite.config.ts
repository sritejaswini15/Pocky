/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { ocrAssetsPlugin } from './scripts/ocr-assets-plugin.ts'

export default defineConfig({
  // Receipt OCR's worker, WebAssembly and model, served from Pocky's own origin.
  plugins: [react(), tailwindcss(), ocrAssetsPlugin()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    // The prototype lives in prototype/index.html as a design reference; only the app is built.
    rollupOptions: { input: 'index.html' },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}', 'supabase/functions/**/*.test.ts'],
          setupFiles: ['./tests/support/setup-unit.ts'],
          restoreMocks: true,
          // jsdom page tests (full router + ~245-country select, long form journeys) can take well over
          // 5 s when the whole suite runs in parallel.
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          // Tests share one local Supabase stack and one SMS sink port: run files one at a time.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: {
          // Real Tesseract on the receipt photos in tests/fixtures/receipts, on this machine.
          name: 'ocr',
          environment: 'node',
          include: ['tests/ocr/**/*.test.ts'],
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
})
