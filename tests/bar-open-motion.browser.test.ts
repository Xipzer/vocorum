// What the list's bar opens comes in one way only, as Discord's iPhone app brings its pages up from
// that bar. Settings opened straight on a section (Updates from the arrow, Invite) rose as a drawer
// while the section was also pushed in from the right, so it came in diagonally (Xipz, 21 Dec, the
// Updates arrow). Measured frame by frame as the app on a phone, keyboard over the page, in both themes.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NOW = Date.now()
const release = { commit: '1'.repeat(40), date: new Date(NOW - 3_600_000).toISOString(), title: 'Voice', notes: [] }
const update = { mode: 'notify', run: null, checked: { supported: true, current: { ...release, commit: '9'.repeat(40) }, checked_at: NOW - 60_000, available: [release], blocked: null } }

type Opener = { name: string; tap: string; moves: string; settles: string }
const OPENERS: Opener[] = [
  { name: 'Updates', tap: '.sidebar .user-panel .hub-update-badge', moves: '.settings-layer .settings-push.page .settings-phone-head', settles: '.settings-layer' },
  { name: 'his own profile', tap: '.sidebar .user-panel-me', moves: '.sheet.self-sheet', settles: '.sheet.self-sheet' },
  { name: 'Inbox', tap: '.sidebar .user-panel .inbox-button', moves: '.inbox-sheet, .panel-sheet, .side-panel, [role=dialog]', settles: '.inbox-sheet, .panel-sheet, .side-panel, [role=dialog]' },
  { name: 'Agents', tap: '.sidebar .user-panel .agents-button', moves: '.dashboard-sheet, .panel-sheet, .side-panel, [role=dialog]', settles: '.dashboard-sheet, .panel-sheet, .side-panel, [role=dialog]' },
]

// Where what opened stands on every frame from the tap until it is still, relative to where it ends.
const film = (p: Page, moves: string) => p.evaluate((selector) => new Promise<{ t: number; x: number; y: number }[]>((done) => {
  const frames: { t: number; x: number; y: number }[] = []
  const start = performance.now()
  const step = () => {
    const el = [...document.querySelectorAll<HTMLElement>(selector)].find((e) => e.getClientRects().length)
    if (el) { const r = el.getBoundingClientRect(); frames.push({ t: Math.round(performance.now() - start), x: r.left, y: r.top }) }
    if (performance.now() - start < 1200) requestAnimationFrame(step)
    else done(frames)
  }
  requestAnimationFrame(step)
}), moves)

for (const theme of ['vocorum', 'dark'])
  for (const o of OPENERS)
    test.skipIf(!behaviour)(`as the app on a phone (${theme}), ${o.name} from the list's bar comes in one way only`, async () => {
      const p = await f.page('phone', { theme }, { touch: true, ios: true })
      try {
        await p.emulateMedia({ reducedMotion: 'no-preference' })
        await p.route('**/client/hub/update', (r) => r.request().method() === 'GET' ? r.fulfill({ json: update }) : r.fallback())
        await p.route('**/client/hub/update/check', (r) => r.fulfill({ json: update }))
        await f.go(p, `#/c/${f.demo.kimaki.id}`)
        await p.locator('.chat-header .menu').tap()
        await p.locator('.sidebar.open').waitFor()
        const button = p.locator(o.tap).locator('visible=true').first()
        await button.waitFor()
        await p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)))
        const filming = film(p, o.moves)
        await button.tap()
        const frames = await filming
        expect(frames.length, 'it was drawn').toBeGreaterThan(5)
        const end = frames.at(-1)!
        const path_ = frames.map((s) => ({ t: s.t, dx: Math.round(s.x - end.x), dy: Math.round(s.y - end.y) }))
        const out = process.env['HUB_SCREENSHOTS']
        if (out) fs.writeFileSync(path.join(out, `motion-${theme}-${o.name.replace(/\W+/g, '-')}.json`), JSON.stringify(path_))
        const both = path_.filter((s) => Math.abs(s.dx) > 1 && Math.abs(s.dy) > 1)
        expect(both, `frames off both ways at once: ${JSON.stringify(path_.filter((s) => s.dx || s.dy))}`).toEqual([])
        expect(path_.some((s) => s.dx || s.dy), 'it moved in').toBe(true)
      } finally { await p.context().close() }
    }, 60_000)
