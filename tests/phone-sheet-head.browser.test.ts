// One way out of every phone sheet and page, as iOS has it (SheetDismiss): a page pushed in from the side
// goes back by the arrow at the start of its head; a sheet that rose from the foot closes by the X at the end
// of its head, after any action of its own. Each head shows exactly one, a full 44pt target, and no
// Esc: a touch screen has no keyboard to press it on, an iPad's dialog and full page included. Synthetic
// channels on a test hub; the phone and the iPad opened as the apps, Discord Dark, in both engines.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let bare = ''
const shots = process.env['HEAD_SHOTS']
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  // A channel under no machine's category: its Threads sheet has no Create Thread.
  bare = (await f.demo.kimaki.guild.channels.create({ name: 'notes', type: 0 })).id
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The visible ways out in the head of `host`: the glyph, which end of the screen it is at, and its size.
const ways = (p: Page, host: string) => p.locator(host).filter({ visible: true }).first().evaluate((root) => {
  const glyphs: Record<string, string> = { 'M6 6l12 12M18 6 6 18': 'X', 'M20 12H4m7-7-7 7 7 7': 'arrow', 'm15 6-6 6 6 6': 'chevron' }
  const top = root.getBoundingClientRect().top
  const out: { glyph: string; end: 'start' | 'end'; w: number; h: number; left: number }[] = []
  for (const b of root.querySelectorAll('button')) {
    const glyph = glyphs[b.querySelector('svg path')?.getAttribute('d') ?? '']
    const r = b.getBoundingClientRect(), s = getComputedStyle(b)
    if (!glyph || !r.width || s.visibility === 'hidden' || r.top > top + 120) continue
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (!hit || !(hit === b || b.contains(hit))) continue
    out.push({ glyph, end: r.left + r.width / 2 < innerWidth / 2 ? 'start' : 'end', w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left) })
  }
  return out
})

type Surface = { name: string; mode: 'pushed' | 'modal'; host: string; open: (p: Page) => Promise<void>; tablet?: boolean; action?: string; at?: () => string; chat?: boolean }
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).filter({ visible: true }).first()
const tap = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first().tap()
const list = async (p: Page) => { await btn(p, 'Channels').tap() }
const threadsOf = (name: string) => async (p: Page) => {
  await list(p)
  const row = p.locator('.sidebar .channel', { hasText: name }).filter({ visible: true }).first()
  const at = (await row.boundingBox())!
  await row.dispatchEvent('contextmenu', { clientX: at.x + 60, clientY: at.y + at.height / 2, button: 2 })
  await p.locator('.sheet-layer').getByRole('menuitem', { name: 'Threads' }).tap()
}
const SURFACES: Surface[] = [
  { name: "a channel's page", mode: 'pushed', host: '.panel-sheet .side-panel', open: p => tap(p, '.chat-header .chat-title') },
  { name: 'Search', mode: 'pushed', host: '.search-panel', open: p => btn(p, 'Search messages').tap() },
  { name: 'the Inbox', mode: 'pushed', host: '.inbox-panel', open: async p => { await list(p); await tap(p, '.user-panel > .inbox-button') } },
  { name: 'Server settings', mode: 'pushed', host: '.settings-push:not([inert])', open: async p => { await list(p); await tap(p, '.sidebar .side-title'); await p.getByRole('menuitem', { name: 'Server settings', exact: true }).tap() } },
  { name: 'a Settings page', mode: 'pushed', host: '.settings-push.page', open: async p => { await list(p); await tap(p, '.user-panel-me'); await tap(p, '.profile-dock button'); await p.locator('.settings-phone-row').filter({ hasText: /^Appearance/ }).first().tap() } },
  // The Dashboard is a page in the chat's place: its way to the channels is the chat's own.
  { name: 'the Dashboard', mode: 'pushed', host: '.chat.overview .chat-header', open: p => f.go(p, '#/overview'), chat: true },
  { name: 'Settings', mode: 'modal', host: '.settings-push.list', open: async p => { await list(p); await tap(p, '.user-panel-me'); await tap(p, '.profile-dock button') } },
  { name: 'Agents', mode: 'modal', host: '.agents-panel', open: async p => { await list(p); await tap(p, '.user-panel > .agents-button') } },
  { name: 'Machines', mode: 'modal', host: '.machines-panel', open: async p => { await list(p); await tap(p, '.user-panel > .machines-button') } },
  { name: 'Threads where he can start one', mode: 'modal', host: '.threads-panel', open: threadsOf('kimaki'), action: 'Create Thread', at: () => f.demo.kimaki.id },
  { name: 'Threads where he cannot start one', mode: 'modal', host: '.threads-panel', open: threadsOf('notes'), at: () => bare },
  { name: 'Agents on an iPad', mode: 'modal', host: '.agents-panel', tablet: true, open: p => tap(p, '.user-panel > .agents-button') },
  { name: 'Machines on an iPad', mode: 'modal', host: '.machines-panel', tablet: true, open: p => tap(p, '.user-panel > .machines-button') },
  { name: "a channel's page on an iPad", mode: 'pushed', host: '.app > .channel-panel', tablet: true, open: p => tap(p, '.chat-header .chat-title') },
  { name: 'Search on an iPad', mode: 'modal', host: '.search-panel', tablet: true, open: p => btn(p, 'Search messages').tap() },
  { name: 'user Settings on an iPad', mode: 'modal', host: '.settings-layer.dialog', tablet: true, open: async p => { await tap(p, '.user-panel-me'); await p.getByText('User Settings').filter({ visible: true }).first().tap() } },
  { name: 'Server settings on an iPad', mode: 'modal', host: '.settings-layer', tablet: true, open: async p => { await tap(p, '.sidebar .side-title'); await p.getByRole('menuitem', { name: 'Server settings', exact: true }).tap() } },
]

