// What he opens again while it is still on its way out comes back as it was: there, one of it, in its place and as tall, with
// the page behind it as it stood, and it goes again. Every drawer, page, sheet, menu, panel and dialog (overs-kit.ts) on the
// phone, the iPad and the computer, by every way out that takes its time, its button pressed as soon as a finger finds it
// beside what is still drawn of the thing. (One in a menu that went as it came cannot be pressed.) And the drawers of the message box in
// windows so low that the chat's room says how tall they are: measured while they still took some of it, they came back lower.
// A page that goes takes no press itself: a finger on what is left of it, or beside it, is for what lies beneath.
// A quick double tap on Back is one step: the second tap falls on whatever stands there by then, and is nobody's.
// All of it takes many minutes: a run by itself takes the few that stand for the rest, a round before a release six of those in
// turn (and four of the pages), AGAIN=all every one, AGAIN=<words> those whose name has them.
import fs from 'node:fs'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { answersLate, slower } from './flash-kit.ts'
import { behaviour, engine, MODES } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { boxOf, f, hold, leaves, midway, OVERS, s, startOvers, WAYS, type At, type Over } from './overs-kit.ts'
import { SCREENS, type Screen } from './surfaces-kit.ts'
import { settle, stroke } from './touch-kit.ts'

const ASKED = process.env['AGAIN']
beforeAll(async () => { if (behaviour) await startOvers() }, 180_000)
afterAll(async () => { if (behaviour) await f.stop() })

type Place = [left: number, top: number, width: number, height: number, words: string]
/** All that he sees of the page, and where. Not what never rests (a spinner), nor the label under a mouse that lies still. */
const places = (p: Page) => p.evaluate(() => {
  const all: Record<string, Place> = {}
  const turns = new Set(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity).map((a) => (a.effect as KeyframeEffect).target))
  const walk = (el: Element, at: string) => {
    const seen = new Map<string, number>()
    for (const child of el.children) {
      const s = getComputedStyle(child)
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || turns.has(child) || child.matches('.tip-layer')) continue
      const say = child.tagName.toLowerCase() + [...child.classList].map((c) => `.${c}`).join(''), n = (seen.get(say) ?? 0) + 1, name = `${at} ${say}${n > 1 ? `:${n}` : ''}`
      seen.set(say, n)
      const r = child.getBoundingClientRect()
      if (r.width >= 1 && r.height >= 1 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight) all[name] = [r.left, r.top, r.width, r.height, child.children.length ? '' : (child.textContent ?? '')]
      walk(child, name)
    }
  }
  walk(document.body, '')
  return all
})
/** What stands elsewhere now, came or went: the outermost of it. An age that says something else is no such thing, nor what is
 *  wider or narrower for it on the same line (who is where, and since when, goes on in the pages walked at the same time). */
const moved = (was: Record<string, Place>, is: Record<string, Place>) => {
  const off: string[] = [], said = Object.keys(was).filter((name) => is[name] && was[name]![4] !== is[name]![4])
  for (const name of new Set([...Object.keys(was), ...Object.keys(is)])) {
    const a = was[name], b = is[name], say = (x?: Place) => (x ? `${x.slice(0, 2).map((n) => Math.round(Number(n))).join(',')} ${x.slice(2, 4).map((n) => Math.round(Number(n))).join('x')}` : 'not there')
    const stands = (...sides: number[]) => a && b && sides.every((i) => Math.abs(Number(a[i]) - Number(b[i])) <= 1), line = name.slice(0, name.lastIndexOf(' ') + 1)
    if (said.includes(name) || stands(0, 1, 2, 3) || (stands(1, 3) && said.some((o) => o.startsWith(line))) || off.some((o) => name.startsWith(o.split(': ')[0]!))) continue
    off.push(`${name}: ${say(a)}, then ${say(b)}`)
  }
  return off.map((o) => o.split(' ').slice(-8).join(' '))
}
/** What moves stands almost still for as long as `run` takes: a finger lands on what it was meant for. */
async function stopped<T>(p: Page, run: () => Promise<T>) {
  await p.evaluate(() => {
    const all = document.getAnimations().filter((a) => a.playState === 'running').map((a) => [a, a.playbackRate] as const)
    for (const [a, rate] of all) a.playbackRate = rate / 1000
    Object.assign(window, { onward: () => { for (const [a, rate] of all) a.playbackRate = rate } })
  })
  try { return await run() } finally { await p.evaluate(() => (window as unknown as { onward: () => void }).onward()) }
}
/** Where he sees it now, beside what is still drawn of the thing that goes. Whether it takes a press there is the app's matter:
 *  what is held, shielded or away counts as well. */
