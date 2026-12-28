// Notifications, Search and what else has a Back of its own are Discord's second kind of page (as filmed on iPad
// and iPhone): what a page was opened from goes with it, from 30% of the screen
// to the left, under a finger and by itself, and it lands softly over 370 ms. Ours came in 180 ms over a
// list that lay still, and on an iPad a page was there at once and no swipe took it off.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { liftOff, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 12; i++) await f.demo.kimaki.send(`<@${f.owner}> note ${i}`)
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const IPAD = { width: 1376, height: 1032 }
const pages = [
  { name: 'a phone, Notifications from the list', size: 'phone', page: '.inbox-panel', beneath: ['.sidebar.open'], open: async (p: Page) => {
    if (!(await p.locator('.sidebar.open').count())) await p.locator('.chat-header .menu').first().tap()
    await settle(p)
    await p.locator('.user-panel > .inbox-button').tap()
  } },
  { name: 'an iPad, Notifications', size: IPAD, page: '.inbox-panel', beneath: ['.app > .sidebar', '.app > .chat'], open: (p: Page) => p.locator('.user-panel .inbox-button').tap() },
  { name: "an iPad, a chat's page", size: IPAD, page: '.channel-panel', beneath: ['.app > .sidebar', '.app > .chat'], open: (p: Page) => p.locator('.chat-header .chat-title').tap() },
] as const
type Kind = (typeof pages)[number]

const start = async (kind: Kind) => {
  const p = await f.page(kind.size as { width: number; height: number }, { theme: 'dark' }, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  return p
}
/** How far the page is off to the right, and how far each part beneath is to the left, in screens. `share`:
 *  of the slide's time, with every move held there. */
const look = (p: Page, kind: Kind, share?: number) => p.evaluate(({ page, beneath, share }) => {
  const top = document.querySelector<HTMLElement>(page)!
  if (share !== undefined) {
    const moves = document.getAnimations().filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime))
    for (const a of moves) { a.pause(); a.currentTime = (a.effect!.getComputedTiming().endTime as number) * share }
  }
  const x = (el: Element) => new DOMMatrix(getComputedStyle(el).transform).m41 / innerWidth
  return { off: x(top), under: beneath.map((s) => x(document.querySelector(s)!)), light: beneath.map((s) => Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(document.querySelector(s)!).filter)?.[1] ?? 1)), shadow: getComputedStyle(top, '::after').boxShadow }
}, { page: kind.page, beneath: [...kind.beneath], share })
const play = (p: Page) => p.evaluate(() => { for (const a of document.getAnimations()) a.play() })
/** The page and all beneath it keep to one rule: the lower lies 30% of what the page still covers to the left, and
 *  is an eighth darker where the page covers it whole. The page casts no shadow. */
const asOne = (now: Awaited<ReturnType<typeof look>>, when: string) => {
  for (const u of now.under) expect(Math.abs(u - (now.off - 1) * 0.3), `${when}: beneath at ${u.toFixed(3)}, the page at ${now.off.toFixed(3)}`).toBeLessThan(0.004)
  for (const l of now.light) expect(Math.abs(l - 0.88 - 0.12 * now.off), `${when}: beneath at ${l} of its light, the page at ${now.off.toFixed(3)}`).toBeLessThan(0.004)
  expect(now.shadow, when).toBe('none')
}
/** The page's own slide, caught in its first frame and held. */
const caught = (p: Page, act: () => Promise<unknown>) => Promise.all([
  p.evaluate(async () => {
    for (;;) {
      const move = document.getAnimations().find((a) => a.id === 'page-move')
      if (move) { for (const a of document.getAnimations()) a.pause(); return move.effect!.getComputedTiming().duration as number }
      await new Promise(requestAnimationFrame)
    }
  }),
  act(),
]).then(([ms]) => ms)
const gone = async (p: Page, kind: Kind) => {
  await p.locator(kind.page).waitFor({ state: 'detached' })
  await settle(p)
  expect(await p.evaluate((all) => all.map((s) => { const el = document.querySelector<HTMLElement>(s)!; return [new DOMMatrix(getComputedStyle(el).transform).m41, el.style.transform, el.style.filter, el.style.willChange, el.inert] }), [...kind.beneath])).toEqual(kind.beneath.map(() => [0, '', '', '', false]))
}
const swipe = (p: Page, share: number, from = 0.2) => p.evaluate(() => [innerWidth, innerHeight]).then(([w, h]) =>
  stroke(p, { x: w! * from, y: h! * 0.55 }, 'right', [0.05, 0.3, 0.7, 1, 1].map((k, i) => [w! * share * k, 80 * (i + 1) + (i === 4 ? 200 : 0)] as const), true))

