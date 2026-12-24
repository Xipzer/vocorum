// A finger that comes down on a card while it is still on its way up has it from there, as Discord's: the card
// goes on under the finger from where it was, the dark behind it as light as the card is far. Its own way in went
// on over the finger until it was done, and the card then jumped to where the finger had got to.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { FLICK, liftOff, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const kinds: Array<{ name: string; card: string; dim: [string, string?]; open: (p: Page) => Promise<unknown> }> = [
  { name: 'a panel, Agents', card: '.agents-panel', dim: ['.panel-shield'], open: (p: Page) => p.locator('.sidebar .user-panel .agents-button').tap() },
  { name: 'a dialog, Create Channel', card: '.overlay > .modal', dim: ['.overlay', '::before'], open: async (p: Page) => {
    await p.locator('.channel-list .category-name').first().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 40, clientY: r.y + 10 })) })
    await settle(p)
    await p.locator('.sheet-layer').getByRole('menuitem', { name: 'Create Channel' }).tap()
  } },
  { name: "a menu, a channel's", card: '.sheet-layer.phone > .sheet', dim: ['.sheet-layer.phone', '::before'], open: (p: Page) =>
    p.locator(`.channel-list [data-nav="${f.demo.website.id}"]`).evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 40, clientY: r.y + 10 })) }) },
]
const phone = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .menu').tap()
  await p.locator('.sidebar.open').waitFor()
  await settle(p)
  return p
}

const look = (p: Page, card: string, dim: string, part?: string) => p.evaluate(({ card, dim, part }) => {
  const el = document.querySelector<HTMLElement>(card)!, y = el.getBoundingClientRect().top, down = new DOMMatrix(getComputedStyle(el).transform).m42
  // What of it shows once it is up: a menu that opens part way has the rest of it under the glass.
  return { down, h: innerHeight - (y - down), dark: Number(getComputedStyle(document.querySelector(dim)!, part).opacity), y }
}, { card, dim, part })

for (const kind of kinds)
  test.skipIf(!behaviour)(`${kind.name}: a finger takes it on its way up, where it is`, async () => {
    const p = await phone()
    try {
      // Its way in, held in its first frames where a third of the card is still to come.
      const held = p.evaluate(async (card) => {
        for (;;) {
          const el = document.querySelector<HTMLElement>(card)
          if (el?.getAnimations().length) break
          await new Promise(requestAnimationFrame)
        }
        const el = document.querySelector<HTMLElement>(card)!, all = document.getAnimations().filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime) && !(a.effect as KeyframeEffect).target?.closest('[data-leaving]'))
        const at = (share: number) => { for (const a of all) a.currentTime = (a.effect!.getComputedTiming().endTime as number) * share; return new DOMMatrix(getComputedStyle(el).transform).m42 }
        for (const a of all) a.pause()
        let share = 0
        while (share < 1 && at(share) > el.offsetHeight * 0.33) share += 0.01
      }, kind.card)
      await kind.open(p)
      await held
      // What it was chosen from is gone: as long as that is still drawn there, a press is nobody's.
      await expect.poll(() => p.locator('[data-leaving]').count()).toBe(0)
      const from = await look(p, kind.card, ...kind.dim)
      expect(from.down, 'still on its way').toBeGreaterThan(20)
      await stroke(p, { x: 195, y: Math.min(820, from.y + 24) }, 'down', [[15, 40], [30, 90], [40, 140], [40, 400]], true)
      const now = await look(p, kind.card, ...kind.dim)
      expect(Math.abs(now.down - from.down - 40), `under the finger: ${JSON.stringify({ from, now })}`).toBeLessThan(2)
      expect(Math.abs(now.dark - (1 - now.down / now.h)), `the dark: ${JSON.stringify(now)}`).toBeLessThan(0.03)
      await liftOff(p)
      await expect.poll(async () => (await p.locator(kind.card).count()) ? (await look(p, kind.card, ...kind.dim)).down : 0).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

// Let go and going, it is nobody's any more: what is dark behind it goes with it, nothing on it is pressed, and beside it
// the page is his at once. (A menu's dark stood still until the lift and a dialog took presses until it was gone.)
for (const kind of kinds)
  test.skipIf(!behaviour)(`${kind.name}: thrown down it takes its dark along, and no press`, async () => {
    const p = await phone()
    try {
      await kind.open(p)
      await p.locator(kind.card).waitFor()
      await settle(p)
      const at = await look(p, kind.card, ...kind.dim)
      // Its way out, held where half of it is still to be seen.
      const going = p.evaluate(async (card) => {
        for (;;) {
          const el = document.querySelector<HTMLElement>(card), run = el?.getAnimations().find((a) => a.id === 'sheet-go')
          if (el && run) {
            const all = document.getAnimations().filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime))
            for (const a of all) a.pause()
            for (let t = 0; t <= 1 && new DOMMatrix(getComputedStyle(el).transform).m42 < el.offsetHeight / 2; t += 0.01) for (const a of all) a.currentTime = (a.effect!.getComputedTiming().endTime as number) * t
            return true
          }
          await new Promise(requestAnimationFrame)
        }
      }, kind.card)
      await stroke(p, { x: 195, y: Math.min(820, at.y + 24) }, 'down', FLICK)
      await going
      const now = await look(p, kind.card, ...kind.dim)
      expect.soft(Math.abs(now.dark - (1 - now.down / now.h)), `the dark: ${JSON.stringify(now)}`).toBeLessThan(0.05)
      const under = await p.evaluate(({ card, y }) => {
        const el = document.querySelector<HTMLElement>(card)!, r = el.getBoundingClientRect(), hit = (y: number) => { const t = document.elementFromPoint(195, y); return !t || t.closest('.sheet-layer, .overlay, .side-panel') ? 'the card or its layer' : 'the page' }
        return { away: Boolean(el.closest('[data-away]')), on: hit(Math.min(innerHeight - 8, r.top + 30)), above: hit(y) }
      }, { card: kind.card, y: Math.max(120, at.y - 60) })
      expect.soft(under).toMatchObject({ away: true, on: 'the page' })
      if (!kind.card.includes('panel')) expect.soft(under.above, 'above the card').toBe('the page')
      await p.evaluate(() => { for (const a of document.getAnimations()) if (a.playState === 'paused') a.finish() })
      await p.locator(kind.card).waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 60_000)
