// Nothing leaps: every surface (tests/scenes-kit.ts) is opened with a hub that answers late, then each of its buttons is
// pressed once, and what he sees is read frame by frame (tests/leaps-kit.ts).
// Every surface takes half an hour, so a plain run walks a few that open, fold and take rows away, each in its own box.
// SCENES=. walks them all, and all that is in the window; SCENES=, SIZES= are regexes; LEAPS_OUT=<dir> writes all that was found there.
import fs from 'node:fs'
import path from 'node:path'
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, ready, type Fold } from './fold-kit.ts'
import { answers, leaps, watchLeaps, watchOpening, type Leap } from './leaps-kit.ts'
import { inTurn } from './helpers.ts'
import { foldsWithScenes, HELD_BACK, NOW, SCENES, SIZES, type Scene, type Seed, type Size } from './scenes-kit.ts'

const filter = (name: string) => (process.env[name] ? new RegExp(process.env[name]!) : null)
const PLAIN: Record<string, string> = { forum: '.app > .chat', inbox: '.side-panel', 'inbox-unreads': '.side-panel', 'create-channel': '[role=dialog]', 'sign-in': '.login' }
const [onlyScenes, onlySizes] = [filter('SCENES') ?? new RegExp(`^(${Object.keys(PLAIN).join('|')})$`), filter('SIZES')]
const boxOf = (scene: Scene) => (process.env['SCENES'] ? 'body' : PLAIN[scene.name]!)
const out = process.env['LEAPS_OUT']
const LATE = 450
// A plain run stands in the way of every release: each of its two sizes has its turn, and this long. Each surface has its share
// of what is left, so all are opened, and on a busy computer fewer of their buttons are pressed.
const walked = onlySizes ? SIZES.filter((s) => onlySizes.test(s.id)) : inTurn(SIZES.filter((s) => s.id === 'desktop' || s.id === 'phone-390'), 1)
const ALL = Boolean(process.env['SCENES']), WALK = ALL ? 3_600_000 : 90_000 * walked.length
let began = 0
/** One press with its answer takes 2 s, a surface that opens 3 to 10. */
const PRESS = ALL ? 25_000 : 15_000, OPENS = ALL ? 60_000 : 20_000
const shut = (p: Page | null | undefined) => (p ? answers('Closing the page', 10_000, p.context().close()).catch(() => {}) : undefined)
// These end the window, ask for what a test has none of, or open another server, whose list and header are another view.
const LEFT = /^rail |log out|sign out|revoke|forget|reload|restart|refresh the app|upload|choose a file|attach/i
// The browser's own window for a passkey takes every press until somebody answers it: the page is opened anew after it.
const HOLDS = /passkey/i

let fold: { f: Fold; s: Seed } | undefined
beforeAll(async () => {
  if (ready) fold = (await foldsWithScenes(1))[0]
}, ALL ? 600_000 : 90_000)
afterAll(async () => {
  if (fold) await answers('Ending the hub', 30_000, fold.f.stop()).catch(() => {})
  vi.useRealTimers()
})

// Meant so: these alone, and only at that press.
const MEANT: Array<{ press: RegExp; only: RegExp }> = [
  // The message box is as tall as his words and changes with them at once, also as they are sent: its icons go with its edge.
  { press: /^composer .*\.send Send/, only: /^svg / },
  // A covered picture is drawn a tenth larger, so that its blur has no edge.
  { press: /Show spoiler/, only: /^img / },
  // An older bot is asked in the thread itself, in the first moment that its chat is open.
  { press: /sheet-item Change Model/, only: /./ },
  // From this press on all is at once.
  { press: /Reduce motion/, only: /./ },
  // The chat of another server, whose header begins with another sign.
  { press: /inbox-place/, only: /^svg / },
]
const meant = (press: string | null, l: Leap) => press !== null && MEANT.some((m) => m.press.test(press) && l.what.split(' | ').every((x) => m.only.test(x)))

type Found = { size: string; scene: string; press: string | null } & Leap
const found: Found[] = [], missed: string[] = [], stuck: string[] = []
const pressed = new Set<string>(), said = new Set<string>()

