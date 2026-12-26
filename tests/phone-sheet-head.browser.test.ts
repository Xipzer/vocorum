// The way out of every phone and iPad sheet and page (SheetDismiss): a page pushed in from the side goes
// back by the arrow at the start of its head, a full 44pt target. A drawer or bottom sheet on a touch
// screen draws no X (redundant there): it goes by a pull, its grabber, a tap on the dim or
// Back; an iPad's form sheets and popovers too (Panels.tsx panelForm). Settings keeps its own close, the
// ringed one with Esc on its full page. Synthetic channels on a test hub; the phone and the iPad opened as
// the apps, Discord Dark, in both engines.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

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

// The visible ways out in the head of `host`: the glyph, which end of the screen it is at, and its target.
const ways = (p: Page, host: string) => p.locator(host).filter({ visible: true }).first().evaluate((root) => {
  const glyphs: Record<string, string> = { 'M6 6l12 12M18 6 6 18': 'X', 'M20 12H4m7-7-7 7 7 7': 'arrow', 'm15 6-6 6 6 6': 'chevron' }
  const top = root.getBoundingClientRect().top
  const out: { glyph: string; end: 'start' | 'end'; w: number; h: number; left: number }[] = []
  for (const b of root.querySelectorAll('button')) {
    const glyph = glyphs[b.querySelector('svg path')?.getAttribute('d') ?? '']
    const r = b.getBoundingClientRect(), s = getComputedStyle(b), past = -parseFloat(getComputedStyle(b, '::before').top) || 0
    if (!glyph || !r.width || s.visibility === 'hidden' || r.top > top + 120) continue
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (!hit || !(hit === b || b.contains(hit))) continue
    out.push({ glyph, end: r.left + r.width / 2 < innerWidth / 2 ? 'start' : 'end', w: Math.round(r.width + 2 * past), h: Math.round(r.height + 2 * past), left: Math.round(r.left) })
  }
  return out
})

type Surface = { name: string; mode: 'pushed' | 'drawer' | 'dialog' | 'ring'; host: string; open: (p: Page) => Promise<void>; tablet?: boolean; action?: string; at?: () => string; chat?: boolean }
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).filter({ visible: true }).first()
const tap = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first().tap()
const list = async (p: Page) => { await btn(p, 'Channels').tap() }
const threadsOf = (name: string) => async (p: Page) => {
  await list(p)
  const row = p.locator('.sidebar .channel', { hasText: name }).filter({ visible: true }).first()
  const at = (await row.boundingBox())!
  await row.dispatchEvent('contextmenu', { clientX: at.x + 60, clientY: at.y + at.height / 2, button: 2 })
  const threads = p.locator('.sheet-layer').getByRole('menuitem', { name: 'Threads', exact: true })
  await p.waitForTimeout(400)
  await threads.focus()
  await p.waitForTimeout(500)
  await threads.tap()
}
const SURFACES: Surface[] = [
  { name: "a channel's page", mode: 'pushed', host: '.panel-sheet .side-panel', open: p => tap(p, '.chat-header .chat-title') },
  { name: 'Search', mode: 'pushed', host: '.search-panel', open: p => btn(p, 'Search messages').tap() },
  { name: 'the Inbox', mode: 'pushed', host: '.inbox-panel', open: async p => { await list(p); await tap(p, '.user-panel > .inbox-button') } },
  // Opened straight on its Overview, that page is the root of its stack, which goes as the list does
  // (Settings.tsx): no arrow, and no X on a touch screen.
  { name: 'Server Settings', mode: 'drawer', host: '.settings-push:not([data-away])', open: async p => { await list(p); await tap(p, '.sidebar .side-title'); await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).tap() } },
  { name: 'a Settings page', mode: 'pushed', host: '.settings-push.page', open: async p => { await list(p); await tap(p, '.user-panel-me'); await tap(p, '.profile-dock button'); await p.locator('.settings-phone-row').filter({ hasText: /^Appearance/ }).first().tap() } },
  // The Terminal is a page in the chat's place: its way to the channels is the chat's own.
  { name: 'the Terminal', mode: 'pushed', host: '.chat.terminal-page .chat-header', open: p => f.go(p, NO_CHAT), chat: true },
  { name: 'Settings', mode: 'drawer', host: '.settings-push.list', open: async p => { await list(p); await tap(p, '.user-panel-me'); await tap(p, '.profile-dock button') } },
  { name: 'Agents', mode: 'drawer', host: '.agents-panel', open: async p => { await list(p); await tap(p, '.user-panel > .agents-button') } },
  { name: 'Machines', mode: 'drawer', host: '.machines-panel', open: async p => { await list(p); await tap(p, '.user-panel > .machines-button') } },
  { name: 'Threads where he can start one', mode: 'drawer', host: '.threads-panel', open: threadsOf('kimaki'), action: 'Create Thread', at: () => f.demo.kimaki.id },
  { name: 'Threads where he cannot start one', mode: 'drawer', host: '.threads-panel', open: threadsOf('notes'), at: () => bare },
  { name: 'Agents on an iPad', mode: 'drawer', host: '.agents-panel', tablet: true, open: p => tap(p, '.user-panel > .agents-button') },
  { name: 'Machines on an iPad', mode: 'drawer', host: '.machines-panel', tablet: true, open: p => tap(p, '.user-panel > .machines-button') },
  // An iPad's whole pages (Panels.tsx panelForm `whole`): the phone page's arrow at the start.
  { name: "a channel's page on an iPad", mode: 'pushed', host: '.app > .channel-panel', tablet: true, open: p => tap(p, '.chat-header .chat-title') },
  { name: 'Notifications on an iPad', mode: 'pushed', host: '.side-panel.inbox-panel', tablet: true, open: p => tap(p, '.user-panel > .inbox-button') },
  // An iPad's form sheets and popovers: no X, a tap outside puts them away.
  { name: 'Search on an iPad', mode: 'pushed', host: '.search-panel', tablet: true, open: p => btn(p, 'Search messages').tap() },
  { name: 'user Settings on an iPad', mode: 'ring', host: '.settings-layer', tablet: true, open: async p => { await tap(p, '.user-panel-me'); await tap(p, '.self-sheet .profile-dock button') } },
  { name: 'Server settings on an iPad', mode: 'ring', host: '.settings-layer', tablet: true, open: async p => { await tap(p, '.sidebar .side-title'); await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).tap() } },
]

