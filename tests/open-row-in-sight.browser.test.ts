// A chat opened from somewhere else than its row (a link, a search, a notice, another chat) has its row in the part of
// the list that is really in sight: not past its end and not behind the user panel that floats over its foot. One that
// is in sight already moves nothing. Needs `pnpm build:web` and a Playwright browser.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
let f: Awaited<ReturnType<typeof startFold>>
const rooms: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const { guildId } = f.hub.options.config
  const parentId = (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: f.demo.kimaki.id } })).parentId
  for (let i = 0; i < 45; i++) rooms.push((await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `room-${String(i).padStart(2, '0')}`, parentId })).id)
}, 120_000)
afterAll(() => f?.stop())

const place = (p: Page, id: string) => p.evaluate((id) => {
  const list = document.querySelector<HTMLElement>('.sidebar .channel-list')!, el = list.querySelector<HTMLElement>(`[data-nav="${id}"]`)!
  const r = el.getBoundingClientRect(), panel = document.querySelector('.sidebar > .user-panel')!.getBoundingClientRect(), x = r.x + r.width / 2
  return { top: list.scrollTop, clear: r.bottom <= panel.top + 1, pressed: [r.top + 3, r.bottom - 3].every((y) => el.contains(document.elementFromPoint(x, y))) }
}, id)

for (const [name, size, touch] of [['a computer', { width: 1440, height: 900 }, false], ['an iPad', { width: 1376, height: 1032 }, true], ['an iPad, tall', { width: 1032, height: 1376 }, true], ['a phone', { width: 402, height: 874 }, true]] as const)
  check(`${name}: the row of a chat opened from elsewhere is in sight in the list, clear of the user panel`, async () => {
    const p = await f.page(size, {}, { touch, ios: touch })
    const phone = name === 'a phone'
    const open = async (id: string) => {
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
      await expect.poll(() => p.locator(`.channel-list [data-nav="${id}"]`).first().getAttribute('aria-current')).toBe('page')
      if (phone) await p.locator('.app > .chat .chat-header .menu').tap()
      await p.waitForTimeout(500)
    }
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.locator('.app > .chat .chat-header .menu').tap()
      await p.locator(`.channel-list [data-nav="${rooms[0]}"]`).waitFor()
      const at0 = await place(p, f.demo.kimaki.id)
      expect(at0).toEqual({ top: 0, clear: true, pressed: true })
      // Far past the end, then one whose neighbour is there, then back at the start.
      for (const id of [rooms[44]!, rooms[20]!]) {
        await open(id)
        expect(await place(p, id), id === rooms[44] ? 'the last' : 'one in the middle').toMatchObject({ clear: true, pressed: true })
      }
      const middle = (await place(p, rooms[20]!)).top
      expect(middle).toBeGreaterThan(0)
      // The one beside it is in sight: the list stays.
      await open(rooms[21]!)
      expect(await place(p, rooms[21]!)).toEqual({ top: middle, clear: true, pressed: true })
      await open(f.demo.kimaki.id)
      expect(await place(p, f.demo.kimaki.id)).toMatchObject({ clear: true, pressed: true })
      // Opened on the link itself, as a notice does.
      await f.go(p, `#/c/${rooms[40]}`)
      if (phone) await p.locator('.app > .chat .chat-header .menu').tap()
      await expect.poll(() => place(p, rooms[40]!)).toMatchObject({ clear: true, pressed: true })
    } finally { await p.context().close() }
  }, 90_000)