const reach = async (p: Page, by: Locator, one: Over) => {
  const card = await boxOf(p, one)
  return by.evaluate((el, [is, card]) => {
    const goes = [...document.querySelectorAll(is)].at(-1), r = el.getBoundingClientRect(), part = (n: number) => [0.5, 0.2, 0.8, 0.05, 0.95].map((x) => n * x)
    const all = new CSSStyleSheet(), clear = (on: Element) => on.matches('.panel-shield, .going-shield, .settings-dim') || Boolean(goes && (goes.contains(on) || on.contains(goes)) && !on.contains(el))
    all.replaceSync(':root:root * { pointer-events: auto !important }')
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, all]
    try {
      for (const y of part(r.height)) for (const x of part(r.width)) {
        const at = { x: r.left + x, y: r.top + y }
        if (card && at.x >= card.left && at.x < card.right && at.y >= card.top && at.y < card.bottom) continue
        if (el.contains(document.elementsFromPoint(at.x, at.y).find((on) => !clear(on)) ?? null)) return at
      }
      return null
    } finally { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== all) }
  }, [one.is, card] as const, { timeout: 1000 }).catch(() => null)
}

type Row = { screen: Screen; name: string; way: string; /** How far it had gone as its button was pressed. */ at: number; what: string[] }
const table: Row[] = [], unreached: string[] = []
async function turn(one: Over, screen: Screen, tell: (row: Row) => void) {
  const touch = screen !== 'computer', p = await f.page(SCREENS[screen], { theme: 'dark' }, { touch, ios: touch, motion: true })
  const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await (touch ? l.first().tap() : l.first().click()); if (!touch) await p.mouse.move(SCREENS[screen].width / 2, 2) }
  const at: At = { p, f, s, screen, touch, press, look: async () => {} }
  const rest = async () => {
    await settle(p)
    await p.waitForTimeout(350)
    // (The ring of a button whose answer took a while stays as long as it is meant to.)
    await p.waitForFunction(() => !document.querySelector('.waits-ring'), null, { timeout: 5000 }).catch(() => {})
    await settle(p)
  }
  let trying = 'it opened'
  try {
    await one.hub?.(at)
    const used = new Set<string>()
    for (const how of one.ways ?? WAYS) {
      // Back, its button, Escape and a press beside it are one way out, begun by different things.
      const kind = /swiped|pulled/.test(how) ? how : 'closed'
      if (used.has(kind) || (kind !== 'closed' && !touch) || (how === 'swiped' && !one.page)) continue
      trying = how
      await p.goto('about:blank')
      await one.from(at)
      const by = one.by(at)
      await by.scrollIntoViewIfNeeded().catch(() => {})
      await slower(p, 5)
      await rest()
      const steps = await p.evaluate(() => history.length)
      if (one.held) await hold(at, by); else await press(by)
      await p.locator(one.is).first().waitFor()
      await rest()
      const was = await places(p), box = await boxOf(p, one)
      if ((how === 'Back' && (await p.evaluate(() => history.length)) === steps) || !(await leaves(at, one, how, box)) || !(await midway(p, one.is))) continue
      used.add(kind)
      let gone = 0
      // As soon as it can be pressed: it comes free only as the thing moves off it.
      for (const far of [0.2, 0.35, 0.5, 0.65, 0.8]) {
        if (gone || !(await by.count()) || (far > 0.2 && !(await midway(p, one.is, far)))) break
        const pressed = await stopped(p, async () => {
          if (one.held) return by.dispatchEvent('contextmenu', undefined, { timeout: 1000 }).then(() => true, () => false)
          const spot = await reach(p, by, one)
          if (spot) await (touch ? p.touchscreen.tap(spot.x, spot.y) : p.mouse.click(spot.x, spot.y))
          return Boolean(spot)
        })
        if (pressed) gone = far
      }
      if (!gone) { unreached.push(`${screen} | ${one.name}, ${how}`); continue }
      if (!touch) await p.mouse.move(SCREENS[screen].width / 2, 2)
      await rest()
      // (One the hub has to answer for comes a while after the last one went.)
      if (!(await p.locator(one.is).count()) && (await p.locator(one.is).first().waitFor({ timeout: 3000 }).then(() => true, () => false))) await rest()
      const there = await p.locator(one.is).count(), what: string[] = []
      if (there !== 1) what.push(there ? `${there} of it` : 'it did not come back')
      else what.push(...moved(was, await places(p)))
      if (there) {
        await leaves(at, one, how, box)
        if (!(await p.locator(one.is).first().waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false))) what.push('it does not go any more')
      }
      tell({ screen, name: one.name, way: how, at: gone, what })
    }
  } catch (error) { throw new Error(`${trying}: ${String(error).split('\n').slice(0, 3).join(' ')}`) } finally { await p.context().close() }
}

