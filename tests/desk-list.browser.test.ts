// The channel list against Discord's desktop app (his side-by-side capture of 12 Dec, the same server
// and channel in two 2560 windows):
// - a private channel (one @everyone may not view) carries a lock on its glyph, on every form factor,
//   as Discord's on a computer and on iOS: the # (a megaphone, a speaker) with a small lock at its top
//   right; every other channel keeps its plain glyph;
// - on a computer the list is a panel beside the rail: no gap between them, the rail outside it, a
//   hairline along its top and left and a 12px top-left corner, as Discord's;
// - channel rows 32 tall on a 34 pitch with 16px medium names, thread rows the same pitch with 14px
//   names, and the "N older" row (kept, his ruling) at a thread row's size and pitch.
// FOLD_SHOTS takes the list at 1440x900 and 2560x1440 in both themes, as the Windows app draws it.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../web/src/perms.ts'
import { behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
const made: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guild = f.hub.options.config.guildId
  const owner = await pairedDevice(f.hub, 'desk-list')
  // As Create Channel's Private switch makes one: @everyone may not view it, its maker may.
  const secret = [{ id: guild, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: f.owner, type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' }]
  for (const [name, type, hidden] of [['war-room', 0, true], ['open-plaza', 0, false], ['dispatches', 5, true], ['huddle', 2, true]] as const)
    made[name] = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name, type, ...(hidden && { permission_overwrites: secret }) } })).id as string
  // Threads under #kimaki: two to list, and enough read and quiet ones for an "N older" row.
  for (const name of ['Rollout checklist', 'Latency budget']) await (await f.demo.kimaki.threads.create({ name })).send('Underway.')
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const box = (p: Page, selector: string) => p.locator(selector).locator('visible=true').first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) } })
const style = (p: Page, selector: string, ...props: string[]) => p.locator(selector).locator('visible=true').first().evaluate((el, names) => names.map((n) => getComputedStyle(el).getPropertyValue(n)), props)
const row = (p: Page, name: string) => p.locator(`.sidebar [data-nav="${made[name]}"]`)

/** Which rows carry the lock, and what the others draw. */
async function glyphs(p: Page) {
  const out: Record<string, string> = {}
  for (const name of Object.keys(made)) {
    const r = row(p, name)
    await r.waitFor()
    out[name] = await r.locator('.hash').evaluate((el) => {
      const svg = el.querySelector('svg')
      if (!svg) return el.textContent ?? ''
      const d = svg.querySelector('path')?.getAttribute('d') ?? ''
      return `${svg.getAttribute('class') ?? ''}|${d.length}`
    })
  }
  return out
}

