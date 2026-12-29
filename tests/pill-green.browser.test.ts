// The connection's pill flashes as a try fails, turns green from its middle once he is back, says "Connected" and springs away
// (ConnectionSays.tsx, styles/53-offline-skeleton-gaps.css). Read in every frame: one flash for a failed try and no blinking; the
// green in the middle of the pill, the new words open as far as it is, both ends coming in with it. And in whatever moment the
// line goes again, he swipes off or puts the app away, it goes on from what is on the screen: no leap, never two, never green
// while he is away. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import sharp from 'sharp'
import { behaviour, engine, iosApp, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { FLICK, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

/** One frame. `seen`: how many are in sight; the rest is of the first. `y` and `o`: where it stands and its light. `heat`: the
 *  flash, `ring` that Retry is trying. `green`: how far the light is from the middle of the pill (`full`: once it is through),
 *  `off` by how much its own middle misses that, `open` how far the new words are open to each side, `ends` where the pill itself
 *  ends and `tall` how far up and down it goes, all in px. `starts`: how many times there are at which these set off. */
type Frame = { t: number; seen: number; says?: string; leaving?: boolean; y: number; o: number; heat: number; ring?: boolean; green: number; full: number; off: number; open: [number, number]; ends: [number, number]; tall: [number, number]; starts?: number }

/** From now until `cut`, every frame; and whether the one he is told of went all its way behind its edge (`__went`). */
const film = (p: Page) => p.evaluate(() => {
  const w = window as any, run = (w.__run = (w.__run ?? 0) + 1), frames: Frame[] = (w.__film = [])
  if (w.__went === undefined) document.addEventListener('transitionend', (e) => { const el = e.target as HTMLElement; if (el.matches('.offline-notice') && e.propertyName === 'translate' && !el.dataset['up']) w.__went = true }, true)
  w.__went = false
  const look = () => {
    if (w.__run !== run) return
    const sight = [...document.querySelectorAll<HTMLElement>('.offline-pill')].filter((el) => { const s = getComputedStyle(el); return s.visibility === 'visible' && s.clipPath === 'none' && Number(s.opacity) >= 0.03 })
    const pill = sight[0], t = Number(document.timeline.currentTime), box = (at: string) => pill?.querySelector(at)?.getBoundingClientRect()
    if (!pill) frames.push({ t, seen: 0, y: 0, o: 0, heat: 0, green: 0, full: 0, off: 0, open: [0, 0], ends: [0, 0], tall: [0, 0] })
    else {
      const r = pill.getBoundingClientRect(), middle = r.left + r.width / 2, disc = box('.offline-disc'), first = box('.offline-cut')!, second = box('.offline-cut > .offline-cut > .offline-cut')!, now = box('.offline-now'), inner = box('.offline-now > span')
      frames.push({
        t, seen: sight.length, says: pill.dataset['says'], leaving: pill.classList.contains('leaving'), y: r.top, o: Number(getComputedStyle(pill).opacity),
        heat: Number(getComputedStyle(pill.querySelector('.offline-heat') ?? pill).opacity) * (pill.querySelector('.offline-heat') ? 1 : 0),
        ring: Boolean(pill.querySelector('.send-mark.pending')), green: disc ? (disc.width / 2) * 0.87 : 0, full: (pill.querySelector<HTMLElement>('.offline-disc')?.offsetWidth ?? 0) * 0.435, off: disc ? disc.left + disc.width / 2 - middle : 0,
        open: now && inner ? [Math.max(0, middle - inner.left), Math.max(0, now.right - middle)] : [0, 0],
        ends: [middle - Math.max(r.left, first.left), Math.min(r.right, second.right) - middle],
        tall: [r.top + r.height / 2 - Math.max(r.top, first.top), Math.min(r.bottom, second.bottom) - r.top - r.height / 2],
        starts: new Set([...pill.querySelectorAll('.offline-cut, .offline-all, .offline-disc, .offline-now, .offline-now > span')].flatMap((el) => el.getAnimations().filter((a) => /translate|scale/.test((a as CSSTransition).transitionProperty)).map((a) => a.startTime))).size,
      })
    }
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
  return new Promise<void>((begun) => requestAnimationFrame(() => requestAnimationFrame(() => begun())))
})
const cut = (p: Page) => p.evaluate(() => { const w = window as any; w.__run++; return w.__film as Frame[] })
const last = (p: Page) => p.evaluate(() => ((window as any).__film as Frame[]).at(-1)!)

/** Its times this much longer, so that a busy computer draws frames enough of each. */
const slowly = (p: Page, by: number) => p.evaluate((by) => {
  const css = getComputedStyle(document.documentElement), more = ['--move', '--fast', '--draw', '--spring-in'].map((name) => { const now = css.getPropertyValue(name).trim(); return `${name}: ${parseFloat(now) * (now.endsWith('ms') ? 1 : 1000) * by}ms !important` })
  document.head.appendChild(document.createElement('style')).textContent = `:root { ${more.join('; ')} }`
}, by)

const red = '.offline-notice[data-says="failed"]:not(.leaving)', none = (p: Page) => p.locator('.offline-pill').first().waitFor({ state: 'detached', timeout: 20_000 })
const quiet = async (p: Page) => {
  await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect!.getComputedTiming().endTime)), undefined, { polling: 'raf', timeout: 20_000 })
  // The film's last frame is drawn after that, too.
  await p.evaluate(() => new Promise<void>((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn()))))
}

