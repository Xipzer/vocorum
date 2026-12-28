// Where more of a list is on its way: outlines, or in a room with nothing in it the V: grey, with the launch's whole
// animation (it draws itself, then turns). It is part of that room: over no row and no outline, up or down, not for one frame.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, room = ''
const ids: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour book' })
  room = thread.id
  for (let i = 0; i < 230; i++) ids.push((await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill\nWind from the west, the outer gate is open.`)).id)
  await (await thread.messages.fetch(ids.at(-1)!)).react('⚓')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Look = { over: string[]; seen: number; outlines: number; drawn: number[]; turned: number[]; colour: string; quiet: string }
/** Looks at every frame, as the list stands when it is painted: what the V lies over, and how much of it is drawn. */
const watch = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { look: Look & { end: boolean } }
  w.look = { over: [], seen: 0, outlines: 0, drawn: [], turned: [], colour: '', quiet: '', end: false }
  const channel = new MessageChannel()
  let since = 0
  const see = () => {
    const pane = document.querySelector('.app > .chat .chat-history')?.getBoundingClientRect()
    if (pane && [...document.querySelectorAll('.chat-history .skeleton-message')].some((o) => { const b = o.getBoundingClientRect(); return b.bottom > pane.top && b.top < pane.bottom })) w.look.outlines++
    const marks = [...document.querySelectorAll<HTMLElement>('.fetching-mark')].filter((m) => m.offsetParent && getComputedStyle(m).visibility === 'visible')
    const drawn = marks.filter((m) => m.checkVisibility({ opacityProperty: true }))
    if (!drawn.length) { since = 0; return }
    w.look.seen++
    const mark = drawn[0]!.querySelector('.mark')!, { transform } = getComputedStyle(mark)
    // Each arm lies in a window that goes along it: so much of the two is still to come.
    if (!since) { since = performance.now(); w.look.drawn.push([...mark.querySelectorAll('.mark-arm')].filter((arm) => parseFloat(getComputedStyle(arm).translate)).length) }
    w.look.colour = getComputedStyle(mark.querySelector('.mark-v')!).stroke
    if (transform !== 'none' && !/^matrix\(1, 0, 0, 1, 0, 0\)$/.test(transform)) w.look.turned.push(performance.now() - since)
    for (const m of drawn) {
      const a = m.getBoundingClientRect()
      const own = m.closest('.chat-history, .reactions-users, .attach-grid') ?? document
      for (const row of own.querySelectorAll('[id^="m-"], .skeleton-message, .day-divider, .new-divider, .not-loaded, .reactions-user, .attach-tile')) {
        const b = row.getBoundingClientRect()
        const deep = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top), wide = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        if (deep > 0.5 && wide > 0.5) { w.look.over.push(`${row.id || row.className} by ${Math.round(deep)}`); break }
      }
    }
  }
  // After the frame's own work: observers and what they wrote are in it.
  channel.port1.onmessage = see
  const tick = () => { channel.port2.postMessage(0); if (!w.look.end) requestAnimationFrame(tick) }
  tick()
})
const looked = (p: Page) => p.evaluate(() => { const w = window as unknown as { look: Look & { end: boolean } }; w.look.end = true; return w.look })
/** His fling: a step in every frame, `ms` long, or until the room of a gap fills what he sees. */
const fling = (p: Page, by: number, ms: number) => p.locator('.app > .chat .chat-history').evaluate((el, { by, ms }) => new Promise<void>((done) => {
  const start = performance.now()
  const step = () => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true }))
    el.scrollTop += by
    const view = el.getBoundingClientRect(), middle = (view.top + view.bottom) / 2
    const there = [...el.querySelectorAll('.history-gap')].some((g) => { const r = g.getBoundingClientRect(); return r.top < middle - 60 && r.bottom > middle + 60 })
    if (performance.now() - start < ms && !there) requestAnimationFrame(step)
    else done()
  }
  step()
}), { by, ms })

const SIZES = { iPhone: { width: 393, height: 852 }, iPad: { width: 1376, height: 1032 } } as const
const OLDER = /\/messages\?.*(before|after)=/
for (const [name, size] of Object.entries(SIZES)) {
  for (const [how, ms] of [['quick', 260], ['slow', 1100]] as const) for (const way of ['up to the oldest message', 'down over a gap', 'up over a gap'] as const) for (const by of [260, 40])
    test.skipIf(!behaviour)(`${name}: ${way}, ${by === 40 ? 'slowly' : 'in a fast fling'}, ${how} answers: the V lies over no row and no outline in any frame`, async () => {
      const p = await f.page(size, {}, { touch: true, ios: true }), gap = way !== 'up to the oldest message'
      try {
        const far = ids[way === 'up over a gap' ? 225 : 2]!
        let held = false
        await p.route(OLDER, async (r) => { await new Promise((d) => setTimeout(d, held ? ms : 0)); await r.continue().catch(() => {}) })
        await f.go(p, `#/c/${room}`)
        const list = p.locator('.app > .chat .chat-history')
        await list.locator(`#m-${ids.at(-1)}`).waitFor()
        if (gap) {
          await p.evaluate((h) => { location.hash = h }, `#/c/${room}/${ids[2]}`)
          await list.locator('[data-gap]').first().waitFor({ state: 'attached' })
          await p.waitForTimeout(900)
          held = true
          // From the newest side: there at once, as his thumb on the bar takes him.
          if (way === 'up over a gap') await list.evaluate((el, id) => { document.getElementById(`m-${id}`)?.scrollIntoView({ block: 'end' }); el.dispatchEvent(new Event('scroll')) }, far)
        } else held = true
        await watch(p)
        const step = way === 'down over a gap' ? by : -by
        for (let i = 0; i < 2; i++) { await fling(p, step, by === 40 ? 3500 : 2000); await p.waitForTimeout(ms + 400) }
        const look = await looked(p)
        expect(look.over).toEqual([])
        // Slowly, the pages read ahead can be in before he gets there.
        if (how === 'slow' && by === 260) expect(look.outlines, 'frames with messages still to come in his view').toBeGreaterThan(5)
      } finally { await p.context().close() }
    }, 90_000)
}