for (const kind of pages) {
  test.skipIf(!ready)(`${kind.name}: what it was opened from goes with it, in, under a finger and off`, async () => {
    const p = await start(kind)
    try {
      expect(await caught(p, () => kind.open(p))).toBe(370)
      // Discord's: three quarters of the way at 133 ms, 94% at 233.
      const way = []
      for (const share of [0, 133 / 370, 233 / 370, 1]) {
        const now = await look(p, kind, share)
        asOne(now, `coming, ${share.toFixed(2)}`)
        way.push(1 - now.off)
      }
      expect(way[0]).toBeCloseTo(0, 2)
      expect(Math.abs(way[1]! - 0.75)).toBeLessThan(0.04)
      expect(Math.abs(way[2]! - 0.94)).toBeLessThan(0.03)
      expect(way[3]).toBeCloseTo(1, 2)
      await play(p); await settle(p)
      // A short pull comes back, a long one takes it off, and every place between is one place for both.
      await swipe(p, 0.12)
      const little = await look(p, kind)
      expect(little.off).toBeGreaterThan(0.1)
      asOne(little, 'drawn a little')
      await liftOff(p)
      asOne(await look(p, kind, 0.4), 'going back')
      await play(p); await settle(p)
      expect((await look(p, kind)).off).toBe(0)
      await swipe(p, 0.6)
      asOne(await look(p, kind), 'drawn far')
      await liftOff(p)
      for (const share of [0, 0.4, 0.8]) asOne(await look(p, kind, share), `going off, ${share}`)
      await play(p)
      await gone(p, kind)
      // Back plays the same the other way.
      await kind.open(p)
      await p.locator(kind.page).waitFor()
      await settle(p)
      expect(await caught(p, () => p.locator(kind.page).locator('.panel-back').first().tap())).toBe(370)
      for (const share of [0, 0.4, 0.8]) asOne(await look(p, kind, share), `Back, ${share}`)
      await play(p)
      await gone(p, kind)
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!ready)(`${kind.name}: a finger takes it over on its way in, where it is`, async () => {
    const p = await start(kind)
    try {
      await caught(p, () => kind.open(p))
      const at = (await look(p, kind, 0.3)).off
      expect(at).toBeGreaterThan(0.2)
      await swipe(p, 0.1, 0.6)
      const now = await look(p, kind)
      expect(Math.abs(now.off - at - 0.1), `${now.off} from ${at}`).toBeLessThan(0.02)
      asOne(now, 'taken over')
      await liftOff(p)
      await play(p)
      await gone(p, kind)
    } finally { await p.context().close() }
  }, 60_000)
}

// A page opened from a page lies over that one, not over the app: it is seen giving way, and coming back.
const children = [
  { name: 'a phone, Bookmarks from Notifications', of: pages[0], button: 'Bookmarks', title: 'Notifications' },
  { name: 'an iPad, Bookmarks from Notifications', of: pages[1], button: 'Bookmarks', title: 'Notifications' },
  { name: "an iPad, Search from a chat's page", of: pages[2], button: 'Search', title: null },
] as const
for (const child of children) {
  test.skipIf(!ready)(`${child.name}: over the page it was opened from, in and Back`, async () => {
    const p = await start(child.of)
    try {
      await child.of.open(p)
      const parent = p.locator(child.of.page)
      await parent.waitFor()
      await settle(p)
      // A face whose picture cannot be had becomes its letter a moment later: read once the page says the same twice.
      let words = ''
      await expect.poll(async () => { const was = words; words = (await parent.locator('.panel-body').innerText()).trim(); return words === was }, { interval: 500 }).toBe(true)
      // A chat's page is there itself under its Search; Bookmarks takes the place of Notifications, which is kept as it was drawn.
      const under = child.title ? '.app > .side-panel[inert]' : '.app > .channel-panel', panels = child.title ? 1 : 2
      const over = { page: child.title ? '.app > .side-panel:not([inert])' : '.app > .search-panel', beneath: [under] } as unknown as Kind
      expect(await caught(p, () => parent.getByRole('button', { name: child.button, exact: true }).tap())).toBe(370)
      for (const share of [0, 0.4, 0.8]) asOne(await look(p, over, share), `coming, ${share}`)
      expect(await p.locator(`${under} .panel-body`).evaluate((el) => (el as HTMLElement).innerText.trim()), 'what it was opened from, as it was').toBe(words)
      await play(p); await settle(p)
      expect(await p.locator('.app > .side-panel').count()).toBe(panels)
      await swipe(p, 0.12)
      asOne(await look(p, over), 'drawn a little')
      await liftOff(p)
      await play(p); await settle(p)
      expect(await p.locator('.app > .side-panel').count()).toBe(panels)
      expect(await caught(p, () => p.locator(`${over.page} .panel-back`).tap())).toBe(370)
      for (const share of [0, 0.4, 0.8]) asOne(await look(p, over, share), `Back, ${share}`)
      // Until the page itself is back, what it was is seen, never the app beneath both.
      await p.evaluate(() => {
        const w = window as unknown as { bare: number }
        w.bare = 0
        const tick = () => { if (!document.querySelector('.app > .side-panel') || [...document.querySelectorAll('.app > .side-panel')].every((el) => el.getBoundingClientRect().left > 1)) w.bare++; requestAnimationFrame(tick) }
        tick()
      })
      await play(p)
      await expect.poll(() => p.locator('.app > .side-panel').count()).toBe(1)
      await p.locator('.app > .side-panel:not([inert])').waitFor()
      if (child.title) expect((await p.locator('.app > .side-panel .panel-title').innerText()).trim()).toContain(child.title)
      await settle(p)
      expect(await p.evaluate(() => [(window as unknown as { bare: number }).bare, new DOMMatrix(getComputedStyle(document.querySelector('.app > .side-panel')!).transform).m41])).toEqual([0, 0])
    } finally { await p.context().close() }
  }, 60_000)
}

// Notifications and what is opened from it are pages that a pull down puts away too (nested-drawer.browser.test.ts): off what
// they were opened from, as sideways.
const bookmarks = async (p: Page) => {
  await pages[0].open(p)
  await p.locator('.inbox-panel').waitFor()
  await settle(p)
  return p.locator('.inbox-panel').getByRole('button', { name: 'Bookmarks', exact: true })
}
const drawn = (p: Page, far: number) => stroke(p, { x: 215, y: 90 }, 'down', [0.2, 0.6, 1, 1].map((k, i) => [far * k, 80 * (i + 1) + (i === 3 ? 200 : 0)] as const), true)
/** The panels there, the lowest first: which it is, where it stands, and whether it only lies there. */
const panels = (p: Page) => p.locator('.app > .side-panel').evaluateAll((all) => all.map((el) => {
  const { left, top } = el.getBoundingClientRect()
  return [el.querySelector('.panel-title')!.textContent!.trim(), Math.round(left), Math.round(top), (el as HTMLElement).inert] as const
}))

test.skipIf(!ready)('a phone, Bookmarks drawn down: Notifications lies beneath it the whole way, and only then', async () => {
  const p = await start(pages[0])
  try {
    await (await bookmarks(p)).tap()
    await p.locator('.inbox-panel.pushed').waitFor()
    await settle(p)
    const alone = [['Bookmarks', 0, 0, false]]
    expect(await panels(p)).toEqual(alone)
    await drawn(p, 60)
    expect(await panels(p)).toEqual([['Notifications', 0, 0, true], ['Bookmarks', 0, 60, false]])
    await liftOff(p)
    await settle(p)
    await expect.poll(() => panels(p), { message: 'let go early, it is back' }).toEqual(alone)
    await drawn(p, 500)
    await p.evaluate(() => {
      const w = window as unknown as { bare: number }
      w.bare = 0
      const tick = () => { if (![...document.querySelectorAll('.app > .side-panel')].some((el) => el.getBoundingClientRect().top < 1)) w.bare++; requestAnimationFrame(tick) }
      tick()
    })
    await liftOff(p)
    await expect.poll(() => panels(p)).toEqual([['Notifications', 0, 0, false]])
    expect(await p.evaluate(() => (window as unknown as { bare: number }).bare), 'frames with the app itself beneath it').toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a phone, Bookmarks flung down as it sets out: Notifications goes on to its place from where it was seen beneath', async () => {
  const p = await start(pages[0])
  try {
    const button = await bookmarks(p)
    await caught(p, () => button.tap())
    await p.evaluate(() => { for (const a of document.getAnimations()) if (a.id === 'page-move') a.currentTime = Number(a.effect!.getComputedTiming().endTime) * 0.2 })
    await drawn(p, 500)
    // Held on its way back, as if the finger had been that much quicker.
    const under = await p.evaluate(() => {
      const w = window as unknown as { back: number[] }, copy = document.querySelector('.app > .side-panel[inert]')!
      for (const a of copy.getAnimations()) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().endTime) * 0.1 }
      w.back = []
      const tick = () => { const page = document.querySelector('.app > .side-panel:not(.pushed):not([inert])'); if (page) w.back.push(Math.round(page.getBoundingClientRect().left)); requestAnimationFrame(tick) }
      tick()
      return copy.getBoundingClientRect().left
    })
    expect(under).toBeLessThan(-40)
    await liftOff(p)
    await expect.poll(() => panels(p)).toEqual([['Notifications', 0, 0, false]])
    const back = await p.evaluate(() => (window as unknown as { back: number[] }).back)
    expect(Math.abs(back[0]! - under), `beneath at ${under}, itself at ${back.slice(0, 8)}`).toBeLessThan(20)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a phone, Bookmarks drawn down a little and then to the side: Notifications lies beneath it until that is over', async () => {
  const p = await start(pages[0])
  try {
    await (await bookmarks(p)).tap()
    await p.locator('.inbox-panel.pushed').waitFor()
    await settle(p)
    await drawn(p, 60)
    await liftOff(p)
    // (On its way back up it is caught, and goes on up while it is taken to the side.)
    await swipe(p, 0.4)
    await expect.poll(() => p.evaluate(() => document.getAnimations().filter((a) => a.id === 'sheet-return').length)).toBe(0)
    const all = await panels(p)
    expect(all.map(([title]) => title)).toEqual(['Notifications', 'Bookmarks'])
    expect(all[1]![1], 'it is held at the side').toBeGreaterThan(100)
    await liftOff(p)
    await expect.poll(() => panels(p)).toEqual([['Notifications', 0, 0, false]])
  } finally { await p.context().close() }
}, 60_000)

for (const { name, open, beneath } of [
  { name: 'Notifications', open: async (p: Page) => () => pages[0].open(p), beneath: '.sidebar.open' },
  { name: 'Bookmarks', open: async (p: Page) => { const b = await bookmarks(p); return () => b.tap() }, beneath: '.app > .side-panel[inert]' },
]) test.skipIf(!ready)(`a phone, ${name} drawn down on its way in: it goes on to its place from where it is, and what lies beneath with it`, async () => {
  const p = await start(pages[0])
  const at = (share: number) => p.evaluate(({ beneath, share }) => {
    for (const a of document.getAnimations()) if (Number.isFinite(a.effect!.getComputedTiming().endTime)) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().endTime) * share }
    const [page, under] = ['.app > .side-panel:not([inert])', beneath].map((s) => document.querySelector(s)!)
    return { left: page!.getBoundingClientRect().left, top: page!.getBoundingClientRect().top, under: under!.getBoundingClientRect().left, light: Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(under!).filter)?.[1] ?? 1) }
  }, { beneath, share })
  try {
    await caught(p, await open(p))
    const was = await at(0.3)
    expect(was.left, 'it was on its way').toBeGreaterThan(40)
    await drawn(p, 100)
    const now = await at(0)
    expect(Math.abs(now.left - was.left), `at ${was.left}, then at ${now.left}`).toBeLessThan(2)
    expect(Math.abs(now.under - was.under), `beneath at ${was.under}, then at ${now.under}`).toBeLessThan(2)
    expect(Math.abs(now.light - was.light)).toBeLessThan(0.01)
    expect(Math.round(now.top)).toBe(100)
    await play(p)
    await settle(p)
    expect(await at(1)).toEqual({ left: 0, top: 100, under: 0, light: 1 })
    await liftOff(p)
    await play(p)
    await settle(p)
    await expect.poll(async () => (await panels(p)).map(([title, ...place]) => [title.split(' ')[0], ...place])).toEqual([[name, 0, 0, false]])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("an iPad, Search from a chat's page: a finger beside it on its way in moves neither", async () => {
  const p = await start(pages[2])
  try {
    await pages[2].open(p)
    await p.locator('.channel-panel').waitFor()
    await settle(p)
    const over = { page: '.app > .search-panel', beneath: ['.app > .channel-panel'] } as unknown as Kind
    await caught(p, () => p.locator('.channel-panel').getByRole('button', { name: 'Search', exact: true }).tap())
    const coming = await look(p, over, 0.3)
    expect(coming.off, 'the finger is beside it').toBeGreaterThan(0.2)
    await swipe(p, 0.6, 0.02)
    expect(await look(p, over)).toEqual(coming)
    await liftOff(p)
    await play(p); await settle(p)
    expect((await look(p, over)).off).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// He goes to the list and presses the bell before it has come: the list is where he is, though the slide that was
// to say so has been overtaken. The chat goes on off under the page, and closing the page is the list again.
for (const way of ['Back', 'a swipe'] as const)
  test.skipIf(!ready)(`a phone: Notifications pressed while ${way} is still bringing the list closes to the list`, async () => {
    const p = await start(pages[0])
    try {
      if (way === 'a swipe') await swipe(p, 0.6, 0.02)
      // The press comes a third of the way into the slide, and all is held as the page sets off.
      const held = await p.evaluate(async (back) => {
        const chat = document.querySelector<HTMLElement>('.app > .chat')!, at = () => new DOMMatrix(getComputedStyle(chat).transform).m41 / innerWidth
        const finite = () => document.getAnimations().filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime))
        const chats = () => finite().filter((a) => (a.effect as KeyframeEffect).target === chat && !(a.effect as KeyframeEffect).pseudoElement)
        if (back) document.querySelector<HTMLElement>('.chat-header .menu')!.click()
        else (window as unknown as { __liftOff: () => void }).__liftOff()
        // Held before the press: what is left of the slide can be over before a busy machine has the page there.
        for (const a of finite()) { a.pause(); a.currentTime = (a.effect!.getComputedTiming().endTime as number) / 3 }
        const before = at()
        document.querySelector<HTMLElement>('.user-panel > .inbox-button')!.click()
        const page = () => document.getAnimations().find((a) => a.id === 'page-move')
        for (let i = 0; i < 200 && !page(); i++) await new Promise((r) => setTimeout(r, 0))
        for (const a of finite()) a.pause()
        return { before, after: at(), ms: page()?.effect!.getComputedTiming().duration, to: chats().map((a) => (a.effect as KeyframeEffect).getKeyframes().at(-1)!['transform']), open: document.querySelector('.sidebar.open') !== null }
      }, way === 'Back')
      expect(held, 'the page takes its own time, over the list, and the chat goes on off').toMatchObject({ ms: 370, open: true, to: ['translateX(100%)'] })
      expect(held.after, 'from where it was').toBeGreaterThanOrEqual(held.before)
      for (const share of [0, 0.4, 0.8]) asOne(await look(p, pages[0], share), `coming, ${share}`)
      await play(p); await settle(p)
      expect((await look(p, pages[0])).off).toBe(0)
      await p.locator('.inbox-panel .panel-back').first().tap()
      await gone(p, pages[0])
      expect(await p.evaluate(() => [document.querySelectorAll('.sidebar.open').length, 'stack' in document.documentElement.dataset, 'navPop' in document.documentElement.dataset])).toEqual([1, false, false])
      await p.locator('.user-panel > .inbox-button').tap()
      await p.locator('.inbox-panel').waitFor()
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!ready)('an iPad: a swipe where no page is moves nothing', async () => {
  const p = await start(pages[1])
  try {
    await swipe(p, 0.5)
    expect(await p.evaluate(() => [...document.querySelectorAll('.app > *')].filter((el) => new DOMMatrix(getComputedStyle(el).transform).m41).length)).toBe(0)
    await liftOff(p)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('with reduced motion a page is there, and gone, at once', async () => {
  const p = await start(pages[1])
  try {
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await pages[1].open(p)
    await p.locator('.inbox-panel').waitFor()
    expect(await p.evaluate(() => document.getAnimations().filter((a) => a.id === 'page-move').length)).toBe(0)
    await p.locator('.inbox-panel .panel-back').first().tap()
    await expect.poll(() => p.locator('.inbox-panel').count()).toBe(0)
    await gone(p, pages[1])
  } finally { await p.context().close() }
}, 60_000)

// WebKit alone counts a move from the task that set it off: a page with much to draw first lost that much of the slide, and a chat
// opened from the list jumped more than half of its way in.
test.skipIf(!ready)('on a busy page a chat and a page are seen from the start of their slide on', async () => {
  const BUSY = 100, p = await start(pages[0])
  const gone = async (act: () => Promise<unknown>) => {
    await settle(p)
    await p.evaluate((busy) => {
      const { animate } = Element.prototype
      ;(window as unknown as { gone: Promise<number> }).gone = new Promise((done) => {
        Element.prototype.animate = function (...how) {
          const run = animate.apply(this, how)
          if (!this.matches('.chat, .inbox-panel')) return run
          Element.prototype.animate = animate
          const to = performance.now() + busy
          while (performance.now() < to);
          // Asked for after the app's own, in the same frame. Where it has not begun by then, all of it is still to come.
          queueMicrotask(() => requestAnimationFrame(() => done(run.startTime === null ? 0 : Number(document.timeline.currentTime) - Number(run.startTime))))
          return run
        }
      })
    }, BUSY)
    await act()
    return p.evaluate(() => (window as unknown as { gone: Promise<number> }).gone)
  }
  const near = BUSY / 2
  expect(await gone(() => p.locator('.chat-header .menu').first().tap()), 'Back').toBeLessThan(near)
  expect(await gone(() => p.locator('.user-panel > .inbox-button').tap()), 'Notifications').toBeLessThan(near)
  expect(await gone(() => p.locator('.inbox-panel .sheet-dismiss').tap()), 'and back').toBeLessThan(near)
  expect(await gone(() => p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).first().tap()), 'a chat').toBeLessThan(near)
  await p.context().close()
}, 120_000)
