// Phone panels pulled down from anywhere in them: body, row, control and tab, at the list's start and
// mid-list, with the list's own scroll handed over at its top, reversal, sideways, cancellation, a held
// finger and the backdrop. Synthetic rows on a test hub; the phone opened as the iPhone app. Nothing a
// pull starts on may be clicked, sent, opened or long-pressed.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const proof = process.env['PULL_PROOF'] ?? process.env['ENTRY_PROOF']
beforeAll(async () => {
  if (!behaviour || engine !== 'chromium') return
  f = await startFold()
  const note = await f.demo.kimaki.send('Garden notes')
  await note.reply(`<@${f.owner}> Spring planting`)
  for (let i = 0; i < 30; i++) await f.demo.kimaki.threads.create({ name: `Bed ${i}` })
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

type Surface = { name: string; open: (p: Page) => Promise<void>; host: string; row: string; control: string; tab: string; full?: boolean }
const user = (key: string) => async (p: Page) => { await p.locator('.chat-header .menu').first().tap(); await p.locator(`.user-panel > .${key}-button`).tap() }
const page = (tab?: string) => async (p: Page) => {
  await p.locator('.chat-title').tap()
  if (tab) await p.locator('.sheet-layer [role=tab]', { hasText: tab }).first().tap()
}
const SURFACES: Surface[] = [
  // A phone's Inbox is Discord's Notifications page: a row has no buttons and the page no tabs,
  // so its head's More and Bookmarks stand for the control and the tab.
  { name: 'inbox', open: user('inbox'), host: '.inbox-panel', row: '.notif-open', control: '.inbox-panel .panel-head [aria-label="More"]', tab: '.inbox-panel .panel-head [aria-label="Bookmarks"]' },
  { name: 'agents', open: async (p) => { await user('agents')(p); await p.getByRole('tab', { name: 'Running' }).tap() }, host: '.agents-panel', row: '.ov-main', control: '.agents-panel .run-tools .soft-danger', tab: '.agents-panel [role=tab]:not([aria-selected=true])' },
  { name: 'machines', open: user('machines'), host: '.machines-panel', row: '.in-lines .settings-name', control: '.in-lines .settings-item > svg', tab: '.machines-panel [role=tab]:not([aria-selected=true])' },
  { name: 'threads', open: page('Threads'), host: '.sheet-layer .sheet', row: '.thread-open', control: '.create-thread', tab: '.sheet-layer [role=tab]:not([aria-selected=true])' },
  { name: 'members', open: page(), host: '.sheet-layer .sheet', row: '.sheet-layer .member', control: '.invite-row', tab: '.sheet-layer [role=tab]:not([aria-selected=true])' },
  { name: 'search', open: async (p) => { await p.locator('.phone-only-button[aria-label="Search messages"]').tap() }, host: '.search-panel', row: '.search-panel .member', control: '.search-options', tab: '.search-panel .search-tab:not(.on)', full: true },
]

async function seed(p: Page) {
  const machines = Array.from({ length: 24 }, (_, i) => ({ name: `Studio ${i}`, online: true, running: 1, waiting: 0, failed: 0 }))
  const sessions = machines.map((m, i) => ({ id: i ? String(8000 + i) : f.demo.website.id, title: m.name, state: 'busy', since: new Date().toISOString() }))
  await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions } }))
  await p.route('**/client/inbox', async r => {
    const response = await r.fetch(), json = await response.json()
    const first = json.mentions[0]
    json.mentions = [first, ...machines.map((_, i) => ({ ...first, message: { ...first.message, id: String(7000 + i), content: `Garden ${i}` } }))]
    await r.fulfill({ response, json })
  })
}

const frame = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// Finite animations only: a working spinner never finishes.
const settled = (p: Page) => p.evaluate(() => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0)).map(a => a.finished.catch(() => {}))).then(() => true))

type Case = 'row' | 'control' | 'tab' | 'body' | 'mid' | 'sideways' | 'cancel' | 'reverse' | 'hold-pull' | 'pull-hold' | 'backdrop-tap' | 'backdrop-drag'
const CASES: Case[] = ['row', 'control', 'tab', 'body', 'mid', 'sideways', 'cancel', 'reverse', 'hold-pull', 'pull-hold', 'backdrop-tap', 'backdrop-drag']

