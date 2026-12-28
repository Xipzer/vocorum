// What floats over a phone's chat, or over its list, belongs to that one, in every frame the page draws and on every way from the
// one to the other. The connection's pill hung on the window: it stood over the list while the chat slid from under it, was cut
// away there and made anew at its other place. Now it lives in what it stands on, goes behind that one's edge as it sets off, and
// comes from behind the next one's once nothing moves (notice-spot.ts). The call and the live shell under a chat's header go
// with their chat (panes.tsx), and what went wrong in a call is said on the call (ErrorPill.tsx), not in the middle of it and
// its chat, nor over that. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, calls, soundless, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { FLICK, liftOff, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }) }, 120_000)
afterAll(async () => { await f?.stop() })

type Pane = 'list' | 'chat' | 'page' | 'card' | 'window'
/** One that is drawn. `over`: what lies under it where it is in sight; empty: something hides it, or it is past the window's edge.
 *  `x`, `y`: from the corner of what it lives in. `o`: its own opacity. */
type Seen = { id: number; spot: string; over: Pane[]; x: number; y: number; o: number }
type Frame = { t: number; /** When all of it was read: WebKit says where a move is by the clock, not by the frame. */ read: number; /** A slide or a finger moves something. */ moves: boolean; /** Where the chats and pages stand across. */ at: number; seen: Seen[] }

/** From now until `cut`, what is in sight of `what` in every frame, the still copies of a chat included. */
const film = (p: Page, what: string) => p.evaluate((what) => {
  const w = window as any, run = (w.__run = (w.__run ?? 0) + 1), ids: WeakMap<Element, number> = (w.__ids ??= new WeakMap())
  const frames: Frame[] = (w.__film = [])
  const PANES = '.sidebar, .chat, .chat-ghost, .side-panel, .sheet-layer, .overlay, .settings-layer'
  /** It hides what lies under it: neither a clear shield, which only takes the press, nor a dim. */
  const solid = (el: Element) => {
    const colour = getComputedStyle(el).backgroundColor
    let whole = el.matches('.chat-ghost, img, video, canvas') || !/^rgba|\//.test(colour) ? 1 : Number(/[\d.]+(?=\)$)/.exec(colour))
    for (let up: Element | null = el; up; up = up.parentElement) whole *= Number(getComputedStyle(up).opacity)
    return whole > 0.9
  }
  const pane = (under: Element[]): Pane => {
    const at = under.find((el) => !el.closest(what) && solid(el))?.closest(PANES)
    return !at ? 'window' : at.matches('.chat, .chat-ghost') ? 'chat' : at.matches('.sidebar') ? 'list' : at.matches('.side-panel') ? 'page' : 'card'
  }
  // What is drawn there, uppermost first, is asked for with nothing kept from a press: neither a chat on its way nor a still copy.
  const all = (w.__all ??= new CSSStyleSheet()) as CSSStyleSheet
  all.replaceSync('@layer { * { pointer-events: auto !important } }')
  const look = () => {
    if (w.__run !== run) return
    const { dataset } = document.documentElement, roots = [document, ...[...document.querySelectorAll('.chat-ghost')].map((g) => g.shadowRoot!)]
    const drawn = roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>(what)].map((el) => ({ el, root }))).filter(({ el }) => {
      const s = getComputedStyle(el)
      let whole = s.visibility === 'visible' && s.clipPath === 'none' ? 1 : 0
      for (let up: Element | null = el; up; up = up.parentElement) whole *= Number(getComputedStyle(up).opacity)
      return whole >= 0.03
    })
    const inert = drawn.length ? roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>('[inert]')]) : []
    if (drawn.length) for (const root of roots) if (!root.adoptedStyleSheets.includes(all)) root.adoptedStyleSheets.push(all)
    if (drawn.length) all.disabled = false
    for (const el of inert) el.inert = false
    const seen = drawn.map(({ el, root }): Seen => {
      const copy = root === document ? null : (root as ShadowRoot).host, over = new Set<Pane>()
      // WebKit reads what slides by the clock, not by the frame, and a busy computer stops between two readings: what it lives in
      // is read before and after it, until that has hardly moved meanwhile.
      const home = copy ?? el.parentElement!.closest('.sidebar, .chat, .side-panel, .sheet-layer, .overlay, .settings-layer'), stood = () => home?.getBoundingClientRect() ?? new DOMRect()
      let from = stood(), r = el.getBoundingClientRect(), then = stood()
      for (let i = 0; i < 20 && Math.hypot(then.left - from.left, then.top - from.top) > 0.5; i++) { from = then; r = el.getBoundingClientRect(); then = stood() }
      for (const fx of [0.06, 0.3, 0.5, 0.7, 0.94]) for (const fy of [0.15, 0.5, 0.85]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
        const under = document.elementsFromPoint(x, y), at = under.findIndex((one) => (copy ? one === copy : el.contains(one)))
        const within = copy ? root.elementsFromPoint(x, y) : [], first = within.findIndex((one) => el.contains(one))
        if (at >= 0 && !under.slice(0, at).some(solid) && !within.slice(0, Math.max(0, first)).some((one) => one !== copy && solid(one))) over.add(pane(under.slice(at)))
      }
      if (!ids.has(el)) ids.set(el, (w.__id = (w.__id ?? 0) + 1))
      return { id: ids.get(el)!, spot: el.dataset['spot'] ?? '', over: [...over], x: r.left - from.left, y: r.top - from.top, o: Number(getComputedStyle(el).opacity) }
    })
    for (const el of inert) el.inert = true
    all.disabled = true
    const t = Number(document.timeline.currentTime)
    frames.push({ t, read: 'chrome' in window ? t : Math.max(t, performance.now()), moves: 'stack' in dataset || 'paging' in dataset || Boolean(document.querySelector('.app > .chat[data-swiping]')), at: [...document.querySelectorAll('.app > .chat, .chat-ghost, .side-panel')].reduce((n, el) => n + el.getBoundingClientRect().left, 0), seen })
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
  // One frame before the step at least: what is cut away by the first one after it is seen too.
  return new Promise<void>((begun) => requestAnimationFrame(() => requestAnimationFrame(() => begun())))
}, what)
const cut = (p: Page) => p.evaluate(() => { const w = window as any; w.__run++; return w.__film as Frame[] })

