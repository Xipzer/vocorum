// Every touch row that has actions, on the iPhone and iPad apps, in the Vocorum and Discord (dark)
// looks (rows open a menu on a hold, not a tray behind a swipe). At rest a row draws
// each control once, of its menu's actions only the one or two that are its quick buttons
// (`quick` below) and no Actions or More button. A finger held on
// it lights the row before the menu comes, as a held message does, then the shared menu sheet
// opens with the row's actions, with a haptic, and the row is lit no longer once the finger lifts.
// A finger drawn across it moves nothing on it and uncovers nothing. The rows: Running and Waiting
// on the overview, a mention in the inbox, a recent search, a queued message, a shared attachment
// and a job that can be cancelled.
// HOLD_SHOTS=before|after keeps a picture of each row at rest, lit and with its menu in
// $HOLD_SHOTS_DIR. FOLD_ENGINE=webkit runs it in WebKit; FOLD_WEB=<dist> against another build.

import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { waitFor } from './helpers.ts'
import { dragRow, holdRow } from './hold-kit.ts'
import { searchServer } from './whole-server-search.ts'

const SHOTS = process.env['HOLD_SHOTS']
const DIR = process.env['HOLD_SHOTS_DIR'] ?? path.join(process.env['TMPDIR'] ?? '/tmp', 'hold-shots')
const MODES = [['iPhone app', 'phone'], ['iPad app', { width: 1024, height: 768 }]] as const
const THEMES = [['Vocorum', {}], ['Discord', { theme: 'dark' }]] as const

let f: Fold
let queueThread: string
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  await f.demo.website.send(`<@${f.owner}> Planting tray 1 needs water before noon.`)
  const q = await f.demo.kimaki.threads.create({ name: 'Import the archive' })
  await q.send('Batch 1 is in.')
  queueThread = q.id
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(queueThread)?.sendChoice === true)
  const from = { kind: 'agent', name: 'Relay (Bridge)' }
  expect((await fromBot(`/hub/queues/${queueThread}`, 'PUT', { seq: 1, merge_auto: false, left: [], sleep: null, items: [
    { id: 'q-1', from, text: 'Run the import benchmark again once the migration has landed', queuedAt: Date.now() - 240_000 },
    { id: 'q-2', from, text: 'Post the before and after timings here', queuedAt: Date.now() - 120_000 },
  ] })).status).toBe(200)
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// `menu`: what its menu offers. `never`: names its controls must not have on touch (its menu's
// actions drawn on the row as well). `quick`: the buttons that do stand on the row, by name and in
// order, exactly: the actions chosen for that row, and nothing on a row for which none was chosen.
type Surface = { name: string; menu: string[]; never: RegExp; quick?: string[]; open: (p: Page, phone: boolean) => Promise<Locator> }

const agentsList = async (p: Page, phone: boolean, tab: 'Running' | 'Waiting') => {
  const now = Date.now()
  const sessions = [
    { id: f.demo.kimaki.id, title: 'Check tabs', state: 'busy', projectId: 'library', project: 'library', machine: 'desktop', since: new Date(now).toISOString(), runStartedAt: now,
      model: { id: 'claude-opus-5-5', provider: 'anthropic', effort: 'high' } },
    { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since: new Date(now - 180_000).toISOString(), ask: { text: 'Which cover should we use?', messageId: '101' } },
  ]
  await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [], sessions, server_time_ms: now } }))
  await f.go(p, phone ? '#/channels' : `#/c/${f.demo.kimaki.id}`)
  return openDashboardTab(p, tab, true)
}
const strip = async (p: Page, hash: string, panel: string) => {
  await f.go(p, hash)
  await p.locator('.chat-history .message').last().waitFor()
  await p.locator('.send-strip .strip-count').tap()
  await p.locator(panel).first().waitFor()
}