/** A window with a chat open whose hub can be taken away; `refuse` in a browser: each try fails at once. */
async function open(size: Parameters<Fold['page']>[0], how: Parameters<Fold['page']>[2] = {}, { refuse = false, answer }: { refuse?: boolean; answer?: (r: Route) => unknown } = {}) {
  const p = await f.page(size, { theme: 'dark' }, how)
  // Whose hub is on another computer: at its own, no network is not why it is away.
  if (answer) await iosApp(p.context(), 'https://hub.example.test', 'phone')
  const hub = await hubGap(f, p, Boolean((how as { ios?: boolean }).ios), { refuse, answer })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.app > .chat .message').last().waitFor()
  return { p, hub }
}
const phone = { touch: true, ios: true }

/** How often the red flashed. */
const flashes = (frames: Frame[]) => frames.filter((x, i) => x.heat > 0.02 && !((frames[i - 1]?.heat ?? 0) > 0.02)).length

/** What is wrong whatever happens: two in sight, green off the middle, the new words or the ends out of step with it, a leap. */
function faults(frames: Frame[], times = 1) {
  const wrong: string[] = [], say = (what: string, x: Frame) => wrong.push(`${what} at ${Math.round(x.t - frames[0]!.t)} ms: ${JSON.stringify(x)}`)
  const wide = Math.max(...frames.map((x) => x.ends[0]))
  const apart = (x: Frame) => Math.abs(x.ends[0] - x.ends[1]) > 1 || Math.abs(x.tall[0] - x.tall[1]) > 1 || (x.says !== 'away' && (Math.abs(x.open[0] - x.open[1]) > 1 || Math.abs(x.open[0] - x.green) > 2))
  // WebKit draws these off the page's thread, and where the page has much to do it can give a script one of them as it was some
  // frames before. They have set off together, so they are together on the screen: such a frame says nothing. More than two do.
  const unread = frames.filter((x) => engine === 'webkit' && x.starts! < 2 && apart(x))
  const seen = unread.length > 2 ? frames : frames.filter((x) => !unread.includes(x))
  seen.forEach((x, i) => {
    if (!x.seen) return
    if (x.seen > 1) say('two in sight', x)
    if (x.green && Math.abs(x.off) > 1) say('green off the middle', x)
    if (apart(x)) say('its ends or its new words are not as far as the light', x)
    const was = seen[i - 1]
    if (!was?.seen || was.says === 'away' || x.says === 'away') return
    // The quickest it goes, on the way back into the middle: 4.55 of its way in its time (--ease-out).
    const part = Math.min(1, (4.55 * Math.max(17, x.t - was.t)) / (280 * times)) + 0.03
    if (Math.abs(x.green - was.green) > x.full * part + 1.5) say(`the green leaps by ${Math.round(x.green - was.green)}`, x)
    if (Math.abs(x.ends[0] - was.ends[0]) > wide * part + 1.5) say(`its ends leap by ${Math.round(x.ends[0] - was.ends[0])}`, x)
  })
  return wrong
}

