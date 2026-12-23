// A jump to a message (one answered, a search result, a pin, a link) moves as Discord's does. On a computer
// (06-jump-highlight, 25 Nov) from near it glides all the way in about 550 ms and rests with the message in the
// middle. On an iPhone (20 Dec, three replies answering a message far back) it lands about half a screen past the
// message in one frame, glides 300 ms, eased in and out, and rests with the message at the top; a pin's page puts
// it at the top too. A computer's far jump was not filmed: it lands short as Jump to present does there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let id = '', far = '', tall = '', near = '', toFar = '', toNear = '', last = ''
const aways = new Map<string, { away: string; firstAway: string }>()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const th = await f.demo.kimaki.threads.create({ name: 'A long talk' })
  id = th.id
  // Two thousand six hundred old messages, more than a walk of forty pages reaches.
  const start = Date.now() - 86_400_000
  const old = Array.from({ length: 2600 }, (_, i) => ({ id: ((BigInt(start + i * 1000) - 1420070400000n) << 22n).toString(), channelId: id, authorId: f.owner, timestamp: new Date(start + i * 1000), content: i === 1200 ? `Archived ${i}\n${Array.from({ length: 60 }, (_, n) => `Line ${n} of a long answer.`).join('\n')}` : `Archived ${i}\nThe second line of ${i}.` }))
  for (let i = 0; i < old.length; i += 200) await f.hub.twin.prisma.message.createMany({ data: old.slice(i, i + 200) })
  far = old[300]!.id
  tall = old[1200]!.id
  for (let i = 0; i < 60; i++) {
    const m = await th.send(`Recent ${i}\nThe second line of ${i}.`)
    if (i === 30) near = m.id
  }
  toFar = (await th.send({ content: 'This answers a message far back', reply: { messageReference: far } })).id
  toNear = (await th.send({ content: 'This answers one a screen up', reply: { messageReference: near } })).id
  last = (await th.send('The newest message')).id
  // A chat he has been away from, for each device: nine hundred new.
  for (const [n, mode] of ['desktop', 'phone app'].entries()) {
    const other = await f.demo.kimaki.threads.create({ name: `While he was away: ${mode}` })
    const newest = await other.send('Written by the agent'), from = start + 300 * (n + 1)
    const missed = Array.from({ length: 950 }, (_, i) => ({ id: ((BigInt(from + i * 1000) - 1420070400000n) << 22n).toString(), channelId: other.id, authorId: newest.author.id, timestamp: new Date(from + i * 1000), content: `Report ${i}\nThe second line of ${i}.` }))
    for (let i = 0; i < missed.length; i += 200) await f.hub.twin.prisma.message.createMany({ data: missed.slice(i, i + 200) })
    aways.set(mode, { away: other.id, firstAway: missed[50]!.id })
    await f.hub.store.setRead(f.owner, [[other.id, missed[49]!.id]])
  }
}, 240_000)
afterAll(async () => { await f?.stop() })