const chosen = OVERS.filter((one) => (ASKED === 'all' ? true : ASKED ? new RegExp(ASKED).test(one.name) : one.few))
const all = (['phone', 'iPad', 'computer'] as const).flatMap((screen) => chosen.filter((one) => !one.on || one.on.includes(screen)).map((one) => ({ screen, one })))
const due = ASKED ? all : inTurn(all, 6)
for (const screen of new Set(due.map((c) => c.screen))) test.skipIf(!behaviour)(`${screen}: opened again on its way out, it comes back as it was`, async () => {
  const left = due.filter((c) => c.screen === screen).map((c) => c.one), missed: string[] = []
  const next = async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const mine: Row[] = []
      // On a busy computer a press can come to nothing: it is walked once more.
      const why = await turn(one, screen, (row) => mine.push(row)).catch(() => (mine.length = 0, turn(one!, screen, (row) => mine.push(row)))).then(() => null, (error: unknown) => String(error))
      if (why) missed.push(`${one.name}: ${why}`)
      table.push(...mine)
    }
  }
  await Promise.all(Array.from({ length: Number(process.env['PAGES'] ?? (engine === 'webkit' ? 2 : 3)) }, next))
  if (process.env['AGAIN_OUT']) fs.writeFileSync(process.env['AGAIN_OUT'], JSON.stringify({ rows: table, unreached, missed }, null, 1))
  expect(table.filter((r) => r.screen === screen && r.what.length).map((r) => `${r.name}, ${r.way}, at ${r.at}: ${r.what.slice(0, 4).join('; ')}`)).toEqual([])
  expect(missed, 'could not be walked').toEqual([])
}, 1_800_000)

