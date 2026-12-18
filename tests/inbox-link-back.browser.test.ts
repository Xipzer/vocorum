// A link that opens the Inbox (#/inbox, #/requests/<id>) leaves no Back step of its own: on a phone the
// first Back closes the Inbox, and the next goes to the channel behind, also after two links in a row.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const at = (p: Page) => new URL(p.url()).hash
const go = (p: Page, hash: string) => p.evaluate(h => { location.hash = h }, hash)

for (const links of [['#/inbox'], ['#/requests/0123456789ab'], ['#/inbox', '#/requests/0123456789ab']] as const) {
  test.skipIf(!ready)(`phone, ${links.join(' then ')}: Back closes the Inbox, the next Back reaches the channel behind`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const behind = `#/c/${f.demo.website.id}`, here = `#/c/${f.demo.kimaki.id}`
      await f.go(p, behind)
      await go(p, here)
      await p.waitForFunction(h => location.hash === h, here)
      await p.locator('.chat-header').waitFor()
      await p.waitForTimeout(400)
      const inbox = p.locator('.inbox-panel')
      for (const link of links) {
        await go(p, link)
        await inbox.waitFor()
        await p.waitForTimeout(300)
      }
      await p.goBack()
      await inbox.waitFor({ state: 'detached' })
      expect(at(p)).toBe(here)
      await p.goBack()
      await expect.poll(() => at(p)).toBe(behind)
    } finally { await p.context().close() }
  }, 40_000)
}