/** What its own two moves allow in `dt` ms, as a part of the whole way: `way` for its place, `out` for its light as it goes (it
 *  is lit at once as it comes), `come` how far it can have come. */
async function curves(p: Page) {
  const read = await p.evaluate(() => {
    const css = getComputedStyle(document.documentElement), ms = (name: string) => parseFloat(css.getPropertyValue(name)) * (/\ds$/.test(css.getPropertyValue(name).trim()) ? 1000 : 1)
    const curve = (easing: string, duration: number) => {
      const probe = new Animation(new KeyframeEffect(null, null, { duration, easing: css.getPropertyValue(easing).trim(), fill: 'both' }))
      return Array.from({ length: Math.ceil(duration) + 1 }, (_, t) => { probe.currentTime = t; return probe.effect!.getComputedTiming().progress! })
    }
    return { come: curve('--spring', ms('--spring-in') * 2), go: curve('--ease-out', ms('--move')) }
  })
  const most = (c: number[]) => (dt: number) => Math.max(...c.map((v, i) => Math.abs(c[Math.min(c.length - 1, i + Math.ceil(dt))]! - v)))
  const come = most(read.come), out = most(read.go)
  return { way: (dt: number) => Math.max(come(dt), out(dt)), out, come: (dt: number) => Math.max(...read.come.slice(0, Math.ceil(dt) + 1)) }
}

const BACK = '.app > .chat > .chat-header .menu', row = (id: string) => `.sidebar [data-nav="${id}"]`
/** Nothing slides, and nothing moves on its way in or out. */
const stands = async (p: Page) => {
  await p.waitForTimeout(100)
  await p.waitForFunction(() => !('stack' in document.documentElement.dataset) && document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect!.getComputedTiming().endTime)), undefined, { polling: 'raf' })
}

/** The still copies of a chat are closed to the page's scripts; what is in them is looked at too. */
const openCopies = (p: Page) => p.addInitScript(() => { const was = Element.prototype.attachShadow; Element.prototype.attachShadow = function (init) { return was.call(this, { ...init, mode: 'open' }) } })

