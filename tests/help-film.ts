// The films of Help: a walk of "Show me" (web/src/help/walks.ts), gone on the real app by a finger or a pointer and photographed 60
// times a second. The page's own clock stands between two pictures, so none is missing however slow the computer is that takes them.
//   npx tsx tests/help-film.ts <folder> <topic> <computer|iPhone|iPad> [--words] [--stills]
// It leaves <topic>/<phone|tablet|computer>.mp4, .webm, .webp and -end.webp (its first and its last picture) and .json (when each step
// of the topic begins). --words: with the ring and the bubble. --stills: the
// two pictures alone, which takes seconds and not minutes. Then tests/help-pack.ts makes the packs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CDPSession, Locator, Page } from 'playwright-core'
import { pieces, stepsOf, TOPICS } from '../src/help/topics.ts'
import { CARD, type Card } from './help-walk-kit.ts'
import { ACTS, BEFORE, LAST, type Actor } from './help-acts.ts'
import { startHelpWindows, type Screen } from './help-window.ts'

const FPS = 60, FRAME = 1000 / FPS
type Point = { x: number; y: number }
type Box = Point & { w: number; h: number }

/** Runs in the page before the app: once `zzFilm.hold()` was called, time goes on by `zzFilm.step(ms)` alone. */
const CLOCK = `globalThis.__name ??= (f) => f;(() => {
  const real = { now: performance.now.bind(performance), date: Date, set: setTimeout.bind(window), clear: clearTimeout.bind(window), every: setInterval.bind(window), stop: clearInterval.bind(window), raf: requestAnimationFrame.bind(window), cancel: cancelAnimationFrame.bind(window) }
  let held = false, now = 0, day = 0, id = 1e9
  const timers = new Map(), frames = new Map(), mine = new Set()
  performance.now = () => held ? now : real.now()
  Date.now = () => held ? Math.round(day + now) : new real.date().getTime()
  window.Date = new Proxy(real.date, { construct: (D, a, N) => Reflect.construct(D, a.length || !held ? a : [Date.now()], N === window.Date ? D : N), apply: () => new real.date(Date.now()).toString() })
  const stamp = Object.getOwnPropertyDescriptor(Event.prototype, 'timeStamp').get
  Object.defineProperty(Event.prototype, 'timeStamp', { configurable: true, get() { return held ? now : stamp.call(this) } })
  const later = (f, ms, a, every) => { timers.set(++id, { f, a, at: now + Math.max(0, Number(ms) || 0), every }); return id }
  window.setTimeout = (f, ms, ...a) => held ? later(f, ms, a) : real.set(f, ms, ...a)
  window.setInterval = (f, ms, ...a) => held ? later(f, ms, a, Math.max(4, ms)) : real.every(f, ms, ...a)
  window.clearTimeout = (n) => { timers.delete(n) || real.clear(n) }
  window.clearInterval = (n) => { timers.delete(n) || real.stop(n) }
  window.requestAnimationFrame = (f) => { if (!held) return real.raf(f); frames.set(++id, f); return id }
  window.cancelAnimationFrame = (n) => { frames.delete(n) || real.cancel(n) }
  const call = (f, a) => { try { typeof f === 'function' ? f(...a) : (0, eval)(f) } catch (e) { console.error(e) } }
  const settle = () => new Promise((d) => real.set(d, 0))
  // What moves is held where it is, and moved on by hand.
  // Also what is no longer in the page: the app may wait for its end.
  const moving = () => [...mine].filter((a) => a.playState === 'paused' || (mine.delete(a), false))
  const hold = () => { for (const a of document.getAnimations()) if (a.timeline === document.timeline && a.playState === 'running') { const at = a.currentTime ?? 0; a.pause(); a.currentTime = at < 90 ? 0 : at; mine.add(a) } }
  // Whether anything may look different: a picture of the same again costs as much as a new one.
  let fresh = true
  const touched = () => { fresh = true }
  new MutationObserver(touched).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  for (const kind of ['scroll', 'load', 'input', 'focus', 'blur']) addEventListener(kind, touched, { capture: true, passive: true })
  window.zzFilm = {
    hold() { now = real.now(); day = real.date.now() - now; held = true; hold() },
    async step(ms) {
      hold()
      now += ms
      let moved = false
      for (const a of moving()) {
        const end = a.effect ? a.effect.getComputedTiming().endTime : 0, at = (a.currentTime ?? 0) + ms * (a.playbackRate || 1)
        moved = true
        if (at >= end) { mine.delete(a); a.finish() } else a.currentTime = at
      }
      for (let n = 0; n < 200; n++) {
        const due = [...timers].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        if (due[1].every) due[1].at += due[1].every; else timers.delete(due[0])
        call(due[1].f, due[1].a)
      }
      const run = [...frames.values()]; frames.clear()
      for (const f of run) call(f, [now])
      await settle(); await settle()
      hold()
      const is = moved || fresh || document.querySelector('iframe') !== null
      fresh = false
      return is
    },
  }
  // A headless window is never in front, and what moves by itself rests in one that is not.
  document.hasFocus = () => true
})();`

