// A finger that comes down on a card while it is still on its way up has it from there, as Discord's: the card
// goes on under the finger from where it was, the dark behind it as light as the card is far. Its own way in went
// on over the finger until it was done, and the card then jumped to where the finger had got to.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { liftOff, settle, stroke } from './touch-kit.ts'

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
]

const look = (p: Page, card: string, dim: string, part?: string) => p.evaluate(({ card, dim, part }) => {
  const el = document.querySelector<HTMLElement>(card)!, y = el.getBoundingClientRect().top, down = new DOMMatrix(getComputedStyle(el).transform).m42
  // What of it shows once it is up: a menu that opens part way has the rest of it under the glass.
  return { down, h: innerHeight - (y - down), dark: Number(getComputedStyle(document.querySelector(dim)!, part).opacity), y }
}, { card, dim, part })

for (const kind of kinds)
  test.skipIf(!behaviour)(`${kind.name}: a finger takes it on its way up, where it is`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .menu').tap()
      await p.locator('.sidebar.open').waitFor()
      await settle(p)
      // Its way in, held in its first frames where a third of the card is still to come.
      const held = p.evaluate(async (card) => {
        for (;;) {
          const el = document.querySelector<HTMLElement>(card)
          if (el?.getAnimations().length) break
          await new Promise(requestAnimationFrame)
        }
        const el = document.querySelector<HTMLElement>(card)!, all = document.getAnimations().filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime))
        const at = (share: number) => { for (const a of all) a.currentTime = (a.effect!.getComputedTiming().endTime as number) * share; return new DOMMatrix(getComputedStyle(el).transform).m42 }
        for (const a of all) a.pause()
        let share = 0
        while (share < 1 && at(share) > el.offsetHeight * 0.33) share += 0.01
      }, kind.card)
      await kind.open(p)
      await held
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