const pane = (p: Page) => p.locator('.app > .chat .chat-history')
type Frame = { t: number; row: number | null; top: number; empty: number }
// Every frame until the list has been still for a while: where the message is in the view (its top, from the view's),
// and the most of the view with nothing drawn in it.
const film = (p: Page, target: string, ms = 6000) => pane(p).evaluate((el, [target, ms]) => {
  (window as unknown as { filmed: Promise<Frame[]> }).filmed = new Promise((resolve) => {
    const frames: Frame[] = [], t0 = performance.now()
    let still = 0, moved = false
    const tick = () => {
      const view = el.getBoundingClientRect(), row = document.getElementById(`m-${target}`)?.getBoundingClientRect()
      const drawn = [...el.querySelectorAll('[id^="m-"], .history-skeleton, .day-divider, .history-edge, [data-gap]')].map((n) => n.getBoundingClientRect()).filter((b) => b.height && b.bottom > view.top && b.top < view.bottom).sort((a, b) => a.top - b.top)
      let at = view.top, empty = 0
      for (const b of drawn) { empty = Math.max(empty, b.top - at); at = Math.max(at, b.bottom) }
      const before = frames.at(-1), here = { t: Math.round(performance.now() - t0), row: row ? Math.round(row.top - view.top) : null, top: Math.round(el.scrollTop), empty: Math.round(empty) }
      moved ||= Boolean(before && Math.abs(before.top - here.top) > 1)
      still = moved && before!.top === here.top && before!.row === here.row ? still + 1 : 0
      frames.push(here)
      if (still > 40 || performance.now() - t0 > (ms as number)) resolve(frames)
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}, [target, ms])
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { filmed: Promise<Frame[]> }).filmed)
// The travel: from the last frame before the target is within reach and the list moves, to where it rests.
const travel = (frames: Frame[]) => {
  const rest = frames.at(-1)!.row!, end = frames.findIndex((x) => x.row === rest)
  let from = end
  while (from > 0 && frames[from - 1]!.row !== null && Math.abs(frames[from - 1]!.row! - rest) >= Math.abs(frames[from]!.row! - rest) && frames[from - 1]!.top !== undefined) from--
  // Frames of the old place, before anything moved, are not part of it.
  while (from < end && frames[from]!.row === frames[from + 1]!.row) from++
  return { rest, frames: frames.slice(from, end + 1).map((x) => [x.t - frames[from]!.t, x.row! - rest] as const) }
}
const modes = [
  ['desktop', false, () => f.page('desktop')],
  ['phone app', true, () => f.page('phone', {}, { touch: true, ios: true })],
] as const
for (const [mode, touch, open] of modes) {
  const visit = async () => {
    const p = await open()
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${id}`)
    await pane(p).locator(`#m-${last}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(600)
    const box = await pane(p).evaluate((el) => ({ height: el.clientHeight, bar: (el.parentElement!.querySelector(':scope > .jump-dock.top > *') as HTMLElement | null)?.offsetHeight ?? 0 }))
    return { p, ...box }
  }
  const atRest = async (p: Page, target: string) => pane(p).evaluate((el, target) => {
    const row = document.getElementById(`m-${target}`)!.getBoundingClientRect(), view = el.getBoundingClientRect()
    return { top: row.top - view.top, middle: row.top + row.height / 2 - view.top - view.height / 2, height: row.height, view: view.height }
  }, target)

  test.skipIf(!behaviour)(`${mode}: the message a reply answers, a screen or so up, is glided to all the way`, async () => {
    const { p, height } = await visit()
    try {
      await film(p, near)
      await p.locator(`#m-${toNear} .reply-preview`)[touch ? 'tap' : 'click']()
      const frames = await filmed(p), t = travel(frames), at = await atRest(p, near)
      console.log('MESSAGE', JSON.stringify({ engine, mode, kind: 'near', height, at, travel: t.frames }))
      const way = Math.abs(t.frames[0]![1])
      expect(way).toBeGreaterThan(200)
      expect(Math.max(...t.frames.slice(1).map((x, i) => Math.abs(x[1] - t.frames[i]![1]))), 'no frame that skips most of the way').toBeLessThan(way * 0.6)
      expect(t.frames.at(-1)![0]).toBeGreaterThan(touch ? 180 : 330)
      expect(t.frames.at(-1)![0]).toBeLessThan(touch ? 480 : 800)
      expect(Math.abs(touch ? at.top : at.middle)).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${mode}: a message 2300 back is reached at once, landing a little past it and gliding to it`, async () => {
    const { p, height } = await visit()
    try {
      let asked = 0
      p.on('request', (r) => { if (r.url().includes(`/client/channels/${id}/messages?`)) asked++ })
      await film(p, far)
      await p.locator(`#m-${toFar} .reply-preview`)[touch ? 'tap' : 'click']()
      await p.locator(`#m-${far}.highlight`).waitFor({ timeout: 30_000 })
      const frames = await filmed(p), t = travel(frames), at = await atRest(p, far)
      console.log('MESSAGE', JSON.stringify({ engine, mode, kind: 'far', height, asked, at, empty: Math.max(...frames.map((x) => x.empty)), travel: t.frames }))
      expect.soft(asked).toBeLessThanOrEqual(3)
      const most = height * (touch ? 0.5 : 2.4)
      expect(Math.abs(t.frames[0]![1])).toBeGreaterThan(height * 0.2)
      expect(Math.abs(t.frames[0]![1])).toBeLessThanOrEqual(most * 1.15)
      expect(t.frames.length).toBeGreaterThan(4)
      expect(t.frames.at(-1)![0]).toBeLessThan(touch ? 480 : 800)
      expect(Math.abs(touch ? at.top : at.middle)).toBeLessThanOrEqual(2)
      await p.waitForTimeout(1200)
      expect(Math.abs((await atRest(p, far)).top - at.top), 'it stays there').toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${mode}: the New messages bar brings the first of nine hundred new ones at once`, async () => {
    const { away, firstAway } = aways.get(mode)!
    const p = await open()
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${away}`)
      const bar = p.locator('.app > .chat .new-bar-jump')
      await bar.waitFor()
      await p.waitForTimeout(800)
      let asked = 0
      p.on('request', (r) => { if (r.url().includes(`/client/channels/${away}/messages?`)) asked++ })
      const from = Date.now()
      await bar[touch ? 'tap' : 'click']()
      await p.locator(`#m-${firstAway}.highlight`).waitFor({ timeout: 60_000 })
      const took = Date.now() - from
      await p.waitForTimeout(1200)
      const at = await atRest(p, firstAway), line = await p.locator('.new-divider').evaluate((el) => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
      console.log('MESSAGE', JSON.stringify({ engine, mode, kind: 'unread', asked, took, at, line }))
      expect.soft(asked).toBeLessThanOrEqual(4)
      // It and its line are clear of the bar.
      expect(line).toBeGreaterThanOrEqual(touch ? 45 : 34)
      expect(at.top).toBeGreaterThan(line)
      expect(at.top + at.height).toBeLessThan(at.view)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${mode}: an answer taller than the screen is opened at its first line`, async () => {
    const { p } = await visit()
    try {
      await p.evaluate((hash) => { location.hash = hash }, `#/c/${id}/${tall}`)
      await p.locator(`#m-${tall}.highlight`).waitFor()
      await p.waitForTimeout(1200)
      const at = await atRest(p, tall)
      expect(at.height).toBeGreaterThan(at.view)
      expect(Math.abs(at.top)).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }, 120_000)

  // A link pressed in a mail, or an alert, with the app not open: his access is checked while the chat already loads.
  test.skipIf(!behaviour)(`${mode}: a link to a message far back opens the app at it, in a chat read and in one with new messages`, async () => {
    const { away, firstAway } = aways.get(`${mode}`)!
    for (const [chat, target] of [[id, far], [away, firstAway]] as const) {
      const p = await open()
      try {
        await p.goto(`${f.origin}/#/c/${chat}/${target}`)
        await p.locator(`#m-${target}`).waitFor({ timeout: 15_000 })
        await p.waitForTimeout(2000)
        const at = await atRest(p, target)
        expect(at.top, chat === id ? 'read' : 'unread').toBeGreaterThanOrEqual(-2)
        expect(at.top + at.height).toBeLessThanOrEqual(at.view)
      } finally { await p.context().close() }
    }
  }, 120_000)

  // What a screen reader or a script asks to see is brought into view by the list alone, never by the app's frame.
  test.skipIf(!behaviour)(`${mode}: far back in a chat, with newer messages still to load, the app itself cannot be scrolled`, async () => {
    const p = await open()
    try {
      await p.goto(`${f.origin}/#/c/${id}/${far}`)
      await p.locator(`#m-${far}`).waitFor({ timeout: 15_000 })
      await p.locator('.chat-history .message ~ * .history-skeleton, .chat-history .message ~ .history-skeleton').first().waitFor({ state: 'attached' })
      await p.locator(`#m-${far}`).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      expect(await p.evaluate(() => { const root = document.getElementById('root')!; return { past: root.scrollHeight - root.clientHeight, up: root.scrollTop } })).toEqual({ past: 0, up: 0 })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${mode}: his hand on the list stops the jump where it is`, async () => {
    const { p } = await visit()
    try {
      const stopped = await pane(p).evaluate((el, { touch, toNear }) => new Promise<number>((done) => {
        const from = el.scrollTop
        ;(document.querySelector(`#m-${toNear} .reply-preview`) as HTMLElement).click()
        const tick = () => {
          if (Math.abs(el.scrollTop - from) < 60) return void requestAnimationFrame(tick)
          if (touch) {
            const target = el.querySelector('.message')!, point = { identifier: 1, target, clientX: 200, clientY: 400 }
            target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 400 }))
            for (const type of ['touchstart', 'touchend']) target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === 'touchend' ? [] : [point], targetTouches: type === 'touchend' ? [] : [point], changedTouches: [point] }))
          } else el.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }))
          done(el.scrollTop)
        }
        requestAnimationFrame(tick)
      }), { touch, toNear })
      await p.waitForTimeout(900)
      expect(Math.abs(await pane(p).evaluate((el) => el.scrollTop) - stopped)).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }, 120_000)
}