test.skipIf(!behaviour)('the V under who reacted lies over nobody, and has the menus\' grey', async () => {
  const p = await f.page('desktop')
  try {
    const people = (n: number) => Array.from({ length: 100 }, (_, i) => ({ id: String(900000000000000000n + BigInt(n * 100 + i)), username: `sailor${n * 100 + i}`, avatar: null }))
    await p.route(/\/messages\?/, async (r) => {
      const res = await r.fetch(), body = await res.json()
      for (const m of body.messages ?? []) for (const x of m.reactions_summary ?? []) x.count = 300
      await r.fulfill({ response: res, json: body })
    })
    let asked = 0
    await p.route(/\/reactions\//, async (r) => { const n = asked++; if (n) await new Promise((d) => setTimeout(d, 900)); await r.fulfill({ json: people(n) }) })
    await f.go(p, `#/c/${room}`)
    const pill = p.locator(`#m-${ids.at(-1)} .reaction`).first()
    await pill.waitFor()
    await p.locator(`#m-${ids.at(-1)}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reactions', exact: true }).click()
    const users = p.locator('.reactions-users')
    await users.locator('.reactions-user').nth(50).waitFor({ state: 'attached' })
    await p.waitForTimeout(500)
    await watch(p)
    for (let i = 0; i < 40; i++) { await users.evaluate((el) => { el.scrollTop += 400 }); await p.waitForTimeout(60) }
    await expect.poll(() => users.locator('.reactions-user').count()).toBe(300)
    await p.waitForTimeout(300)
    const look = await looked(p)
    expect(look.over).toEqual([])
    expect(look.seen).toBeGreaterThan(5)
    expect(Math.min(...look.drawn), 'arms of the V still to draw as he first sees it').toBeGreaterThan(0)
    expect(Math.min(...look.turned, 9999), 'ms until it turns').toBeGreaterThan(450)
    expect(look.colour).toBe(await p.evaluate(() => { const e = document.createElement('i'); e.style.color = 'var(--text-muted)'; document.querySelector('.chat')!.append(e); const c = getComputedStyle(e).color; e.remove(); return c }))
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('iPhone: the V under the recent photos lies over none of them', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick'] })
  try {
    await p.addInitScript(`(() => {
      const base = window.__TAURI_INTERNALS__.invoke
      const all = Array.from({ length: 200 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1765500000000 - i * 600000, name: 'IMG_' + i + '.jpg' }))
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (!cmd.startsWith('photos_')) return base(cmd, args)
        if (cmd === 'photos_status' || cmd === 'photos_request') return 'granted'
        if (cmd !== 'photos_recent') return base(cmd, args)
        await new Promise((r) => setTimeout(r, args.before === undefined ? 100 : 900))
        return all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit)
      }
    })()`)
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await p.context().route('**/app/photos/thumb/**', (r) => r.fulfill({ contentType: 'image/png', body: pixel }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer .icon-button.attach').tap()
    const tiles = p.locator('.attach-tile:has(img)')
    await tiles.nth(50).waitFor({ state: 'attached' })
    await p.waitForTimeout(500)
    await watch(p)
    const grid = p.locator('.attach-grid')
    // At its full height, as a finger raises it: at half of it the foot of the list is under the screen.
    await p.addStyleTag({ content: '.attach-sheet { transform: none !important; translate: none !important; }' })
    for (let i = 0; i < 60; i++) {
      await grid.evaluate((el) => { let list: Element | null = el; while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement; if (list) list.scrollTop += 400 })
      await p.waitForTimeout(60)
    }
    await expect.poll(() => tiles.count()).toBeGreaterThan(150)
    const look = await looked(p)
    expect(look.over).toEqual([])
    expect(look.seen).toBeGreaterThan(5)
  } finally { await p.context().close() }
}, 90_000)
