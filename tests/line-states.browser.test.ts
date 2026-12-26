// The line over the message box: every change from one thing it says to another is a move. Nothing on it is there, or gone,
// from one frame to the next, and how a run ended is seen before what comes after it.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, IOS_APP_FEATURES, saidRuns, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'

let f: Fold
let alex: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const token = fs.readFileSync(f.hub.options.paths.adminToken, 'utf8').trim()
  const res = await fetch(`${f.hub.localUrl}/admin/people`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alex', guilds: [f.demo.website.guildId] }) })
  alex = ((await res.json()) as { user: { id: string } }).user.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Says = { working?: boolean; state?: string; typing?: boolean; sleep?: boolean; queued?: number; background?: number; scheduled?: boolean; told?: 'finished' | 'failed' | 'stopped' }
const STATES: Record<string, Says> = {
  nothing: {},
  working: { working: true },
  typing: { typing: true },
  both: { working: true, typing: true },
  queued: { queued: 2 },
  'working, queued': { working: true, queued: 2 },
  tick: { state: 'done' },
  cross: { state: 'failed' },
  asleep: { state: 'done', sleep: true },
  asks: { state: 'waiting' },
  background: { background: 2 },
  'background, asleep': { background: 2, sleep: true },
  scheduled: { scheduled: true },
  // The machine says how it ended, whatever the last message looks like.
  'told tick': { told: 'finished' },
  'told cross': { told: 'failed' },
  stopped: { told: 'stopped', state: 'done' },
}
const ended = (name: string) => /tick|cross/.test(name)
// What stands on the line once it has settled.
const SHOWS: Record<string, string[]> = {
  nothing: [], working: ['dots', 'work'], typing: ['typing'], both: ['dots', 'typing', 'work'], queued: ['count'], 'working, queued': ['count', 'dots', 'work'],
  tick: [], cross: [], asleep: ['sleep'], asks: [], scheduled: ['scheduled'],
  background: ['count', 'dots', 'rests'], 'background, asleep': ['count', 'dots', 'rests'],
  'told tick': [], 'told cross': [], stopped: [],
}

// Reads, at each change of the line and in each frame, how much of each thing on it is to be seen (0 to 1), with the page's
// whole time, its clock, its timers and the line's moves, going four times slower than it does: a frame of a busy computer
// is then a small step of a move, and a snap is none.
const SLOW = 4
const watch = (slow: number) => {
  const clock = performance.now.bind(performance), from = clock(), later = window.setTimeout.bind(window), every = window.setInterval.bind(window)
  performance.now = () => from + (clock() - from) / slow
  window.setTimeout = ((run: () => void, ms = 0, ...rest: unknown[]) => later(run, ms * slow, ...rest)) as typeof window.setTimeout
  window.setInterval = ((run: () => void, ms = 0, ...rest: unknown[]) => every(run, ms * slow, ...rest)) as typeof window.setInterval
  const slot = document.querySelector('.footer .status-line')!
  const slowed = new WeakSet<Animation>()
  type Seen = Record<string, number>
  const line = { snaps: [] as string[], now: {} as Seen, marks: [] as { mark: string; ms: number }[], blinks: [] as string[] }
  Object.assign(window, { line })
  let marked: { mark: string; from: number } | null = null
  const deepest = (says: RegExp) => [...slot.querySelectorAll('*')].filter((el) => says.test(el.textContent!) && ![...el.children].some((c) => says.test(c.textContent!)))
  const PARTS: Record<string, () => Element[]> = {
    dots: () => [...slot.querySelectorAll('.working-dots')],
    tick: () => [...slot.querySelectorAll('.run-end')],
    work: () => [...slot.querySelectorAll('.working-for')],
    typing: () => deepest(/typing/),
    sleep: () => [...slot.querySelectorAll('.strip-status:not(.strip-open)')],
    rests: () => [...slot.querySelectorAll('.strip-open')],
    scheduled: () => [...slot.querySelectorAll('.scheduled-link')],
    count: () => [...slot.querySelectorAll('.strip-count')],
  }
  const seen = (el: Element) => {
    // The mark is drawn: as much of it as its stroke is long.
    let v = el.classList.contains('run-end') ? 1 - parseFloat(getComputedStyle(el.firstElementChild!).strokeDashoffset) : 1
    for (let at: Element | null = el; at && at !== slot; at = at.parentElement) {
      const style = getComputedStyle(at)
      if (style.display === 'none' || style.visibility === 'hidden') return 0
      v *= Number(style.opacity)
    }
    // What has gone down behind the box is not seen.
    const box = el.getBoundingClientRect(), edge = slot.getBoundingClientRect().bottom
    return v * Math.max(0, Math.min(1, (edge + 2 - box.top) / (box.height || 1)))
  }
  // How much of its way from behind the box it has made, and how strongly it is drawn.
  const along = (el: Element) => {
    const part = el.closest('.line-part')
    if (!part) return seen(el)
    let v = 1
    for (let at: Element | null = el; at && at !== slot; at = at.parentElement) v *= Number(getComputedStyle(at).opacity)
    const top = part.getBoundingClientRect().top, way = slot.getBoundingClientRect().bottom - top
    return v * (1 - Math.min(1, Math.abs(part.firstElementChild!.getBoundingClientRect().top - top) / way))
  }
  // A move that waits for its first frame stands at its start until that has been drawn, and is then as far as it has got.
  const waits = (el: Element) => { for (let at: Element | null = el; at && at !== slot; at = at.parentElement) if (at.getAnimations().some((a) => a.pending)) return true; return false }
  let waited = new Set<string>()
  // The shortest of ours is 112 (200 in all), a little less where two of them lie over each other.
  const EYE_MS = 80, MOVES = ['work', 'typing', 'sleep', 'scheduled', 'rests'], way: Record<string, { up: boolean; out: number }> = {}
  // A frame a very busy computer held back this long says nothing of how a thing moved: by the clock, or by the page's own
  // time, which stands during a long task and makes it up in one step after it.
  const HELD_MS = 120, drawn = () => Number(document.timeline.currentTime)
  let looked = clock(), at = drawn()
  const look = () => {
    const judged = clock() - looked < HELD_MS && drawn() - at < HELD_MS
    looked = clock()
    at = drawn()
    for (const a of slot.getAnimations({ subtree: true })) if (!slowed.has(a) && Number.isFinite(a.effect?.getComputedTiming().endTime)) { slowed.add(a); a.playbackRate = 1 / slow }
    const now: Seen = {}
    for (const [name, all] of Object.entries(PARTS)) now[name] = Math.max(0, ...all().map(seen))
    for (const name of Object.keys(PARTS)) {
      const was = line.now[name] ?? 0, is = now[name]!
      if (judged && Math.abs(is - was) > 0.6 && !(waited.has(name) && is > 0)) line.snaps.push(`${name} ${was.toFixed(2)} to ${is.toFixed(2)}`)
    }
    // From a tenth of its way to nine tenths, coming or going: shorter than this the eye sees no move, only that it is there.
    // By the page's own time, which its moves go by: a frame held back a little makes a whole move look short by the clock.
    const t = drawn() / slow
    for (const name of MOVES) {
      const v = Math.max(0, ...PARTS[name]!().map(along)), w = way[name] ??= { up: v > 0.5, out: t }
      const rest = w.up ? v >= 0.9 : v <= 0.1, there = w.up ? v <= 0.1 : v >= 0.9
      if (rest) w.out = t
      else if (there) { if (judged && t - w.out < EYE_MS) line.blinks.push(`${name} ${w.up ? 'went' : 'came'} in ${Math.round(t - w.out)} ms`); w.up = !w.up; w.out = t }
    }
    const mark = slot.querySelector('.run-end')?.classList[1]
    if (mark && now['tick']! > 0.9) marked ??= { mark, from: performance.now() }
    else if (marked) { line.marks.push({ mark: marked.mark, ms: performance.now() - marked.from }); marked = null }
    line.now = now
    waited = new Set(Object.entries(PARTS).filter(([, all]) => all().some(waits)).map(([name]) => name))
  }
  look()
  line.snaps = []
  new MutationObserver(look).observe(slot, { childList: true, characterData: true, attributes: true, subtree: true })
  const frame = () => { look(); requestAnimationFrame(frame) }
  requestAnimationFrame(frame)
}
type Line = { blinks: string[]; snaps: string[]; now: Record<string, number>; marks: { mark: string; ms: number }[] }

async function lineOf(p: Page) {
  const id = f.demo.website.id
  let now: Says = {}, run = 0
  let seq = 0, emit!: (t: string, d: object) => void
  const saysRun = await saidRuns(p)
  await p.routeWebSocket('**/client/events', (ws) => {
    emit = (t, d) => ws.send(JSON.stringify({ t, s: seq++, d: t === 'SESSION_STATE' ? saysRun(d as { id: string }) : d }))
    emit('HELLO', {})
  })
  await p.route('**/client/threads/*/queue', (route) => route.fulfill({ json: list(now.queued ?? 0) }))
  await f.go(p, `#/c/${id}`)
  await p.locator('.footer .status-line').waitFor({ state: 'attached' })
  const until = Date.now() + 5 * 3_600_000
  const type = () => { if (now.typing) emit('TYPING_START', { channel_id: id, user_id: alex, expires_in_ms: 300 }) }
  const beat = setInterval(type, 250)
  const list = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ id: `q${i}`, from: { kind: 'person', name: 'alex' }, text: `Then this ${i}`, queuedAt: Date.now() })), total: n, reportedAt: Date.now(), vouched: true })
  const queue = (n: number) => emit('THREAD_QUEUE', { channel_id: id, ...list(n) })
  return {
    say: (next: Says) => {
      if (next.working && !now.working) run = Date.now()
      if ((next.queued ?? 0) !== (now.queued ?? 0)) queue(next.queued ?? 0)
      if (Boolean(next.scheduled) !== Boolean(now.scheduled)) emit('SCHEDULE_UPDATE', { id: '10001', kind: 'message', channel_id: id, status: next.scheduled ? 'pending' : 'cancelled' })
      emit('SESSION_STATE', { id, state: next.working ? 'busy' : next.state ?? 'idle', sendChoice: true, ...(next.working && { runStartedAt: run }), ...(next.sleep && { sleep: { until, reason: 'the build ends' } }), activity: { source: 'agent', working: Boolean(next.working), workers: false, ...(next.background && { background: next.background }), ...(next.told && { ended: { how: next.told, at: Date.now() } }) } })
      now = next
      type()
    },
    emit,
    read: () => p.evaluate(() => { const { snaps, now, marks, blinks } = (window as unknown as { line: Line }).line; return { snaps: [...snaps, ...blinks], marks: [...marks], shows: Object.keys(now).filter((k) => now[k]! > 0.98).sort(), gone: Object.values(now).every((v) => v > 0.98 || v < 0.02) } }),
    clear: () => p.evaluate(() => { const l = (window as unknown as { line: Line }).line; l.snaps = []; l.blinks = []; l.marks = [] }),
    stop: () => clearInterval(beat),
  }
}

