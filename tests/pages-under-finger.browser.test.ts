// Older messages that go in as a finger comes down on the list. Drawing them keeps an iPhone's page busy for the time of
// several frames; the system knows of the finger at once, the page only after that. From then on the list is the finger's:
// the system goes on from where it stood and takes no place from the page, and the reader was left a whole page further up,
// again and again, as he flicked on. What he reads must stay under his finger, whenever that comes down. The browsers here
// have no hand of their own on a list: it is modelled, with the page's own writes lost while it is there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f.stop() })

// `drawn`: as the older messages are drawn. `placed`: as the page puts the list in its place for them. `hole`: messages missing
// in the middle of the chat. `goes`: he goes to another message as soon as his finger is off.
for (const [moment, how] of [['drawn', ''], ['placed', ''], ['drawn', 'hole'], ['placed', 'hole'], ['drawn', 'goes']] as const) test(`older messages leave what he reads where it is, with a finger that came down as they were ${moment}${how && `, ${how}`}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Under a finger, ${moment} ${how}` })
  const ids: string[] = []
  for (let i = 0; i < 260; i++) ids.push((await thread.send(`Message ${i}\nand a second line\nand a third`)).id)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
  const list = p.locator('.app > .chat .chat-history')
  const late = Promise.withResolvers<void>()
  let asked = 0, holds = how !== 'hole'
  await p.route((url) => url.pathname.endsWith(`/channels/${thread.id}/messages`) && url.searchParams.has('before'), async (r) => { if (!holds) return r.continue(); asked++; await late.promise; await r.continue().catch(() => {}) })
  await f.go(p, `#/c/${thread.id}`)
  await expect.poll(() => list.locator('.message').count()).toBe(50)
  const hole = list.locator('[data-gap]')
  if (how === 'hole') {
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${thread.id}/${ids[60]}`)
    await hole.waitFor({ state: 'attached' })
    await list.locator(`#m-${ids[60]}`).waitFor()
    await p.waitForTimeout(3000)
    holds = true
  }
  await p.waitForTimeout(1200)
  // A little below the top, at rest.
  await list.evaluate((el) => { const hole = el.querySelector('[data-gap]'); el.dispatchEvent(new Event('touchstart', { bubbles: true })); el.scrollTop = 900 + (hole ? hole.getBoundingClientRect().bottom - el.firstElementChild!.getBoundingClientRect().top : 0); el.dispatchEvent(new Event('touchend', { bubbles: true })) })
  if (how === 'hole') await list.dispatchEvent('wheel', { deltaY: -12 })
  await expect.poll(() => asked).toBeGreaterThan(0)
  await p.waitForTimeout(900)
  const count = await list.locator('.message').count()
  const going = list.evaluate((el, { moment, to }) => new Promise<{ off: number[]; end: number; rows: number }>((done) => {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    const at = () => own.get!.call(el) as number, put = (top: number) => own.set!.call(el, top)
    const view = el.getBoundingClientRect(), row = [...el.querySelectorAll<HTMLElement>('.message')].find((r) => r.getBoundingClientRect().top > view.top + 250)!
    const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
    const old = (() => { try { new Touch({ identifier: 7, target: row, clientX: 0, clientY: 0 }); return false } catch { return true } })()
    const fire = (type: string, y: number, down: boolean) => {
      const t = old ? doc.createTouch!(window, row, 7, 120, y, 120, y) : new Touch({ identifier: 7, target: row, clientX: 120, clientY: y })
      const touches = (all: Touch[]) => (old ? doc.createTouchList!(...all) : all) as unknown as Touch[]
      row.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: touches(down ? [t] : []), targetTouches: touches(down ? [t] : []), changedTouches: touches([t]) }))
    }
    const foot = () => row.getBoundingClientRect().bottom
    const was = foot(), y = 300, off: number[] = []
    let stood = at(), slipped = false
    const slip = () => {
      if (slipped) return
      slipped = true
      changes.disconnect()
      Reflect.deleteProperty(el, 'scrollTop')
      let went = 0
      fire('touchstart', y, true)
      const step = () => {
        if (went === 60) {
          fire('touchend', y + went, false)
          if (to) location.hash = to
          return void setTimeout(() => done({ off, end: Math.round(foot() - was - went), rows: el.querySelectorAll('.message').length }), 1200)
        }
        went += 5
        fire('touchmove', y + went, true)
        put(stood - went)
        // As the frame shows it, once the page has heard of the scroll.
        requestAnimationFrame(() => { const line = new MessageChannel(); line.port1.onmessage = () => { off.push(Math.round(foot() - was - went)); step() }; line.port2.postMessage(0) })
      }
      step()
    }
    // Where the list stood for the system is where it stood before this step of the page.
    const changes = new MutationObserver((all) => {
      if (moment === 'drawn' && all.some((c) => [...c.addedNodes].some((n) => n instanceof HTMLElement && (n.matches('.message') || n.querySelector('.message'))))) setTimeout(slip)
    })
    changes.observe(el, { childList: true, subtree: true })
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: at, set: (top: number) => {
      stood = at()
      put(top)
      if (moment === 'placed' && at() > stood + 1000) setTimeout(slip)
    } })
    setTimeout(() => done({ off: [NaN], end: NaN, rows: el.querySelectorAll('.message').length }), 15_000)
  }), { moment, to: how === 'goes' ? `#/c/${thread.id}/${ids[215]}` : '' })
  await p.waitForTimeout(100)
  late.resolve()
  const { off, end, rows } = await going
  expect(rows, 'they are in').toBeGreaterThan(count)
  // The first frame is the one in which the page hears of it.
  expect(off.slice(1).filter((by) => Math.abs(by) > 2), 'px what he reads was off his finger, frame by frame').toEqual([])
  if (how === 'goes') {
    const there = () => list.evaluate((el, id) => { const view = el.getBoundingClientRect(), row = el.querySelector(`#m-${id}`)!.getBoundingClientRect(); return row.top >= view.top && row.bottom <= view.bottom }, ids[215]!)
    expect(await there(), 'the message he went to is in view').toBe(true)
    await p.waitForTimeout(800)
    expect(await there(), 'and stays there').toBe(true)
  } else expect(Math.abs(end), `once he has let go it stands where he left it (${end})`).toBeLessThanOrEqual(2)
  await p.context().close()
}, 120_000)