test.skipIf(!behaviour)('while a dialog goes, what opened it is pressed once it is gone, and once; anything else at once', async () => {
  const p = await f.page('desktop', { theme: 'dark' }, { motion: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const add = p.locator('.rail').getByRole('button', { name: 'Add a Server' }), dialog = p.locator('.overlay')
    const parts = { add: await add.elementHandle(), other: await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).first().elementHandle() }
    await p.evaluate(({ add, other }) => {
      const heard: string[] = []
      Object.assign(window, { heard })
      add!.addEventListener('click', () => heard.push('what opened it'))
      other!.addEventListener('click', () => heard.push('another'))
    }, parts)
    await slower(p, 5)
    for (const [order, soon, then, back] of [[['other', 'add', 'add'], ['another'], ['another', 'what opened it'], 1], [['add', 'other'], ['another'], ['another'], 0]] as const) {
      await add.click()
      await dialog.waitFor()
      await settle(p)
      await p.keyboard.press('Escape')
      expect(await midway(p, '.overlay')).toBe(true)
      expect(await p.evaluate(({ parts, order }) => {
        const { heard } = window as unknown as { heard: string[] }, going = document.querySelectorAll('.overlay[data-leaving]').length
        heard.length = 0
        for (const which of order) (parts[which] as HTMLElement).click()
        return { going, heard: [...heard] }
      }, { parts, order: [...order] }), order.join(', ')).toEqual({ going: 1, heard: soon })
      await expect.poll(() => p.locator('.overlay[data-leaving]').count()).toBe(0)
      await expect.poll(() => dialog.count()).toBe(back)
      await settle(p)
      expect({ heard: await p.evaluate(() => (window as unknown as { heard: string[] }).heard), there: await dialog.count() }).toEqual({ heard: then, there: back })
      if (back) await p.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    }
    // What opened it has left the page meanwhile: a press on no button is nobody's to wait for either.
    await add.click()
    await dialog.waitFor()
    await settle(p)
    await p.keyboard.press('Escape')
    expect(await midway(p, '.overlay')).toBe(true)
    expect(await p.evaluate(({ add }) => {
      let heard = 0
      const plain = document.body.appendChild(document.createElement('p'))
      plain.addEventListener('click', () => heard++)
      add!.remove()
      plain.click()
      return { going: document.querySelectorAll('.overlay[data-leaving]').length, heard }
    }, parts)).toEqual({ going: 1, heard: 1 })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what he presses behind a panel that goes is pressed once it is gone, and the second tap of a double one is not', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true, motion: true })
  const rest = async () => { await settle(p); await p.waitForTimeout(200); await settle(p) }
  /** What the app itself was pressed on since this was last asked. */
  const heard = () => p.evaluate(() => (window as unknown as { heard: string[] }).heard.splice(0))
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar.open').waitFor()
    await p.evaluate(() => {
      const heard: string[] = []
      Object.assign(window, { heard })
      addEventListener('click', (e) => { const on = e.target as Element; if (!on.matches('.panel-shield')) heard.push(on.closest('[data-nav]')?.getAttribute('data-nav') ?? (on.closest('button, a[href]') ? 'a button' : 'nothing')) }, true)
    })
    const agents = p.locator('.agents-panel'), row = p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).first(), here = await p.evaluate(() => location.hash)
    for (const [taps, comes] of [['once', []], ['twice', []], ['once, then on a row', [f.demo.kimaki.id]]] as const) {
      await slower(p, 1)
      await rest()
      await p.locator('.sidebar .agents-button').tap()
      await agents.waitFor()
      await rest()
      await slower(p, 8)
      // Above the sheet, on a button of the app behind it.
      const top = (await boxOf(p, { is: '.agents-panel' } as Over))!.top
      const dark = await p.evaluate((top) => {
        for (let y = 4; y < top - 4; y += 6) for (let x = 6; x < innerWidth; x += 12) if (document.elementsFromPoint(x, y).find((on) => !on.matches('.panel-shield'))?.closest('button, a[href]')) return { x, y }
        return null
      }, top)
      expect(dark, 'a button above the sheet').not.toBeNull()
      await heard()
      // (Both taps of a double one in one moment, however busy the computer is.)
      if (taps === 'twice') await p.evaluate(({ x, y }) => { for (let i = 0; i < 2; i++) document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: i + 1, clientX: x, clientY: y })) }, dark!)
      else await p.touchscreen.tap(dark!.x, dark!.y)
      if (comes.length) {
        const at = (await row.boundingBox())!, y = at.y + at.height / 2
        await p.waitForFunction((y) => document.querySelector('.agents-panel')!.getBoundingClientRect().top > y + 20, y, { polling: 'raf' })
        await p.touchscreen.tap(at.x + at.width / 2, y)
      }
      expect([await agents.count(), await p.evaluate(() => location.hash), await heard()], `${taps}: it still goes`).toEqual([1, here, []])
      await agents.waitFor({ state: 'detached' })
      await rest()
      expect(await heard(), taps).toEqual(comes)
      expect(await p.evaluate(() => location.hash) === here, taps).toBe(!comes.length)
    }
  } finally { await p.context().close() }
}, 60_000)

/** What is pressed from now on, by a finger, or again once it may be: what gets through to it, past the clear shields and what
 *  the app itself holds back (on the window). `only`: it is heard, and opens nothing. */
const hears = (p: Page, only = false) => p.evaluate((only) => {
  const heard: string[] = []
  // (By the start of its words: an age in them goes on meanwhile.)
  const who = (at: Element | null) => {
    const on = at?.closest('[data-mention], [data-nav], button, a[href]')
    return on && `${on.closest('.side-panel') ? 'page' : 'app'}: ${on.getAttribute('data-mention') ?? on.getAttribute('data-nav') ?? (on.getAttribute('aria-label') ?? on.textContent ?? '').replace(/\d+/g, '').slice(0, 24)}`
  }
  Object.assign(window, { heard, who })
  document.addEventListener('click', (e) => {
    const on = e.target as Element
    if (on.matches('.panel-shield, .going-shield')) return
    heard.push(who(on) ?? 'nothing')
    if (only) { e.preventDefault(); e.stopImmediatePropagation() }
  }, true)
}, only)
const heardOf = (p: Page) => p.evaluate(() => (window as unknown as { heard: string[] }).heard.splice(0))