async function expectLocks(p: Page) {
  const g = await glyphs(p)
  // A computer's plain # is the row's own text; a phone draws both, the locked one its own way.
  expect(g['open-plaza']).toMatch(/^(#|list-mark\|\d+)$/)
  expect(g['war-room']).toMatch(/^(hash-lock|list-mark)\|/)
  expect(g['war-room']).not.toBe(g['open-plaza'])
  expect(await row(p, 'war-room').getAttribute('data-private')).toBe('true')
  expect(await row(p, 'open-plaza').getAttribute('data-private')).toBeNull()
  // The announcement and voice channels draw their locked glyphs, not the plain ones.
  expect(await row(p, 'dispatches').getAttribute('data-private')).toBe('true')
  expect(await row(p, 'huddle').getAttribute('data-private')).toBe('true')
  // The visual lock is also part of the row's accessible name. Keep the
  // channel name and don't announce the lock on ordinary siblings.
  const locked = p.getByRole('button', { name: /Private channel \(locked\)/i })
  for (const name of ['war-room', 'dispatches', 'huddle']) {
    expect(await locked.and(row(p, name)).filter({ hasText: name }).count()).toBe(1)
  }
  expect(await locked.and(row(p, 'open-plaza')).count()).toBe(0)
  // The locked # is the size of a plain # beside it: its ink as tall, within a pixel.
  const ink = async (name: string) => row(p, name).locator('.hash').evaluate((el) => {
    const svg = el.querySelector('svg')
    // The icon's # runs 16 of its 24 units, plus its 1.75px line; Inter's # is 0.72 of its size.
    if (svg) return (svg.getBoundingClientRect().height * 16) / 24 + 1.75
    return parseFloat(getComputedStyle(el).fontSize) * 0.72
  })
  expect(Math.abs((await ink('war-room')) - (await ink('open-plaza')))).toBeLessThanOrEqual(1)
  // Threads never carry it.
  expect(await p.locator('.sidebar .tree .channel[data-private]').count()).toBe(0)
}

test.skipIf(!behaviour)('a computer: only the private channels carry the lock', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await expectLocks(p)
  await p.context().close()
}, 60_000)

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`a phone: only the private channels carry the lock (as ${mode})`, async () => {
    const p = await f.page('phone', {}, { touch: true, ...(app as AppMode) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar.open .channel').first().waitFor()
    await expectLocks(p)
    // The phone's panel keeps its own corner.
    expect(await style(p, '.sidebar .side-main', 'border-top-left-radius', 'border-left-width', 'border-top-width')).toEqual(['24px', '1px', '1px'])
    await p.context().close()
  }, 60_000)

for (const size of [{ width: 1440, height: 900 }, { width: 2560, height: 1440 }, { width: 800, height: 700 }])
  for (const windows of [false, true])
    test.skipIf(!behaviour)(`a computer at ${size.width}x${size.height}${windows ? ' (the Windows app)' : ''}: the list is a panel beside the rail, rows on Discord's pitch`, async () => {
      const p = await f.page(size, {}, { windows })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.sidebar .tree .channel').first().waitFor()
      await p.waitForTimeout(400)
      const rail = await box(p, '.sidebar .rail'), main = await box(p, '.sidebar .side-main'), chat = await box(p, '.chat')
      // The rail is outside the panel, with no gap: the panel's hairline is the one edge between them.
      expect(rail.right).toBe(main.left)
      expect(rail.top).toBeLessThanOrEqual(main.top)
      expect(await style(p, '.sidebar .side-main', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-left-width', 'border-top-width', 'border-right-width')).toEqual(['12px', '0px', '0px', '1px', '1px', '0px'])
      // The rail draws no rule of its own, and the chat runs on from the panel at the same top.
      expect(await style(p, '.sidebar .rail', 'border-right-width')).toEqual(['0px'])
      expect(chat.top).toBe(main.top)
      expect(chat.left).toBe(main.right)
      // Channel rows: 32 tall on a 34 pitch, 16px medium names.
      const channels = await p.locator('.sidebar .channel-list > .channel, .sidebar .channel-list .channel:not(.tree .channel)').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height, font: getComputedStyle(el).font } }))
      expect(channels.length).toBeGreaterThan(3)
      expect(channels.every((c) => c.height === 32)).toBe(true)
      expect(channels[0]!.font).toMatch(/^500 16px \/ 20px/)
      // Thread rows: the same height and pitch, 14px medium names; "N older" at their size, quieter weight.
      const threads = await p.locator('.sidebar .tree .channel').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height, older: el.classList.contains('older'), size: getComputedStyle(el).fontSize, line: getComputedStyle(el).lineHeight, weight: getComputedStyle(el).fontWeight } }))
      expect(threads.length).toBeGreaterThan(1)
      expect(threads.every((t) => t.height === 32 && t.size === '14px' && t.line === '18px')).toBe(true)
      for (let i = 1; i < threads.length; i++) if (threads[i]!.top - threads[i - 1]!.top < 40) expect(threads[i]!.top - threads[i - 1]!.top).toBe(34)
      const older = threads.find((t) => t.older)
      if (older) expect(older.weight).toBe('400')
      expect(threads.filter((t) => !t.older).every((t) => Number(t.weight) >= 500)).toBe(true)
      await p.context().close()
    }, 60_000)

test.skipIf(!behaviour)('a computer with the list folded away: the chat takes the panel\'s corner', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.evaluate(() => document.documentElement.setAttribute('data-side-collapsed', 'true'))
  expect(await style(p, '.chat', 'border-top-left-radius', 'border-left-width')).toEqual(['12px', '1px'])
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of [{ width: 1440, height: 900 }, { width: 2560, height: 1440 }])
    test.skipIf(!stills)(`stills: the list at ${size.width}x${size.height}, ${theme} theme`, async () => {
      const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { windows: true })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.sidebar .tree .channel').first().waitFor()
      await still(p, `desk-list-${size.width}-${theme}`)
      await p.context().close()
    }, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the phone list, ${theme} theme`, async () => {
    const p = await f.page({ width: 440, height: 956 }, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar.open .channel').first().waitFor()
    await still(p, `phone-list-${theme}`)
    await p.context().close()
  }, 60_000)