/** A phone or a wider window with its hub out of reach, and the pill up in a chat that was read before. */
async function open(size: Parameters<Fold['page']>[0], how: Parameters<Fold['page']>[2], more: { from?: string; ready?: (p: Page) => Promise<unknown>; near?: true } = {}) {
  const p = await f.page(size, { theme: 'dark' }, how)
  await openCopies(p)
  await more.ready?.(p)
  const hub = await hubGap(f, p, Boolean((how as { ios?: boolean }).ios))
  for (const id of [f.demo.website.id, f.demo.thread.id, more.from ?? f.demo.kimaki.id]) {
    await f.go(p, `#/c/${id}`)
    await p.locator('.app > .chat .message').last().waitFor()
  }
  // On a phone he comes to it from the list, so nothing lies beneath it but that.
  if (size === 'phone') {
    while (!(await p.locator('.sidebar.open').count())) { await p.locator(BACK).first().tap(); await stands(p) }
    await p.locator(row(more.from ?? f.demo.kimaki.id)).first().tap()
    await stands(p)
  }
  if (!more.near) {
    await hub.away()
    await p.locator('.offline-notice').first().waitFor({ timeout: 20_000 })
    await stands(p)
  }
  return { p, hub }
}

/** Walks `p` step by step; `faults` says what was wrong in which frames. `under`: how far below a chat's header it stands. */
async function walk(p: Page, what = '.offline-pill, .offline-notice', under = 8, own: Record<string, Pane[]> = { head: ['chat', 'card'], list: ['list'], foot: ['page', 'card', 'chat'] }) {
  const { way, out, come } = await curves(p), faults: string[] = []
  const rests = () => p.waitForFunction((what) => {
    const { dataset } = document.documentElement, w = window as any
    const last = (w.__film as Frame[]).at(-1)?.seen.filter((s) => s.over.length), at = JSON.stringify(last?.map((s) => [s.id, s.x, s.y, s.o]))
    w.__same = w.__at === at && !('stack' in dataset) && !('paging' in dataset) && !document.querySelector('.app > .chat[data-swiping], .overlay[data-leaving], .sheet-layer[data-leaving]') && document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect!.getComputedTiming().endTime)) && (what.includes('offline') ? last?.length : true) ? (w.__same ?? 0) + 1 : 0
    w.__at = at
    return w.__same >= 6
  }, what, { timeout: 12_000, polling: 'raf' })
  const step = async (name: string, run: () => Promise<unknown>, { ends, stays = false }: { ends?: 'chat' | 'list' | 'page' | 'foot'; /** It is where it was in every frame: from one chat to another, and over the dim of a menu that leaves it its place. */ stays?: boolean } = {}) => {
    await film(p, what)
    await run()
    const still = await rests().then(() => true, () => false)
    const frames = await cut(p), start = frames.find((x) => x.moves) ?? frames[0]!, from = start.t, off = frames.find((x) => x.t >= from && Math.abs(x.at - start.at) > 8)?.t ?? Infinity
    const wrong = new Map<string, number[]>(), say = (fault: string, t: number) => wrong.set(fault, [...(wrong.get(fault) ?? []), Math.round(t - from)])
    if (!still) say('never comes to rest', frames.at(-1)!.t)
    frames.forEach((now, i) => {
      for (const s of now.seen) for (const over of s.over) if (!(own[s.spot] ?? own['*'] ?? []).includes(over)) say(`${s.spot || 'it'} over the ${over}`, now.t)
      const sight = now.seen.filter((s) => s.over.length), before = frames[0]!.seen.find((s) => s.over.length)
      if (sight.length > 1) say('two in sight', now.t)
      const was = frames[i - 1], away = i > 0 && !stays && what.includes('offline')
      if (stays && (sight.length !== 1 || Math.abs(sight[0]!.y - before!.y) > 0.5 || sight[0]!.o < 0.99)) say('does not stand still', now.t)
      // It sets off with what it is on, and is gone long before the end of a slow drag.
      if (away && now.moves && now.t > off && sight.some((s) => before?.id === s.id && Math.abs(before.y - s.y) < 1 && s.o > 0.98)) say('stays as it sets off', now.t)
      if (away && now.moves && now.t - off > 280 && frames.slice(0, i).every((x) => x.t < from || x.moves) && sight.length) say('still there on the way', now.t)
      if (!was) return
      const dt = now.read - was.t, far = 40 * way(dt) + 1.5, dim = out(dt) + 0.05, end = frames.at(-1)!.seen[0]
      for (const s of was.seen) if (s.over.length) {
        const next = now.seen.find((n) => n.id === s.id) ?? now.seen.find((n) => n.spot === s.spot && Math.abs(n.y - s.y) <= far && Math.abs(n.x - s.x) <= 1.5)
        if (!next) { if (s.o > dim) say(`cut away at ${s.o.toFixed(2)}`, now.t) }
        else if (Math.abs(next.y - s.y) > far || Math.abs(next.x - s.x) > 1.5) say(`leaps by ${Math.round(Math.hypot(next.x - s.x, next.y - s.y))}`, now.t)
      }
      if (what.includes('offline')) for (const n of sight) if (!was.seen.some((s) => s.id === n.id || (s.spot === n.spot && Math.abs(n.y - s.y) <= far)) && end?.id === n.id && Math.abs(n.y - end.y) < 40 * (1 - come(dt)) - 1.5) say('there at once', now.t)
    })
    for (const [fault, at] of wrong) faults.push(`${name}: ${fault}, ${at.length} frames, ${at[0]} to ${at.at(-1)} ms`)
    // At rest: one, that he is told of and that takes a press, in today's place.
    if (what.includes('offline')) {
      const rest = await p.evaluate(() => {
        const all = [...document.querySelectorAll<HTMLElement>('.offline-pill, .offline-notice')].filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && getComputedStyle(el).clipPath === 'none')
        const r = all[0]?.getBoundingClientRect(), edge = (at: string) => document.querySelector(at)?.getBoundingClientRect()
        const hit = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return { all: all.length, told: document.querySelectorAll('.offline-notice[role=status]:not([inert])').length, press: Boolean(hit && all[0]!.contains(hit)), middle: r && Math.abs(Math.round(r.left + r.width / 2 - innerWidth / 2)), head: r && Math.round(r.top - (edge('.app > .chat > .chat-header')?.bottom ?? 0)), list: r && Math.round((edge('.user-panel')?.top ?? 0) - r.bottom), foot: r && Math.round(innerHeight - r.bottom), box: r && Math.round((edge('.chat .footer')?.top ?? 0) - r.bottom), high: r && Math.round(r.height) }
      })
      expect.soft(rest, `${name}: at rest`).toMatchObject({ all: 1, told: 1, press: true, middle: 0, high: 32, ...(ends === 'chat' && { head: under }), ...(ends === 'list' && { list: 8 }), ...(ends === 'page' && { foot: 24 }), ...(ends === 'foot' && { box: 9 }) })
    }
  }
  return { step, faults }
}