async function opened(scene: Scene, size: Size, watch: boolean) {
  const { f, s } = fold!
  const p = await f.page({ width: size.width, height: size.height }, scene.storage ?? {}, { touch: size.touch, windows: Boolean(scene.windows), motion: true })
  p.setDefaultTimeout(15_000)
  // WebKit has no such session: there the phone has no notch, and all else is the same.
  const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : { send: async () => ({}) } as unknown as CDPSession
  if (size.insets) await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { ...size.insets, topMax: size.insets.top, bottomMax: size.insets.bottom } } as never)
  await p.clock.setFixedTime(NOW)
  if (scene.signedOut) await p.context().clearCookies()
  await p.route('**/client/**', async (r) => { await new Promise((done) => setTimeout(done, LATE)); await r.fallback().catch(() => {}) })
  for (const held of HELD_BACK) await p.route(held, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 204 })))
  await p.route(() => true, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 204 }) : r.fallback()))
  if (watch) await watchOpening(p, boxOf(scene))
  try {
    await scene.run({ p, cdp, f, s, size, phone: size.kind === 'phone', touch: size.touch })
  } catch (e) {
    if (out) { fs.mkdirSync(out, { recursive: true }); await p.screenshot({ path: path.join(out, `${size.id}-${scene.name}-missed.png`) }).catch(() => {}) }
    await p.context().close()
    throw e
  }
  return p
}
// What can be pressed and is not covered, each with a name that is the same wherever it stands.
const buttons = (p: Page, box: string) => p.evaluate((within) => {
  const all = [...document.querySelectorAll<HTMLElement>('button, summary, [role=button], [role=tab], [role=switch], [role=menuitem], [role=radio], [role=checkbox]')]
  const count = new Map<string, number>()
  return all.flatMap((el, at) => {
    const r = el.getBoundingClientRect()
    if (r.width < 4 || r.height < 4 || (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return []
    const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (!under || !el.contains(under) || !el.closest(within)) return []
    const box = el.closest('[role=dialog], .side-panel, .sheet, .sidebar, .rail, .chat-header, .composer, .message, .channel-panel, .user-panel')
    const kind = `${box ? box.classList[0] ?? box.getAttribute('role') : ''} ${el.localName}.${[...el.classList].filter((c) => !/\d/.test(c)).slice(0, 2).join('.')}`
    const n = (count.get(kind) ?? 0) + 1
    count.set(kind, n)
    // Of a long list of the same (channels, emoji) the first few say it all.
    if (n > 8) return []
    el.dataset['leapAt'] = String(at)
    return [{ at, key: `${kind} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').replace(/\d+/g, '0').slice(0, 40)}` }]
  })
}, box)
const surface = (p: Page) => p.evaluate(() => `${location.hash} ${document.querySelectorAll('[role=dialog], .sheet-layer, .side-panel, .overlay').length}`)

/** A chat puts everything in its place at once in its first second, on purpose: he has not begun to read. */
const rest = (p: Page) => p.waitForTimeout(1100)
/** The same, once a busy computer has drawn it at all. */
async function drawn(p: Page) {
  await p.waitForFunction(() => (window as unknown as { leaps?: { frames: number } }).leaps!.frames > 3).catch(() => {})
  await rest(p)
}

async function walk(scene: Scene, size: Size, until: number) {
  const say = (press: string | null, list: Leap[]) => { for (const l of list.filter((x) => !meant(press, x))) {
    const key = `${size.id} ${l.what} ${l.x} ${l.y}`
    if (!press && said.has(key)) continue
    said.add(key)
    found.push({ size: size.id, scene: scene.name, press, ...l })
  } }
  let p: Page | null = null
  try {
    p = await answers('Opening it', OPENS, opened(scene, size, true))
    await answers('Its first frames', OPENS, drawn(p))
    say(null, (await leaps(p)).found)
    for (let n = 0; n < 60; n++) {
      if (performance.now() > until) {
        missed.push(`${size.id} ${scene.name} more buttons: the time was over`)
        break
      }
      if (!p) {
        // Opened and looked at once, and answered since: it does not come again.
        p = await answers('Opening it again', OPENS, opened(scene, size, false)).catch(() => null)
        if (!p) {
          missed.push(`${size.id} ${scene.name} again: it did not open`)
          break
        }
        await rest(p)
      }
      const on: Page = p
      const next = (await answers('Its buttons', PRESS, buttons(on, boxOf(scene)))).find((b) => !pressed.has(`${size.kind} ${b.key}`) && !LEFT.test(b.key))
      if (!next) break
      pressed.add(`${size.kind} ${next.key}`)
      const press = async () => {
        const before = await surface(on)
        await watchLeaps(on, boxOf(scene))
        // Where a hand would: the locator's own press first scrolls what is half covered all into view, and the chat with it.
        const at = await on.locator(`[data-leap-at="${next.at}"]`).first().evaluate((el) => {
          const r = el.getBoundingClientRect(), [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
          return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null
        }, undefined, { timeout: 3000 })
        if (!at) throw new Error('covered by now')
        await (size.touch ? on.touchscreen.tap(at.x, at.y) : on.mouse.click(at.x, at.y))
        // The press, the late answer, and what that asks for in its turn.
        await on.waitForTimeout(LATE * 2 + 600)
        say(next.key, (await leaps(on)).found)
        return (await surface(on)) === before && !HOLDS.test(next.key)
      }
      try {
        if (!(await answers('The press', PRESS, press()))) { await shut(on); p = null }
      } catch (e) {
        const line = `${size.id} ${scene.name} ${next.key}: ${String(e).split('\n')[0]}`
        ;(line.includes(': no answer in ') ? stuck : missed).push(line)
        await shut(on)
        p = null
      }
    }
  } catch (e) {
    missed.push(`${size.id} ${scene.name}: ${String(e).split('\n')[0]}`)
  } finally {
    await shut(p)
  }
}

test.skipIf(!ready)('a jump is seen, the same way as one move is not', async () => {
  const p = await fold!.f.page('desktop', {}, { motion: true })
  try {
    await p.setContent('<main style="padding:80px"><div id="above"></div><p id="words">Words under it</p></main>')
    for (const glides of [false, true]) {
      await watchLeaps(p)
      await p.waitForTimeout(100)
      await p.evaluate((glides) => {
        const el = document.getElementById('words')!, above = document.getElementById('above')!
        above.style.height = `${above.offsetHeight + 40}px`
        if (glides) el.animate([{ transform: 'translateY(-40px)' }, { transform: 'none' }], { duration: 300, easing: 'ease-out' })
      }, glides)
      await p.waitForTimeout(500)
      expect((await leaps(p)).found.map((l) => l.y)).toEqual(glides ? [] : [40])
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('a bare box round what glides is not seen to leap', async () => {
  const p = await fold!.f.page('desktop', {}, { motion: true })
  try {
    await p.setContent('<main style="padding:80px"><div id="above"></div><div id="bare"><p>One</p><p>Two</p></div></main>')
    await watchLeaps(p)
    await p.waitForTimeout(100)
    await p.evaluate(() => {
      document.getElementById('above')!.style.height = '40px'
      for (const el of document.querySelectorAll('p')) el.animate([{ transform: 'translateY(-40px)' }, { transform: 'none' }], { duration: 300, easing: 'ease-out' })
    })
    await p.waitForTimeout(500)
    expect((await leaps(p)).found).toEqual([])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('a jump is seen through the rows that glide over it, and not under a ground that hides it', async () => {
  const p = await fold!.f.page('desktop', {}, { motion: true })
  try {
    // "3 more" is pressed: its own row goes down at once, and the next one, drawn from its old place, is over it in that moment.
    for (const [next, found] of [['', [40]], ['style="background: rgb(151 151 159 / 0.16)"', [40]], ['style="background: #000"', []], ['class="whole"', []]] as const) {
      await p.setContent(`<style>main { padding: 80px } button, section { display: block; position: relative; width: 300px; height: 40px } .whole::before { content: ''; position: absolute; inset: 0; background: #000 }</style>
        <main><div id="above"></div><button>Show less</button><section ${next}>The next row</section></main>`)
      await watchLeaps(p)
      await p.waitForTimeout(100)
      await p.evaluate(() => {
        document.getElementById('above')!.style.height = '40px'
        // (So slowly that it is still over it a frame later, on a busy computer too.)
        document.querySelector('section')!.animate([{ transform: 'translateY(-40px)' }, { transform: 'none' }], { duration: 1500, easing: 'ease-in-out' })
      })
      await p.waitForTimeout(500)
      expect((await leaps(p)).found.map((l) => l.y), `under <section ${next}>`).toEqual(found)
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

// A list gives way to the page that comes over it, goes back to its place once hidden, and sets out from the side on the way Back.
// A chat lies ready under the list and sets out from beside it: the first frame can find it on its way already.
// The line beside a row lets a press through and stands outside of its box: no point of it is told, and it is covered like its page.
test.skipIf(!ready)('what is hidden is not seen to jump, nor a line under a page that lets a press through', async () => {
  const p = await fold!.f.page('desktop', {}, { motion: true })
  try {
    for (const [how, found] of [['under', []], ['back', []], ['line', [40]], ['line, covered', []], ['aside', [400]], ['aside, covered', []]] as const) {
      await p.setContent(`<style>
        main { position: relative; padding: 80px } p { position: relative } i { position: absolute; left: -40px; top: 0; height: 20px; border-left: 2px solid #888; padding: 2px; pointer-events: none }
        .aside { z-index: 1; animation: aside 300ms -50ms linear paused } @keyframes aside { from { transform: translateX(480px) } }
        .under { visibility: hidden; animation: under 300ms } .back { animation: back 300ms } aside { position: fixed; inset: 0; background: #000 }
        @keyframes under { from { visibility: visible } to { visibility: visible; transform: translateX(-30%) } } @keyframes back { from { transform: translateX(-30%) } }
      </style><main ${how === 'back' ? 'style="visibility: hidden"' : ''}><p>A row of the list<i></i></p></main><aside ${how === 'aside, covered' ? '' : 'hidden'}></aside>`)
      await watchLeaps(p)
      await p.waitForTimeout(100)
      await p.evaluate((how) => {
        const list = document.querySelector('main')!
        document.querySelector('aside')!.hidden = !how.includes('covered')
        if (how.startsWith('line')) document.querySelector('i')!.style.top = '40px'
        else { list.removeAttribute('style'); list.className = how.split(',')[0]! }
      }, how)
      await p.waitForTimeout(700)
      expect((await leaps(p)).found.map((l) => l.y || l.x), how).toEqual(found)
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

// A menu that turns into the next one is drawn anew: all that was in it is gone, and what is new comes up where it stands.
test.skipIf(!ready)('what comes up from nothing has not jumped there, and what is still seen has', async () => {
  const p = await fold!.f.page('desktop', {}, { motion: true })
  try {
    for (const [from, found] of [[0, []], [0.4, [60]]] as const) {
      await p.setContent('<main style="padding: 80px"><p style="width: 200px">website</p></main>')
      await watchLeaps(p)
      await p.waitForTimeout(100)
      await p.evaluate((from) => {
        const title = document.querySelector('p')!
        title.textContent = 'Mute Channel'
        title.style.marginLeft = '60px'
        title.parentElement!.animate({ opacity: [from, 1] }, { duration: 200 })
      }, from)
      await p.waitForTimeout(500)
      expect((await leaps(p)).found.map((l) => l.x), `from ${from}`).toEqual(found)
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

// Asked by a copy of itself, a glide told the app that it had ended while it was still on its way.
test.skipIf(!ready)('an app that is watched hears of its own glides, each once', async () => {
  const p = await fold!.f.page('desktop', {}, { motion: true })
  try {
    await p.setContent('<style>@keyframes in { from { transform: translateY(-120px) } } .in { animation: in 400ms } p { transition: transform 400ms } .on { transform: translateY(40px) }</style><p>Words that come</p><p>Words that go on</p>')
    await watchLeaps(p)
    expect(await p.evaluate(async () => {
      const [comes, goes] = document.querySelectorAll('p'), heard: string[] = []
      for (const what of ['transitionstart', 'transitionend', 'animationstart', 'animationend']) document.addEventListener(what, () => heard.push(what))
      comes!.className = 'in'
      goes!.className = 'on'
      await new Promise((done) => setTimeout(done, 1200))
      return heard.sort()
    })).toEqual(['animationend', 'animationstart', 'transitionend', 'transitionstart'])
  } finally { await p.context().close() }
}, 30_000)

// A spring's curve, as the sheets have it.
const SPRING = 'linear(0, 0.1134 7.1%, 0.3071 14.3%, 0.5049 21.4%, 0.6737 28.6%, 0.8921 42.9%, 1.0063 60%, 1)'
// Room of 120 px comes above the words: they glide down to their new place, or the room opens by itself. `left`: found by as much as
// it had still to go.
const HOW: Array<readonly [how: string, found: ReadonlyArray<number | 'left'>]> = [
  ['glides', []], ['glides, each frame late', []], ['glides, the page held up for longer', []], ['glides, on to a place further down', []], ['glides, sent on before it was drawn', []], ['glides, its beginning unseen', []], ['glides, all of it unseen', []],
  ['glides, in three frames', []], ['glides, in three frames, on a test\'s clock', []], ['glides back, in three frames, on a test\'s clock', []], ['opens, in three frames, on a test\'s clock', []], ['glides, cut off, on a test\'s clock', ['left']],
  ['glides back', []], ['glides back, its beginning unseen', []], ['glides back, cut off', ['left']], ['goes out and glides back', []], ['goes out and glides back, cut off', ['left']],
  ...Array.from({ length: 3 }, () => [['glides back, the page held up for longer', []], ['glides back, watched as it ends', []], ['goes out and glides back, the page held up for longer', []]] as const).flat(),
  ['glides by a transition, in three frames', []], ['glides by a transition, all of it unseen', []], ['glides and gets lower, in three frames', []], ['glides and gets lower, cut off', ['left']], ['glides to and fro without an end', []], ['springs to and fro without an end', []],
  ['glides, cut off', ['left']], ['glides from 60 px beside', [60]], ['glides, and 60 px more come', [60]],
  ['springs', []], ['springs, each frame late', []], ['springs by its style', []], ['springs by its style, cut off', ['left']], ['springs by its style, all of it unseen', []], ['pushes by its style', []], ['pushes by its style, all of it unseen', []], ['springs, and 60 px more come', [60]],
  ['opens', []], ['opens, the page held up for longer', []], ['opens, cut off', ['left']], ['opens, and 60 px more come', [60]], ['opens, all of it unseen', []],
  ['opens from its padding, the page held up for longer', []], ['opens from its padding, cut off', ['left']],
  ['opens by its style', []], ['opens by its style, in three frames', []], ['opens by its style, the page held up for longer', []], ['opens by its style, and 60 px more come', [60]],
  ...Array.from({ length: 4 }, () => ['opens, watched as it ends', []] as const),
]
test.skipIf(!ready)('a glide excuses what it moved itself, and no more', async () => {
  const page = await fold!.f.page('desktop', {}, { motion: true }), held = await fold!.f.page('desktop', {}, { motion: true })
  await held.clock.setFixedTime(NOW)
  try {
    for (const [how, found] of inTurn(HOW, 24)) {
      const p = how.includes('clock') ? held : page
      const fold = how.startsWith('opens by its style')
      await p.setContent(`<style>@keyframes in { from { transform: translateY(-120px) } } .in { animation: in ${how.includes('all of it') ? 300 : 900}ms ${SPRING} } @keyframes push { from { margin-top: -120px } }
        .fold { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 300ms ease-in-out } .fold.open { grid-template-rows: 1fr } .fold > div { overflow: hidden; min-height: 0 }</style>
        <main style="padding: 80px"><div id="above" ${fold ? 'class="fold"' : `style="height: 0${how.includes('padding') ? '; box-sizing: border-box; padding-top: 40px' : ''}"`}>${fold ? '<div><div style="height: 120px"></div></div>' : ''}</div><p id="words"${how.includes('lower') ? ' style="height: 300px"' : ''}>Words under it</p></main>`)
      // Between two frames WebKit can call a glide over that is still drawn on its way: the eye is opened just then.
      let eye = ''
      await watchLeaps(how.includes('as it ends') ? { evaluate: async (open: unknown, how: unknown) => { eye = `(${open})(${JSON.stringify(how)})` } } as unknown as Page : p)
      await p.waitForTimeout(100)
      const togo = await p.evaluate(async ({ how, SPRING, eye }) => {
        const words = document.getElementById('words')!, above = document.getElementById('above')!, timing = { duration: how.includes('held') || how.includes('as it ends') || how.includes('three') || how.includes('all of it') ? 300 : 900, easing: how.startsWith('springs') ? SPRING : 'ease-in-out', ...(how.includes('to and fro') && { iterations: Infinity, direction: 'alternate' as const }) }
        // No frame comes for the eye meanwhile, as on a busy computer.
        if (how.includes('unseen')) {
          const draw = window.requestAnimationFrame, kept: FrameRequestCallback[] = []
          window.requestAnimationFrame = (next) => kept.push(next)
          for (let i = 0; i < 2; i++) await new Promise((done) => draw(done))
          setTimeout(() => { window.requestAnimationFrame = draw; for (const next of kept) draw(next) }, how.includes('all of it') ? 700 : 300)
        }
        // One that runs back sets out from its end, and ends where it began.
        const out = how.includes('back') ? words.animate([{ transform: 'none' }, { transform: `translateY(${how.startsWith('goes out') ? '' : '-'}120px)` }], { ...timing, fill: 'both' }) : null
        const glide = (by: number) => {
          if (out) {
            out.reverse()
            out.onfinish = () => { if (out.playState === 'finished') out.cancel() }
            return out
          }
          if (how.includes('transition')) {
            words.style.transform = `translateY(${-by}px)`
            void words.offsetTop
            words.style.transition = 'transform 300ms cubic-bezier(0.1, 0.8, 0.2, 1)'
            words.style.transform = 'none'
            return words.getAnimations()[0]!
          }
          if (how.startsWith('pushes')) {
            above.style.animation = 'push 300ms'
            return above.getAnimations()[0]!
          }
          if (!how.includes('style')) return words.animate([{ transform: `translateY(${-by}px)` }, { transform: 'none' }], timing)
          words.className = 'in'
          return words.getAnimations()[0]!
        }
        const busy = (ms: number) => { for (const until = performance.now() + ms; performance.now() < until;); }
        const late = () => { busy(how.includes('three') ? 130 : 10 + Math.random() * 30); if (words.isConnected) requestAnimationFrame(late) }
        if (how.includes('late') || how.includes('three')) late()
        if (how.startsWith('goes out')) await out!.finished
        else {
          out?.finish()
          if (above.className) above.classList.add('open')
          else above.style.height = '120px'
        }
        if (how.includes('lower')) words.style.height = '60px'
        const togo = () => (how.startsWith('opens') ? 120 - above.offsetHeight : -new DOMMatrix(getComputedStyle(words).transform).m42)
        const run = above.className ? above.getAnimations()[0]! : how.startsWith('opens') ? above.animate([how.includes('padding') ? { height: '40px', paddingTop: '40px' } : { height: '0px' }, { height: '120px' }], timing) : glide(how.includes('beside') ? 60 : 120)
        if (how.includes('sent on')) {
          busy(300)
          await new Promise(requestAnimationFrame)
          const from = togo()
          run.cancel()
          glide(from)
        }
        // The eye saw it last in the frame before this one, and on a busy computer that is a good while ago.
        let last = NaN, left = NaN
        for (let i = 0; i < 4; i++) { await new Promise(requestAnimationFrame); last = left; left = togo() }
        if (how.includes('held')) busy(400)
        if (eye) {
          const { port1, port2 } = new MessageChannel()
          busy((out ? Number(run.currentTime) : 300 - Number(run.currentTime)) - 4)
          while (run.playState === 'running') await new Promise((done) => { port1.onmessage = done; port2.postMessage(0) })
          ;(0, eval)(eye)
        }
        if (how.includes('cut off') || how.includes('on to')) run.cancel()
        if (how.includes('on to')) glide(left + 60)
        if (how.includes('on to') || how.includes('more')) document.querySelector('main')!.style.paddingTop = '140px'
        return [Math.min(left, last), Math.max(left, last)] as const
      }, { how, SPRING, eye })
      await p.waitForTimeout(1200)
      const near = (y: number, is?: number | 'left') => { const [least, most] = is === 'left' ? togo : [is ?? NaN, is ?? NaN]; return y > least - 12 && y < most + 12 }
      expect((await leaps(p)).found.map(({ y }, n) => (near(y, found[n]) ? found[n] : y)), `${how}, with ${togo.map(Math.round)} to go`).toEqual(found)
    }
  } finally {
    await page.context().close()
    await held.context().close()
  }
}, 300_000)

test.skipIf(!ready)('an eye that is shut says so, and is never taken for a page in which nothing leaps', async () => {
  const p = await fold!.f.page('desktop')
  try {
    await p.setContent('<main>Words</main>')
    // A page that draws no frame for it, and one whose clock a test holds.
    await p.evaluate(() => { window.requestAnimationFrame = ((draw) => { const w = window as unknown as { held: number }; w.held = (w.held ?? 0) + 1; return w.held === 1 ? 0 : window.setTimeout(() => draw(0), 8) }) as typeof requestAnimationFrame })
    await watchLeaps(p)
    await p.waitForTimeout(100)
    await expect(leaps(p)).rejects.toThrow('The eye for leaps was shut')
    const held = await fold!.f.page('desktop')
    await held.clock.setFixedTime(NOW)
    await held.setContent('<main>Words</main>')
    await watchLeaps(held)
    await held.waitForTimeout(300)
    expect(Math.abs(await held.evaluate(() => performance.now() - new PerformanceMark('').startTime)), 'the app asks another clock than its moves go by').toBeLessThan(50)
    await leaps(held)
    await held.context().close()
    // A page that draws nothing more, and one that hangs at the press: neither keeps a run waiting.
    const still = await fold!.f.page('desktop')
    await still.setContent('<main>Words</main>')
    await watchLeaps(still)
    await still.evaluate(() => { window.requestAnimationFrame = () => 0 })
    await expect(leaps(still)).rejects.toThrow('The eye for leaps was shut')
    await still.setContent('<button style="width: 90px; height: 40px" onclick="for (;;);">Hang</button>')
    await expect(answers('The press', 1500, still.mouse.click(30, 30).then(() => still.evaluate(() => 1)))).rejects.toThrow('The press: no answer in 1.5 s')
    await shut(still)
  } finally {
    await p.context().close()
  }
}, 60_000)

const WAIT = ['modal', 'select-open', 'chat-approvals'], wait = (s: Scene) => (WAIT.indexOf(s.name) + 4) % 4
for (const size of walked)
  test.skipIf(!ready)(`nothing leaps at a press or an answer: ${size.id}`, async () => {
    // What is pressed is used up (an answer given, an approval), for the next size too: each has a hub of its own, and those
    // that wait for an answer come first.
    if (ALL || !began) began = performance.now()
    const mine = (s: Size) => [...SCENES].filter((x) => onlyScenes.test(x.name) && (!x.on || x.on(s)) && !(x.signedOut && engine === 'webkit'))
    let left = walked.slice(walked.indexOf(size)).reduce((n, s) => n + mine(s).length, 0)
    if (size !== walked[0]) {
      await answers('Ending the hub', 30_000, fold!.f.stop()).catch(() => {})
      fold = (await foldsWithScenes(1))[0]
    }
    // (In WebKit the kit's page is signed in on every request, so there is no sign-in to see.)
    for (const scene of mine(size).sort((a, b) => wait(a) - wait(b))) {
      const now = performance.now()
      await walk(scene, size, ALL ? Infinity : now + (began + WALK - now) / left--)
      if (out) {
        fs.mkdirSync(out, { recursive: true })
        fs.writeFileSync(path.join(out, `${size.id}.json`), JSON.stringify({ pressed: [...pressed], missed, found: found.filter((x) => x.size === size.id) }, null, 1))
      }
    }
    // A view that did not open, or that the eye was shut at, is no proof.
    expect(stuck.filter((x) => x.startsWith(`${size.id} `)), 'no answer to a press').toEqual([])
    expect(missed.filter((x) => x.startsWith(`${size.id} `) && (x.includes('The eye for leaps was shut') || /^\S+ \S+: /.test(x)))).toEqual([])
    const here = found.filter((x) => x.size === size.id)
    expect(here, here.map((x) => `${x.scene}, ${x.press ?? 'as it opens'}: ${x.x} px across, ${x.y} px down after ${x.at} ms, ${x.count} in all: ${x.what}`).join('\n')).toEqual([])
  }, WALK + 20_000)
