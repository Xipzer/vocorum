// A chat that moved on since he last read it, as Discord's iPhone app opens one: at the
// message he read last, its top at the top of the list under the room of the bar of what is new, the New messages
// line after it and what is new below. Nothing is read that he has not come to, and the newest is never shown first.
// What is new and fits the view leaves him at the newest.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn, listedThread } from './helpers.ts'

let f: Fold
let n = 0
let elsewhere: ThreadChannel
let away = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  away = (await elsewhere.send('Elsewhere.')).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const line = (label: string) => `${label}\nThe second line of ${label}.`
const SIZES = {
  phone: () => f.page('phone', {}, { touch: true, ios: true }),
  tablet: () => f.page({ width: 1024, height: 768 }, {}, { touch: true, ios: true }),
  desktop: () => f.page('desktop'),
}
type Size = keyof typeof SIZES
const pane = (p: Page) => p.locator('.app > .chat .chat-history')
const post = async (th: ThreadChannel, label: string, count: number) => {
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push((await th.send(line(`${label} ${i}`))).id)
  return ids
}
const read = async (id: string) => (await f.hub.store.readState(f.owner))[id]
const go = (p: Page, id: string) => p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
const view = (p: Page, last: string, newest: string) => pane(p).evaluate((el, [last, newest]) => {
  const box = el.getBoundingClientRect(), dock = el.parentElement!.querySelector<HTMLElement>(':scope > .jump-dock.top')!
  const row = el.querySelector(`#m-${last}`), mark = el.querySelector('.new-divider'), end = el.querySelector(`#m-${newest}`)?.getBoundingClientRect()
  const shown = (what: string) => el.closest('.chat')!.querySelector<HTMLElement>(what)?.innerText.trim() ?? null
  return {
    // How far the message he read last stands from its place: the list's top, under the bar's room.
    off: row ? Math.round(row.getBoundingClientRect().top - box.top - parseFloat(getComputedStyle(dock).getPropertyValue('--new-bar-height'))) : null,
    line: Boolean(row && mark && row.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING && mark.getBoundingClientRect().bottom < box.top + box.height / 2),
    newest: Boolean(end && end.bottom <= box.bottom + 1), fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
    bar: shown('.new-bar-jump'), arrow: shown('.present-button, .present-bar') !== null,
  }
}, [last, newest] as const)
// Every frame from here on: which of the two is in view.
const film = (p: Page, last: string, newest: string) => p.evaluate(([last, newest]) => {
  const seen: Array<{ last: number | null; newest: boolean }> = (window as unknown as { film: typeof seen }).film = []
  const tick = () => {
    const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')
    const box = el?.getBoundingClientRect(), a = el?.querySelector(`#m-${last}`)?.getBoundingClientRect(), b = el?.querySelector(`#m-${newest}`)?.getBoundingClientRect()
    if (box) seen.push({ last: a && a.bottom > box.top && a.top < box.bottom ? Math.round(a.top - box.top) : null, newest: Boolean(b && b.bottom > box.top && b.top < box.bottom) })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}, [last, newest] as const)
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { film: Array<{ last: number | null; newest: boolean }> }).film)

const kept = (p: Page, id: string) => p.evaluate((id) => new Promise<boolean>((done) => {
  const open = indexedDB.open('vocorum-messages')
  open.onsuccess = () => {
    const db = open.result, keys = db.transaction('pages').objectStore('pages').getAllKeys()
    keys.onsuccess = () => { db.close(); done(keys.result.some((key) => String(key).endsWith(id))) }
  }
}), id)

// A thread he has read to its end on this page, and then left.
async function left(size: Size, had: number) {
  const th = await f.demo.kimaki.threads.create({ name: `Moved on ${++n}` })
  const before = await post(th, 'Before', had)
  const p = await SIZES[size]()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${th.id}`)
  await pane(p).locator(`#m-${before.at(-1)}`).waitFor()
  await expect.poll(() => read(th.id), { timeout: 15_000 }).toBe(before.at(-1))
  await expect.poll(() => kept(p, th.id), { timeout: 15_000 }).toBe(true)
  await go(p, elsewhere.id)
  await pane(p).locator(`#m-${away}`).waitFor()
  return { th, p, before, last: before.at(-1)! }
}

