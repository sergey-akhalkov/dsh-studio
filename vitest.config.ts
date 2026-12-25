import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'scripts/test/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: true,
    // The git-backed suites run real git worktrees and a few cases are
    // naturally heavy on Windows; keep generous per-test bounds so a busy host
    // does not turn a passing suite into a timing failure.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // The composed and real-timer suites occasionally miss their own window on
    // the 4-core runner while each case passes on a rerun; bounded retries
    // absorb scheduler misses without hiding a deterministic failure.
    retry: 3,
    // CI runs on a 4-core runner; an uncapped pool on a many-core machine
    // oversubscribes the disk and the git-backed suites miss the 20 s timeout.
    maxWorkers: 4,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: process.env.CI ? { junit: '.tmp/junit.xml' } : undefined,
  },
})
