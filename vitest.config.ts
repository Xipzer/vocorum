import os from 'node:os'
import { defineConfig } from 'vitest/config'

// Test files run at once. Vitest's own default is one per core, and many files here start a hub
// and a browser each: on a shared machine that alone put the load far over the number of cores,
// and tests then fail on waits, not on what they test. A quarter of the cores unless
// VITEST_MAX_WORKERS says otherwise; the same variable bounds every suite of this project.
export const workers = Number(process.env['VITEST_MAX_WORKERS']) || Math.max(2, Math.floor(os.availableParallelism() / 4))

export default defineConfig({
  // A poll waits for something to become so and returns the moment it is: its limit is when to
  // give up, not a measure of speed. Vitest's default second is past on a loaded machine before
  // a page has drawn what was asked for.
  test: { maxWorkers: workers, testTimeout: 30_000, hookTimeout: 30_000, expect: { poll: { timeout: 15_000 } }, include: ['tests/**/*.test.ts'], globalSetup: ['tests/global-setup.ts'], setupFiles: ['tests/offline-setup.ts'] },
})