for (const size of inTurn(Object.keys(SIZES) as Size[], 1)) {
  test.skipIf(!behaviour)(`${size}: more new than a screen holds opens at the message he read last, nothing read ahead; the arrow takes him to the newest`, async () => {
    const { th, p, last } = await left(size, 40)
    try {
      const newest = (await post(th, 'Away', 40)).at(-1)!
      await film(p, last, newest)
      await go(p, th.id)
      await pane(p).locator(`#m-${last}`).waitFor()
      await expect.poll(() => view(p, last, newest)).toMatchObject({ off: 0, line: true, newest: false, arrow: true })
      await p.waitForTimeout(1200)
      const at = await view(p, last, newest)
      expect(at).toMatchObject({ off: 0, line: true, newest: false, arrow: true })
      if (size === 'desktop') expect(at.bar).toMatch(/^40 new messages since /)
      else expect(at.bar).toBeNull()
      expect(await read(th.id)).toBe(last)
      expect((await filmed(p)).filter((x) => x.newest)).toEqual([])
      const arrow = p.locator(size === 'desktop' ? '.app > .chat .present-bar button' : '.app > .chat .present-button').first()
      if (size === 'desktop') await arrow.click(); else await arrow.tap()
      await expect.poll(async () => (await view(p, last, newest)).fromEnd).toBeLessThanOrEqual(2)
      await expect.poll(() => read(th.id)).toBe(newest)
    } finally { await p.context().close() }
  }, 180_000)

  test.skipIf(!behaviour)(`${size}: a thread not seen since the start opens at the message he read last, in every frame`, async () => {
    const th = await f.demo.kimaki.threads.create({ name: `Not seen yet ${++n}` })
    const last = (await post(th, 'Before', 20)).at(-1)!
    await f.hub.store.markRead(f.owner, [[th.id, last]])
    const newest = (await post(th, 'Away', 40)).at(-1)!
    const p = await SIZES[size]()
    try {
      await f.go(p, `#/c/${elsewhere.id}`)
      await pane(p).locator(`#m-${away}`).waitFor()
      await film(p, last, newest)
      await go(p, th.id)
      await pane(p).locator(`#m-${last}`).waitFor()
      await expect.poll(() => view(p, last, newest)).toMatchObject({ off: 0, line: true, newest: false })
      // Older messages come in above him.
      await p.waitForTimeout(1500)
      expect(await view(p, last, newest)).toMatchObject({ off: 0, line: true, newest: false })
      const seen = (await filmed(p)).slice((await filmed(p)).findIndex((x) => x.last !== null))
      expect(new Set(seen.map((x) => x.last)).size, 'he stands still from the first frame').toBe(1)
      expect(await read(th.id)).toBe(last)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: what is new and fits the view leaves him at the newest, read`, async () => {
    const { th, p, last } = await left(size, 40)
    try {
      const newest = (await post(th, 'Away', 4)).at(-1)!
      await go(p, th.id)
      await pane(p).locator(`#m-${newest}`).waitFor()
      await expect.poll(() => read(th.id)).toBe(newest)
      expect(await view(p, last, newest)).toMatchObject({ newest: true, arrow: false })
    } finally { await p.context().close() }
  }, 120_000)
}

