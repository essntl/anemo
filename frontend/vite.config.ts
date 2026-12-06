/// <reference types="vitest/config" />
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the Vite server proxies /api to the FastAPI backend.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Bundle initial-entry static dependencies (including statically imported
            // lucide-react icons that lucide-react/dynamic would otherwise split into
            // 100+ tiny chunks) into two chunks so cold loads don't fire 160+ parallel
            // modulepreload requests through the service worker. Lazy routes and heavy
            // libraries (mermaid, katex, editors, calendar, locales) stay untouched.
            {
              name: 'vendor',
              test: /node_modules/,
              tags: ['$initial'],
              priority: 20,
            },
            {
              name: 'app-common',
              tags: ['$initial'],
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // `npm run coverage`: every source file counts, not only the ones a test imports.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/api/schema.d.ts', 'src/test/**'],
      reporter: ['text-summary', 'json-summary'],
    },
  },
})