/** The finger or the pointer, as no headless browser shows one. */
const HAND = (touch: boolean) => `(() => {
  const h = document.createElement('div')
  h.id = 'zz-hand'
  h.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;opacity:0;' + ${touch
    ? `'width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;background:rgb(255 255 255/.3);box-shadow:0 0 0 1.5px rgb(255 255 255/.8),0 2px 10px rgb(0 0 0/.35)'`
    : `'filter:drop-shadow(0 1px 2px rgb(0 0 0/.5))'`}
  ${touch ? '' : `h.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" style="display:block;margin:-3px 0 0 -5px"><path d="M5 2.5v16.2l4.3-4 2.7 6.2 2.9-1.3-2.7-6.1h5.9z" fill="#fff" stroke="#000" stroke-width="1.3" stroke-linejoin="round"/></svg>'`}
  document.documentElement.append(h)
  window.zzHand = (x, y, o, s) => { h.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')'; h.style.opacity = o }
})();`

/** One finger, as iOS tells of it: pointer and touch events at a point. */
const FINGER = `((phase, x, y) => {
  const w = window, target = phase === 'down' ? document.elementFromPoint(x, y) : w.zzOn
  if (phase === 'down') w.zzOn = target
  let old = false; try { new Touch({ identifier: 1, target, clientX: 0, clientY: 0 }) } catch { old = true }
  const t = old ? document.createTouch(w, target, 1, x, y, x, y) : new Touch({ identifier: 1, target, clientX: x, clientY: y })
  const list = (...a) => old ? document.createTouchList(...a) : a, up = phase === 'up'
  target.dispatchEvent(new PointerEvent('pointer' + phase, { bubbles: true, cancelable: true, composed: true, pointerId: 31, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
  target.dispatchEvent(new TouchEvent({ down: 'touchstart', move: 'touchmove', up: 'touchend' }[phase], { bubbles: true, cancelable: true, composed: true, touches: up ? list() : list(t), targetTouches: up ? list() : list(t), changedTouches: list(t) }))
})`

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)

/** The part of the window a film shows; it goes along with what it is about. Without one, the whole window. */
type Cut = { w: number; h: number }

export type Camera = ReturnType<typeof cameraOn>
/** The camera and the hand before it. */
function cameraOn(p: Page, dir: string, { touch, stills = false, cut }: { touch: boolean; stills?: boolean; cut?: Cut }) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const view = p.viewportSize()!, frames: string[] = [], steps: Array<{ at: number; text: string; names: string[] }> = []
  let hand = { x: view.width * 0.62, y: view.height * 0.6, o: touch ? 0 : 1, s: 1 }, on = false, last: Buffer | null = null, line: CDPSession | null | undefined, shown = ''
  // Where the cut lies: as it was, if what the step is about lies inside; else on its way there.
  let lies: Point | null = null, goes: { from: Point; to: Point; at: number } | null = null
  const turnTo = (r: Box) => {
    if (!cut) return
    const keep = (v: number, most: number) => Math.round(Math.max(0, Math.min(v, most))), room = 24
    if (lies && r.x >= lies.x + room && r.x + r.w <= lies.x + cut.w - room && r.y >= lies.y + room && r.y + r.h <= lies.y + cut.h - room) return
    const to = { x: keep(r.x + r.w / 2 - cut.w / 2, view.width - cut.w), y: keep(r.y + r.h / 2 - cut.h / 2, view.height - cut.h) }
    if (lies) goes = { from: lies, to, at: frames.length }
    else lies = to
  }
  const shoot = async (skip = stills, same = false) => {
    if (same && !goes && !skip && frames.at(-1)) return frames.push(frames.at(-1)!)
    if (goes) {
      const { from, to, at } = goes, t = Math.min(1, (frames.length - at) / FPS / 0.6), e = ease(t)
      lies = { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e) }
      if (t === 1) goes = null
    }
    if (skip) return frames.push('')
    const clip = cut && lies && { ...lies, width: cut.w, height: cut.h }
    // Chrome's own way takes a sixth of the time.
    line ??= p.context().browser()!.browserType().name() === 'chromium' ? await p.context().newCDPSession(p) : null
    const shot = line ? Buffer.from((await line.send('Page.captureScreenshot', { format: 'jpeg', quality: 97, ...(clip && { clip: { ...clip, scale: 1 } }) })).data, 'base64')
      : await p.screenshot({ type: 'jpeg', quality: 97, scale: 'device', caret: 'initial', ...(clip && { clip }) })
    if (last?.equals(shot)) return frames.push(frames.at(-1)!)
    last = shot
    const file = path.join(dir, `${String(frames.length).padStart(5, '0')}.jpg`)
    fs.writeFileSync(file, shot)
    frames.push(file)
  }
  /** One picture further. */
  const frame = async () => {
    const at = JSON.stringify(hand), changed = await p.evaluate(`(${at === shown ? '' : `zzHand(${hand.x}, ${hand.y}, ${hand.o}, ${hand.s}), `}zzFilm.step(${FRAME}))`)
    // Now and then all the same, for what tells nobody that it changed.
    if (on) await shoot(stills, !changed && at === shown && frames.length % 6 > 0)
    shown = at
  }
  const wait = async (ms: number) => { for (let n = Math.round(ms / FRAME); n > 0; n--) await frame() }
  const glide = async (to: Partial<typeof hand>, ms: number, each?: () => Promise<unknown>) => {
    const from = { ...hand }, n = Math.max(1, Math.round(ms / FRAME))
    for (let i = 1; i <= n; i++) {
      const e = ease(i / n), at = (k: keyof typeof hand) => from[k] + ((to[k] ?? from[k]) - from[k]) * e
      hand = { x: at('x'), y: at('y'), o: at('o'), s: at('s') }
      await each?.()
      await frame()
    }
  }
  const finger = (phase: 'down' | 'move' | 'up') => p.evaluate(`${FINGER}('${phase}', ${hand.x}, ${hand.y})`)
  const reach = async (at: Point) => {
    if (touch) { hand = { ...hand, ...at, s: 1.35 }; return glide({ o: 1, s: 1 }, 200) }
    await glide(at, Math.min(850, 320 + Math.hypot(at.x - hand.x, at.y - hand.y) * 0.55), () => p.mouse.move(hand.x, hand.y))
    await wait(120)
  }
  const press = async (at: Point, how: { button?: 'right' } = {}) => {
    await reach(at)
    await glide({ s: 0.84 }, 70)
    if (touch) await p.touchscreen.tap(at.x, at.y)
    else { await p.mouse.down(how); await p.mouse.up(how) }
    await glide({ s: 1 }, 90)
    if (touch) await glide({ o: 0 }, 160)
  }
  const type = async (text: string) => { for (const c of text) { await p.keyboard.type(c); await wait(c === ' ' ? 84 : 50) } }
  return {
    frames, steps, wait, glide, finger, reach, press, turnTo, frame, type,
    /** From here on it films; before, only time goes by. */
    begin: async () => { await wait(700); on = true },
    on: () => on,
    step: async (text: string, names: string[] = []) => { if (!frames.length) await shoot(false); steps.push({ at: frames.length / FPS, text, names }) },
    /** The picture of now. */
    now: async () => { await shoot(false); return frames.at(-1)! },
    end: async () => { await wait(900); if (stills) await shoot(false) },
  }
}

const TYPED: Record<string, string> = { project: 'garden-app', 'first-job': 'Add a dark mode', jump: 'shell', find: 'links', schedule: 'Check all links', fork: 'And try it with one hub for all', add: 'Skip the slow ones for now' }

/** Goes the walk of the topic that is open, from "Show me" on. `words`: with its ring and bubble, as a person sees the walk; without, the app alone. */
async function goWalk(p: Page, c: Camera, dir: string, id: string, { touch, words = false, behind }: { touch: boolean; words?: boolean; behind: string }) {
  const { frame, wait, reach, glide, press, finger } = c
  if (!words) await p.addStyleTag({ content: '.walk-ring, .walk-card { opacity: 0 !important; }' })
  await p.evaluate(`document.querySelector('.help-show').click()`)
  // Behind a walk that begins at the list lies a chat, not Help itself.
  await wait(100)
  if (await p.locator('.help').isVisible() && p.viewportSize()!.width > 767) await p.evaluate((hash) => { globalThis.location.hash = hash }, behind)
  let was = ''
  for (let n = 0; n < 9; n++) {
    let card: Card | null = null, place = '', still = 0
    for (let i = 0; i < 9 * FPS; i++) {
      await frame()
      const now = await p.evaluate(CARD) as Card | null
      still = now && now.place === place ? still + 1 : 0
      if (now && now.text !== was && still >= 6) { card = now; break }
      if (!now && was && !await p.locator('.walk-card').count()) break
      place = now ? now.place : ''
    }
    if (!card) break
    if (!card.ring && !card.keys[0]) throw new Error(`nothing to point at: ${card.text}`)
    // The film begins on a page that stands.
    if (!c.on()) await c.begin()
    if (card.box) c.turnTo(card.box)
    was = card.text
    await c.step(card.text, card.names)
    await wait(words ? 700 : 260)
    const at = card.ring!, say = card.text
    if (card.over) { if (!touch && at) await reach(at); await wait(words ? 1500 : 1300); break }
    if (/^Right-click /.test(say)) await press(at, { button: 'right' })
    else if (/^Hold Ctrl and press /.test(say)) { await p.keyboard.down('Control'); await press(at); await p.keyboard.up('Control') }
    else if (/^Hold Send/.test(say)) { await reach(at); await glide({ s: 0.84 }, 70); await finger('down'); await wait(900) }
    else if (/^Slide up /.test(say)) { await glide({ ...at, s: 0.84 }, 620, () => finger('move')); await wait(420); await finger('up'); await glide({ o: 0, s: 1 }, 180) }
    else if (/^Hold /.test(say)) { await reach(at); await glide({ s: 0.84 }, 70); await finger('down'); await wait(650); await finger('up'); await glide({ o: 0, s: 1 }, 180) }
    else if (/^Write /.test(say)) {
      await press(at)
      await c.type(card.keys[0]?.length === 1 ? card.keys[0] : TYPED[id] ?? (card.keys[0] ? `${card.keys[0]} test` : 'Then write the release notes'))
    }
    else if (card.keys[0] && /^Press /.test(say)) { await p.keyboard.press(card.keys[0].replace('Ctrl', 'Control')); await wait(300) }
    else if (/(^|\. )(Press|Tap) /.test(say)) await press(at)
    else throw new Error(`“${say}” begins with no word for what to do`)
  }
  if (!was) { await p.screenshot({ path: path.join(dir, 'nothing.png') }); throw new Error(`the walk did not begin: ${await p.locator('.help-missing').textContent({ timeout: 100 }).catch(() => dir)}`) }
}

/** The film and its two stills. WebM is for the app on Linux, which may play no H.264. FILM_ROUGH: large and quick, to be made small elsewhere. */
function cutFilm(frames: string[], out: string, { width, webm, end = frames.at(-1)! }: { width: number; webm?: boolean; end?: string }) {
  const shape = `scale=${width}:-2:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`
  const still = (name: string, from: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...from, '-vf', shape, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '45', '-compression_level', '6', `${out}${name}.webp`])
  still('', ['-i', frames[0]!])
  still('-end', ['-i', end])
  if (frames.includes('')) return 0
  const list = path.join(path.dirname(frames[0]!), 'list.txt')
  fs.writeFileSync(list, frames.map((f) => `file '${f}'\nduration ${1 / FPS}`).join('\n') + '\n')
  const source = ['-v', 'error', '-y', '-r', String(FPS), '-f', 'concat', '-safe', '0', '-i', list, '-vf', shape]
  const colours = ['-an', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-g', '600']
  execFileSync('ffmpeg', [...source, ...colours, '-c:v', 'libx264', ...(process.env['FILM_ROUGH'] ? ['-preset', 'veryfast', '-crf', '18'] : ['-preset', 'veryslow', '-tune', 'animation', '-bf', '8', '-crf', '34']), '-movflags', '+faststart', `${out}.mp4`])
  if (webm) execFileSync('ffmpeg', [...source, ...colours, '-c:v', 'libvpx-vp9', '-crf', '52', '-b:v', '0', '-row-mt', '1', '-cpu-used', '2', `${out}.webm`])
  return frames.length / FPS
}

/** When each step of the topic begins: the steps of the walk are more and shorter, so each goes to the words it shares most with. */
function beginsOf(steps: string[], walk: Array<{ at: number; text: string; names: string[] }>): number[] {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z’]{4,}/g) ?? []), named = steps.map((s) => pieces(s).flatMap((x) => ('name' in x ? [x.name] : [])))
  const alike = walk.map((w) => steps.map((s, i) => [...words(w.text)].filter((x) => words(s).has(x)).length + 2 * w.names.filter((n) => named[i]!.includes(n)).length))
  let best = -1, way: number[] = []
  const go = (n: number, taken: number[], score: number) => {
    if (n === walk.length) { const all = score + 1.5 * new Set(taken).size + (taken.at(-1) === steps.length - 1 ? 1 : 0); if (all > best) { best = all; way = taken } return }
    for (let i = taken.at(-1) ?? 0; i < (n ? steps.length : 1); i++) go(n + 1, [...taken, i], score + alike[n]![i]!)
  }
  go(0, [], 0)
  const begins = steps.map((_, i) => { const n = way.indexOf(i); return n < 0 ? null : walk[n]!.at })
  // A step the walk says nothing of begins with the one after it, or stays the last.
  return begins.map((at, i) => Number((at ?? begins.slice(i).find((x) => x !== null) ?? walk.at(-1)!.at).toFixed(2)))
}

/** What an act (help-acts.ts) does with the hand: by the control, not by a point. */
const actor = (p: Page, c: Camera): Pick<Actor, 'until' | 'see' | 'tap'> => {
  const until = async (there: () => Promise<unknown>, what = 'what was to come') => {
    for (let n = 0; n < 12 * FPS; n++) { if (await there()) return; await c.frame(); await new Promise((d) => setTimeout(d, 30)) }
    throw new Error(`${what} did not come`)
  }
  const box = async (at: Locator) => {
    await until(() => at.first().isVisible(), String(at))
    const b = (await at.first().boundingBox())!
    return { x: b.x, y: b.y, w: b.width, h: b.height }
  }
  return {
    until,
    see: async (at) => { c.turnTo(await box(at)) },
    tap: async (at) => { const b = await box(at); c.turnTo(b); await c.press({ x: b.x + b.w / 2, y: b.y + b.h / 2 }) },
  }
}

/** How each device is filmed: how large its window, how sharp, and what of it a film shows. The computer's window is as small as the
 *  place of the film allows to be read. */
const SHAPE: Record<Screen, { engine: 'chromium' | 'webkit'; size?: { width: number; height: number }; scale: number; cut?: Cut; width: number; webm?: boolean }> = {
  computer: { engine: 'chromium', size: { width: 1120, height: 700 }, scale: 2, width: 1680, webm: true },
  iPhone: { engine: 'chromium', scale: 3, cut: { w: 440, h: 440 }, width: 1320 },
  iPad: { engine: 'chromium', scale: 2, cut: { w: 1194, h: 746 }, width: 1680 },
}

const KIND: Record<Screen, string> = { computer: 'computer', iPhone: 'phone', iPad: 'tablet' }

if (import.meta.main) {
  const [to, id, device] = process.argv.slice(2) as [string, string, Screen], words = process.argv.includes('--words'), stills = process.argv.includes('--stills'), how = SHAPE[device], act = ACTS[id]
  const on = await startHelpWindows(how.engine), keep = process.env['FILM_FRAMES'], dir = keep ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-film-'))
  try {
    const p = await on.open(device, { size: how.size, scale: how.scale, moves: true, app: !act?.browser, first: CLOCK })
    const touch = device !== 'computer', camera = cameraOn(p, dir, { touch, stills, cut: words ? undefined : how.cut })
    const scene = act && await act.set(on.hub, p, touch)
    if (scene && act?.play) await on.go(p, `#/c/${scene}`)
    else await on.topic(p, id)
    // Its pictures are there before the film begins.
    await p.waitForTimeout(2500)
    await p.evaluate(HAND(touch))
    // This engine's finger leaves a mouse behind, and that one brings up names no finger ever sees.
    if (touch) await p.addStyleTag({ content: '.tip-layer { display: none !important; }' })
    await p.evaluate('zzFilm.hold()')
    const begun = Date.now(); if (process.env['FILM_TIME']) console.log('kB ready after', process.uptime().toFixed(0))
    const played: Actor = { p, hub: on.hub, touch, ...camera, ...actor(p, camera) }
    if (act?.play) await act.play(played)
    else await goWalk(p, camera, dir, id, { touch, words, behind: `#/c/${on.hub.busy.id}` })
    if (process.env['FILM_TIME']) console.log('kB played', process.uptime().toFixed(0))
    const ends = BEFORE.has(id) ? await camera.now() : undefined
    if (!words) await LAST[id]?.(played)
    await camera.end()
    const made = path.join(dir, 'made'), out = path.join(made, `${KIND[device]}${words ? '-words' : ''}`)
    fs.mkdirSync(made)
    if (process.env['FILM_TIME']) console.log(`kB filmed ${camera.frames.length} pictures, ${new Set(camera.frames).size} of their own, in ${((Date.now() - begun) / 1000).toFixed(0)} s`)
    const seconds = cutFilm(camera.frames, out, { ...how, end: ends }), steps = camera.steps
    if (!stills) fs.writeFileSync(`${out}.json`, JSON.stringify({ seconds, at: act?.play ? steps.map((s) => Number(s.at.toFixed(2))) : beginsOf(stepsOf(TOPICS.find((t) => t.id === id)!, device === 'computer' ? 'computer' : 'touch'), steps), walk: steps }, null, 1))
    // All of it at once, so that nobody packs half a film.
    for (const name of fs.readdirSync(made)) fs.cpSync(path.join(made, name), path.join(to, id, name))
    console.log(`${id} ${path.basename(out)}: ${seconds.toFixed(1)} s, ${['mp4', 'webm', 'webp'].filter((k) => fs.existsSync(`${out}.${k}`)).map((k) => `${k} ${Math.round(fs.statSync(`${out}.${k}`).size / 1000)} kB`).join(', ')}`)
  } catch (e) {
    // What it looked like when it did not go on.
    const p = on.pages().at(-1), wrong = path.join(os.tmpdir(), `vocorum-film-wrong-${id}-${device}.png`)
    await p?.screenshot({ path: wrong }).then(() => console.log(`Error: ${wrong}`), () => {})
    throw e
  } finally {
    await on.stop()
    if (keep === undefined) fs.rmSync(dir, { recursive: true, force: true })
  }
  process.exit(0)
}
