// The list's NEW pills at both ends, together: the same height and the same middle, inside the list, with rows
// under them and nothing of their own behind them. The two ends were placed by different rules, and a fix to
// one kept missing the other.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TextChannel } from 'discord.js'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { PILL_NEAR_PX } from '../web/src/list-pill.ts'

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

for (const [name, size, touch] of [['phone', { width: 440, height: 956 }, true], ['iPad', { width: 1194, height: 834 }, true], ['computer', 'desktop', false]] as const) {
  test.skipIf(!ready)(`${name}: a press on its way to a row as the pill comes up over it reaches the row`, async () => {
    const p = await f.page(size, {}, { ios: touch, touch })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
      await p.locator('.sidebar .channel-list').evaluate((e) => { e.scrollTop = 0 })
      await p.waitForTimeout(3700)
      const under = p.evaluate(() => new Promise<Array<{ after: number; what: string }>>((resolve) => {
        const said: Array<{ after: number; what: string }> = []
        let since = 0
        const look = () => {
          const pill = document.querySelector('.list-pill-dock.bottom .list-pill')
          if (pill) {
            since ||= performance.now()
            const box = pill.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            said.push({ after: performance.now() - since, what: hit?.closest('.list-pill') ? 'pill' : hit?.closest('.channel-list') ? 'list' : hit?.className ?? '' })
            if (performance.now() - since > 700) return resolve(said)
          }
          requestAnimationFrame(look)
        }
        look()
      }))
      await ((await f.demo.kimaki.client.channels.fetch(rooms.at(-1 - turn++)!)) as TextChannel).send('new')
      const all = await under
      // The springs overshoot, and a computer's comes from behind the account bar.
      const early = all.filter((one) => one.after > 60 && one.after < 250), late = all.filter((one) => one.after > 450)
      expect(early.length).toBeGreaterThan(0)
      expect([...new Set(early.map((one) => one.what))]).toEqual(['list'])
      expect([...new Set(late.map((one) => one.what))]).toEqual(['pill'])
    } finally { await p.context().close() }
  }, 30_000)
}

for (const [name, size, touch] of [['phone', { width: 440, height: 956 }, true], ['iPad', { width: 1194, height: 834 }, true], ['computer', 'desktop', false]] as const) {
  test.skipIf(!ready)(`${name}: a pill goes with the server whose list called it`, async () => {
    const garden = await f.hub.store.addGuild(`Garden ${name}`)
    await f.hub.reload()
    await f.hub.twin.simulateChannelCreate({ guildId: garden.id, name: 'beds' })
    const p = await f.page(size, {}, { ios: touch, touch })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
      await p.locator('.sidebar .channel-list').evaluate((e) => { e.scrollTop = (e.scrollHeight - e.clientHeight) / 2 })
      await p.waitForTimeout(3700)
      for (const id of [rooms[turn]!, rooms.at(-1 - turn)!]) await ((await f.demo.kimaki.client.channels.fetch(id)) as TextChannel).send('new')
      turn++
      await expect.poll(() => p.locator('.list-pill').count(), { timeout: 3000 }).toBe(2)
      const over = p.evaluate((called) => new Promise<number>((resolve) => {
        let frames = 0, since = 0
        const look = () => {
          if (document.querySelector('.side-title-pill')?.textContent?.includes(called)) {
            since ||= performance.now()
            if (document.querySelector('.list-pill')) frames++
            if (performance.now() - since > 600) return resolve(frames)
          }
          requestAnimationFrame(look)
        }
        look()
      }), garden.name)
      await p.locator(`.rail .rail-item[title="${garden.name}"]`).click()
      expect(await over).toBe(0)
    } finally { await p.context().close() }
  }, 30_000)
}