// The app starts anew, as iOS does to it in the background. What this device kept of the chat:
const KEPT = {
  // the page he read last, more than one page behind;
  'his last page': { had: 60, since: 170, elsewhere: 0 },
  // an older page: he read on on another device, and more than a page came after that too.
  'an older page than he read elsewhere': { had: 60, since: 240, elsewhere: 90 },
}
for (const [size, kept, { had, since, elsewhere: on }] of inTurn((['phone', 'desktop'] as const).flatMap((size) => Object.entries(KEPT).map(([kept, how]) => [size, kept, how] as const)), 1))
  test.skipIf(!behaviour)(`${size}, started anew with ${kept}: far more new than a page opens at the message he read last, and the newest is not shown first`, async () => {
    const { th, p, before } = await left(size, had)
    try {
      const later = await post(th, 'Away', since), newest = later.at(-1)!
      if (on) await f.hub.store.setRead(f.owner, [[th.id, later[on - 1]!]])
      const last = on ? later[on - 1]! : before.at(-1)!
      await p.reload()
      await pane(p).locator(`#m-${away}`).waitFor()
      await film(p, last, newest)
      // One question for all he is shown: his place comes with the newest page, not in one beside it or after it.
      const asked: string[] = [], answer = Promise.withResolvers<void>()
      await p.route((u) => u.pathname === `/client/channels/${th.id}/messages`, async (route) => {
        const q = new URL(route.request().url()).searchParams
        if (asked.push(q.has('after') ? 'after' : q.has('before') ? 'before' : q.has('read') ? 'newest, with his place' : 'newest') > 1) return route.fallback()
        const response = await route.fetch()
        await answer.promise
        await route.fulfill({ response }).catch(() => {})
      })
      await go(p, th.id)
      await expect.poll(() => asked.length).toBeGreaterThan(0)
      await p.waitForTimeout(400)
      expect(asked).toEqual(['newest, with his place'])
      answer.resolve()
      await expect.poll(() => view(p, last, newest), { timeout: 15_000 }).toMatchObject({ off: 0, line: true, newest: false, arrow: true })
      await p.waitForTimeout(1200)
      const at = await view(p, last, newest)
      expect(at, JSON.stringify(await filmed(p))).toMatchObject({ off: 0, line: true, newest: false, arrow: true })
      expect(at.bar).toMatch(/^\d+\+? new messages since /)
      expect(await read(th.id)).toBe(last)
      const frames = await filmed(p)
      expect(frames.filter((x) => x.newest)).toEqual([])
      if (on) expect([...new Set(frames.map((x) => x.last).filter((x) => x !== null))]).toHaveLength(1)
    } finally { await p.context().close() }
  }, 240_000)

// A hub slower than a live message is held back for: what the device kept is drawn then, and he is brought to his
// place as the messages land, unless he has moved by then.
for (const moves of [false, true])
  test.skipIf(!behaviour)(`phone, a hub that takes nine seconds: ${moves ? 'he moved meanwhile, and stays where he is' : 'he is brought to the message he read last'}`, async () => {
    const { th, p, before } = await left('phone', 60)
    let answer = () => {}
    try {
      const later = await post(th, 'Away', 240), last = later[89]!
      await f.hub.store.setRead(f.owner, [[th.id, last]])
      const slow = new Promise<void>((ok) => { answer = ok })
      await p.route((u) => u.pathname === `/client/channels/${th.id}/messages`, async (r) => { await slow; await r.fallback() })
      await p.reload()
      await pane(p).locator(`#m-${away}`).waitFor()
      await go(p, th.id)
      await p.waitForTimeout(500)
      expect(await pane(p).locator('.message').count()).toBe(0)
      const live = (await th.send(line('Live'))).id
      const kept = pane(p).locator(`#m-${before.at(-6)}`), top = () => kept.evaluate((el) => Math.round(el.getBoundingClientRect().top))
      await kept.waitFor()
      expect(await pane(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), 'what was kept shows at its end').toBeLessThanOrEqual(3)
      if (moves) await pane(p).evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); el.scrollTop -= 400 })
      await p.waitForTimeout(400)
      const held = await top()
      await film(p, last, live)
      answer()
      if (!moves) {
        await expect.poll(() => view(p, last, live), { timeout: 15_000 }).toMatchObject({ off: 0, line: true, newest: false })
        await p.waitForTimeout(1000)
        const tops = (await filmed(p)).flatMap((frame) => frame.last ?? [])
        expect(Math.max(...tops) - Math.min(...tops), `it stands there from its first frame: ${[...new Set(tops)]}`).toBeLessThanOrEqual(2)
      } else {
        await pane(p).locator(`#m-${later.at(-1)}`).waitFor({ state: 'attached' })
        await p.waitForTimeout(1000)
        expect(Math.abs(await top() - held)).toBeLessThanOrEqual(1)
      }
    } finally { answer(); await p.context().close() }
  }, 240_000)

