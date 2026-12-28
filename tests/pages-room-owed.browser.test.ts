// Older messages, or the outlines of those on their way, that went in as his finger came down have no room in the list yet
// (web/src/reading-place.ts): it comes once nothing moves the list. What comes into the foot of the chat meanwhile, or goes, moves
// what he reads by that alone; and what changes just after they have got their room, by nothing at all.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Case = 'reply' | 'grows' | 'files'
/** What he sees from the step on that draws them: how far the message over the box is from it before and after, how far it went,
 *  and its places frame by frame. */
const looks = (p: Page, what: Case) => p.locator('.app > .chat .chat-history').evaluate((el, what) => new Promise<{ lifted: number; was: number; is: number; went: number; path: number[] }>((done) => {
  const chat = el.closest('.chat')!, foot = chat.querySelector('.chat-foot')!, first = el.firstElementChild as HTMLElement
  const rows = () => [...el.querySelectorAll<HTMLElement>('.message')], top = () => foot.getBoundingClientRect().top
  let row!: HTMLElement, y = 0, at = 0, was = 0
  const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
  const old = (() => { try { new Touch({ identifier: 7, target: el, clientX: 0, clientY: 0 }); return false } catch { return true } })()
  const finger = (type: string, x: number, down: boolean) => {
    const t = old ? doc.createTouch!(window, row, 7, x, y, x, y) : new Touch({ identifier: 7, target: row, clientX: x, clientY: y })
    const touches = (all: Touch[]) => (old ? doc.createTouchList!(...all) : all) as unknown as Touch[]
    row.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: touches(down ? [t] : []), targetTouches: touches(down ? [t] : []), changedTouches: touches([t]) }))
  }
  const place = () => row.getBoundingClientRect().bottom, lift = () => -Math.min(0, parseFloat(first.style.marginTop) || 0)
  const path: number[] = []
  let lifted = 0, over = false
  // As the frame shows it.
  const frame = () => { if (!over) requestAnimationFrame(() => { const line = new MessageChannel(); line.port1.onmessage = () => { path.push(Math.round(place() - at)); frame() }; line.port2.postMessage(0) }) }
  const finish = () => setTimeout(() => { over = true; done({ lifted, was, is: top() - place(), went: place() - at, path }) }, 1500)
  const along = (to: number, then: () => void) => {
    let x = 300
    const step = () => {
      if (x === to) { finger('touchend', x, false); return then() }
      x -= 10
      finger('touchmove', x, true)
      setTimeout(step, 16)
    }
    setTimeout(step, 100)
  }
  const comes = what === 'reply' ? '.history-skeleton' : '.message', drawn = new MutationObserver((all) => {
    if (!all.some((one) => [...one.addedNodes].some((n) => n instanceof HTMLElement && (n.matches(comes) || n.querySelector(comes))))) return
    drawn.disconnect()
    row = rows().findLast((one) => one.getBoundingClientRect().bottom < top() - 4)!
    y = row.getBoundingClientRect().top + 10
    at = place()
    was = top() - at
    finger('touchstart', 300, true)
    lifted = lift()
    frame()
    if (what === 'reply') {
      const count = rows().length, are = () => (rows().length > count ? finish() : setTimeout(are, 20))
      along(170, () => { document.dispatchEvent(new Event('replied')); are() })
    }
    else if (what === 'files') along(280, () => { chat.querySelector<HTMLElement>('.chat-foot button[aria-label^="Remove"]')!.click(); finish() })
    else {
      const given = new MutationObserver(() => {
        if (lift()) return
        given.disconnect()
        // (In a frame, which sees to it before it is shown.)
        setTimeout(() => requestAnimationFrame(() => { const all = rows(); all[all.indexOf(row) - 3]!.style.paddingBottom = '30px'; finish() }), 60)
      })
      given.observe(first, { attributes: true, attributeFilter: ['style'] })
      setTimeout(() => finger('touchend', 300, false), 300)
    }
  })
  drawn.observe(el, { childList: true, subtree: true })
}), what)

for (const [what, name, older] of [
  ['reply', 'a reply he swipes for before they are here', 90],
  ['grows', 'a message above that grows just after', 90],
  // (Hardly more than their outlines took.)
  ['files', 'files that go, and are higher than the few that came', 7],
] as const) test.skipIf(!behaviour)(`older messages that wait for their room, and ${name}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Meets ${what}` })
  for (let i = 0; i < 50 + older; i++) await thread.send(`Message ${i}\nand a second line\nand a third`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
    const list = p.locator('.app > .chat .chat-history'), late = Promise.withResolvers<void>()
    let asked = 0
    await p.route((url) => url.pathname.endsWith(`/channels/${thread.id}/messages`) && url.searchParams.has('before'), async (r) => { asked++; await late.promise; await r.continue().catch(() => {}) })
    await f.go(p, `#/c/${thread.id}`)
    await expect.poll(() => list.locator('.message').count()).toBe(50)
    if (what === 'files') await p.locator('.app > .chat .composer input[type=file]').first().setInputFiles({ name: 'beans.txt', mimeType: 'text/plain', buffer: Buffer.from('beans') })
    await p.waitForTimeout(1300)
    // A little below the top, at rest.
    const scrollUp = () => list.evaluate((el) => { el.dispatchEvent(new Event('touchstart', { bubbles: true })); el.scrollTop = 900; el.dispatchEvent(new Event('touchend', { bubbles: true })) })
    if (what !== 'reply') {
      await scrollUp()
      await expect.poll(() => asked).toBeGreaterThan(0)
      await p.waitForTimeout(900)
    }
    const replied = p.evaluate(() => new Promise<void>((done) => document.addEventListener('replied', () => done(), { once: true })))
    const seen = looks(p, what)
    if (what === 'reply') {
      await scrollUp()
      await replied
    }
    await p.waitForTimeout(what === 'reply' ? 600 : 100)
    late.resolve()
    const { lifted, was, is, went, path } = await seen
    expect(lifted, 'px they wait for').toBeGreaterThan(0)
    if (what === 'files') expect(went, `the box went by more than they had waited for (${lifted})`).toBeGreaterThan(lifted)
    if (what === 'reply') expect(went).toBeLessThan(-20)
    expect(Math.abs(is - was), `px what he reads is off its place by the box (${was} to ${is})`).toBeLessThanOrEqual(2)
    const [least, most] = [Math.min(0, went) - 2, Math.max(0, went) + 2]
    expect(path.filter((by) => by < least || by > most), 'its places beside the way').toEqual([])
  } finally { await p.context().close() }
}, 120_000)
