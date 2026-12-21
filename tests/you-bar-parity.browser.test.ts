// The user bar and Home as Discord shows them (Xipz, 20 Dec): the mic muted and red before any
// call, Discord's tooltips on the bar's controls, Settings' cog turning on hover as Discord's does
// (still with reduced motion), and Home on the rail as our own mark, as Discord's is its logo.
// YOU_BAR_PARITY_SHOTS takes stills in both themes.

import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function open(theme = 'vocorum', storage: Record<string, string> = {}) {
  const p = await f.page({ width: 1280, height: 800 }, { theme, ...storage })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.user-audio').waitFor()
  return p
}

const tip = async (p: Page) => {
  const t = p.locator('.tip:not(.out)')
  await t.waitFor()
  return (await t.innerText()).trim()
}

test.skipIf(!behaviour)('before any call the mic is muted, and red, until he unmutes', async () => {
  const p = await open()
  try {
    const mic = p.locator('.user-audio-pair').first()
    const button = mic.locator('button').first()
    expect(await button.getAttribute('aria-label')).toBe('Unmute')
    expect(await button.getAttribute('aria-pressed')).toBe('true')
    expect(await mic.getAttribute('class')).toContain('off')
    const [glyph, danger] = await button.evaluate((b) => [getComputedStyle(b).color, getComputedStyle(document.documentElement).getPropertyValue('--danger-icon')])
    const probe = await p.evaluate((c) => { const s = document.createElement('i'); s.style.color = c; document.body.append(s); const v = getComputedStyle(s).color; s.remove(); return v }, danger.trim())
    expect(glyph).toBe(probe)
    // His choice is kept: unmuted once, a new page starts unmuted.
    await button.click()
    expect(await button.getAttribute('aria-label')).toBe('Mute')
    await p.reload()
    await p.locator('.user-audio').waitFor()
    expect(await p.locator('.user-audio-pair button').first().getAttribute('aria-label')).toBe('Mute')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("the bar's controls say Discord's words in the app's tooltip", async () => {
  const p = await open()
  try {
    const said: string[] = []
    for (const name of ['Unmute', 'Microphone options', 'Deafen', 'Audio output options', 'Open settings']) {
      await p.locator('.user-audio').getByRole('button', { name, exact: true }).hover()
      said.push(await tip(p))
    }
    expect(said).toEqual(['Unmute', 'Input Options', 'Deafen', 'Output Options', 'User Settings'])
    // No native title is left to show beside it.
    expect(await p.locator('.user-audio button[title]').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("Settings' cog turns half a turn on hover as Discord's, and stays still with reduced motion", async () => {
  const p = await open()
  try {
    const cog = p.locator('.user-audio .you-settings svg')
    const spin = () => cog.evaluate((s) => { const c = getComputedStyle(s); return [c.animationName, c.animationDuration] })
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    expect(await spin()).toEqual(['none', '0s'])
    await p.locator('.user-audio .you-settings').hover()
    expect(await spin()).toEqual(['you-cog', '1.1s'])
    // Halfway through it has turned clockwise, part of the half turn.
    await p.waitForTimeout(550)
    const angle = await cog.evaluate((s) => { const m = new DOMMatrix(getComputedStyle(s).transform); return Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI) })
    expect(angle).toBeGreaterThan(20)
    await p.mouse.move(0, 0)
    expect((await spin())[0]).toBe('none')
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await p.locator('.user-audio .you-settings').hover()
    expect((await spin())[0]).toBe('none')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("Home on the rail is Vocorum's own mark, named Direct Messages", async () => {
  const p = await open('vocorum', { homeIcon: 'onyx-liquid' })
  try {
    const home = p.locator('.rail-item[aria-label="Direct messages"]')
    // A retired icon uses the same replacement as Settings.
    expect(await home.locator('.rail-home img').getAttribute('src')).toBe('/icons/onyx-satin.svg')
    await home.hover()
    expect(await tip(p)).toBe('Direct Messages')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready || !process.env['YOU_BAR_PARITY_SHOTS'])('stills', async () => {
  const out = process.env['YOU_BAR_PARITY_SHOTS']!
  fs.mkdirSync(out, { recursive: true })
  for (const theme of ['vocorum', 'dark']) {
    const p = await open(theme)
    // Motion on, so the cog is caught part way round.
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    const bar = (await p.locator('.user-panel').boundingBox())!
    const clip = { x: 0, y: bar.y - 50, width: 400, height: bar.height + 58 }
    await p.mouse.move(0, 0)
    await p.waitForTimeout(300)
    await p.screenshot({ path: path.join(out, `${theme}-bar.png`), clip })
    // By place, not name, so the same stills come from a build before this change.
    for (const [at, file] of [['.user-audio-pair:first-child > button:first-child', 'unmute'], ['.user-audio-pair:first-child > button:last-child', 'input'], ['.user-audio > button', 'settings']] as const) {
      await p.locator(at).hover()
      // Before, these had only the browser's own title, which a screenshot does not show.
      await p.locator('.tip:not(.out)').waitFor({ timeout: 1500 }).catch(() => {})
      await p.waitForTimeout(250)
      await p.screenshot({ path: path.join(out, `${theme}-${file}.png`), clip })
    }
    const home = (await p.locator('.rail-home').boundingBox())!
    await p.mouse.move(0, 0)
    await p.waitForTimeout(250)
    await p.screenshot({ path: path.join(out, `${theme}-home.png`), clip: { x: 0, y: Math.max(0, home.y - 12), width: 72, height: home.height + 24 } })
    await p.context().close()
  }
}, 120_000)
