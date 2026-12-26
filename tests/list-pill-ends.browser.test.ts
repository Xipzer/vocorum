// The list's NEW pills at both ends, together: the same height and the same middle, inside the list, with rows
// under them and nothing of their own behind them. The two ends were placed by different rules, and a fix to
// one kept missing the other.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TextChannel } from 'discord.js'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const rooms: string[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guildId = f.hub.options.config.guildId
  for (let i = 0; i < 60; i++) await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `room-${String(i).padStart(2, '0')}` })
  const all = await f.hub.twin.prisma.channel.findMany({ where: { type: 0 } })
  rooms.push(...all.filter((c) => c.name?.startsWith('room-')).sort((a, b) => a.name!.localeCompare(b.name!)).map((c) => c.id))
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

let turn = 0
for (const [name, size, touch] of [['phone', { width: 440, height: 956 }, true], ['iPad', { width: 1032, height: 1376 }, true], ['computer', 'desktop', false]] as const) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`${name}, ${theme}: both ends stand alike`, async () => {
    const p = await f.page(size, { theme }, { ios: touch, touch })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
      await p.locator('.sidebar .channel-list').evaluate((e) => { e.scrollTop = (e.scrollHeight - e.clientHeight) / 2 })
      await p.waitForTimeout(700)
      // One room far above and one far below turn unread; each view has its own two.
      for (const id of [rooms[turn]!, rooms.at(-1 - turn)!]) await ((await f.demo.kimaki.client.channels.fetch(id)) as TextChannel).send('new')
      turn++
      await expect.poll(() => p.locator('.list-pill').count(), { timeout: 3000 }).toBe(2)
      await p.waitForTimeout(350)
      const at = await p.evaluate(() => {
        const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
        const end = (s: string) => { const b = box(s); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height, behind: getComputedStyle(document.querySelector(s)!.parentElement!).backgroundColor } }
        return { top: end('.list-pill-dock.top .list-pill'), bottom: end('.list-pill-dock.bottom .list-pill'), list: end('.sidebar .channel-list'), panel: end('.user-panel') }
      })
      expect(at.top.height).toBe(at.bottom.height)
      expect([at.bottom.left, at.bottom.right]).toEqual([at.top.left, at.top.right])
      for (const pill of [at.top, at.bottom]) {
        expect(pill.left).toBeGreaterThanOrEqual(at.list.left)
        expect(pill.right).toBeLessThanOrEqual(at.list.right)
        expect(pill.behind).toBe('rgba(0, 0, 0, 0)')
      }
      expect(at.top.top).toBeGreaterThanOrEqual(at.list.top)
      expect(at.bottom.bottom).toBeLessThanOrEqual(at.panel.top)
    } finally { await p.context().close() }
  }, 30_000)
}

for (const [name, size, touch] of [['phone', { width: 440, height: 956 }, true], ['iPad', { width: 1194, height: 834 }, true], ['computer', 'desktop', false]] as const) {
  test.skipIf(!ready)(`${name}: the row of the chat he opens the app on stands clear of the pill`, async () => {
    const p = await f.page(size, {}, { ios: touch, touch })
    try {
      await ((await f.demo.kimaki.client.channels.fetch(rooms.at(-1)!)) as TextChannel).send('new')
      await f.go(p, `#/c/${rooms[30]}`)
      if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.list-pill-dock.bottom .list-pill[data-phase="in"]').waitFor({ timeout: 5000 })
      await p.waitForTimeout(350)
      const [row, pill] = await p.evaluate((id) => [`.channel-list [data-nav="${id}"]`, '.list-pill-dock.bottom .list-pill'].map((s) => { const b = document.querySelector(s)!.getBoundingClientRect(); return [b.top, b.bottom] as const }), rooms[30]!)
      expect(pill![0] - row![1]).toBeGreaterThanOrEqual(2)
      expect(pill![0] - row![1], 'and no further than it has to').toBeLessThan(60)
    } finally { await p.context().close() }
  }, 30_000)
}

test.skipIf(!ready)('phone: a room that turns unread behind the open chat calls the pill once he is back at the list, not before', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.app > .chat .chat-title').waitFor()
    await p.waitForTimeout(1000)
    await p.evaluate(() => {
      const w = window as unknown as { called: number }
      w.called = 0
      new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n instanceof Element && (n.matches('.list-pill') || n.querySelector('.list-pill'))) w.called++ }).observe(document.body, { subtree: true, childList: true })
    })
    const room = rooms.at(-1 - turn++)!
    await ((await f.demo.kimaki.client.channels.fetch(room)) as TextChannel).send('new')
    await p.locator(`.sidebar .channel.unread[data-nav*="${room}"]`).first().waitFor({ state: 'attached' })
    await p.waitForTimeout(1500)
    expect(await p.evaluate(() => (window as unknown as { called: number }).called), 'behind the chat').toBe(0)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await expect.poll(() => p.locator('.sidebar .list-pill').count(), { timeout: 3000 }).toBe(1)
  } finally { await p.context().close() }
})
