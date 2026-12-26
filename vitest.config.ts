import os from 'node:os'
import { defineConfig } from 'vitest/config'
import { ownTmp } from './tests/run-tmp.ts'

ownTmp()

// WebKit on Linux draws with Mesa's software renderer, which starts a thread per core for every page: with one, a page
// that moves draws the same frames for half the processor time, and the load no longer counts hundreds of them.
process.env['LP_NUM_THREADS'] ??= '1'

// Test files run at once. Vitest's own default is one per core, and many files here start a hub
// and a browser each: on a shared machine that alone put the load far over the number of cores,
// and tests then fail on waits, not on what they test. A quarter of the cores unless
// VITEST_MAX_WORKERS says otherwise; the same variable bounds every suite of this project.
export const workers = Number(process.env['VITEST_MAX_WORKERS']) || Math.max(2, Math.floor(os.availableParallelism() / 4))

// A page's stand-in for a hub's answer that was still reading when its test closed the page. Every test had
// passed; a step that is awaited in a test still fails there.
export const onUnhandledError = (error: { message?: string }) =>
  /(Response has been disposed|Request context disposed|Target page, context or browser has been closed)/.test(error.message ?? '') ? false : undefined

// A poll waits for something to become so and returns the moment it is: its limit is when to
// give up, not a measure of speed. Vitest's default second is past on a loaded machine before
// a page has drawn what was asked for.
export const poll = { timeout: 15_000 }

export default defineConfig({
  test: { onUnhandledError, maxWorkers: workers, testTimeout: 30_000, hookTimeout: 90_000, expect: { poll }, include: ['tests/**/*.test.ts'], globalSetup: ['tests/global-setup.ts'], setupFiles: ['tests/offline-setup.ts'] },
})