test.skipIf(!behaviour)('as a page goes, the second tap of a quick double one on its Back is none, and a press on the page beneath is that page’s', async () => {
  const p = await f.page(SCREENS.phone, { theme: 'dark' }, { touch: true, ios: true, motion: true })
  const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await l.first().tap() }
  const at: At = { p, f, s, screen: 'phone', touch: true, press, look: async () => {} }, over = (name: string) => OVERS.find((o) => o.name === name)!
  const rest = async () => { await settle(p); await p.waitForTimeout(250); await settle(p) }
  try {
    for (const name of ['Notifications', 'Search']) {
      const one = over(name)
      await p.goto('about:blank')
      await one.from(at)
      await hears(p)
      await press(one.by(at))
      await p.locator(one.is).first().waitFor()
      await rest()
      await heardOf(p)
      const box = (await p.locator(one.is).locator('.panel-back').first().boundingBox())!
      // The second as soon as the page is off that place. The finger's own times say how quick the two are, not this computer's.
      await p.evaluate(async ({ is, x, y }) => {
        const tap = (at: number) => document.elementFromPoint(x, y)!.dispatchEvent(Object.defineProperty(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }), 'timeStamp', { value: at }))
        const from = performance.now()
        tap(from)
        while ((document.querySelector(is)?.getBoundingClientRect().left ?? innerWidth) <= x) await new Promise((done) => requestAnimationFrame(done))
        tap(from + 150)
      }, { is: one.is, x: box.x + box.width / 2, y: box.y + box.height / 2 })
      await p.locator(one.is).waitFor({ state: 'detached' })
      await rest()
      expect(await heardOf(p), `${name}: Back, tapped twice`).toEqual(['page: Close panel'])
    }

    const one = over('Bookmarks in Notifications')
    await p.goto('about:blank')
    await one.from(at)
    const row = p.locator('.inbox-panel [data-mention]').first(), id = (await row.getAttribute('data-mention'))!, place = (await row.boundingBox())!
    await hears(p)
    await slower(p, 8)
    await press(one.by(at))
    await p.locator(one.is).waitFor()
    await rest()
    await heardOf(p)
    await p.evaluate(() => history.back())
    expect(await midway(p, one.is, 0.3)).toBe(true)
    await stopped(p, async () => {
      const left = (await p.locator(one.is).boundingBox())!.x, y = place.y + place.height / 2
      expect(left, 'beside it the page beneath shows').toBeGreaterThan(80)
      await p.touchscreen.tap(left - 30, y)
    })
    await p.locator(one.is).waitFor({ state: 'detached' })
    await rest()
    expect(await heardOf(p), 'the row of Notifications he saw').toEqual([`page: ${id}`])

    // Swiped off, and still in the page: the app hears of it only now, and is busy. A press then does not send it off once more.
    await answersLate(p, 500)
    const last = over('Notifications')
    await p.goto('about:blank')
    await last.from(at)
    const bell = (await last.by(at).boundingBox())!
    await press(last.by(at))
    await p.locator(last.is).waitFor()
    await rest()
    await leaves(at, last, 'swiped', await boxOf(p, last))
    expect(await p.evaluate(async ({ is, x, y }) => {
      const page = document.querySelector(is)!, frame = () => new Promise((done) => requestAnimationFrame(done)), off = () => page.getBoundingClientRect().left >= innerWidth - 1
      while (!off() || page.getAnimations().some((a) => a.playState === 'running')) await frame()
      const there = page.isConnected
      document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      while (page.isConnected && off()) await frame()
      return { there, cameBack: page.isConnected }
    }, { is: last.is, x: bell.x + bell.width / 2, y: bell.y + bell.height / 2 })).toEqual({ there: true, cameBack: false })
    await p.locator(last.is).waitFor()
  } finally { await p.context().close() }
}, 60_000)