test.skipIf(!behaviour)('phone: the stretch he left off in cannot be read: the newest stays, as before', async () => {
  const { th, p } = await left('phone', 60)
  try {
    const later = await post(th, 'Away', 240), newest = later.at(-1)!
    await f.hub.store.setRead(f.owner, [[th.id, later[89]!]])
    await p.route((u) => u.pathname === `/client/channels/${th.id}/messages`, (r) => {
      const url = new URL(r.request().url())
      url.searchParams.delete('read') // A hub that does not know it: the stretch is asked for apart.
      return url.searchParams.has('after') ? r.abort() : r.continue({ url: url.href })
    })
    await p.reload()
    await pane(p).locator(`#m-${away}`).waitFor()
    await go(p, th.id)
    await pane(p).locator(`#m-${newest}`).waitFor()
    await expect.poll(async () => (await view(p, later[89]!, newest)).fromEnd).toBeLessThanOrEqual(2)
  } finally { await p.context().close() }
}, 240_000)

// The list lets go of all before the last page on the way: the bar then told of that page alone, another number and another time.
// It stays with what he passed by, as the way back (passed-by).
test.skipIf(!behaviour)('phone: far more new than a page, and the arrow to the newest: the bar tells how many he passed by, and nothing else on the way', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Far behind ${++n}` })
  const last = (await post(th, 'Before', 20)).at(-1)!
  await f.hub.store.markRead(f.owner, [[th.id, last]])
  const newest = (await post(th, 'Away', 190)).at(-1)!
  const p = await SIZES.phone()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => view(p, last, newest), { timeout: 10_000 }).toMatchObject({ off: 0, line: true, newest: false, arrow: true })
    await p.waitForTimeout(1000)
    const bar = p.locator('.app > .chat .new-bar-jump')
    await p.evaluate(() => {
      const w = window as unknown as { told: string[]; lines: number }, tick = () => {
        const now = document.querySelector<HTMLElement>('.app > .chat .new-bar-jump')?.textContent
        if (now && w.told.at(-1) !== now) w.told.push(now)
        // A line of what is new above a row that was not the first new one.
        w.lines += Number(Boolean(document.querySelector('.app > .chat .new-divider')) && !document.querySelector('.app > .chat .last-read'))
        requestAnimationFrame(tick)
      }
      Object.assign(w, { told: [], lines: 0 })
      tick()
    })
    expect(await bar.textContent()).toMatch(/^190 new messages since /)
    await p.waitForTimeout(100)
    await p.locator('.app > .chat .present-button').first().tap()
    await expect.poll(async () => (await view(p, last, newest)).fromEnd).toBeLessThanOrEqual(2)
    await p.waitForTimeout(1000)
    const { told, lines } = await p.evaluate(() => { const { told, lines } = window as unknown as { told: string[]; lines: number }; return { told, lines } })
    expect(told).toHaveLength(2)
    expect(told[1]).toMatch(/^1[78]\d new messages since /)
    expect(lines).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: back to the list and in again: what came meanwhile is new, and he is at the message he read last', async () => {
  const { th, p, before } = await left('phone', 40)
  try {
    await go(p, th.id)
    const last = before.at(-1)!
    await pane(p).locator(`#m-${last}`).waitFor()
    await p.waitForTimeout(500)
    await p.locator('.chat-header .menu').tap()
    const row = await listedThread(p, `Moved on ${n}`)
    await expect.poll(() => p.locator('.app > .chat[data-covered]').count()).toBe(1)
    const newest = (await post(th, 'Away', 30)).at(-1)!
    await pane(p).locator(`#m-${newest}`).waitFor({ state: 'attached' })
    expect(await read(th.id)).toBe(last)
    await row.tap()
    await expect.poll(() => view(p, last, newest)).toMatchObject({ off: 0, line: true, newest: false })
    await p.waitForTimeout(1000)
    expect(await view(p, last, newest)).toMatchObject({ off: 0, line: true, newest: false })
    expect(await read(th.id)).toBe(last)
  } finally { await p.context().close() }
}, 120_000)

