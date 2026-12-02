import { defineConfig } from 'vitest/config'

export default defineConfig({
  // A poll waits for something to become so and returns the moment it is: its limit is when to
  // give up, not a measure of speed. Vitest's default second is past on a loaded machine before
  // a page has drawn what was asked for.
  test: { testTimeout: 30_000, hookTimeout: 30_000, expect: { poll: { timeout: 15_000 } }, include: ['tests/**/*.test.ts'], globalSetup: ['tests/global-setup.ts'], setupFiles: ['tests/offline-setup.ts'] },
})
