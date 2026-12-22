// A card over a card and the one beneath move as one (his film, 21 Dec 23:42: Settings pulled off his
// profile, which stayed dark and small for 130 ms after Settings had gone, then jumped, and jumped
// again at its foot): under a finger the one beneath is as far forward as the top one is off; let go,
// or closed by Back, both go on one clock, from one point, and the bar at its foot stays there.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { liftOff, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const cards = [
  { name: 'Settings over his profile', over: '.settings-layer.phone', beneath: '.sheet.self-sheet', open: async (p: Page) => {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-list').waitFor()
  } },
  { name: "a person's profile over the chat's page", over: '.sheet.profile-sheet', beneath: '.sheet.panel-sheet', open: async (p: Page) => {
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator('.sheet.panel-sheet')
    await page.getByRole('tab', { name: 'Members' }).tap()
    await page.locator('.member-card button.member').filter({ hasText: 'owner' }).first().tap()
    await p.locator('.sheet.profile-sheet').waitFor()
  } },
]
type Card = (typeof cards)[number]

const open = async (card: Card) => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await card.open(p)
  await settle(p)
  return p
}
// The top card's way off (0 to 1), the lower one's way forward by its size and by its light, whether
// it grows from the one point 160 over its top, and how far its foot bar stands from its foot. `share`:
// of the top card's move, with every move held there.
const look = (p: Page, card: Card, share?: number) => p.evaluate(({ over, beneath, share }) => {
  const top = document.querySelector<HTMLElement>(over)!, low = document.querySelector<HTMLElement>(beneath)!
  if (share !== undefined) {
    const moves = document.getAnimations()
    for (const a of moves) a.pause()
    const on = top.getAnimations()[0]!.effect!.getComputedTiming().endTime as number
    for (const a of moves) if (Number.isFinite(a.effect!.getComputedTiming().endTime)) a.currentTime = Math.min(on * share, a.effect!.getComputedTiming().endTime as number)
  }
  const s = getComputedStyle(low), scale = s.scale === 'none' ? 1 : Number(s.scale)
  const box = low.getBoundingClientRect(), full = low.offsetHeight, rest = window.innerHeight - full - 160
  const bar = low.querySelector('.profile-dock')?.getBoundingClientRect()
  return {
    off: new DOMMatrix(getComputedStyle(top).transform).m42 / top.offsetHeight,
    size: (scale - 0.94) / 0.06,
    light: (Number(/brightness\(([\d.]+)\)/.exec(s.filter)?.[1] ?? 1) - 0.71) / 0.29,
    drift: box.bottom - rest - (window.innerHeight - rest) * scale,
    bar: bar ? (box.bottom - bar.bottom) / scale : 16,
    bare: top.getBoundingClientRect().top - box.bottom,
  }
}, { ...card, open: undefined, share })
const asOne = (now: Awaited<ReturnType<typeof look>>, when: string) => {
  expect(Math.abs(now.size - now.off), `${when}: its size, ${now.size.toFixed(2)} for ${now.off.toFixed(2)}`).toBeLessThan(0.03)
  expect(Math.abs(now.light - now.off), `${when}: its light, ${now.light.toFixed(2)} for ${now.off.toFixed(2)}`).toBeLessThan(0.03)
  expect(Math.abs(now.drift), `${when}: from one point`).toBeLessThan(1)
  expect(Math.abs(now.bar - 16), `${when}: its foot bar`).toBeLessThan(1)
  // Its foot is never seen above the top card's head, with the app bare between the two.
  expect(now.bare, `${when}: bare below it`).toBeLessThan(1)
}
const SHARES = [0.1, 0.3, 0.6, 0.9]
// A slow pull by its head, still at its end: how far it goes decides.
const pull = async (p: Page, card: Card, by: number) => {
  const from = await p.locator(card.over).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 24 } })
  await stroke(p, from, 'down', [[by * 0.2, 60], [by * 0.5, 160], [by * 0.8, 260], [by, 360], [by, 560]], true)
}

for (const card of cards) {
  test.skipIf(!ready)(`${card.name}: drawn by a finger, let go and sent off, the one beneath keeps step`, async () => {
    const p = await open(card)
    try {
      asOne(await look(p, card), 'at rest')
      // Let go early it goes back, and the one beneath steps back with it.
      await pull(p, card, 60)
      asOne(await look(p, card), 'drawn a little')
      await liftOff(p)
      for (const share of SHARES) asOne(await look(p, card, share), `going back, ${share}`)
      await p.evaluate(() => { for (const a of document.getAnimations()) a.play() })
      await settle(p)
      const back = await look(p, card)
      expect([back.off, back.size]).toEqual([0, 0])
      asOne(back, 'back')
      await pull(p, card, 480)
      const held = await look(p, card)
      expect(held.off).toBeGreaterThan(0.4)
      asOne(held, 'drawn far')
      await liftOff(p)
      for (const share of SHARES) asOne(await look(p, card, share), `going off, ${share}`)
      await p.evaluate(() => { for (const a of document.getAnimations()) a.play() })
      await p.locator(card.over).waitFor({ state: 'detached' })
      await settle(p)
      expect(await p.locator(card.beneath).evaluate((el) => [getComputedStyle(el).scale, getComputedStyle(el).filter])).toEqual(['none', 'none'])
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${card.name}: closed by Back, the one beneath comes forward with it`, async () => {
    const p = await open(card)
    try {
      await p.evaluate(async (over) => {
        history.back()
        while (!document.querySelector(over)!.closest('[data-leaving]')) await new Promise(requestAnimationFrame)
        for (const a of document.getAnimations()) a.pause()
      }, card.over)
      for (const share of SHARES) asOne(await look(p, card, share), `${share} of the way`)
    } finally { await p.context().close() }
  }, 60_000)
}