// A finger's flicks follow one another, so the list rests only at its very top: the pill stood there until then, a
// thousand px past the row it told of, with nothing new to see.
for (const [name, size] of [['phone', { width: 440, height: 956 }], ['iPad', { width: 1032, height: 1376 }]] as const) for (const edge of ['top', 'bottom'] as const) {
  test.skipIf(!ready)(`${name}: on the way to the rows the pill at the ${edge} tells of, it goes as the last of them comes into view`, async () => {
    const p = await f.page(size, {}, { ios: true, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      const list = p.locator('.sidebar .channel-list')
      await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
      await list.evaluate((e, edge) => { e.scrollTop = edge === 'top' ? e.scrollHeight : 0 }, edge)
      await p.waitForTimeout(3800)
      const room = rooms[edge === 'top' ? 24 + turn % 3 : 34 - turn % 3]!
      turn++
      // Under way from the frame the pill comes in: it stands three seconds, and a slow machine takes one to tell of it.
      const walk = list.evaluate(async (el, [edge, near]) => {
        const dock = document.querySelector(`.list-pill-dock.${edge}`)!
        const frame = () => new Promise((r) => requestAnimationFrame(r))
        while (!dock.querySelector('.list-pill[data-phase="in"]')) await frame()
        // The other tests' rooms are unread as well.
        const unread = [...el.querySelectorAll('.channel.unread')], row = edge === 'top' ? unread[0]! : unread.at(-1)!
        // Without a rest, to the list's end, and there before the pill's own time is up, however slow the machine draws.
        const long = el.scrollHeight - el.clientHeight
        let then = performance.now(), after = 0
        for (let last = -1; last !== el.scrollTop;) {
          last = el.scrollTop
          await frame()
          const now = performance.now(), by = Math.max(24, (long * (now - then)) / 1200)
          then = now
          const box = el.getBoundingClientRect(), at = row.getBoundingClientRect()
          const come = edge === 'top' ? at.bottom > box.top - near : at.top < box.bottom + near
          if (come) after++
          if (!dock.querySelector('.list-pill[data-phase="in"]')) return { come, after }
          el.scrollTop += edge === 'top' ? -by : by
        }
        return 'only at the end'
      }, [edge, PILL_NEAR_PX + 1] as const)
      await ((await f.demo.kimaki.client.channels.fetch(room)) as TextChannel).send('new')
      const gone = await walk
      expect(gone).toMatchObject({ come: true })
      expect((gone as { after: number }).after, 'frames with the row in view and the pill still there').toBeLessThanOrEqual(edge === 'top' ? 6 : 12)
    } finally { await p.context().close() }
  }, 40_000)
}

test.skipIf(!ready)('phone: a mention has the @ before NEW, anything else the arrow to where it lies', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar .channel-list').evaluate((e) => { e.scrollTop = (e.scrollHeight - e.clientHeight) / 2 })
    await p.waitForTimeout(3800)
    const send = async (room: string, words: string) => { await ((await f.demo.kimaki.client.channels.fetch(room)) as TextChannel).send(words) }
    await send(rooms[turn]!, `<@${f.owner}> look`)
    await send(rooms.at(-1 - turn)!, 'new')
    turn++
    const mark = (kind: string) => p.locator(`.list-pill.${kind} .pill-short`).evaluate((el) => ({ words: el.textContent, up: !!el.querySelector('.up'), drawn: el.querySelector('svg')!.innerHTML }))
    await p.locator('.list-pill.mentions').waitFor()
    const red = await mark('mentions')
    expect([red.words, red.up]).toEqual(['NEW', false])
    await p.locator('.list-pill.unreads').waitFor()
    expect((await mark('unreads')).drawn).not.toBe(red.drawn)
  } finally { await p.context().close() }
}, 40_000)

test.skipIf(!ready)('phone: an unread row in a fold that is shut calls no pill, and calls it once the fold opens', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const list = p.locator('.sidebar .channel-list')
    await list.evaluate((e) => { e.scrollTop = e.scrollHeight })
    await p.waitForTimeout(3800)
    const room = rooms[20 + turn % 3]!
    turn++
    const row = p.locator(`.sidebar .channel-list [data-nav="${room}"]`)
    // As the rows of linked sessions are while their fold closes over them.
    await row.evaluate((el) => { el.parentElement!.inert = true })
    await ((await f.demo.kimaki.client.channels.fetch(room)) as TextChannel).send('new')
    await expect.poll(() => row.evaluate((el) => el.classList.contains('unread'))).toBe(true)
    await p.waitForTimeout(800)
    expect(await p.locator('.list-pill-dock.top .list-pill').count(), 'in the shut fold').toBe(0)
    await row.evaluate((el) => { el.parentElement!.inert = false })
    await p.locator('.list-pill-dock.top .list-pill').waitFor({ timeout: 3000 })
  } finally { await p.context().close() }
}, 40_000)
