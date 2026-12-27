import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Suites that migrate or write a real PostgreSQL. They skip themselves unless
 * their connection variables are set, and run one file at a time: in parallel
 * their migrations exhaust a default server's lock table.
 */
const DATABASE_SUITES = [
  'tests/**/*.db.test.ts',
  'tests/integration/{oncall-alerts,sla-business-hours,request-approval-race,ticket-notifications}.test.ts',
  'tests/unit/{asset-batch-loading,asset-batch-queries,performance-indexes}.test.ts',
];

/**
 * Database suites built on tests/helpers/stack.ts. Each has a database and a
 * Redis database of its own, so they can run side by side.
 */
const ISOLATED_SUITES = [
  'tests/{contract,security}/**/*.db.test.ts',
  'tests/integration/{routes-coverage,governance-coverage}/*.db.test.ts',
  'tests/integration/{service-workflows,fresh-install}.db.test.ts',
];

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Three projects, run in this order, so that only what must run alone does.
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: [...configDefaults.exclude, 'dist/**', ...DATABASE_SUITES, ...ISOLATED_SUITES],
          benchmark: { include: [] },
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'database',
          include: DATABASE_SUITES,
          exclude: [...configDefaults.exclude, ...ISOLATED_SUITES],
          benchmark: { include: [] },
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'isolated',
          include: ISOLATED_SUITES,
          // Few enough for a default PostgreSQL and Redis; each needs its own connections and locks.
          maxWorkers: 4,
          sequence: { groupOrder: 2 },
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html'],
      // Every source file counts, including files no test imports.
      include: ['src/**/*.ts'],
      // The gate. It needs the database suites: run `python3 scripts/test-local.py coverage`.
      thresholds: { statements: 80, branches: 80, functions: 80, lines: 80 },
      exclude: [
        'node_modules',
        'dist',
        '**/*.d.ts',
        '**/*.test.ts',
        'src/migrations/**',
        'src/types/**',
      ],
    },
    testTimeout: 30000,
    hookTimeout: 30000,
    setupFiles: ['./tests/setup.ts'],
  },
});
