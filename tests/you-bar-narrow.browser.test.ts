// The user bar in a browser on a computer holds his name, the microphone, headphones and settings,
// and Agents, Machines, the Inbox (and an update) that the Windows app keeps in its title bar.
// Dragged narrower than the list opens at, those four fold into one More, as Discord's narrow web
// keeps only its own controls there, so his name is not cut to nothing; with the list folded away
// the bar is his avatar alone and his own menu lists them. At the list's first width nothing moves.
// YOU_BAR_SHOTS takes the bar at each width in both themes.

import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const WIDTHS = [['first', { width: 264, collapsed: false }], ['narrower', { width: 230, collapsed: false }], ['narrowest', { width: 200, collapsed: false }], ['folded', { width: 264, collapsed: true }]] as const

async function open(side: { width: number; collapsed: boolean }, theme = 'vocorum') {
  const p = await f.page({ width: 1280, height: 800 }, { 'column:side': JSON.stringify(side), theme })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.user-panel-me').first().waitFor()
  // The demo's one agent waiting on him has reached the bar.
  await p.waitForFunction(() => document.querySelector('.user-panel [aria-label^="Agents: 1"], .user-panel [aria-label^="More: 1"], .user-panel-me .count-badge'))
  return p
}

// Each control the bar shows, and whether it stays inside the bar.
const bar = (p: Page) => p.evaluate(() => {
  const panel = document.querySelector('.user-panel')!.getBoundingClientRect()
  const shown = [...document.querySelectorAll<HTMLElement>('.user-panel-me, .user-panel > .icon-button, .user-panel .user-audio button')].filter((c) => c.getClientRects().length && c.getBoundingClientRect().width > 0)
  const name = (c: HTMLElement) => c.classList.contains('user-panel-me') ? 'me' : [...c.classList].find((k) => (k.endsWith('-button') && k !== 'icon-button') || k === 'user-panel-more' || k === 'hub-update-badge') ?? c.getAttribute('aria-label') ?? '?'
  return {
    shown: shown.map(name),
    outside: shown.filter((c) => { const r = c.getBoundingClientRect(); return r.left < panel.left - 0.5 || r.right > panel.right + 0.5 }).map(name),
    me: Math.round(document.querySelector('.user-panel-me')!.getBoundingClientRect().width),
    // What the name lacks of its whole width, in fractions of a pixel (scrollWidth rounds).
    cut: (() => { const el = document.querySelector('.user-panel-line > span')!, text = document.createRange(); text.selectNodeContents(el); return Math.max(0, text.getBoundingClientRect().width - el.getBoundingClientRect().width) })(),
    // A count on his avatar, shown only while nothing else on the bar can carry it.
    face: [...document.querySelectorAll<HTMLElement>('.user-panel-me .count-badge')].filter((c) => c.getClientRects().length).map((c) => c.textContent),
  }
})

test.skipIf(!behaviour)('a narrow user bar folds Agents, Machines and the Inbox into one More, and keeps his name', async () => {
  const seen: Record<string, Awaited<ReturnType<typeof bar>>> = {}
  for (const [label, side] of WIDTHS) {
    const p = await open(side)
    seen[label] = await bar(p)
    await p.context().close()
  }
  // At the list's first width the bar is as it was: each button its own, no More.
  expect(seen['first']!.shown).toEqual(['me', 'agents-button', 'machines-button', 'inbox-button', 'Unmute', 'Microphone options', 'Deafen', 'Audio output options', 'Open settings'])
  // A five-letter name stands whole there: what is added to a button is taken from the buttons, not from it.
  expect(seen['first']!.cut).toBe(0)
  // Narrower: one More in their place, nothing outside the bar, and his name keeps its room
  // (before, 72 and then 42 px for his avatar and name together: the name cut to nothing).
  for (const label of ['narrower', 'narrowest']) {
    expect(seen[label]!.shown, label).toEqual(['me', 'user-panel-more', 'Unmute', 'Microphone options', 'Deafen', 'Audio output options', 'Open settings'])
    expect(seen[label]!.outside, label).toEqual([])
    expect(seen[label]!.me, label).toBeGreaterThanOrEqual(96)
  }
  // Folded: his avatar alone, whole (before, 2 px wide with Agents and Machines spilling out).
  expect(seen['folded']!.shown).toEqual(['me'])
  expect(seen['folded']!.me).toBeGreaterThanOrEqual(40)
  // The agent waiting on him is still counted, on his avatar.
  expect(seen['folded']!.face).toEqual(['1'])
  for (const label of ['first', 'narrower', 'narrowest']) expect(seen[label]!.face, label).toEqual([])
}, 120_000)

