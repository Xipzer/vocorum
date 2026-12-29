// A request to change the hub ends after a day. One that came and went while he was away was in no list as he came back.
import { expect, test } from 'vitest'
import { behaviour, ready, shots, startFold } from './fold-kit.ts'

const DAY = 86_400_000
test.skipIf(!ready || !behaviour)('a request that ran out while he was away stands in his Inbox until he puts it away', async () => {
  const f = await startFold()
  try {
    const { db } = f.hub.store, today = Math.floor(Date.now() / DAY)
    await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.demo.website.guildId}/invites`, body: { username: 'robin' }, reason: 'She wants to follow the garden plans', origin: 'Garden plans' })
    await db.execute({ sql: 'UPDATE change_requests SET created_at = ?, expires_at = ?', args: [Date.now() - 5 * DAY, Date.now() - 4 * DAY] })
    await db.execute('DELETE FROM days_there')
    for (const day of [today - 8, today]) await db.execute({ sql: 'INSERT INTO days_there (day) VALUES (?)', args: [day] })
    await f.hub.daysThere.start()
    for (const size of ['desktop', 'phone'] as const) {
      const p = await f.page(size, {}, size === 'phone' ? { touch: true } : undefined)
      if (size === 'phone') await f.go(p, '#/inbox')
      else {
        await f.go(p, `#/c/${f.demo.website.id}`)
        await p.keyboard.press('Control+i')
        await p.locator('.inbox-panel').getByRole('tab', { name: /^For you/ }).click()
      }
      const card = p.locator('.request-card', { hasText: 'robin' })
      await card.getByText(/Expired on /).waitFor()
      await p.waitForTimeout(600)
      await p.screenshot({ path: `${shots}/request-missed-${size}.png` })
      expect(await card.getByRole('button', { name: /Approve|Deny/ }).count()).toBe(0)
      if (size === 'phone') {
        await card.getByRole('button', { name: 'Dismiss' }).tap()
        await card.waitFor({ state: 'detached' })
        await p.reload()
        await f.go(p, `#/c/${f.demo.website.id}`)
        await p.evaluate(() => { location.hash = '#/inbox' })
        await p.locator('.notifications').waitFor()
        await p.waitForTimeout(1000)
        expect(await card.count()).toBe(0)
      }
      await p.context().close()
    }
  } finally { await f.stop() }
}, 120_000)