/** Presses `what` in the frame in which `when` first holds: in the middle of what `first` sets off, which takes its time until
 *  then, so that it is met however slowly the page draws. The address has told the app of the first press by then. */
const then = (p: Page, first: Locator, when: 'midway' | 'it springs in', what: string) => Promise.all([p.evaluate(({ when, what }) => new Promise<void>((done) => {
  const { style } = document.documentElement, slides = ['--nav', '--nav-back']
  let told = location.hash
  window.addEventListener('hashchange', () => { told = location.hash })
  if (when === 'midway') for (const name of slides) style.setProperty(name, '1200ms')
  const midway = () => { const x = document.querySelector('.app > .chat')!.getBoundingClientRect().left / innerWidth; return x > 0.15 && x < 0.9 }
  const coming = () => !('stack' in document.documentElement.dataset) && [...document.querySelectorAll('.offline-pill, .offline-notice')].some((el) => { const s = getComputedStyle(el); return s.visibility === 'visible' && Number(s.opacity) > 0.1 && el.getAnimations().some((a) => a.playState === 'running') })
  const look = () => {
    if (told !== location.hash || !(when === 'midway' ? midway : coming)()) return void requestAnimationFrame(look)
    for (const name of slides) style.removeProperty(name)
    document.querySelector<HTMLElement>(what)!.click()
    done()
  }
  look()
}), { when, what }), first.tap()])
const edge = { x: 6, y: 520 }

