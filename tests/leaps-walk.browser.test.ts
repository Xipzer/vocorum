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
import { foldsWithScenes, HELD_BACK, NOW, SCENES, SIZES, type Scene, type Seed, type Size } from './scenes-kit.ts'

const filter = (name: string) => (process.env[name] ? new RegExp(process.env[name]!) : null)
const PLAIN: Record<string, string> = { forum: '.app > .chat', inbox: '.side-panel', 'inbox-unreads': '.side-panel', 'create-channel': '[role=dialog]', 'sign-in': '.login' }
const [onlyScenes, onlySizes] = [filter('SCENES') ?? new RegExp(`^(${Object.keys(PLAIN).join('|')})$`), filter('SIZES')]
const boxOf = (scene: Scene) => (process.env['SCENES'] ? 'body' : PLAIN[scene.name]!)
const out = process.env['LEAPS_OUT']
const LATE = 450
// A plain run stands in the way of every release: both its sizes have this long together. Each surface has its share of
// what is left, so all are opened, and on a busy computer fewer of their buttons are pressed.
const ALL = Boolean(process.env['SCENES']), WALK = ALL ? 3_600_000 : 180_000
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
  { press: /sheet-item Change model/, only: /./ },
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
        document.querySelector('section')!.animate([{ transform: 'translateY(-40px)' }, { transform: 'none' }], { duration: 300, easing: 'ease-in-out' })
      })
      await p.waitForTimeout(500)
      expect((await leaps(p)).found.map((l) => l.y), `under <section ${next}>`).toEqual(found)
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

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
    expect((await leaps(held)).frames).toBeGreaterThan(5)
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
const walked = SIZES.filter((s) => (onlySizes ? onlySizes.test(s.id) : s.id === 'desktop' || s.id === 'phone-390'))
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
    expect(found.filter((x) => x.size === size.id)).toEqual([])
  }, WALK + 20_000)