async function run(theme: string, s: Surface, c: Case) {
  const p = await f.page('phone', { theme }, { touch: true, ios: true })
  const posts: string[] = []
  p.on('request', r => { if (r.method() !== 'GET') posts.push(`${r.method()} ${new URL(r.url()).pathname}`) })
  try {
    p.setDefaultTimeout(4000)
    await p.emulateMedia({ reducedMotion: theme === 'dark' ? 'no-preference' : 'reduce' })
    await seed(p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await s.open(p)
    const host = p.locator(s.host).first()
    await host.waitFor()
    await p.locator(s.row).first().waitFor()
    await settled(p)
    await p.evaluate(() => {
      const w = window as unknown as { seen: string[] }
      w.seen = []
      for (const type of ['click', 'contextmenu']) document.addEventListener(type, (e) => {
        const t = e.target as Element
        w.seen.push(`${type}:${t.className || t.tagName}`)
      }, true)
    })
    const hash = await p.evaluate(() => location.hash)
    const before = posts.length
    const scroller = (sel: string) => p.locator(sel).first().evaluate((el) => {
      for (let e: Element | null = el; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(e).overflowY)) { e.setAttribute('data-probe-list', ''); return true }
      return false
    })
    const list = p.locator('[data-probe-list]')
    const state = async () => {
      const top = await host.count() ? await host.evaluate(el => Math.round(el.getBoundingClientRect().top), null, { timeout: 500 }).catch(() => null) : null
      return {
        y: top === null ? null : top - origin,
        scroll: await list.count() ? await list.first().evaluate(el => Math.round(el.scrollTop), null, { timeout: 500 }).catch(() => null) : null,
        layers: await p.locator('.sheet-layer').count(),
        open: await p.locator('[data-open], [role=menu]').count(),
        picked: await p.locator('[role=checkbox][aria-checked=true]').count(),
      }
    }
    const origin = await host.evaluate(el => Math.round(el.getBoundingClientRect().top))
    const target = c === 'control' ? s.control : c === 'tab' ? s.tab : c === 'body' ? `${s.host} .panel-body, ${s.host} .side-panel` : s.row
    const hasList = await scroller(s.row)
    if (c === 'mid' && hasList) { await list.first().evaluate(el => { el.scrollTop = 160 }); await frame(p) }
    // The backdrop: above the drawer, where one is drawn; full-height surfaces have none.
    let x = 195, y = Math.floor(origin / 2)
    if (c === 'mid' && hasList) {
      const box = (await list.first().boundingBox())!
      x = Math.round(box.x + box.width / 2); y = Math.round(box.y + box.height / 2)
    } else if (!c.startsWith('backdrop')) {
      const el = p.locator(target).first()
      await el.scrollIntoViewIfNeeded().catch(() => {})
      const box = (await el.boundingBox())!
      x = Math.round(box.x + Math.min(box.width / 2, 60)); y = Math.round(box.y + box.height / 2)
      if (c === 'body') y = Math.round(box.y + Math.min(box.height - 10, 300))
    }
    const shield = c.startsWith('backdrop') ? await p.evaluate(([x, y]) => (document.elementFromPoint(x!, y!) as Element | null)?.className ?? null, [x, y]) : null
    const cdp: CDPSession = await p.context().newCDPSession(p)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', dx: number, dy: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x: x + dx, y: y + dy }] })
    const track: Array<{ dy: number } & Awaited<ReturnType<typeof state>>> = []
    const glide = async (to: number[], dx = 0) => { for (const dy of to) { await touch('touchMove', dx, dy); await frame(p); track.push({ dy, ...await state() }) } }
    const initial = await state()
    const down = [8, 17, 24, 40, 80, 140, 200, 260, 320]
    if (c.startsWith('backdrop') && origin < 8) { await cdp.detach(); console.log('PULL ' + JSON.stringify({ theme, surface: s.name, case: c, none: 'no backdrop', origin })); return null }
    if (c === 'backdrop-tap') { await touch('touchStart', 0, 0); await p.waitForTimeout(60); await touch('touchEnd', 0, 0) }
    else {
      await touch('touchStart', 0, 0)
      if (c === 'hold-pull') await p.waitForTimeout(750)
      if (c === 'sideways') for (const dx of [-12, -30, -70, -110]) { await touch('touchMove', dx, 4); await frame(p); track.push({ dy: 4, ...await state() }) }
      else if (c === 'pull-hold') { await glide([8, 17, 30]); await p.waitForTimeout(750); await glide([80, 160, 260, 320]) }
      else if (c === 'reverse') await glide([...down.slice(0, 6), 80, 20, -40, -120])
      else if (c === 'mid') await glide([...down, 200, 120])
      else await glide(down)
      await touch(c === 'cancel' || c === 'mid' || c === 'reverse' ? 'touchCancel' : 'touchEnd', 0, 0)
    }
    await frame(p)
    await settled(p)
    await p.waitForTimeout(350)
    const after = { ...await state(), closed: await host.count() === 0 || !(await host.isVisible()) }
    const seen = await p.evaluate(() => (window as unknown as { seen: string[] }).seen)
    const posted = posts.slice(before).filter(r => !r.endsWith('/client/telemetry'))
    const result = { theme, surface: s.name, case: c, origin, x, y, shield, hasList, initial, track, after, seen, posts: posted, hash: (await p.evaluate(() => location.hash)) === hash }
    console.log('PULL ' + JSON.stringify({ ...result, track: track.map(t => [t.dy, t.y, t.scroll]) }))
    if (proof) fs.writeFileSync(path.join(proof, `${theme}-${s.name}-${c}.json`), JSON.stringify(result, null, 1) + '\n')
    await cdp.detach()
    const at = (dy: number) => track.filter(t => t.dy === dy).map(t => [t.y, t.scroll])
    // Nothing the finger started on is clicked, sent or navigated by a pull; a backdrop is only the backdrop's.
    expect(seen.filter(e => !/panel-shield|sheet-layer/.test(e))).toEqual([])
    expect(posted).toEqual([])
    if (s.full) {
      // A full page is not a drawer: nothing moves it, nothing closes it.
      expect(track.every(t => t.y === 0) && !after.closed).toBe(true)
      return result
    }
    if (c === 'row' || c === 'control' || c === 'tab' || c === 'body' || c === 'pull-hold') {
      expect(track.at(-1)!.y).toBe(320)
      expect(after.closed).toBe(true)
      expect(result.hash).toBe(true)
    } else if (c === 'hold-pull') {
      // A hold the row answers (actions, selection) owns the touch; otherwise the pull takes it. Never half of each.
      expect(after.closed ? track.at(-1)!.y === 320 : track.every(t => t.y === 0) && (after.layers > initial.layers || after.picked > initial.picked)).toBe(true)
    } else if (c === 'mid') {
      expect(at(260)[0]).toEqual(hasList ? [100, 0] : [260, null])
      expect(at(320)[0]).toEqual(hasList ? [160, 0] : [320, null])
      expect(at(120).at(-1)).toEqual(hasList ? [0, 40] : [120, null])
      expect(after.closed).toBe(false)
    } else if (c === 'sideways' || c === 'cancel') {
      if (c === 'sideways') expect(track.every(t => t.y === 0)).toBe(true)
      expect({ y: after.y, closed: after.closed }).toEqual({ y: 0, closed: false })
    } else if (c === 'reverse') {
      expect(at(-120)[0]).toEqual(hasList ? [0, 120] : [0, null])
      expect(after.closed).toBe(false)
    } else if (c === 'backdrop-tap') expect(after.closed).toBe(true)
    // The shared sheet leaves on the backdrop's press; a dashboard's scrim waits for a tap. Neither follows the finger.
    else if (c === 'backdrop-drag') expect(s.host.includes('sheet') ? after.closed : track.every(t => t.y === 0) && !after.closed).toBe(true)
    return result
  } finally { await p.context().close() }
}

const themes = (process.env['PULL_THEMES'] ?? 'vocorum').split(',')
const only = process.env['PULL_SURFACES']?.split(',')
const cases = (process.env['PULL_CASES']?.split(',') ?? CASES) as Case[]
for (const theme of themes) for (const s of SURFACES.filter(s => !only || only.includes(s.name))) for (const c of cases)
  test.skipIf(!behaviour || engine !== 'chromium')(`${theme} ${s.name} ${c}`, async () => { await run(theme, s, c) }, 40_000)