const SURFACES: Surface[] = [
  { name: 'running', menu: ['Select', 'Change Model', 'Change Reasoning', 'Dismiss'], never: /^(Dismiss|Actions for|More)\b/, open: async (p, phone) => (await agentsList(p, phone, 'Running')).locator('.run-row', { hasText: 'Check tabs' }) },
  { name: 'waiting', menu: ['Dismiss'], never: /^(Dismiss|Actions for|More)\b/, quick: ['Dismiss'], open: async (p, phone) => (await agentsList(p, phone, 'Waiting')).locator('.ov-item', { hasText: 'Review the cover' }) },
  // A phone's and an iPad's Inbox is Discord's Notifications page: a mention is a notification row.
  { name: 'mention', menu: ['Remove Notification'], never: /^(Remove|Mark|Dismiss|Jump|Actions for|More)\b/, open: async (p, phone) => {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (phone) await p.locator('.chat-header .menu').first().tap()
    await p.locator('.inbox-button:visible').first().tap()
    return p.locator('.inbox-panel .notif', { hasText: 'Planting tray 1' }).first()
  } },
  { name: 'search', menu: ['Remove from Recent'], never: /^(Remove|Actions for|More)\b/, quick: ['Remove flamingo feathers'], open: async (p, phone) => {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const key = await p.evaluate(async () => { const s = await (await fetch('/client/state')).json(); return `recent-searches:${s.bot.id}:${s.device.id}:${s.me.id}` })
    await p.evaluate(({ key }) => localStorage.setItem(key, JSON.stringify(['flamingo feathers', 'heron'])), { key })
    await searchServer(p)
    return p.locator('.search-recent', { hasText: 'flamingo feathers' })
  } },
  { name: 'queue', menu: ['Move First', 'Delete'], never: /^(Delete|Remove|Move first|Actions for|More)\b/i, quick: ['Delete'], open: async (p) => { await strip(p, `#/c/${queueThread}`, '.wait-panel[data-open] .queue-row'); return p.locator('.wait-panel[data-open] .queue-row').nth(1) } },
  { name: 'share', menu: ['Remove Attachment'], never: /^(Remove|Actions for|More)\b/, quick: ['Remove notes-1.txt'], open: async (p) => {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.evaluate(async () => {
      const c = await caches.open('vocorum-share')
      for (const [i, bytes] of ['notes A', 'notes B'].entries()) await c.put(`/share/file/hold/${i}`, new Response(bytes, { headers: { 'x-name': `notes-${i + 1}.txt`, 'content-type': 'text/plain' } }))
      await c.put('/share/meta', Response.json({ id: 'hold', text: '', files: 2 }))
      location.hash = '#/share'
    })
    return p.locator('.modal.share .share-file').first()
  } },
  // A job lasts while it reports: a fresh one for each window.
  { name: 'job', menu: ['Cancel Job'], never: /^(Cancel|Actions for|More)\b/, quick: ['Cancel Review files'], open: async (p) => {
    const t = await f.demo.kimaki.threads.create({ name: 'Cancel checks' })
    const message = await t.send('Review files')
    const r = await fetch(`${f.origin}/hub/jobs/${t.id}/review`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Review files', message_id: message.id, run_id: `review_${message.id}`, at: 1, value: 7, max: 16, cancellable: true }) })
    expect(r.status).toBe(200)
    await strip(p, `#/c/${t.id}`, '.waiting-jobs .job-row')
    return p.locator('.waiting-jobs .job-row').first() } },
]

// The row's visible controls by accessible name, where its words stand, and whether it (or
// anything in it) is lit, with the colour it shows.
const look = (row: Locator) => row.evaluate((r) => {
  const shown = (el: Element) => {
    const b = el.getBoundingClientRect()
    if (b.width < 3 || b.height < 3 || el.closest('[inert],[aria-hidden=true]')) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
  }
  const name = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ')
  const words = [...r.querySelectorAll('*')].filter(el => el.children.length === 0 && (el.textContent ?? '').trim()).filter(shown)
  // Lit: its colour held, against its colour not held (the same element, the mark taken off a moment).
  const held = r.matches('[data-pressing]') ? r : r.querySelector('[data-pressing]')
  let lit: { on: string; off: string } | null = null
  if (held) {
    const on = getComputedStyle(held).backgroundColor
    held.removeAttribute('data-pressing')
    const off = getComputedStyle(held).backgroundColor
    held.setAttribute('data-pressing', '')
    lit = { on, off }
  }
  // The row's quick buttons stand beside its words in the row that is held, which may be the row itself, hold it or be in it.
  const quick = [...(r.closest('.hold-row') ?? r.querySelector('.hold-row') ?? r).querySelectorAll(':scope > .hold-row-quick > button')]
  return {
    controls: [...r.querySelectorAll('button, [role=button], a[href]')].filter(el => shown(el) && !quick.includes(el)).map(name),
    quick: quick.filter(shown).map(name),
    words: words.map(el => Math.round(el.getBoundingClientRect().left)),
    lit,
  }
})
const buzzes = (p: Page) => p.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz.length)
const menu = (p: Page) => p.locator('.sheet[role=menu]')

const duplicates = (names: string[]) => names.filter((n, i) => n && names.indexOf(n) !== i)

