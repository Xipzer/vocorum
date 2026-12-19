// A direct message's header, as Discord's: the person's picture with their status on it, beside the
// name. On an iPhone the picture is 32 (his crawl 2130/021), on a computer 24. The status is the
// one the Messages list shows on that person's row: one rule for both.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { pairedDevice } from './helpers.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let dm = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'dm-maker')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'The latch is ordered.' } })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const head = async (p: Page) => {
  const avatar = p.locator('.chat-header .title-avatar')
  await avatar.locator('.avatar').waitFor()
  const size = () => avatar.locator('.avatar').evaluate((el) => Math.round(el.getBoundingClientRect().width))
  // WebKit can measure the picture before the chat's first layout has given it its box.
  await expect.poll(size).toBeGreaterThan(0)
  const status = await avatar.locator('.presence').getAttribute('class')
  return { size: await size(), status }
}

for (const [name, size, at] of [['a phone', { width: 390, height: 844 }, 32], ['a computer', 'desktop', 24]] as const)
  test.skipIf(!behaviour)(`${name}: a DM's header shows the picture at ${at} with the status the list shows`, async () => {
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${dm}`)
      const shown = await head(p)
      expect(shown.size).toBe(at)
      const row = p.locator('.dm-list .dm-row', { hasText: 'robin' }).locator('.presence')
      if (!(await row.count())) {
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await p.locator('.rail-item[aria-label="Direct messages"]').first().tap()
      }
      expect(shown.status).toBe(await row.getAttribute('class'))
    } finally { await p.context().close() }
  }, 90_000)