// The button in a chat's head: Back on a phone; on an iPad it brings a folded list back, and is gone then.
const BACKS: Array<[screen: Screen, name: string, by: 'finger' | 'mouse', apart: number, there: string, heard: number]> = [
  ['phone', 'a chat over the list', 'finger', 150, 'the list', 1], ['phone', 'a chat over the list', 'mouse', 200, 'the list', 1],
  ['phone', 'a thread over its channel', 'finger', 150, 'kimaki', 1], ['phone', 'a thread over its channel', 'mouse', 200, 'kimaki', 1],
  ['phone', 'a chat opened from Notifications', 'finger', 150, 'Notifications', 1],
  ['iPad', 'the folded list', 'finger', 250, 'the list, website', 1], ['iPad', 'the folded list', 'mouse', 250, 'the list, website', 1],
  // Two steps, as he means them.
  ['phone', 'a thread over its channel', 'finger', 450, 'the list', 2],
]
test.skipIf(!behaviour)('a quick double tap on a chat’s own Back is one step, by a finger and a mouse; two presses with a pause are two', async () => {
  const told: string[] = []
  for (const screen of ['phone', 'iPad'] as const) {
    const p = await f.page(SCREENS[screen], { theme: 'dark' }, { touch: true, ios: true, motion: true })
    const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await l.first().tap() }
    const at: At = { p, f, s, screen, touch: true, press, look: async () => {} }, rest = async () => { await settle(p); await p.waitForTimeout(250); await settle(p) }
    const there = () => p.evaluate(([kimaki, website]) => {
      const chat = location.hash.includes(kimaki!) ? 'kimaki' : location.hash.includes(website!) ? 'website' : location.hash
      if (document.querySelector('.inbox-panel')) return 'Notifications'
      if (document.querySelector('.sidebar.open')) return 'the list'
      return innerWidth > 800 && document.documentElement.dataset['sideCollapsed'] !== 'true' ? `the list, ${chat}` : chat
    }, [f.demo.kimaki.id, f.demo.website.id])
    // Heard before the app has a say: the time each click was made at.
    await p.addInitScript(() => { const made: number[] = []; Object.assign(window, { made }); addEventListener('click', (e) => made.push(e.timeStamp), true) })
    try {
      for (const [on, name, by, apart, goes, times] of BACKS) if (on === screen) {
        // (Too busy a computer makes no quick double tap: tried again.)
        for (let left = 6; ; left--) {
          await p.goto('about:blank')
          if (screen === 'phone') {
            const one = OVERS.find((o) => o.name === name)!
            await one.from(at)
            await press(one.by(at))
            await p.locator(one.is).first().waitFor()
          } else {
            await f.go(p, `#/c/${f.demo.website.id}`)
            await p.keyboard.press('Control+b')
            await p.locator('html[data-side-collapsed="true"]').waitFor()
          }
          await rest()
          await hears(p)
          const box = (await p.getByRole('button', { name: 'Channels' }).first().boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
          const tap = () => (by === 'finger' ? p.touchscreen.tap(x, y) : p.mouse.click(x, y))
          await p.evaluate(() => { (window as unknown as { made: number[] }).made.length = 0 })
          const went = Date.now()
          await tap()
          await p.waitForTimeout(Math.max(0, apart - (Date.now() - went)))
          await tap()
          await rest()
          const made = await p.evaluate(() => (window as unknown as { made: number[] }).made), quick = made[1]! - made[0]!
          if (left && made.length === 2 && apart < 400 && quick >= 400) continue
          const heard = await heardOf(p), stands = await there()
          if (made.length !== 2 || stands !== goes || heard.join() !== Array(times).fill('app: Channels').join()) told.push(`${screen}, ${name}, ${by}, ${Math.round(quick)} ms apart: ${stands}, pressed ${heard.join(' and ') || 'nothing'}`)
          break
        }
      }
    } finally { await p.context().close() }
  }
  expect(told).toEqual([])
}, 120_000)

