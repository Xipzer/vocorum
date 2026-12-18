// The Inbox comes back on the tab it was left on (tab-memory.ts), unless it was opened for something:
// a request link opens it where requests wait (For you), and #/inbox opens Mentions.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [link, tab] of [['#/requests/0123456789ab', 'For you'], ['#/inbox', 'Mentions']] as const) test.skipIf(!ready)(`${link} opens the Inbox on ${tab}, whatever tab it was left on`, async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const selected = () => p.locator('.inbox-tabs [role=tab][aria-selected=true]').innerText()
    await p.keyboard.press('Control+i')
    await p.getByRole('tab', { name: /^Bookmarks/ }).click()
    await expect.poll(selected).toMatch(/^Bookmarks/)
    await p.keyboard.press('Escape')
    await p.locator('.inbox-tabs').waitFor({ state: 'detached' })
    await p.keyboard.press('Control+i')
    await expect.poll(selected).toMatch(/^Bookmarks/)
    await p.keyboard.press('Escape')
    await p.locator('.inbox-tabs').waitFor({ state: 'detached' })
    await p.evaluate(hash => { location.hash = hash }, link)
    await expect.poll(selected).toMatch(new RegExp(`^${tab}`))
  } finally { await p.context().close() }
}, 30_000)
