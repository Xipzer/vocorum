// Every browser test file: Chromium cut off from the internet, and a test that asked for an outside
// address fails, naming it (keepBrowsersOffline in helpers.ts).
import { afterAll, afterEach, beforeAll, expect } from 'vitest'

// Hubs in tests never fetch a link preview from the internet (link-previews.ts).
process.env['VOCORUM_PREVIEW_FETCH'] = 'off'
// Nor do they read this machine's systemd units: a test that wants services names its own stand-in.
process.env['VOCORUM_SYSTEMCTL'] ??= '/bin/false'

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