/** Who would take a press in each place, as it stands: `x,y`, in steps. */
const standing = (p: Page) => p.evaluate(() => {
  const { who } = window as unknown as { who: (at: Element | null) => string | null }, all: Record<string, string | null> = {}
  for (let y = 25; y < innerHeight - 15; y += 10) for (let x = 15; x < innerWidth; x += 10) all[`${x},${y}`] = who(document.elementFromPoint(x, y))
  return all
})
type Going = [screen: Screen, name: string, how: 'Back' | 'swiped' | 'pulled', where: 'on it' | 'beside it']
const GOING: Going[] = [
  ['phone', 'Notifications', 'Back', 'on it'], ['phone', 'Notifications', 'pulled', 'on it'], ['iPad', 'Notifications', 'Back', 'on it'],
  ['phone', 'Bookmarks in Notifications', 'swiped', 'on it'],
  ['phone', 'Search over a chat’s page', 'Back', 'on it'], ['iPad', 'Search over a chat’s page', 'swiped', 'on it'],
  ['phone', 'a thread over its channel', 'swiped', 'on it'], ['phone', 'a thread over its channel', 'swiped', 'beside it'],
  ['phone', 'a section of Settings', 'Back', 'on it'], ['phone', 'a section of Settings', 'swiped', 'on it'],
  ['phone', 'a channel’s settings over its page', 'Back', 'on it'], ['phone', 'a channel’s settings over its page', 'swiped', 'on it'], ['phone', 'a channel’s settings over its page', 'swiped', 'beside it'],
]
/** What was pressed there, and what he meant: what lies beneath in that place, and nothing else. */
async function pressedAsItGoes([screen, name, how, where]: Going) {
  const one = OVERS.find((o) => o.name === name)!, p = await f.page(SCREENS[screen], { theme: 'dark' }, { touch: true, ios: true, motion: true }), { width } = SCREENS[screen]
  const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await l.first().tap() }
  const at: At = { p, f, s, screen, touch: true, press, look: async () => {} }, rest = async () => { await settle(p); await p.waitForTimeout(250); await settle(p) }
  try {
    await one.hub?.(at)
    await one.from(at)
    await one.by(at).scrollIntoViewIfNeeded()
    await slower(p, 8)
    await rest()
    await hears(p)
    const under = await standing(p)
    await press(one.by(at))
    await p.locator(one.is).first().waitFor()
    await rest()
    const over = await standing(p)
    await hears(p, true)
    // As soon as it sets off it stands almost still, with most of it left, however busy this computer is.
    await p.evaluate((is) => {
      const page = document.querySelector(is)!, look = () => {
        const all = document.getAnimations().filter((a) => a.playState === 'running' && Number.isFinite(a.effect!.getComputedTiming().endTime))
        if (!all.some((a) => { const on = (a.effect as KeyframeEffect).target; return on && (page.contains(on) || on.contains(page)) })) return requestAnimationFrame(look)
        for (const a of all) { a.currentTime = Number(a.effect!.getComputedTiming().endTime) * 0.12; a.playbackRate = 0.001 }
        Object.assign(window, { onward: () => { for (const a of all) a.playbackRate = 1 } })
      }
      look()
    }, one.is)
    // (A finger lets go soon after a third of the way.)
    if (how === 'Back') await p.evaluate(() => history.back())
    else await stroke(p, how === 'swiped' ? { x: 6, y: 500 } : { x: width / 2, y: 30 }, how === 'swiped' ? 'right' : 'down', [[20, 30], [60, 60], [110, 90], [170, 120]])
    await p.waitForFunction(() => 'onward' in window)
    const box = await p.evaluate((is) => { const page = document.querySelector(is)!, r = (page.querySelector(':scope > .settings-push') ?? page).getBoundingClientRect(); return { left: r.left, top: r.top } }, one.is)
    const [dx, dy] = [box.left, box.top].map((n) => Math.round(n / 10) * 10) as [number, number]
    // (Well inside it: near its edge Chromium may take the finger to have meant what is next to it.)
    const inside = (x: number, y: number, right = 0) => {
      for (let i = -20; i <= right + 20; i += 10) for (let j = -20; j <= 20; j += 10) if (under[`${x + i},${y + j}`] !== under[`${x},${y}`]) return false
      return true
    }
    const spot = Object.keys(under).find((place) => {
      const [x, y] = place.split(',').map(Number) as [number, number], who = under[place]
      // Its own there now is what stood as far to the left, or up. (What lies beneath is still on its way to its place.)
      if (where === 'on it') return who && x > box.left + 6 && y > box.top + 6 && over[`${x - dx},${y - dy}`] !== who && inside(x, y)
      return who && x < box.left - 6 && inside(x, y, width * 0.3)
    })
    if (!spot) return { meant: [`no such place, it is at ${Math.round(box.left)}, ${Math.round(box.top)}`], heard: [] }
    await p.touchscreen.tap(...(spot.split(',').map(Number) as [number, number]))
    await p.evaluate(() => (window as unknown as { onward: () => void }).onward())
    await p.locator(one.is).first().waitFor({ state: 'detached' })
    await rest()
    return { meant: [under[spot]], heard: await heardOf(p) }
  } finally { await p.context().close() }
}
test.skipIf(!behaviour)('a page that goes takes no press any more: a finger on what is left of it, or beside it, is for what lies beneath', async () => {
  const left = [...inTurn(GOING, 4)], told: string[] = []
  const next = async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      // On a busy computer a swipe can come to nothing: it is made once more.
      const { meant, heard } = await pressedAsItGoes(one).catch(() => pressedAsItGoes(one!)).catch((error: unknown) => ({ meant: [], heard: [String(error).split('\n')[0]!] }))
      if (JSON.stringify(heard) !== JSON.stringify(meant)) told.push(`${one.join(', ')}: meant ${meant.join()}, pressed ${heard.join(', ') || 'nothing'}`)
    }
  }
  await Promise.all(Array.from({ length: engine === 'webkit' ? 2 : 3 }, next))
  expect(told).toEqual([])
}, 300_000)

