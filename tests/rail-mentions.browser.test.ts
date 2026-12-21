import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const sizes = { phone: [440, 956], portrait: [1032, 1376], landscape: [1376, 1032], desktop: [1440, 900] } as const
for (const [device, [width, height]] of Object.entries(sizes))
  test.skipIf(!behaviour)(`${device}: unread pips, mention counts and rail spacing`, async () => {
    const touch = device !== 'desktop'
    const p = await f.page({ width, height }, { theme: device === 'portrait' ? 'vocorum' : 'dark' }, { touch, ios: touch })
    try {
      const counts = [0, 1, 47, 121]
      const guilds = counts.map((n, i) => ({ id: String(23000 + i), name: `Room ${n}`, icon: null }))
      const channels = guilds.map((g, i) => ({ id: String(24000 + i), guild_id: g.id, type: 0, name: 'lobby', last_message_id: '90000' }))
      await rewriteState(p, s => ({
        ...s, guilds: [...(s.guilds ?? []), ...guilds], channels: [...s.channels, ...channels],
        read: { ...s.read, ...Object.fromEntries(channels.map(c => [c.id, '1'])) },
        mentions: Object.fromEntries(channels.map((c, i) => [c.id, counts[i]])),
      }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (device === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      const rows = p.locator('.rail-item.unread[aria-label^="Room "]')
      await rows.last().waitFor()
      const metrics = await rows.evaluateAll(all => all.map(el => {
        const tile = el.querySelector('.rail-guild')!.getBoundingClientRect()
        const badge = el.querySelector('.rail-badge')
        const b = badge?.getBoundingClientRect()
        const pip = el.querySelector('.rail-pip')!.getBoundingClientRect()
        return {
          count: badge?.textContent ?? '', label: el.getAttribute('aria-label'),
          width: tile.width, height: tile.height, y: tile.y, separate: pip.height > 0 && pip.right < tile.left,
          flush: !b || (b.bottom === tile.bottom && b.right === tile.right && b.left >= tile.left),
          hit: !b || el.contains(document.elementFromPoint(b.right - 5, b.bottom - 5)),
        }
      }))
      expect(metrics.map(m => m.count)).toEqual(['', '1', '47', '99+'])
      expect(metrics.at(-1)!.label).toContain('121 mentions')
      expect(metrics.every(m => m.separate && m.hit)).toBe(true)
      const size = touch ? 48 : 40
      expect(metrics.every(m => m.width === size && m.height === size)).toBe(true)
      expect(metrics.map(m => m.y - metrics[0]!.y)).toEqual(touch ? [0, 60, 120, 180] : [0, 48, 96, 144])
      if (touch) expect(metrics.every(m => m.flush)).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