const TITLES = { pushed: 'a page, left by the arrow at its start', drawer: 'a drawer with no X, put away by Back or a tap on the dim', dialog: 'a dialog, closed by its X', ring: 'full page, closed by the ringed X, with no Esc on a touch screen' }
for (const s of SURFACES) test.skipIf(!ready)(`${s.tablet ? 'an iPad' : 'a phone'}: ${s.name} is ${TITLES[s.mode]}`, async () => {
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
    const WANT = { pushed: [{ glyph: 'arrow', end: 'start', w: 44, h: 44 }], drawer: [], dialog: [{ glyph: 'X', end: 'end', w: 44, h: 44 }], ring: [{ glyph: 'X', end: 'end', w: 44, h: 44 }] }
    const want = chat ? chat.map(({ glyph, end, w, h }) => ({ glyph, end, w, h })) : WANT[s.mode]
    if (chat) expect(want).toMatchObject([{ glyph: 'arrow', end: 'start' }])
    expect(got.map(({ glyph, end, w, h }) => ({ glyph, end, w, h }))).toEqual(want)
    const host = p.locator(s.host).filter({ visible: true }).first()
    // Settings' full page keeps its ringed close; a touch screen has no Esc key to name under
    // it, and the user's Settings is that page too, as Discord's iPad app.
    if (s.mode === 'ring') {
      expect(await host.locator('.settings-close').count()).toBe(1)
      expect(await host.locator('.settings-layer.dialog').count()).toBe(0)
      expect(await host.locator('.settings-tools').getByText(/^esc$/i).count()).toBe(0)
    }
    if (s.action) {
      // The sheet's own action ends its head.
      const action = (await host.locator('.panel-head').getByRole('button', { name: s.action, exact: true }).filter({ visible: true }).first().boundingBox())!
      const head = (await host.locator('.panel-head').boundingBox())!
      expect(head.x + head.width - (action.x + action.width)).toBeLessThan(24)
    }
    if (s.name === 'Settings') {
      // With no X in its head, focus starts on its title, not on the first row under it.
      await expect.poll(() => p.evaluate(() => `${document.activeElement?.tagName}|${document.activeElement?.textContent}`)).toBe('H1|Settings')
    }
    if (s.mode === 'drawer') {
      // With no X it still goes: Back on a phone, a tap on the dim on an iPad.
      if (s.tablet) await p.touchscreen.tap(1376 - 20, 300)
      else await p.goBack()
      await expect.poll(() => p.locator(s.host).filter({ visible: true }).count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 60_000)