test.skipIf(!behaviour)('a page whose way out is cut short leaves nothing over the app that takes his presses, and goes with the next swipe', async () => {
  const one = OVERS.find((o) => o.name === 'a channel’s settings over its page')!, p = await f.page(SCREENS.phone, { theme: 'dark' }, { touch: true, ios: true, motion: true })
  const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await l.first().tap() }
  const at: At = { p, f, s, screen: 'phone', touch: true, press, look: async () => {} }
  const off = () => stroke(p, { x: 6, y: 500 }, 'right', [[20, 30], [60, 60], [110, 90], [170, 120]])
  try {
    await one.hub?.(at)
    await one.from(at)
    await press(one.by(at))
    await p.locator(one.is).first().waitFor()
    await settle(p)
    await slower(p, 8)
    await off()
    await p.locator('.going-shield').waitFor({ state: 'attached' })
    await p.evaluate(() => { for (const a of document.getAnimations()) a.cancel() })
    await p.locator('.going-shield').waitFor({ state: 'detached', timeout: 4000 })
    expect(await p.locator(one.is).count(), 'it stands there again').toBe(1)
    await off()
    await p.locator(one.is).first().waitFor({ state: 'detached' })
    await p.locator('.going-shield').waitFor({ state: 'detached', timeout: 2000 })
  } finally { await p.context().close() }
}, 60_000)

const LOW = { 'a small phone': { width: 375, height: 667 }, 'a phone on its side': { width: 956, height: 440 } }
for (const [mode, app] of inTurn(MODES, 1)) test.skipIf(!behaviour)(`a drawer opened again on its way out is as tall as before, also where the chat has little room (as ${mode})`, async () => {
  const told: string[] = []
  for (const [where, size] of Object.entries(LOW)) {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, motion: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.app > .chat .message').last().waitFor()
      await slower(p, 5)
      const button = { attach: p.locator('.app > .chat .composer .attach'), emoji: p.locator('.app > .chat .composer .emoji-button') }, sheet = p.locator('.attach-sheet')
      const stands = () => p.evaluate(() => Object.fromEntries(['.attach-sheet', '.composer-box', '.app > .chat .messages'].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return [s, r && [Math.round(r.top), Math.round(r.height)]] })))
      const rest = async () => { await settle(p); await p.waitForTimeout(150); await settle(p) }
      /** A tap on the chat, where nothing is that takes one, puts the drawer away. */
      const away = async () => {
        const at = await p.evaluate(() => {
          const r = document.querySelector('.app > .chat .messages')!.getBoundingClientRect(), x = r.right - 14
          for (let y = r.top + 6; y < r.bottom; y += 6) { const on = document.elementFromPoint(x, y); if (on?.closest('.messages') && !on.closest('a, button, [role=button], img')) return { x, y } }
          return null
        })
        await p.touchscreen.tap(at!.x, at!.y)
      }
      const open = async (kind: 'attach' | 'emoji') => { await button[kind].tap(); await sheet.waitFor(); await rest() }
      for (const [was, now] of [['attach', 'attach'], ['emoji', 'emoji'], ['attach', 'emoji'], ['emoji', 'attach']] as const) {
        await open(now)
        const right = await stands()
        await away()
        await sheet.waitFor({ state: 'detached' })
        await open(was)
        await away()
        await p.waitForFunction(() => document.querySelector('.attach-sheet.leaving') && document.getAnimations().some((a) => a.playState === 'running' && Number(a.effect?.getComputedTiming().progress) >= 0.15), null, { polling: 'raf', timeout: 5000 })
        const from = await stopped(p, async () => {
          const b = (await button[now].boundingBox())!, from = await stands()
          await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
          return from
        })
        await rest()
        const back = await stands()
        if (JSON.stringify(back) !== JSON.stringify(right)) told.push(`${where}, ${was} then ${now}: ${JSON.stringify(right)}, then ${JSON.stringify(back)} (pressed at ${JSON.stringify(from)})`)
        if (await sheet.count()) await away()
        await sheet.waitFor({ state: 'detached' })
      }
    } finally { await p.context().close() }
  }
  expect(told).toEqual([])
}, 180_000)
