// Nothing touches the edge of its card, and the rows of one card stand on one line: every surface (surfaces-kit.ts), its states
// (states-kit.ts) and every scene (scenes-kit.ts) with all that folds unfolded, as a browser and as the app. And no rule of a
// stylesheet meets nothing: a part put in between two others ends `.card > .row` without a word.
// SURFACES=, SCENES=, EDGES_ON= are regexes; EDGES_OUT=<dir> writes all finds and a picture of each. FOLD_ENGINE=webkit, by hand:
// the iPhone's engine, whose test build has no microphone and leaves the ground of a mouse where a finger was.
import fs from 'node:fs'
import path from 'node:path'
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, expect, test, vi } from 'vitest'
import { edges, folded, unfolded, type Beside, type Near } from './edges-kit.ts'
import { appDress } from './app-dress-kit.ts'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { cutOff, metRules } from './met-rules-kit.ts'
import { foldsWithScenes, HELD_BACK, NOW, SCENES, SIZES, type Seed } from './scenes-kit.ts'
import { STATES } from './states-kit.ts'
import { fillSurfaces, SCREENS, SURFACES, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'
import { UNSEEN } from './unseen-rules.ts'

const out = process.env['EDGES_OUT']
const filter = (name: string) => new RegExp(process.env[name] || '.')
type Size = readonly [width: number, height: number]
type Walk = { name: string; sizes: Size[] } & ({ screen: Screen; app?: true } | { /** Of the other list (scenes-kit.ts): cards, embeds and states this one has not. */ scenes: string })
const WALKS: Walk[] = [
  { name: 'computer', screen: 'computer', sizes: [[1440, 900]] },
  { name: 'computer app', screen: 'computer', app: true, sizes: [[1440, 900]] },
  { name: 'iPad', screen: 'iPad', app: true, sizes: [[1180, 820], [834, 1194]] },
  { name: 'phone', screen: 'phone', app: true, sizes: [[440, 956], [320, 844]] },
  { name: 'scenes on a computer', scenes: 'desktop', sizes: [[1440, 900]] },
  { name: 'scenes on an iPad', scenes: 'tablet-portrait', sizes: [[1032, 1376]] },
  { name: 'scenes on a phone', scenes: 'phone-440', sizes: [[440, 956], [320, 844]] },
]
/** Nearer to the edge or a hair beside the line on purpose: the place as the walk names it, how many px (no nearer, no further beside), and why. */
const MEANT: Array<[place: RegExp, px: number, why: string]> = [
  [/^near bottom \.tl-strip > button /, 1, 'the bar of a day stands on the line under it'],
  [/^near right button\.channel\.(active|picked|unread) /, 7, 'the ground of the open or a picked row, wider than its words'],
  [/^near left button\.user-panel-me /, 5, 'the ground under the mouse, round his picture and name'],
  [/^near (left|right) (?!button).* in \.codeblock > pre$/, 4.9, 'on a phone a line of code has 6 px, so that more of it is in sight'],
  [/^near (top|right) button\.codeblock-copy in /, 3, 'in the corner of the code'],
  [/^near (left|right) img\.emoji in div\.attach-sheet/, 4.7, 'as many emoji as fit the width, each in the middle of its place'],
  [/^beside start (img\.emoji|\.emoji-scroll > h4) in div\.attach-sheet/, 4.3, 'as many emoji as fit the width, each in the middle of its place'],
  [/^near (left|right) \.dock-code > b /, 5, 'the longest word of a code, in a tile as wide as the others'],
  [/^near \w+ span\.num in button\.reaction/, 7, 'a pill'],
  [/^near (left|right) span\.count-badge\.num /, 2, 'more than ninety-nine, in a pill as high as the others'],
  [/^near (left|right) span\.db-face\.db-more /, 3.3, 'how many more, in a circle as small as the letters before it'],
  [/^beside (start|end) .* in div\.talk-screen$/, 4, 'a stage with round buttons, no card with rows'],
  [/^beside start svg\.flip in div\.wsp-grab-area$/, 4, 'the arrow to an older version stands before the title, with a finger’s room'],
  [/^beside start span\.avatar\.inline in aside\.side-panel\.pins-panel$/, 5.9, 'a small picture before a name, over words that have none'],
  [/^beside start div\.selection-dock\.bulk-bar /, 4, 'the bar of picked rows is a card of its own over the list'],
  [/^beside start \.footer-line > span in div\.composer-box$/, 4, 'words under the model, whose mark has a round ground'],
  [/^beside start svg\.ov-section-icon /, 1.7, 'an icon drawn narrower than its box'],
  [/^beside (start|end) \.icon-button > svg in (aside\.side-panel\.(machines|channel)-panel|div\.(footer|modal\.dock-dialog|settings-layer\.phone|sheet\.panel-sheet))$/, 6.3, 'the icon of a round button: its ground stands on the line, or its middle does'],
  [/^beside start button\.commands-tab\.on /, 6, 'a round tab, over rows with an icon'],
  [/^beside start \.wsl-scroll > h3 /, 3, 'over the pictures of its rows; the way out above them has an icon'],
  [/^beside start (div\.panel-section\.notif-section|h3\.cm-section-head) in aside\.side-panel\.inbox-panel$/, 5.9, 'a heading of the Inbox, on the line of its rows and not of the tools'],
  // What lights under a mouse, a finger or a hold.
  [/^near (top|bottom) .* in div\.message(\.[\w-]+)*, pressed$/, 1, 'the lines of a chat stand as close as that'],
  [/^near (top|bottom) .* in div\.log-row(\.\w+)*(, pressed)?$/, 1, 'the lines of a log stand as close as that, and one of them is picked'],
  [/^near (left|right) .* in button\.(vcard-row|voice-mini-source), pressed$/, 4, 'a small row over the messages'],
  [/^near (left|right) .* in \.run-model > button, pressed$/, 6, 'a button as wide as its words'],
  [/^near top \.day-divider > span in div\.cm-row\.aged, pressed$/, 1, 'the day over its first row lights with it'],
  [/^near right span\.num in button\.link-chip(, pressed)?$/, 4, 'a pill'],
  [/^near (left|right) \.tm-keys > button in \.tm-keys > button(, pressed)?$/, 3, 'as many keys as fit the narrowest phone'],
  [/^near (top|right) (button\.close|\.titlebar-controls > button) in (the window|div\.(titlebar|settings-layer)), pressed$/, 0, 'the window’s own buttons, up to its corner'],
  [/^near (right|bottom) button\.job-stop in div\.job-entry\.running, pressed$/, 0, 'its word ends where the times do, its reach is the corner of the row'],
  [/^near left button\.icon-button in aside\.side-panel\.machines-panel, pressed$/, 0, 'the way back: its arrow stands where the words under it begin'],
  // As they are drawn so far: another place for them is another look.
  [/^beside start (button\.tab|svg\.panel-icon|h3\.db-h) in aside\.side-panel\.(agents|machines)-panel$/, 4, 'title and tabs of a panel have an inset of their own'],
  [/^near (left|right) button\.tab(\.on)? in aside\.side-panel\.agents-panel$/, 4.2, 'six tabs just fit the narrowest phone'],
  [/^beside start button\.search-tab(\.on)? /, 4, 'seven tabs just fit; the first stands before the field'],
  [/^beside start h2\.settings-phone-heading /, 4, 'the name of a channel or a server, a heading over its rows'],
  [/^near top button\.icon-button\.(today-more|asked-settle) in div\.db-card(, pressed)?$/, 1, 'a button is 32 high everywhere, and here on the first of two lines, which is nearer to the edge than half of that'],
]
const placeOf = (one: Near & { rule: 'near' } | Beside & { rule: 'beside' }) => one.rule === 'near' ? `near ${one.side} ${one.what} in ${one.card}${one.lit ? ', pressed' : ''}` : `beside ${one.line} ${one.what} in ${one.card}`
const used = new Set<RegExp>()
const meant = (one: Parameters<typeof placeOf>[0]) => {
  // Of two that stand beside each other, either may be the one named.
  const places = [placeOf(one), ...(one.rule === 'beside' && one.others.length === 1 ? [placeOf({ ...one, what: one.others[0]!.replace(/ ".*/, '') })] : [])]
  const fits = MEANT.filter(([place, px]) => places.some((at) => place.test(at)) && (one.rule === 'near' ? one.by >= px - 0.3 : one.by <= px + 0.3))
  for (const [place] of fits) used.add(place)
  return fits.length > 0
}

/** The hub of the walk that runs: each of the two lists has one of its own, filled its own way. */
let hub: { f: Fold; surfaces?: Filled; seed?: Seed } | null = null
const shut = async () => { await hub?.f.stop(); hub = null; vi.useRealTimers() }
const surfaces = async () => {
  if (hub?.surfaces) return { f: hub.f, s: hub.surfaces }
  await shut()
  process.env['VOCORUM_DOCK'] = '1'
  const f = await startFold()
  hub = { f }
  hub.surfaces = await fillSurfaces(f)
  return { f, s: hub.surfaces }
}
const scenes = async () => {
  if (hub?.seed) return { f: hub.f, s: hub.seed }
  await shut()
  delete process.env['VOCORUM_DOCK']
  const [one] = await foldsWithScenes(1)
  hub = { f: one!.f, seed: one!.s }
  return one!
}
afterAll(shut)

const met = metRules()
type Found = (Near & { rule: 'near' } | Beside & { rule: 'beside' }) & { walk: string; where: string[]; at: string[]; shot?: string }
let shots = 0
/** A picture of the card with what was found drawn round. */
const shoot = async (p: Page, one: Near | Beside, file: string) => {
  const { width, height } = p.viewportSize()!, [x, y, w, h] = one.around, boxes = [one.box, ...('from' in one ? [one.from] : [])]
  const clip = { x: Math.max(0, Math.min(x - 16, width - 200)), y: Math.max(0, Math.min(Math.max(y - 16, one.box[1] - 160), height - 120)), width: 0, height: 0 }
  clip.width = Math.min(width - clip.x, Math.max(200, w + 32), 900)
  clip.height = Math.min(height - clip.y, Math.max(120, h + 32), 420)
  if (one.box[1] > height || one.box[1] + one.box[3] < 0) return false
  await p.evaluate((boxes) => { for (const [x, y, w, h] of boxes) { const i = document.createElement('i'); i.className = 'found-here'; i.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;outline:1px solid #ff2d95;left:${x}px;top:${y}px;width:${w}px;height:${h}px`; document.body.append(i) } }, boxes)
  await p.screenshot({ path: file, clip }).catch(() => {})
  await p.evaluate(() => document.querySelectorAll('.found-here').forEach((e) => e.remove()))
  return true
}

/** A walk of every surface goes in three parts: a test file has four minutes in a round. */
type Part = Walk & { title: string; /** Whether the surface of that number is walked in it. */ mine: (i: number) => boolean }
const PARTS = WALKS.flatMap((one): Part[] => 'scenes' in one ? [{ ...one, title: one.name, mine: () => true }] : [0, 1, 2].map((part) => ({ ...one, title: `${one.name}, ${part + 1} of 3`, mine: (i: number) => i % 3 === part })))
const walked = new Set<string>()

type Look = (p: Page, where: string) => Promise<void>
/** Every scene of the other list on one screen, but the one with no hub (a surface as well); says which were not reached. */
const walkScenes = async (id: string, look: Look) => {
  const { f, s } = await scenes(), size = SIZES.find((one) => one.id === id)!, missed: string[] = []
  const only = filter('SCENES'), left = SCENES.filter((one) => (!one.on || one.on(size)) && only.test(one.name) && one.name !== 'offline')
  const walk = async (one: (typeof SCENES)[number]) => {
    const p = await f.page({ width: size.width, height: size.height }, { theme: 'dark', ...one.storage }, { touch: size.touch, windows: Boolean(one.windows), motion: 'reduced' })
    p.setDefaultTimeout(15_000)
    await met.watch(p)
    // WebKit has no such session: there the phone has no notch, and all else is the same.
    const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : { send: async () => ({}) } as unknown as CDPSession
    if (size.insets) await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { ...size.insets, topMax: size.insets.top, bottomMax: size.insets.bottom } } as never)
    await p.clock.setFixedTime(NOW)
    if (one.signedOut) await p.context().clearCookies()
    for (const held of HELD_BACK) await p.route(held, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 204 })))
    await p.route(() => true, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 204 }) : r.fallback()))
    try {
      await one.run({ p, cdp, f, s, size, phone: size.kind === 'phone', touch: size.touch })
      await atRest(p, '.app, [role="dialog"]')
      await look(p, `Scene ${one.name}`)
    } catch (error) { return `${one.name}: ${String(error).split('\n')[0]}` } finally { await p.context().close() }
    return null
  }
  const again: typeof left = [], next = async () => { for (let one = left.shift(); one; one = left.shift()) if (await walk(one)) again.push(one) }
  await Promise.all([next(), next(), next()])
  for (const one of again) { const why = await walk(one); if (why) missed.push(why) }
  return missed
}

for (const one of inTurn(PARTS, 2)) {
  const { title: name, sizes } = one
  if (!filter('EDGES_ON').test(name)) continue
  test.skipIf(!behaviour)(`nothing touches the edge of its card, and rows stand on one line: ${name}`, async () => {
    const found = new Map<string, Found>()
    const read = async (p: Page, where: string, size: string) => {
      const { near, beside } = await edges(p)
      for (const one of [...near.map((n) => ({ ...n, rule: 'near' as const })), ...beside.map((b) => ({ ...b, rule: 'beside' as const }))]) {
        const key = placeOf(one), was = found.get(key)
        if (was) { if (!was.where.includes(where)) was.where.push(where); if (!was.at.includes(size)) was.at.push(size); if (one.by >= was.by) continue; Object.assign(was, one); continue }
        const kept: Found = { ...one, walk: name, where: [where], at: [size] }
        found.set(key, kept)
        if (!out) continue
        fs.mkdirSync(out, { recursive: true })
        const file = `${name}-${String(++shots).padStart(4, '0')}.png`.replace(/,? /g, '-')
        if (await shoot(p, one, path.join(out, file))) kept.shot = file
      }
      await met.look(p, where)
    }
    const look = async (p: Page, where: string) => {
      const own = p.viewportSize()!
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height })
        await atRest(p, '.app, [role="dialog"]')
        await read(p, where, `${width}`)
      }
      if (await unfolded(p)) {
        await atRest(p, '.app, [role="dialog"]')
        for (const [width, height] of [...sizes].reverse()) {
          await p.setViewportSize({ width, height })
          await atRest(p, '.app, [role="dialog"]')
          await read(p, `${where}, unfolded`, `${width}`)
        }
        await folded(p)
      }
      await p.setViewportSize(own)
      await atRest(p, '.app, [role="dialog"]')
    }
    const missed = await ('scenes' in one ? walkScenes(one.scenes, look) : (async () => {
      const { f, s } = await surfaces(), undress = one.app ? appDress(f) : () => {}
      const all = [...SURFACES, ...STATES].filter((x, i) => one.mine(i) && !(engine === 'webkit' && x.name === 'a talk')), list = one.app && one.screen === 'computer' ? all.filter((x) => !x.browser && x.name !== 'out of reach') : all
      try { return await walkSurfaces(f, s, one.screen, look, undefined, SCREENS[one.screen], list, met.watch) } finally { undress() }
    })())
    walked.add(name)
    const list = [...found.values()]
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${name.replace(/,? /g, '-')}.json`), JSON.stringify({ missed, list }, null, 1)); fs.writeFileSync(path.join(out, 'rules.json'), JSON.stringify(Object.fromEntries(met.rules), null, 1)); fs.writeFileSync(path.join(out, 'classes.json'), JSON.stringify([...met.classes].sort())) }
    expect(list.filter((x) => !meant(x)).map((x) => `${x.where[0]}, ${x.at.join(' and ')} wide: ${placeOf(x)}, by ${x.by}${x.rule === 'beside' ? `, beside ${x.others[0]}` : ''}`)).toEqual([])
    expect(missed, 'not reached, so not read').toEqual([])
  }, 3_600_000)
}

// A rule that met nothing in all these walks is one for a state they do not show, and says so in the list, or it has been cut off.
test.skipIf(!behaviour || inTurn(PARTS, 2).length < PARTS.length || ['EDGES_ON', 'SURFACES', 'SCENES'].some((name) => process.env[name]))('every rule that goes from one part to the next meets something, or is named with its state', () => {
  expect(PARTS.map((one) => one.title).filter((title) => !walked.has(title)), 'walks that did not come to their end').toEqual([])
  const { rules, lines } = cutOff(met, UNSEEN)
  expect(rules, 'met nothing: cut off by a part in between, or for a state to be named in unseen-rules.ts').toEqual([])
  expect(lines, 'named in unseen-rules.ts, and in no sheet any more').toEqual([])
  expect(MEANT.filter(([place]) => !used.has(place)).map(([place]) => String(place)), 'meant so, and nowhere any more').toEqual([])
})

// What finds nothing is green for good: so all three are shown a page with a fault of each kind.
test.skipIf(!behaviour)('words at an edge, a row beside its line and a rule that is cut off are found', async () => {
  const { f } = hub ?? await surfaces(), own = metRules(), p = await f.browser.newPage({ viewport: { width: 400, height: 600 } })
  const sheet = `body { margin: 40px; background: #111; color: #eee; font: 14px/18px sans-serif } p { margin: 0 0 8px }
    .card { width: 300px; margin-bottom: 40px; padding: 12px; border: 1px solid #555; border-radius: 8px; background: #222 } .card > .row { color: #fff }
    .card.bare { padding: 0 } .card.bare > .line { padding: 12px } .late { margin-left: 3px }`
  const page = `<!doctype html><link rel="stylesheet" href="/faults.css"><div class="card"><p class="row">One</p><p class="row">Two</p></div>
    <div class="card bare"><div><p class="line">A part came in between</p></div></div><div class="card"><p class="row">First</p><p class="row late">Second</p><p class="row">Third</p></div>`
  try {
    await own.watch(p)
    await p.route('http://faults.test/**', (r) => r.fulfill(r.request().url().endsWith('.css') ? { contentType: 'text/css', body: sheet } : { contentType: 'text/html', body: page }))
    await p.goto('http://faults.test/')
    await own.look(p, 'a page with faults')
    const { near, beside } = await edges(p)
    expect(near.map((one) => `${one.side} ${one.words} in ${one.card}`)).toEqual(['left A part came in between in div.card.bare'])
    expect(beside.map((one) => `${one.line} ${one.words} by ${one.by}`)).toEqual(['start Second by 3'])
    expect(cutOff(own, [['line', 'its part is on the page: no excuse']]).rules).toEqual(['.card.bare > .line'])
    expect(cutOff(own, [[/\.bare > \.line/, 'never so'], ['gone', 'in no sheet']])).toEqual({ rules: [], lines: ['gone'] })
  } finally { await p.close() }
}, 120_000)
