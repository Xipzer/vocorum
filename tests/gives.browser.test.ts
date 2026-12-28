// An iPhone's and an iPad's lists give under the finger also when all of it fits (web/src/styles/69-gives.css). Walked over every
// page: one that scrolls and is not in that sheet's rule stands rigid, and one that is in it inside another that scrolls would
// take the finger from it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, walkSurfaces, type Filled } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (!behaviour) return; process.env['VOCORUM_DOCK'] = '1'; f = await startFold({ motion: true }); s = await fillSurfaces(f) }, 180_000)
afterAll(async () => { delete process.env['VOCORUM_DOCK']; await f?.stop() })

/** The system's own spring, as the app asks for it. */
const apple = (p: Page) => p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
/** These move as a whole, stand in a line, or are a box inside something that gives. */
const NOT = '.sheet:not(.whole), .modal-body, .choice-options, .give-list, .wait-sections, .composer, .talk-stage, .emoji-rail, .help-cards, pre, textarea, .pin-body, .xterm-viewport'

for (const screen of ['phone', 'iPad'] as const) test.skipIf(!behaviour)(`${screen}: every page and list gives, and none takes the finger from another`, async () => {
  const wrong = new Set<string>()
  const missed = await walkSurfaces(f, s, screen, async (p) => {
    for (const said of await p.evaluate((NOT) => {
      const name = (el: Element) => `${el.localName}.${[...el.classList].join('.')}`, out: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>('body *')) {
        const c = getComputedStyle(el), gives = getComputedStyle(el, '::before').height === `${el.clientHeight + 1}px`
        // A strip of buttons beside one another is no list.
        const scrolls = /auto|scroll/.test(c.overflowY) && el.clientHeight > 100 && !el.matches(NOT)
        const room = el.scrollHeight - el.clientHeight
        if (scrolls && room < 1) out.push(`${name(el)} is rigid`)
        if (!gives || !/auto|scroll/.test(c.overflowY)) continue
        for (let up = el.parentElement; up; up = up.parentElement) if (room <= 1 && /auto|scroll/.test(getComputedStyle(up).overflowY) && up.scrollHeight - up.clientHeight > 1) out.push(`${name(el)} takes the finger from ${name(up)}`)
      }
      return out
    }, NOT)) wrong.add(said)
  }, undefined, undefined, undefined, apple)
  expect([...wrong]).toEqual([])
  expect(missed).toEqual([])
}, 500_000)

test.skipIf(!behaviour)('phone: a chat that fits stands where it stood, at its newest message, and a row that comes in above is seen', async () => {
  const at = async (gives: boolean) => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    if (gives) await apple(p)
    try {
      const thread = await f.demo.kimaki.threads.create({ name: `Short ${gives}` })
      const all = []
      for (let i = 0; i < 3; i++) all.push(await thread.send(`Line ${i}`))
      await f.go(p, `#/c/${thread.id}`)
      const list = p.locator('.app > .chat .chat-history'), last = list.locator(`#m-${all.at(-1)!.id}`)
      await last.waitFor(); await p.waitForTimeout(1200)
      const y = () => last.evaluate((el) => el.getBoundingClientRect().top)
      const before = await y(), room = await list.evaluate((el) => el.scrollHeight - el.clientHeight)
      // As it comes to rest after a pull at its foot.
      await list.evaluate((el) => { el.scrollTop = 1 })
      await p.waitForTimeout(400)
      const arrow = await p.getByRole('button', { name: 'Jump to present' }).count()
      const next = await thread.send('One more')
      await list.locator(`#m-${next.id}`).waitFor(); await p.waitForTimeout(800)
      const end = await list.evaluate((el) => { const r = [...el.querySelectorAll('[id^="m-"]')].at(-1)!.getBoundingClientRect(); return Math.round(el.getBoundingClientRect().bottom - r.bottom) })
      return { before, room, arrow, end }
    } finally { await p.context().close() }
  }
  const [was, now] = [await at(false), await at(true)]
  expect(was.room).toBe(0)
  expect(now.room).toBe(1)
  expect(now.before).toBe(was.before)
  expect(now.arrow).toBe(0)
  expect(Math.abs(now.end - was.end)).toBeLessThanOrEqual(1)
}, 120_000)