for (const s of SURFACES) test.skipIf(!ready)(`${s.tablet ? 'an iPad' : 'a phone'}: ${s.name} is ${s.mode === 'pushed' ? 'a page, left by the arrow at its start' : 'a sheet, closed by the X at its end'}`, async () => {
  const p = await f.page(s.tablet ? { width: 1376, height: 1032 } : { width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${s.at?.() ?? f.demo.website.id}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(400)
    const chat = s.chat ? await ways(p, '.chat-header') : null
    await s.open(p)
    await p.locator(s.host).filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(700)
    if (shots) {
      fs.mkdirSync(shots, { recursive: true })
      await p.screenshot({ path: `${shots}/${engine}-${s.name.replace(/\W+/g, '-').toLowerCase()}.png` })
    }
    const got = await ways(p, s.host)
    console.log('measure', engine, s.name, JSON.stringify(got))
    const want = chat ? chat.map(({ glyph, end, w, h }) => ({ glyph, end, w, h })) : [s.mode === 'pushed' ? { glyph: 'arrow', end: 'start', w: 44, h: 44 } : { glyph: 'X', end: 'end', w: 44, h: 44 }]
    if (chat) expect(want).toMatchObject([{ glyph: 'arrow', end: 'start' }])
    expect(got.map(({ glyph, end, w, h }) => ({ glyph, end, w, h }))).toEqual(want)
    // A touch screen has no Escape key: no head shows one.
    expect(await p.locator(s.host).filter({ visible: true }).first().getByText(/^esc$/i).filter({ visible: true }).count()).toBe(0)
    if (s.action) {
      // The sheet's own action sits just before its X.
      const action = (await p.locator(s.host).locator('.panel-head').getByRole('button', { name: s.action, exact: true }).filter({ visible: true }).first().boundingBox())!
      expect(action.x + action.width).toBeLessThanOrEqual(got[0]!.left)
      expect(got[0]!.left - (action.x + action.width)).toBeLessThan(16)
    }
  } finally { await p.context().close() }
}, 60_000)
