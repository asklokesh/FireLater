import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'happy-dom', // Use happy-dom instead of jsdom for better ESM support
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html'],
      // Every source file counts, including files no test imports.
      include: ['src/**/*.{ts,tsx}'],
      // The gate: `npm run test:coverage` fails when any metric drops below 80%.
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
      exclude: [
        'node_modules/',
        'src/test/',
        '**/*.config.*',
        '**/*.d.ts',
        '**/types/*',
      ],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