test.skipIf(!behaviour)('More lists what it holds; Agents opens above the bar, and Escape gives focus back to More', async () => {
  const p = await open(WIDTHS[1][1])
  try {
    const more = p.locator('.user-panel > .user-panel-more')
    await expect.poll(() => more.getAttribute('aria-label')).toBe('More: 1 waiting')
    await more.click()
    const menu = p.locator('.sheet').filter({ has: p.locator('.sheet-item') }).last()
    await menu.waitFor()
    const texts = (await menu.locator('.sheet-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
    expect(texts).toEqual(['Agents 1 needs you', 'Machines', 'Inbox'])
    // The menu opens up from More, clear of it, not off the foot of the window.
    const [m, b, t] = [(await menu.boundingBox())!, (await p.locator('.user-panel').boundingBox())!, (await more.boundingBox())!]
    expect(m.y + m.height).toBeLessThanOrEqual(t.y - 4)
    await menu.locator('.sheet-item', { hasText: 'Agents' }).click()
    const panel = p.locator('.agents-panel.popout')
    await panel.waitFor()
    const a = (await panel.boundingBox())!
    expect(a.y + a.height).toBeLessThanOrEqual(b.y + 0.5)
    expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1)
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    expect(await more.evaluate((el) => el === document.activeElement)).toBe(true)
    // The Inbox from the same menu, as its bell would open it.
    await more.click()
    await p.locator('.sheet-item', { hasText: 'Inbox' }).click()
    await p.locator('.inbox-panel').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with the list folded, his own menu holds Agents, Machines and the Inbox', async () => {
  const p = await open(WIDTHS[3][1])
  try {
    await p.locator('.user-panel-me').click()
    const card = p.locator('.self-card')
    await card.waitFor()
    const rows = card.locator('.self-fold > .menu-item')
    expect((await rows.allInnerTexts()).map((t) => t.replace(/\s*\d+\s*$/, '').trim())).toEqual(['Agents', 'Machines', 'Inbox'])
    await rows.filter({ hasText: 'Machines' }).click()
    await p.locator('.machines-panel').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready || !process.env['YOU_BAR_SHOTS'])('stills', async () => {
  const out = process.env['YOU_BAR_SHOTS']!
  fs.mkdirSync(out, { recursive: true })
  for (const theme of ['vocorum', 'dark'])
    for (const [label, side] of WIDTHS) {
      const p = await open(side, theme)
      await p.mouse.move(0, 0)
      await p.waitForTimeout(400)
      const b = (await p.locator('.user-panel').boundingBox())!
      await p.screenshot({ path: path.join(out, `${theme}-${label}.png`), clip: { x: 0, y: b.y - 8, width: 400, height: b.height + 16 } })
      if (label === 'narrower' && await p.locator('.user-panel-more').isVisible()) {
        await p.locator('.user-panel-more').click()
        await p.locator('.sheet-item').first().waitFor()
        await p.waitForTimeout(300)
        await p.screenshot({ path: path.join(out, `${theme}-more-menu.png`), clip: { x: 0, y: 500, width: 420, height: 300 } })
      }
      await p.context().close()
    }
}, 180_000)
