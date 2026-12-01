// Every browser test file: Chromium cut off from the internet, and a test that asked for an outside
// address fails, naming it (keepBrowsersOffline in helpers.ts).
import { afterAll, afterEach, beforeAll, expect } from 'vitest'

let take: (() => string[]) | undefined

beforeAll(async () => {
  if (!expect.getState().testPath?.includes('.browser.')) return
  const helpers = await import('./helpers.ts')
  await helpers.keepBrowsersOffline()
  take = helpers.takeOutside
})

const check = () => {
  const urls = [...new Set(take?.() ?? [])]
  if (urls.length) throw new Error(`Asked for outside addresses (blocked; stub them or declare them with expectOutside):\n${urls.join('\n')}`)
}
afterEach(check)
afterAll(check)