// The app starts in a chat with more new than one page. The state, the page and the stretch he left off in are asked for
// together, and he is at his place as they are here: the state read again at the greeting is not waited for.
async function starts(size: Size, had = 30) {
  const at = await left(size, had), { th, p } = at
  const later = await post(th, 'Since', 170)
  await go(p, th.id)
  await pane(p).locator(`#m-${at.last}`).waitFor()
  await p.waitForTimeout(2500)
  const line = Promise.withResolvers<void>(), page = Promise.withResolvers<void>(), again = Promise.withResolvers<void>()
  const asked: string[] = []
  let states = 0, sent = 0, heard = 0
  await p.routeWebSocket('**/client/events', async (client) => {
    await line.promise
    const server = client.connectToServer()
    server.onMessage((raw) => { client.send(raw); heard++ })
  })
  await p.route(`**/client/channels/${th.id}/messages?*`, async (route) => {
    const q = new URL(route.request().url()).searchParams
    asked.push(q.has('after') ? 'after' : q.has('before') ? 'before' : q.has('read') ? 'newest, with his place' : 'newest')
    if (sent++) return route.fallback()
    const response = await route.fetch()
    await page.promise
    await route.fulfill({ response }).catch(() => {})
  })
  await p.route(/\/client\/state$/, async (route) => {
    if (++states !== 2) return route.fallback()
    const response = await route.fetch()
    await again.promise
    await route.fulfill({ response }).catch(() => {})
  })
  return { ...at, later, asked, greeted: () => heard > 0, line: line.resolve, page: page.resolve, again: again.resolve, end: async () => { line.resolve(); page.resolve(); again.resolve(); await p.context().close() } }
}
const stands = (p: Page, last: string, newest: string) => expect.poll(() => view(p, last, newest), { timeout: 5000 }).toMatchObject({ off: 0, line: true, newest: false })

for (const [size, greets] of inTurn((['phone', 'desktop'] as const).flatMap((size) => [false, true].map((greets) => [size, greets] as const)), 2))
  test.skipIf(!behaviour)(`${size}: a start into a chat with more new than one page is at his place with the first answer, ${greets ? 'the greeting before it' : 'before the greeting'}`, async () => {
    const { p, last, later, asked, greeted, line, page, end } = await starts(size)
    try {
      if (greets) line()
      await p.reload()
      if (greets) await expect.poll(greeted).toBe(true)
      else await expect.poll(() => asked.length).toBe(1)
      await p.waitForTimeout(500)
      expect(asked).toEqual(['newest, with his place'])
      page()
      await stands(p, last, later.at(-1)!)
      expect(asked).toEqual(['newest, with his place'])
    } finally { await end() }
  }, 90_000)

test.skipIf(!behaviour)('phone: opened on what it kept, the hub slow with its state, the chat is asked for once', async () => {
  const { p, last, later, asked, line, page, end } = await starts('phone'), state = Promise.withResolvers<void>()
  try {
    await p.route(/\/client\/state$/, async (r) => { await state.promise; await r.fallback() })
    page()
    await p.reload()
    await expect.poll(() => asked.length).toBe(1)
    await p.waitForTimeout(3000)
    state.resolve()
    line()
    await stands(p, last, later.at(-1)!)
    expect(asked).toEqual(['newest, with his place'])
  } finally { await end() }
}, 90_000)