// Each state once as what was and what comes, and those a run goes through. LINE_ALL=1 takes every one into every other
// (a quarter of an hour for each size); LINE_FROM names what was, with semicolons.
const PAIRS = [
  ['working', 'background'], ['background', 'working'],
  ['nothing', 'working'], ['working', 'asleep'], ['asleep', 'working'], ['working', 'both'], ['both', 'typing'], ['typing', 'asleep'], ['asleep', 'nothing'],
  ['queued', 'working, queued'], ['working, queued', 'working'], ['tick', 'working'], ['cross', 'typing'], ['working', 'asks'], ['asks', 'scheduled'], ['scheduled', 'queued'], ['typing', 'working'],
  ['background', 'asleep'], ['asleep', 'background'], ['typing', 'background'], ['background', 'nothing'], ['working', 'background, asleep'],
  ['working', 'stopped'], ['told tick', 'asleep'], ['told cross', 'working'],
] as const
const pairs = (size: string): (readonly [string, string])[] => {
  const all = Object.keys(STATES)
  if (!process.env['LINE_ALL'] && !process.env['LINE_FROM']) return size === 'phone' ? [...PAIRS] : PAIRS.slice(0, 7)
  return (process.env['LINE_FROM']?.split(';') ?? all).flatMap((from) => all.map((to) => [from, to] as const))
    // How a run ended comes only after a run.
    .filter(([from, to]) => from !== to && !(ended(to) && !STATES[from]!.working))
}