for (const [name, size, how] of [['a phone', 'phone', phone], ['a computer', { width: 1440, height: 900 }, {}]] as const) test.skipIf(!behaviour)(`${name}: one flash for a try that failed; then green from the middle, one word, and away on a spring`, async () => {
  const app = name === 'a phone', { p, hub } = await open(size, how, { refuse: true })
  try {
    await slowly(p, 2)
    await film(p)
    await hub.away()
    await p.locator(red).waitFor({ timeout: 20_000 })
    await quiet(p)
    const came = await cut(p)
    expect(flashes(came), 'as it comes').toBe(1)
    expect(Math.max(...came.map((x) => x.heat)), 'and it burns').toBeGreaterThan(0.5)
    const hot = came.find((x) => x.heat > 0.02)!.t
    // The app's own tries: not again so soon, and then once for each.
    await film(p)
    if (app) {
      hub.failed()
      await p.waitForTimeout(500)
      const { t } = await last(p)
      if (t - hot < 2900) expect(flashes(await cut(p)), 'a second try right after').toBe(0)
      await p.waitForTimeout(Math.max(0, hot + 3200 - t))
      await film(p)
      hub.failed()
    }
    await p.waitForFunction(() => { const seen = (window as any).__film as Frame[], from = seen.findIndex((x) => x.heat > 0.02); return from >= 0 && seen.slice(from).some((x) => x.heat < 0.01) }, undefined, { timeout: 25_000 })
    const tried = await cut(p)
    expect(flashes(tried), 'a later one').toBe(1)
    expect(faults([...came, ...tried], 2)).toEqual([])
    if (app) {
      // His own: its ring first, and the flash with the cross.
      await p.waitForTimeout(3100)
      await film(p)
      await p.locator(`${red} [aria-label="Retry"]`).tap()
      await p.locator(`${red} .send-mark.pending`).waitFor()
      hub.failed()
      await p.locator(`${red} .send-mark.failed`).waitFor()
      await quiet(p)
      const own = await cut(p)
      expect(flashes(own), 'Retry that failed').toBe(1)
      expect(own.filter((x) => x.ring).length, 'its ring').toBeGreaterThan(5)
      expect(own.some((x) => x.ring && x.heat > 0.02), 'a flash while it turns').toBe(false)
    }
    const at = (await p.locator(red).boundingBox())!
    await film(p)
    await hub.back()
    await p.locator('.offline-notice[data-says="back"]').waitFor()
    await p.waitForFunction(() => { const x = ((window as any).__film as Frame[]).at(-1)!; return x.says === 'back' && document.querySelector('.offline-notice .offline-disc')!.getAnimations().length === 0 }, undefined, { polling: 'raf', timeout: 20_000 })
    // One word, and nothing of what it said before.
    expect((await p.locator('.offline-notice').ariaSnapshot()).trim()).toBe('- status: Connected')
    await none(p)
    await p.waitForTimeout(100)
    const all = await cut(p), green = all.filter((x) => x.says === 'back' && x.seen), stays = green.filter((x) => !x.leaving), goes = green.filter((x) => x.leaving)
    expect(faults(all, 2)).toEqual([])
    const full = Math.max(...stays.map((x) => x.green)), narrow = Math.min(...stays.map((x) => x.ends[0]))
    expect(stays.filter((x) => x.green > 1 && x.green < full - 1).length, 'frames on its way').toBeGreaterThan(2)
    expect(stays.every((x, i) => !i || (x.green >= stays[i - 1]!.green - 0.5 && x.ends[0] <= stays[i - 1]!.ends[0] + 0.5)), 'the green only grows, and the ends only come in').toBe(true)
    expect(Math.round(stays[0]!.ends[0]), 'from the width it had').toBeGreaterThanOrEqual(Math.floor(at.width / 2) - 12)
    expect(narrow, 'to that of its word').toBeLessThan(70)
    expect(full, 'all of it is green').toBeGreaterThan(narrow)
    expect(stays.every((x) => Math.abs(x.y - at.y) < 0.6 && x.o > 0.99), 'it stands where it was').toBe(true)
    const through = stays.find((x) => x.green > full - 0.5)!, off = goes[0]!
    expect(off.t - through.t, 'ms in which the word can be read').toBeGreaterThan(640)
    // A little the other way, 3 to 4 px, and then up behind the header.
    expect(Math.max(...goes.map((x) => x.y - at.y)), 'px the other way first').toBeGreaterThan(1.5)
    expect(Math.max(...goes.map((x) => x.y - at.y))).toBeLessThan(5)
    expect(goes.at(-1)!.y, 'gone up').toBeLessThan(at.y - 8)
    expect(all.slice(all.indexOf(goes.at(-1)!) + 1).every((x) => !x.seen), 'and not again').toBe(true)
    // The next time it comes it flashes too, also if no try has failed yet.
    await film(p)
    await hub.away()
    await p.locator(red).waitFor({ timeout: 25_000 })
    await quiet(p)
    expect(flashes(await cut(p)), 'as it comes again').toBe(1)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('over the account bar of the list it is the same, and goes back down behind that', async () => {
  const { p, hub } = await open('phone', phone)
  try {
    await p.locator('.app > .chat > .chat-header .menu').first().tap()
    await p.locator('.sidebar.open').waitFor()
    await hub.away()
    await p.locator(red).waitFor({ timeout: 25_000 })
    await quiet(p)
    const at = (await p.locator(red).boundingBox())!, bar = (await p.locator('.user-panel').boundingBox())!
    expect(Math.round(bar.y - at.y - at.height), 'px over the bar').toBe(8)
    await slowly(p, 2)
    await film(p)
    await hub.back()
    await none(p)
    const all = await cut(p), goes = all.filter((x) => x.seen && x.leaving)
    expect(faults(all, 2)).toEqual([])
    expect(all.some((x) => x.says === 'back' && !x.leaving && x.green > x.full - 0.5), 'all green').toBe(true)
    expect(Math.min(...goes.map((x) => x.y - at.y)), 'px the other way first').toBeLessThan(-1.5)
    expect(goes.at(-1)!.y, 'gone down').toBeGreaterThan(at.y + 8)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one of two lines comes in to the one line of its new words, about its middle', async () => {
  const { p, hub } = await open({ width: 320, height: 640 }, phone)
  try {
    await hub.away()
    await p.locator(red).waitFor({ timeout: 20_000 })
    // What he does meanwhile waits, and it says so.
    await p.locator('.app > .chat .message').last().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 60, clientY: r.top + 10 })) })
    await p.getByRole('menuitem', { name: /Bookmark/ }).first().waitFor()
    await quiet(p)
    await p.getByRole('menuitem', { name: /Bookmark/ }).first().tap()
    await p.locator(red, { hasText: '1 action waiting' }).waitFor()
    await quiet(p)
    const at = (await p.locator(red).boundingBox())!
    expect(at.height, 'two lines').toBeGreaterThan(40)
    await slowly(p, 2)
    await film(p)
    await hub.back()
    await none(p)
    const all = await cut(p), stays = all.filter((x) => x.says === 'back' && x.seen && !x.leaving)
    expect(faults(all, 2)).toEqual([])
    expect(stays.every((x, i) => Math.abs(x.y - at.y) < 0.6 && (!i || x.tall[0] <= stays[i - 1]!.tall[0] + 0.5)), 'it stands, and only grows less high').toBe(true)
    expect([Math.round(stays.at(-1)!.tall[0]), Math.round(stays.at(-1)!.tall[1])], 'one line').toEqual([16, 16])
    expect(stays.at(-1)!.ends[0], 'as wide as its word').toBeLessThan(70)
    // What waited went on its way.
    expect(await p.locator('.offline-pill').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('red and at rest nothing of the green shows through, however wide the pill is', async () => {
  const shows: string[] = []
  // "No internet" is less wide than the word it ends on.
  const offline = (r: Route) => r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection', 'x-vocorum-why': 'offline' }, json: { error: 'x' } })
  for (const [scale, says, answer] of [[1, /./, undefined], [3, /./, undefined], [2, /No internet/, offline]] as const) {
    const { p, hub } = await open('phone', { ...phone, scale }, { answer })
    try {
      await hub.away()
      await p.locator(red, { hasText: says }).waitFor({ timeout: 20_000 })
      await quiet(p)
      // Its new words lie closed in the middle of it: they are found by their colour.
      await p.addStyleTag({ content: '.offline-now { color: #0f0 !important }' })
      const at = (await p.locator(red).boundingBox())!
      const look = async (what: string) => {
        await quiet(p)
        const px = await sharp(await p.screenshot({ clip: { x: 0, y: Math.round(at.y) - 2, width: 390, height: 36 } })).removeAlpha().raw().toBuffer()
        let green = 0
        for (let i = 0; i < px.length; i += 3) if (px[i + 1]! > px[i]! + 24) green++
        if (green) shows.push(`${says} drawn ${scale} times as fine, ${what}: ${green} px`)
      }
      for (let more = 0; more < 2; more += 0.1) {
        await p.locator(`.offline-pill .offline-words`).evaluateAll((all, more) => { for (const el of all) (el as HTMLElement).style.paddingRight = `${more}px` }, more)
        await look(`${more.toFixed(1)} px wider`)
      }
    } finally { await p.context().close() }
  }
  expect(shows).toEqual([])
}, 90_000)

test.skipIf(!behaviour)('the green as it is painted: in the middle, more and more, until there is no red left', async () => {
  const { p, hub } = await open('phone', { ...phone, scale: 2 })
  try {
    await hub.away()
    await p.locator(red).waitFor({ timeout: 20_000 })
    await quiet(p)
    const at = (await p.locator(red).boundingBox())!, row = Math.round(at.y) + 4
    // Each of its motions is held as it begins.
    await p.evaluate(() => {
      const held = ((window as any).__held = new Set<Animation>())
      const look = () => {
        for (const a of document.getAnimations()) if (!held.has(a) && (a.effect as KeyframeEffect).target?.closest('.offline-pill[data-says="back"]')) { a.pause(); a.currentTime = 0; held.add(a) }
        requestAnimationFrame(look)
      }
      look()
    })
    await hub.back()
    await p.waitForFunction(() => ((window as any).__held as Set<Animation>).size > 5, undefined, { polling: 'raf' })
    /** What lies along a line over its words: from where to where it is green or lit, and the pill at all. */
    const painted = async (part: number) => {
      await p.evaluate((part) => { for (const a of (window as any).__held as Set<Animation>) a.currentTime = Math.min(480 * part, a.effect!.getComputedTiming().endTime as number) }, part)
      const px = await sharp(await p.screenshot({ clip: { x: 0, y: row, width: 390, height: 1 } })).removeAlpha().extract({ left: 0, top: 0, width: 780, height: 1 }).raw().toBuffer()
      const is = Array.from({ length: 780 }, (_, i) => { const [r, g, b] = px.subarray(i * 3, i * 3 + 3) as unknown as [number, number, number]; return r > 120 && r > g * 1.6 ? 'red' : (g > 90 && g > r * 1.3) || Math.min(r, g, b) > 120 ? 'green' : '' })
      const from = (what: RegExp) => [is.findIndex((x) => what.test(x)), is.findLastIndex((x) => what.test(x))].map((x) => x / 2) as [number, number]
      const [a, b] = from(/green/), [c, d] = from(/./)
      return { green: b - a, middle: (a + b) / 2 - (at.x + at.width / 2), share: (b - a) / (d - c), red: is.filter((x) => x === 'red').length }
    }
    const [quarter, half, most, whole] = [await painted(0.25), await painted(0.5), await painted(0.75), await painted(1)] as const
    for (const [part, x] of [['a quarter', quarter], ['half', half], ['three quarters', most], ['all', whole]] as const) expect(Math.abs(x.middle), `its middle, ${part} of the way: ${JSON.stringify(x)}`).toBeLessThanOrEqual(1)
    expect(quarter.share, JSON.stringify(quarter)).toBeGreaterThan(0.15)
    expect(quarter.share).toBeLessThan(0.6)
    expect(half.share, JSON.stringify(half)).toBeGreaterThan(quarter.share + 0.15)
    expect(most.share, JSON.stringify(most)).toBeGreaterThan(half.share)
    expect(quarter.red).toBeGreaterThan(half.red)
    expect(whole.red, JSON.stringify(whole)).toBe(0)
    // White on it can be read: 4.5 to 1, in each of the app's looks.
    for (const theme of ['dark', 'light', 'vocorum', 'ash', 'onyx']) {
      const ratio = await p.evaluate((theme) => {
        const root = document.documentElement, was = root.dataset['theme']
        root.dataset['theme'] = theme
        const probe = root.appendChild(document.createElement('i'))
        probe.style.color = 'var(--success-button)'
        const light = (/[\d.]+, [\d.]+, [\d.]+/.exec(getComputedStyle(probe).color)![0].split(', ').map(Number) as number[]).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
        probe.remove()
        root.dataset['theme'] = was
        return 1.05 / (light + 0.05)
      }, theme)
      expect(ratio, theme).toBeGreaterThanOrEqual(4.5)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the line goes again in the middle of it: red again from where it is, and green once more as he is back', async () => {
  const { p, hub } = await open('phone', phone)
  try {
    await hub.away()
    await p.locator(red).waitFor({ timeout: 20_000 })
    await quiet(p)
    const at = (await p.locator(red).boundingBox())!
    // The last one is on its way out by then.
    for (const after of [100, 300, 600, 900, 1330]) {
      await film(p)
      await hub.back()
      await p.waitForFunction((after) => { const seen = (window as any).__film as Frame[], from = seen.find((x) => x.says === 'back'); return from && seen.at(-1)!.t - from.t >= after - 30 }, after, { polling: 'raf', timeout: 10_000 })
      await hub.away()
      await p.locator(red).waitFor({ timeout: 2000 })
      await quiet(p)
      const all = await cut(p), away = all.findLastIndex((x) => x.says === 'back') + 1, gone = all[away]!.t, name = `${after} ms after he was back (${Math.round(gone - all.find((x) => x.says === 'back')!.t)})`
      expect(faults(all), name).toEqual([])
      expect(all.every((x) => x.seen === 1), `${name}: one, in every frame`).toBe(true)
      const late = all.slice(away).filter((x) => x.green > 1).map((x) => Math.round(x.t - gone))
      // From the next frame that was drawn, which a busy computer can leave out for a while, as it can the last.
      expect(late.length < 2 || late.at(-2)! - (all[away + 1]!.t - gone) <= 300, `${name}: green while he is away, ${late.join(', ')} ms`).toBe(true)
      const end = all.at(-1)!
      expect([end.says, Math.round(end.ends[0]), Math.round(end.y), end.o, Math.round(end.open[0])], `${name}: at rest`).toEqual(['failed', Math.round(at.width / 2), Math.round(at.y), 1, 0])
      expect((await p.locator('.offline-notice').ariaSnapshot()).replace(/\s+/g, ' ')).toContain('Couldn’t connect to the hub')
    }
    await hub.back()
    await none(p)
  } finally { await p.context().close() }
}, 120_000)

for (const app of [true, false]) test.skipIf(!behaviour)(`${app ? 'a phone' : 'a computer'}: what sends it away in the middle of it: it goes with that, and does not say it again`, async () => {
  const { p, hub } = await open(app ? 'phone' : { width: 1440, height: 900 }, app ? phone : {})
  try {
    await slowly(p, 2)
    const ways: [string, () => Promise<unknown>, () => Promise<unknown>][] = app ? [
      ['a swipe to the list', () => stroke(p, { x: 6, y: 420 }, 'right', FLICK), async () => { await p.locator('.sidebar.open').waitFor(); await p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).first().tap() }],
      ['a page over it', () => p.evaluate(() => { location.hash = '#/inbox' }), () => p.locator('.panel-back').last().tap()],
    ] : [
      ['Settings', async () => { await p.keyboard.press('Control+,'); await p.locator('.settings-layer').waitFor() }, async () => { await p.keyboard.press('Escape'); await p.locator('.settings-layer').waitFor({ state: 'detached' }) }],
    ]
    for (const [name, run, undo] of ways) {
      await hub.away()
      await p.locator(red).waitFor({ timeout: 25_000 })
      await quiet(p)
      await film(p)
      await hub.back()
      await p.waitForFunction(() => ((window as any).__film as Frame[]).some((x) => x.says === 'back' && x.green > 8), undefined, { polling: 'raf', timeout: 10_000 })
      await run()
      await none(p)
      await p.waitForTimeout(900)
      const all = await cut(p), gone = all.findIndex((x, i) => !x.seen && all[i - 1]?.seen)
      expect(faults(all, 2), name).toEqual([])
      expect(await p.evaluate(() => (window as any).__went), `${name}: it goes all its way behind its edge`).toBe(true)
      expect(all.slice(gone).every((x) => !x.seen), `${name}: and is not there again`).toBe(true)
      await undo()
      await p.waitForFunction(() => !('stack' in document.documentElement.dataset) && !document.querySelector('.sidebar.open'))
      await quiet(p)
      expect(await p.locator('.offline-pill').count(), `${name}: nor in the chat again`).toBe(0)
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('from one chat to the next in the middle of it: it goes on where it is, and stands there as long', async () => {
  const { p, hub } = await open('phone', phone)
  try {
    for (const { id } of [f.demo.thread, f.demo.kimaki]) {
      await f.go(p, `#/c/${id}`)
      await p.locator('.app > .chat .message').last().waitFor()
      await quiet(p)
    }
    // The page has slid in while the green is still on its way: from there on it is the next chat's own.
    await slowly(p, 3)
    for (const [name, press] of [['a thread of it', '.app > .chat .thread-card'], ['back to the channel', '.app > .chat > .chat-header .menu']] as const) {
      await hub.away()
      await p.locator(red).waitFor({ timeout: 25_000 })
      await quiet(p)
      const at = (await p.locator(red).boundingBox())!
      await film(p)
      await hub.back()
      await p.waitForFunction(() => ((window as any).__film as Frame[]).some((x) => x.says === 'back' && x.green > 8), undefined, { polling: 'raf', timeout: 10_000 })
      await p.locator(press).first().tap()
      await none(p)
      const all = await cut(p), green = all.filter((x) => x.says === 'back' && x.seen), stays = green.filter((x) => !x.leaving), off = green.find((x) => x.leaving)!
      expect(faults(all, 3), name).toEqual([])
      expect(all.slice(0, all.indexOf(green.at(-1)!)).every((x) => x.seen === 1), `${name}: one, in every frame`).toBe(true)
      expect(stays.every((x) => Math.abs(x.y - at.y) < 0.6 && x.o > 0.99), `${name}: it stands where it was`).toBe(true)
      expect(off.t - green.find((x) => x.green > x.full - 0.5)!.t, `${name}: ms in which it can be read`).toBeGreaterThan(640)
      await quiet(p)
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('nothing is played that he cannot see: he comes back to a pill that is gone', async () => {
  const { p, hub } = await open('phone', phone)
  const hide = (hidden: boolean) => p.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  try {
    for (const when of ['before he is back', 'in the middle of the green']) {
      await hub.away()
      await p.locator(red).waitFor({ timeout: 20_000 })
      await quiet(p)
      await film(p)
      if (when.startsWith('before')) await hide(true)
      await hub.back()
      if (!when.startsWith('before')) {
        await p.waitForFunction(() => ((window as any).__film as Frame[]).some((x) => x.says === 'back' && x.green > 8), undefined, { polling: 'raf', timeout: 10_000 })
        await hide(true)
      }
      await none(p)
      const all = await cut(p)
      if (when.startsWith('before')) expect(all.filter((x) => x.says === 'back').length, when).toBe(0)
      expect(all.filter((x) => x.leaving && x.seen).length, `${when}: no way out`).toBeLessThan(2)
      await hide(false)
      await p.waitForTimeout(300)
      expect(await p.locator('.offline-pill').count(), when).toBe(0)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('an update of the hub stays quiet: no flash, no green', async () => {
  const { p, hub } = await open('phone', phone)
  try {
    await film(p)
    await hub.away({ update: true })
    await p.locator('.offline-notice.restarting').waitFor({ timeout: 25_000 })
    await quiet(p)
    await hub.back()
    await none(p)
    const all = await cut(p)
    expect(all.some((x) => x.seen), 'it was there').toBe(true)
    expect(all.filter((x) => x.seen && (x.says !== 'away' || x.heat || x.green)).length).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with reduced motion it does not flash and is green at once, with its word, and then gone', async () => {
  const { p, hub } = await open('phone', { ...phone, motion: 'reduced' })
  try {
    await film(p)
    await hub.away()
    await p.locator(red).waitFor({ timeout: 20_000 })
    await p.waitForTimeout(300)
    await hub.back()
    await p.locator('.offline-notice[data-says="back"]').waitFor()
    expect((await p.locator('.offline-notice').ariaSnapshot()).trim()).toBe('- status: Connected')
    await none(p)
    const all = await cut(p), green = all.filter((x) => x.says === 'back')
    expect(flashes(all)).toBe(0)
    expect(all.every((x) => x.seen < 2)).toBe(true)
    expect(new Set(green.map((x) => [x.green, x.ends[0], x.y, x.o].map(Math.round).join())).size, 'one look, in every frame').toBe(1)
    expect(green.at(-1)!.t - green[0]!.t, 'ms in which it can be read').toBeGreaterThan(1000)
  } finally { await p.context().close() }
}, 60_000)