test.skipIf(!behaviour)('a phone, between a chat and the list: tapped, by a finger, flicked and turned round', async () => {
  const { p } = await open('phone', { touch: true, ios: true })
  const { step, faults } = await walk(p), W = p.viewportSize()!.width, website = row(f.demo.website.id)
  const slow = (...to: number[]) => async () => {
    await stroke(p, edge, 'right', to.flatMap((x, i) => [[Math.max(1, Math.round(W * x * 0.6)), 60 + i * 260], [Math.max(1, Math.round(W * x)), 240 + i * 260]] as const), true)
    await p.waitForTimeout(450)
    await liftOff(p)
  }
  try {
    await step('Back tapped', () => p.locator(BACK).first().tap(), { ends: 'list' })
    await step('a row tapped', () => p.locator(website).first().tap(), { ends: 'chat' })
    await step('a slow finger, let go at 15 %', slow(0.15), { ends: 'chat' })
    await step('drawn back to 0, then let go', slow(0.5, 0), { ends: 'chat' })
    await step('let go at 50 %', slow(0.5), { ends: 'list' })
    await step('a row again', () => p.locator(row(f.demo.kimaki.id)).first().tap(), { ends: 'chat' })
    await step('a flick', () => stroke(p, edge, 'right', FLICK), { ends: 'list' })
    await step('a row, turned round midway by Back', () => then(p, p.locator(website).first(), 'midway', BACK), { ends: 'list' })
    await step('a row once more', () => p.locator(website).first().tap(), { ends: 'chat' })
    await step('Back, turned round midway by the row', () => then(p, p.locator(BACK).first(), 'midway', website), { ends: 'chat' })
    await step('Back', () => p.locator(BACK).first().tap(), { ends: 'list' })
    await step('Back again while it springs in', () => then(p, p.locator(website).first(), 'it springs in', BACK), { ends: 'list' })
    expect(faults).toEqual([])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a phone, from one chat to another and back: it stands quietly, and where the next has it elsewhere it goes and comes', async () => {
  const forum = await f.demo.kimaki.guild.channels.create({ name: 'ideas', type: 15 })
  const { p } = await open('phone', { touch: true, ios: true })
  const { step, faults } = await walk(p), W = p.viewportSize()!.width, thread = '.app > .chat .thread-card'
  const drag = (x: number) => async () => {
    await stroke(p, edge, 'right', [[Math.round(W * x * 0.6), 60], [Math.round(W * x), 260]], true)
    await p.waitForTimeout(350)
    await liftOff(p)
  }
  try {
    await step('a thread of it', () => p.locator(thread).first().tap(), { ends: 'chat', stays: true })
    await step('back to the channel', () => p.locator(BACK).first().tap(), { ends: 'chat', stays: true })
    await step('the thread again', () => p.locator(thread).first().tap(), { ends: 'chat', stays: true })
    await step('a finger that lets it go', drag(0.15), { ends: 'chat', stays: true })
    await step('Search of the server over it', () => p.keyboard.press('Control+Shift+F'), { ends: 'page' })
    await step('that thread picked there', () => p.locator(`.search-panel [data-opens="${f.demo.thread.id}"]`).first().tap(), { ends: 'chat' })
    await step('a finger that takes it away', drag(0.6), { ends: 'chat', stays: true })
    const toForum = () => p.evaluate((id) => { location.hash = `#/c/${id}` }, forum.id)
    await step('a forum, which has it at its foot', toForum, { ends: 'page' })
    await step('back from there', () => p.locator(BACK).first().tap(), { ends: 'chat' })
    await step('the forum again', toForum, { ends: 'page' })
    await step('a finger that takes the forum away', drag(0.6), { ends: 'chat' })
    expect(faults).toEqual([])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a phone, pages and sheets over the list and over a chat', async () => {
  const { p } = await open('phone', { touch: true, ios: true })
  const { step, faults } = await walk(p), W = p.viewportSize()!.width
  const held = (at: string) => p.locator(at).last().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 60, clientY: r.top + 10 })) })
  try {
    await step('Search over a chat', () => p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap(), { ends: 'page' })
    await step('Search closed', () => p.locator('.panel-back').first().tap(), { ends: 'chat' })
    await step('Notifications over a chat', () => p.evaluate(() => { location.hash = '#/inbox' }), { ends: 'page' })
    await step('drawn away by a finger', async () => {
      await stroke(p, edge, 'right', [[Math.round(W * 0.3), 60], [Math.round(W * 0.6), 260]], true)
      await p.waitForTimeout(350)
      await liftOff(p)
    }, { ends: 'chat' })
    await step('a message’s sheet', () => held('.app > .chat .message'))
    await step('that closed', () => p.keyboard.press('Escape'), { ends: 'chat' })
    await step('Back', () => p.locator(BACK).first().tap(), { ends: 'list' })
    await step('Notifications over the list', () => p.locator('.user-panel .inbox-button').first().tap(), { ends: 'page' })
    await step('Bookmarks from there', () => p.locator('.side-panel').getByRole('button', { name: 'Bookmarks', exact: true }).first().tap(), { ends: 'page' })
    await step('back to Notifications', () => p.locator('.panel-back').last().tap(), { ends: 'page' })
    await step('Notifications closed', () => p.locator('.panel-back').first().tap(), { ends: 'list' })
    await step('his own sheet over the list', () => p.locator('.user-panel-me').first().tap())
    await step('Settings over that', () => p.locator('.profile-dock button').first().tap())
    await step('Settings closed', () => p.keyboard.press('Escape'))
    await step('his own sheet closed', () => p.keyboard.press('Escape'), { ends: 'list' })
    await step('a server’s menu, beside its icon', () => held('.rail .rail-item.active'), { ends: 'list', stays: true })
    await step('that menu closed', () => p.keyboard.press('Escape'), { ends: 'list', stays: true })
    await step('a row’s sheet', () => held(row(f.demo.website.id)))
    await step('that closed too', () => p.keyboard.press('Escape'), { ends: 'list' })
    expect(faults).toEqual([])
  } finally { await p.context().close() }
}, 150_000)