// The app's own microphone, as far as a recording that is never sent asks for it.
const APP_MIC = `(() => {
  const tauri = window.__TAURI_INTERNALS__
  if (!tauri) return
  const invoke = tauri.invoke, transform = tauri.transformCallback, told = new Map()
  let level
  tauri.transformCallback = (cb, once) => { const id = transform(cb, once); told.set(id, cb); return id }
  tauri.invoke = async (cmd, args) => {
    if (!cmd.startsWith('mic_')) return invoke(cmd, args)
    if (cmd === 'mic_left') return { takes: [] }
    if (cmd !== 'mic_start') return void clearInterval(level)
    let i = 0
    const say = (message) => told.get(args.news.id)?.({ index: i++, message })
    setTimeout(() => { say({ t: 'live' }); level = setInterval(() => say({ t: 'level', v: 0.2 }), 100) }, 60)
  }
})()`

// One of the three in a round before a release: each goes through every pair of states, slowed.
const CASES: Array<['phone' | 'desktop', boolean]> = [['phone', false], ['phone', true], ['desktop', false]]
for (const [size, recording] of inTurn(CASES, 1)) {
  test.skipIf(!behaviour)(`every change of the line is a move: ${size}${recording ? ', while he records a voice note' : ''}`, async () => {
    const p = await f.page(size, {}, { ios: size === 'phone' && [...IOS_APP_FEATURES, 'mic'] })
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.addInitScript(APP_MIC)
    const line = await lineOf(p)
    const faults: string[] = []
    try {
      if (recording) {
        await p.locator('.composer .mic').press('Enter')
        await p.locator('.recording-label[aria-busy="false"]').waitFor()
      }
      await p.evaluate(watch, SLOW)
      const settled = (name: string) => expect.poll(async () => { const r = await line.read(); return r.gone ? r.shows.join() : 'moving' }, { timeout: 30_000, message: `at ${name}` }).toBe(SHOWS[name]!.join())
      for (const [from, to] of pairs(size)) {
        line.say(ended(from) ? STATES['working']! : STATES[from]!)
        await settled(ended(from) ? 'working' : from)
        await line.clear()
        if (ended(from)) {
          line.say(STATES[from]!)
          await p.locator('.run-end').first().waitFor()
          await p.waitForTimeout(150 * SLOW)
        }
        line.say(STATES[to]!)
        try { await settled(to) } catch { faults.push(`${from} > ${to}: never came to rest ${JSON.stringify(await line.read())}`) }
        const { snaps, marks } = await line.read()
        if (snaps.length) faults.push(`${from} > ${to}: ${[...new Set(snaps)].join(', ')}`)
        const mark = ended(from) ? from : ended(to) ? to : STATES[from]!.working && to !== 'stopped' && STATES[to]!.state === 'done' ? 'tick' : null
        const shown = marks.find((m) => m.mark === (mark?.endsWith('cross') ? 'failed' : 'done'))
        if (mark && !(shown && shown.ms >= 250)) faults.push(`${from} > ${to}: the ${mark} was seen ${Math.round(shown?.ms ?? 0)} ms`)
        if (!mark && marks.length) faults.push(`${from} > ${to}: a mark nobody told of`)
      }
      expect(faults).toEqual([])
      expect(await p.locator('.recording-label').count()).toBe(recording ? 1 : 0)
    } finally { line.stop(); await p.context().close() }
  }, 2_400_000)
}