for (const [mode, size] of MODES) for (const [look_, storage] of THEMES) for (const s of SURFACES) {
  // In WebKit this fixture's machine never reads as online, so a job offers no Cancel there (before and after alike).
  test.skipIf(!ready || (engine === 'webkit' && s.name === 'job'))(`${mode}, ${look_} look: ${s.name} row`, async () => {
    const phone = size === 'phone'
    const p = await f.page(size, { ...storage }, { touch: true, ios: true })
    // The haptic, as the browser has it (the app without "haptics" goes the same way).
    await p.addInitScript(() => {
      const w = window as unknown as { __buzz: unknown[] }
      w.__buzz = []
      Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (pattern: unknown) => { w.__buzz.push(pattern); return true } })
    })
    try {
      const row = await s.open(p, phone)
      await row.waitFor()
      await row.scrollIntoViewIfNeeded()
      await p.waitForTimeout(400)
      const shot = async (when: string) => {
        if (!SHOTS || look_ !== 'Discord') return
        fs.mkdirSync(DIR, { recursive: true })
        const b = (await row.boundingBox())!
        const view = p.viewportSize()!
        const clip = when === 'menu' ? { x: 0, y: 0, width: view.width, height: view.height } : { x: 0, y: Math.max(0, b.y - 60), width: view.width, height: Math.min(b.height + 120, view.height - Math.max(0, b.y - 60)) }
        const file = path.join(DIR, `${SHOTS}-${engine}-${mode.replace(' ', '-')}-${s.name}-${when}.png`.toLowerCase())
        // Chromium's own capture: Playwright's resizes a mobile page for the picture, and a panel that closes on a resize closes.
        if (engine === 'chromium') {
          const c = await p.context().newCDPSession(p)
          const { data } = await c.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })
          fs.writeFileSync(file, Buffer.from(data, 'base64'))
          await c.detach()
        } else await p.screenshot({ path: file, clip })
      }
      await shot('rest')
      const rest = await look(row)
      expect.soft({ duplicates: duplicates([...rest.controls, ...rest.quick]), menu_on_row: rest.controls.filter(n => s.never.test(n)), quick: rest.quick }, [...rest.controls, ...rest.quick].join(' | '))
        .toEqual({ duplicates: [], menu_on_row: [], quick: s.quick ?? [] })

      // Held: lit first, then the menu with a haptic; lit no longer once the finger lifts.
      const before = await buzzes(p)
      let lit = null as { on: string; off: string } | null
      await holdRow(row, {
        during: async () => { lit = (await look(row)).lit; await shot('lit') },
        held: async () => { await menu(p).first().waitFor({ timeout: 2000 }).catch(() => {}) },
      })
      expect.soft({ lit: Boolean(lit && lit.on !== lit.off) }, `lit ${JSON.stringify(lit)}`).toEqual({ lit: true })
      await menu(p).first().waitFor({ timeout: 3000 }).catch(() => {})
      await p.waitForTimeout(450)
      await shot('menu')
      const items = await menu(p).getByRole('menuitem').allInnerTexts().catch(() => [] as string[])
      expect.soft({ menus: await menu(p).count(), offers: s.menu.filter(l => !items.some(i => i.trim() === l)) }, items.join(' | ')).toEqual({ menus: 1, offers: [] })
      // Each item is where a finger finds it: on top at its middle, not clipped or covered by
      // whatever holds the row (the wait panel's clip, a faded row's layer).
      const hidden = await menu(p).getByRole('menuitem').evaluateAll(els => els.filter(el => {
        const b = el.getBoundingClientRect(), at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
        return !at || !el.contains(at)
      }).map(el => (el as HTMLElement).innerText.trim())).catch(() => [] as string[])
      expect.soft(hidden, 'menu items covered or clipped').toEqual([])
      expect.soft(await buzzes(p) - before, 'a haptic as the menu comes').toBeGreaterThan(0)
      expect.soft((await look(row)).lit, 'lit after the lift').toBeNull()

      // Across, once the menu has gone: nothing on the row moves and nothing is uncovered (a drag
      // that is the page's own, a chat's swipe to its members say, is left to the page).
      await p.keyboard.press('Escape')
      await expect.poll(() => menu(p).count()).toBe(0)
      await p.waitForTimeout(300)
      // The page's clock stands for the two looks: an age that turns from "now" into "1m" is no movement.
      await p.evaluate(() => { const now = Date.now(); Date.now = () => now })
      const still = await look(row)
      await dragRow(row, -140)
      await p.waitForTimeout(400)
      const dragged = await look(row)
      expect.soft({ moved: dragged.words.some((x, i) => Math.abs(x - (still.words[i] ?? x)) > 1), uncovered: dragged.controls.filter(n => !still.controls.includes(n)), menus: await menu(p).count() })
        .toEqual({ moved: false, uncovered: [], menus: 0 })
    } finally { await p.context().close() }
  }, 90_000)
}