test.skipIf(!behaviour)('a phone with reduced motion: it is in its place at once and never over the other', async () => {
  const { p } = await open('phone', { touch: true, ios: true, motion: 'reduced' })
  const { step, faults } = await walk(p), over = () => faults.filter((x) => / over the |two in sight|never comes/.test(x))
  try {
    await step('Back', () => p.locator(BACK).first().tap(), { ends: 'list' })
    await step('a row', () => p.locator(row(f.demo.website.id)).first().tap(), { ends: 'chat' })
    await step('a flick', () => stroke(p, edge, 'right', FLICK), { ends: 'list' })
    await step('Notifications', () => p.locator('.user-panel .inbox-button').first().tap(), { ends: 'page' })
    await step('those closed', () => p.locator('.panel-back').first().tap(), { ends: 'list' })
    expect(over()).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

for (const [name, size, touch] of [['an iPad', { width: 1194, height: 834 }, true], ['a computer', { width: 1440, height: 900 }, false]] as const) test.skipIf(!behaviour)(`${name}: what opens over its place sends it away and has it come, without a cut`, async () => {
  const { p } = await open(size, { touch, ...(touch && { ios: true }) })
  const { step, faults } = await walk(p, undefined, 7, { head: ['chat', 'page', 'card', 'window'], foot: ['chat', 'page', 'card', 'window'] })
  const press = (at: string) => { const one = p.locator(at).locator('visible=true').first(); return touch ? one.tap() : one.click() }
  try {
    await step('another chat', () => press(row(f.demo.website.id)), { ends: 'chat', stays: true })
    await step('Notifications', () => press('.user-panel .inbox-button'))
    await step('those closed', () => p.keyboard.press('Escape'), { ends: 'chat' })
    await step('his own card', () => press('.user-panel-me'))
    await step('that closed', () => p.keyboard.press('Escape'), { ends: 'chat' })
    await step('Search', () => press('.chat-header [aria-label="Search messages"]'))
    await step('Search closed', () => p.keyboard.press('Escape'), { ends: 'chat' })
    if (!touch) {
      await step('its threads', () => press('.chat-header [aria-label="Threads"]'), { ends: 'foot' })
      await step('its threads closed', () => p.keyboard.press('Escape'), { ends: 'chat' })
    }
    expect(faults).toEqual([])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour || !calls)('a phone in a call: the call under a chat’s header goes with the chat', async () => {
  const room = await f.demo.kimaki.guild.channels.create({ name: 'lounge', type: 2 })
  const { p } = await open('phone', { touch: true, ios: true }, { near: true, ready: async (p) => { await soundless(p.context()); await p.routeWebSocket(/\/client\/voice/, () => {}) } })
  const { step, faults } = await walk(p, '.call-pill', 0, { '*': ['chat'] }), website = p.locator(row(f.demo.website.id)).first()
  try {
    await p.locator(BACK).first().tap()
    await p.locator(row(room.id)).first().tap()
    await p.getByRole('button', { name: 'Join voice' }).first().tap()
    await p.locator('.voice-controls').first().waitFor()
    await p.locator(BACK).first().tap()
    await p.locator('.sidebar.open .voice-strip:not(.call-pill)').waitFor()
    await step('a row tapped', () => website.tap())
    await step('Back tapped', () => p.locator(BACK).first().tap())
    await step('a row again', () => website.tap())
    expect(await p.locator('.call-pill').count()).toBe(1)
    await step('a flick', () => stroke(p, edge, 'right', FLICK))
    expect(faults).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

for (const [name, size] of [['a computer', { width: 1440, height: 900 }], ['a phone', 'phone']] as const) test.skipIf(!behaviour || !calls)(`${name} in a call: what went wrong stands over the call’s own buttons, also as its chat opens and closes`, async () => {
  const phone = size === 'phone', room = await f.demo.kimaki.guild.channels.create({ name: phone ? 'attic' : 'studio', type: 2 })
  const p = await f.page(size, { theme: 'dark' }, phone ? { touch: true, ios: true } : undefined)
  await openCopies(p)
  await soundless(p.context())
  await p.routeWebSocket(/\/client\/voice/, () => {})
  await p.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotFoundError'))
    // It goes by itself after 8 s; here it stays to be looked at.
    const was = window.setTimeout
    window.setTimeout = ((run: TimerHandler, ms?: number, ...more: unknown[]) => was(run, ms === 8000 ? 600_000 : ms, ...more)) as typeof window.setTimeout
  })
  const press = (at: string) => { const one = p.getByRole('button', { name: at, exact: true }).filter({ visible: true }).first(); return phone ? one.tap() : one.click() }
  /** Every frame until nothing moves: how far it stands from the middle of the buttons, how far over them, and whether it is in sight. */
  const looked = (run: () => Promise<unknown>) => Promise.all([p.evaluate(() => new Promise<Array<{ off: number; over: number; bar: number; seen: boolean }>>((done) => {
    const frames: Array<{ off: number; over: number; bar: number; seen: boolean }> = []
    let same = 0
    const look = () => {
      const pill = document.querySelector('.error-pill')!, r = pill.getBoundingClientRect(), b = document.querySelector('.voice-controls')!.getBoundingClientRect(), bar = b.left + b.width / 2, at = r.left + r.width / 2
      const x = Math.min(innerWidth - 1, Math.max(0, at)), was = frames.at(-1), top = document.elementsFromPoint(x, r.top + r.height / 2).find((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')
      frames.push({ off: Math.round(at - bar), over: Math.round(b.top - r.bottom), bar, seen: Boolean(top && pill.contains(top)) })
      same = was?.bar === bar && was.seen === frames.at(-1)!.seen && !document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect!.getComputedTiming().endTime)) ? same + 1 : 0
      if (same > 20) done(frames)
      else requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })), run()]).then(([frames]) => frames)
  try {
    await f.go(p, `#/c/${room.id}`)
    await press('Join Voice')
    await p.locator('.error-pill').waitFor()
    await p.locator('.error-pill').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    for (const [what, run] of [['its chat opens', 'Show chat'], ['its chat closes', phone ? 'Close panel' : 'Hide chat']] as const) {
      const frames = await looked(() => press(run)), bars = frames.map((x) => x.bar)
      expect(frames.filter((x) => Math.abs(x.off) > 1 || Math.abs(x.over - 8) > 1), `${what}: beside its place`).toEqual([])
      // Beside the call the chat takes its room, and the buttons move; on a phone it comes over the call, and over the pill.
      if (!phone) expect(Math.max(...bars) - Math.min(...bars), `${what}: the call gives way`).toBeGreaterThan(100)
      expect(frames.at(-1)!.seen, `${what}: in sight`).toBe(!phone || run === 'Close panel')
    }
    // Another chat comes over the call: it stands in what is drawn of that beneath, and does not come a second time.
    if (phone) expect(Math.min(...await p.evaluate((id) => new Promise<number[]>((done) => {
      const light: number[] = []
      document.documentElement.style.setProperty('--nav', '1200ms')
      const look = () => {
        const copy = document.querySelector('.chat-ghost')?.shadowRoot?.querySelector('.error-pill')
        if (copy) light.push(Number(getComputedStyle(copy).opacity))
        else if (light.length) return done(light)
        requestAnimationFrame(look)
      }
      location.hash = `#/c/${id}`
      look()
    }), f.demo.website.id))).toBe(1)
  } finally { await p.context().close() }
}, 90_000)