test.skipIf(!behaviour)('an interrupt does not take the line away, and a run shorter than its own entrance is still seen to end', async () => {
  const p = await f.page('phone', {}, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const line = await lineOf(p)
  try {
    await p.evaluate(watch, SLOW)
    const shows = () => line.read().then((r) => (r.gone ? r.shows.join() : 'moving'))
    line.say({ working: true })
    await expect.poll(shows, { timeout: 30_000 }).toBe('dots,work')
    await line.clear()
    await p.evaluate(() => {
      const least = { dots: 1, work: 1 }, l = (window as unknown as { line: Line }).line
      Object.assign(window, { least })
      const frame = () => { for (const k of ['dots', 'work'] as const) least[k] = Math.min(least[k], l.now[k]!); requestAnimationFrame(frame) }
      frame()
    })
    line.say({})
    await p.waitForTimeout(150 * SLOW)
    line.say({ working: true })
    await p.waitForTimeout(400 * SLOW)
    const least = await p.evaluate(() => (window as unknown as { least: Record<string, number> }).least)
    expect(least['dots']).toBeGreaterThan(0.9)
    expect(least['work']).toBeGreaterThan(0.9)
    line.say({})
    await expect.poll(shows, { timeout: 30_000 }).toBe('')
    await line.clear()
    line.say({ working: true })
    await p.waitForTimeout(40 * SLOW)
    line.say({ state: 'done', sleep: true })
    await expect.poll(shows, { timeout: 30_000 }).toBe('sleep')
    const { snaps, marks } = await line.read()
    expect(snaps).toEqual([])
    expect(marks.map((m) => m.mark)).toEqual(['done'])
    // What goes says what it said: on a phone the reason of a sleep is not on the line, and not on its last look.
    line.say({})
    const last = p.locator('.activity-out .strip-step')
    await last.waitFor({ state: 'attached' })
    expect(await last.isVisible()).toBe(false)
  } finally { line.stop(); await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a run that rests while its work goes on, and goes on itself, is one thing: its dots never leave', async () => {
  const p = await f.page('phone', {}, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const line = await lineOf(p)
  try {
    await p.evaluate(watch, SLOW)
    const shows = () => line.read().then((r) => (r.gone ? r.shows.join() : 'moving'))
    line.say({ working: true })
    await expect.poll(shows, { timeout: 30_000 }).toBe('dots,work')
    await p.evaluate(() => {
      const of = () => document.querySelector('.status-line .line-part:not(.activity-out *) .working-dots')!
      const dots = of(), left = dots.getBoundingClientRect().left, seen = { least: 1, moved: 0, same: true }
      Object.assign(window, { seen })
      const frame = () => {
        seen.least = Math.min(seen.least, (window as unknown as { line: Line }).line.now['dots']!)
        seen.same &&= of() === dots
        seen.moved = Math.max(seen.moved, Math.abs(dots.getBoundingClientRect().left - left))
        requestAnimationFrame(frame)
      }
      frame()
    })
    for (const [say, is] of [[{ background: 2 }, 'count,dots,rests'], [{ working: true, background: 2 }, 'count,dots,work'], [{ background: 2 }, 'count,dots,rests']] as const) {
      line.say(say)
      await expect.poll(shows, { timeout: 30_000 }).toBe(is)
    }
    expect(await p.evaluate(() => (window as unknown as { seen: object }).seen)).toEqual({ least: 1, moved: 0, same: true })
    expect((await line.read()).marks).toEqual([])
  } finally { line.stop(); await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('dots that filled again go on in step, and moving they cost the page nothing', async () => {
  const p = await f.page('desktop')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const line = await lineOf(p)
  try {
    // What moves on each dot, and whether the three are at one place of their round: they come into sight one after the other (still.ts).
    const dots = () => p.evaluate(() => {
      const all = [...document.querySelectorAll('.status-line .working-dots i')].map((dot) => dot.getAnimations())
      const from = all.flat().map((a) => Number(a.startTime))
      return [...all.map((on) => on.map((a) => a instanceof CSSAnimation ? a.playState : 'more').join()), Math.max(...from) - Math.min(...from) < 10]
    })
    const cdp = engine === 'webkit' ? null : await p.context().newCDPSession(p)
    await cdp?.send('Performance.enable')
    const styles = async () => (await cdp!.send('Performance.getMetrics')).metrics.find((m) => m.name === 'RecalcStyleCount')!.value
    for (const say of [{ working: true }, { background: 2 }, { working: true, background: 2 }]) {
      line.say(say)
      await expect.poll(dots).toEqual(say.working ? ['running', 'running', 'running', true] : ['', '', '', true])
      if (!cdp || !say.working) continue
      // One round of the dots, once the page has settled. It was 15 and more in each as they first came, and 40 once they had filled again.
      const round = async () => { const before = await styles(); await p.waitForTimeout(1200); return await styles() - before }
      await expect.poll(round, { timeout: 12_000 }).toBeLessThan(8)
    }
  } finally { line.stop(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('dots and words are one: the mark takes both at once, and with no end told they go down together', async () => {
  const p = await f.page('phone', {}, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const line = await lineOf(p)
  try {
    await p.evaluate(watch, SLOW)
    const shows = () => line.read().then((r) => (r.gone ? r.shows.join() : 'moving'))
    await p.evaluate(() => {
      const seen: Array<Record<string, number>> = []
      Object.assign(window, { seen })
      const frame = () => { seen.push({ ...(window as unknown as { line: Line }).line.now }); requestAnimationFrame(frame) }
      frame()
    })
    // How long after the run its end is told: at once, within the time the words once stood, later, never.
    for (const told of [0, 100, 400, null]) {
      line.say({ working: true })
      await expect.poll(shows, { timeout: 30_000 }).toBe('dots,work')
      await p.evaluate(() => { (window as unknown as { seen: unknown[] }).seen.length = 0 })
      if (told !== 0) line.say({})
      if (told) await p.waitForTimeout(told * SLOW)
      if (told !== null) line.say({ state: 'done' })
      await expect.poll(shows, { timeout: 30_000 }).toBe('')
      const seen = await p.evaluate(() => (window as unknown as { seen: Array<Record<string, number>> }).seen)
      const wrong = seen.filter((s) => Math.abs(s['dots']! - s['work']!) > 0.25 || (s['tick']! > 0.6 && s['work']! > 0.4))
      expect(wrong.slice(0, 3), `told after ${told}`).toEqual([])
      expect(seen.some((s) => s['tick']! > 0.9), `a tick, told after ${told}`).toBe(told !== null)
    }
  } finally { line.stop(); await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('in a chat opened during a run the line stands there; one that begins comes by moves the page need not draw', async () => {
  const p = await f.page('phone', {}, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const line = await lineOf(p)
  try {
    // Every move of the line, and what it changes.
    await p.evaluate(() => {
      const moves: string[] = []
      Object.assign(window, { moves })
      const animate = Element.prototype.animate
      Element.prototype.animate = function (frames, how) {
        if (this.closest('.status-line')) moves.push([...new Set((frames as Keyframe[]).flatMap((k) => Object.keys(k)).filter((k) => k !== 'offset' && k !== 'easing'))].sort().join())
        return animate.call(this, frames, how)
      }
    })
    const moves = () => p.evaluate(() => (window as unknown as { moves: string[] }).moves)
    line.say({ working: true })
    await p.locator('.status-line .working-for').waitFor()
    expect(await moves()).toEqual(['transform'])
    await p.evaluate((other) => { location.hash = `#/c/${other}` }, f.demo.kimaki.id)
    await expect.poll(() => p.locator('.status-line .working-for').count()).toBe(0)
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.website.id)
    await p.locator('.status-line .working-for').waitFor()
    expect(await moves()).toEqual(['transform'])
  } finally { line.stop(); await p.context().close() }
}, 60_000)

// Seen on a real run: 252 s, then 10 s (since the chat had been opened), then 2 s.
test.skipIf(!behaviour)('a run that is not named yet begins as the one before it ends, not when the chat was opened', async () => {
  const p = await f.page('desktop')
  const line = await lineOf(p), id = f.demo.website.id
  const says = async () => { const [, m, s] = /(?:(\d+)m )?(\d+)s/.exec(await p.locator('.working-for').innerText())!; return Number(m ?? 0) * 60 + Number(s) }
  try {
    line.emit('SESSION_STATE', { id, state: 'busy', runStartedAt: Date.now() - 250_000 })
    await expect.poll(says).toBeGreaterThan(249)
    await p.waitForTimeout(4000)
    line.emit('SESSION_STATE', { id, state: 'busy', runStartedAt: null, lastStep: 'a step', since: new Date().toISOString() })
    await expect.poll(says).toBeLessThan(200)
    expect(await says()).toBeLessThan(3)
    await p.waitForTimeout(2500)
    expect(await says()).toBeGreaterThanOrEqual(2)
  } finally { line.stop(); await p.context().close() }
})