test.skipIf(!behaviour)('phone: what is deleted and edited before the greeting, which nobody told the app, is so once the greeting is there', async () => {
  const { th, p, last, later, line, page, again, end } = await starts('phone')
  try {
    await p.reload()
    page()
    await stands(p, last, later.at(-1)!)
    await pane(p).locator(`#m-${later[2]}`).waitFor()
    await (await th.messages.fetch(later[2]!)).delete()
    await (await th.messages.fetch(later[3]!)).edit('Said otherwise')
    line(); again()
    await pane(p).locator(`#m-${later[3]}`, { hasText: 'Said otherwise' }).waitFor()
    expect(await pane(p).locator(`#m-${later[2]}`).count()).toBe(0)
  } finally { await end() }
}, 90_000)

test.skipIf(!behaviour)('phone: what is deleted while that answer is on its way is not drawn', async () => {
  const { th, p, last, later, greeted, line, page, end } = await starts('phone')
  try {
    line()
    await p.reload()
    await expect.poll(greeted).toBe(true)
    await (await th.messages.fetch(later[2]!)).delete()
    await f.hub.events.flush()
    await p.waitForTimeout(500)
    page()
    await stands(p, last, later.at(-1)!)
    await pane(p).locator(`#m-${later[3]}`).waitFor()
    expect(await pane(p).locator(`#m-${later[2]}`).count()).toBe(0)
  } finally { await end() }
}, 90_000)

test.skipIf(!behaviour)('phone: he read on elsewhere: the start is at the place the hub knows, with one question', async () => {
  const { th, p, later, asked, page, end } = await starts('phone')
  try {
    await p.goto('about:blank')
    await f.hub.store.setRead(f.owner, [[th.id, later[60]!]])
    await p.goto(`${f.origin}/#/c/${th.id}`)
    page()
    await stands(p, later[60]!, later.at(-1)!)
    expect(asked).toEqual(['newest, with his place'])
  } finally { await end() }
}, 90_000)

for (const moves of [false, true]) test.skipIf(!behaviour)(`phone: read on elsewhere between the first answer and the greeting: ${moves ? 'he has moved' : 'he is at his place'}, and nothing moves under him`, async () => {
  const { th, p, last, later, greeted, line, page, again, end } = await starts('phone')
  try {
    await p.reload()
    page()
    await stands(p, last, later.at(-1)!)
    if (moves) await pane(p).evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, bubbles: true })); el.scrollTop += 300 })
    await p.waitForTimeout(400)
    const top = () => pane(p).locator(`#m-${later[3]}`).evaluate((el) => Math.round(el.getBoundingClientRect().top)), at = await top()
    await f.hub.store.setRead(f.owner, [[th.id, later[60]!]])
    line()
    await expect.poll(greeted).toBe(true)
    again()
    await p.waitForTimeout(1500)
    expect(Math.abs(await top() - at)).toBeLessThanOrEqual(1)
  } finally { await end() }
}, 90_000)

// Before, a chat opened from an alert came in with the New messages line, which went a tenth of a second after
// it had arrived, and all above it dropped by the line's height.
for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: opened at a new message, as from an alert, the New messages line stays while he is there`, async () => {
  const { th, p } = await left(size, 30)
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    const since = await post(th, 'Alert', 3)
    await p.evaluate((h) => { location.hash = h }, `#/c/${th.id}/${since[0]}`)
    const mark = pane(p).locator('.new-divider')
    await pane(p).locator(`#m-${since.at(-1)}`).waitFor()
    await mark.waitFor()
    await expect.poll(() => read(th.id)).toBe(since.at(-1))
    await p.waitForTimeout(1500)
    expect(await mark.count()).toBe(1)
    // Left and opened again from the list, all of it is read.
    await go(p, elsewhere.id)
    await pane(p).locator(`#m-${away}`).waitFor()
    await go(p, th.id)
    await pane(p).locator(`#m-${since.at(-1)}`).waitFor()
    expect(await mark.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
