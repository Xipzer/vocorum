// The computed-style proof for a stylesheet change that must draw nothing differently (cascade layers,
// one file per component, a deleted restatement). Never part of the normal suite: it runs only with
// STYLE_SNAPSHOT=<dir>. It brings the built app to 93 scenes at 5 sizes (desktop, two tablets, two phones,
// one with an iPhone's safe areas) in Vocorum and Dark, and Light, Ash and Onyx on the desktop and the
// 440 phone (1,319 dumps), and writes one gzip'd JSON per scene, size and theme: every element (portaled
// layers too) under a key of tag.class segments, ALL its computed properties and custom properties,
// those of ::before, ::after, ::marker and ::placeholder, and its box to 0.01px. Before and after:
//   STYLE_SNAPSHOT=<dir A> vitest run tests/style-snapshot.browser.test.ts   (on the build before; FOLD_WEB=<dist> for another)
//   STYLE_SNAPSHOT=<dir B> vitest run tests/style-snapshot.browser.test.ts   (on the build after)
//   node scripts/style-snapshot-diff.mjs <dir A> <dir B> [--out report.md] [--common]   (exit 1 on any difference)
// A full run takes about 22 minutes with 4 hubs (STYLE_WORKERS, 3) and writes 53 MB. While one surface
// is moved, SCENES=, SIZES=, THEMES= (regexes) narrow it to seconds; diff with --common. STYLE_SHOTS=1
// adds pictures, STYLE_COVERAGE=1 coverage.md (rules exercised per stylesheet, largest gaps), and on a
// loaded machine STYLE_MINUTES=<n> with STYLE_RESUME=1 takes a run in parts.
// A clean diff proves every element has the same computed style and box in every state a scene reaches,
// at every size and theme of the matrix. It proves nothing about states no scene reaches (about half the
// rules, coverage.md): hover and press but on the few staged (e.g. .thread-card:hover, where 26-review-pass
// and 27-states disagree, and the hover of a disabled icon button), keyboard focus but one, a joined call,
// recording, uploads, the image editor, the terminal, drag and drop, the iPhone app's keyboard overlay,
// widths outside the five (wide screens), motion (all at rest, reduced motion), ::-webkit-scrollbar,
// ::selection, ::backdrop, frames' insides (Workspace pages), and engines other than Chromium.

import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { transform } from 'esbuild'
import type { Request } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ready, type Fold } from './fold-kit.ts'
import { foldsWithScenes, HELD_BACK, NOW, restOf, SCENES, SIZES, type Scene, type Seed, type Size } from './scenes-kit.ts'

const gzip = promisify(zlib.gzip)
const out = process.env['STYLE_SNAPSHOT'] ? path.resolve(process.env['STYLE_SNAPSHOT']) : null
const on = ready && Boolean(out)
const filter = (name: string) => (process.env[name] ? new RegExp(process.env[name]!) : null)
const [onlyScenes, onlySizes, onlyThemes] = [filter('SCENES'), filter('SIZES'), filter('THEMES')]
const withShots = Boolean(process.env['STYLE_SHOTS'])
const withCoverage = Boolean(process.env['STYLE_COVERAGE'])
// On a loaded machine: STYLE_UNTIL=<epoch ms> starts no scene after that moment and ends cleanly;
// STYLE_RESUME=1 skips every dump the folder already holds. Run again until nothing is left.
const resume = Boolean(process.env['STYLE_RESUME'])
const until = Number(process.env['STYLE_UNTIL'] ?? 0)
// STYLE_MINUTES=<n>: the same, n minutes after the scenes began (a run that waited for the machine first keeps its budget).
const minutes = Number(process.env['STYLE_MINUTES'] ?? 0)
// The real clock: Date is held for the hub.
const realNow = () => performance.timeOrigin + performance.now()

// ---- The matrix ----

// Vocorum (the base sheet) and Dark at every size; Light, Ash and Onyx on the desktop and one phone.
const THEMES = ['vocorum', 'dark', 'light', 'ash', 'onyx']
const EVERYWHERE = new Set(['vocorum', 'dark'])
const ALL_THEMES = new Set(['desktop', 'phone-440'])
const matrix = SIZES.flatMap((size) => THEMES.filter((theme) => EVERYWHERE.has(theme) || ALL_THEMES.has(size.id)).map((theme) => ({ size, theme })))
  .filter(({ size, theme }) => (!onlySizes || onlySizes.test(size.id)) && (!onlyThemes || onlyThemes.test(theme)))

// ---- What is held still ----

// Nothing else is normalised. Each entry: what is changed in the dump, and why it cannot be stable.
const HELD = {
  // The hub listens on a port of its own in every run, and its ids are minted with random bits: an
  // address inside a computed value (a background-image, a mask) names both.
  urls: 'in a value that holds url(): the hub\'s origin is written "hub:" and a run of 15 to 20 digits "ID"',
  // An id from the hub or from React in an element's id or class would make a key of one run only.
  keys: 'in a key: an id or a class that holds four digits in a row, is a field’s random id (SettingsKit.tsx: settings-<Math.random in base 36>), or is one of React\'s (:r1:, «r1», _r_1_), is left out',
  // A picture far from the screen is asked for only when it comes near (loading=lazy), and how near
  // is the engine's own rule: its box would depend on that rule and on the moment.
  pictures: 'loading=lazy is taken off every picture, and the dump waits for them all',
  // Where the pointer rests: a computer's leaves the page, a touch screen's rests in the bottom right
  // corner, and the dump waits until what is hovered is what lies under it (scenes marked `pointer` excepted).
  pointer: 'off the page (computers) or in the bottom right corner (touch); a hover left by the last tap is waited out',
  updates: 'the hub\'s own update check (src/updates.ts) is stopped as each hub starts: a minute in, Updates would name the tree\'s commit and the time of the check',
  // Text replaced before the dump because it cannot be the same twice. Every other age, clock and
  // date is the same by itself: the hub's clock (vi's Date) and each page's Date are held at NOW.
  text: [
    { selector: '.working-for', text: ' · 12m 5s', why: 'how long the agent has worked counts real seconds on performance.now(), which no clock holds (run-clock.ts)' },
  ] as Array<{ selector: string; text: string; why: string }>,
}

// ---- The dump, in the page ----

type Dump = { props: string[]; values: string[]; styles: number[][]; vars: number[][]; elements: unknown[][] }
function dumpPage({ origin, text }: { origin: string; text: Array<{ selector: string; text: string }> }): Dump {
  for (const held of text) for (const el of document.querySelectorAll(held.selector)) el.textContent = held.text
  const VOLATILE = /\d{4,}|^:|«|^_r_|^settings-[a-z\d]{6,}$/
  const SKIP = new Set(['head', 'script', 'style', 'link', 'template', 'noscript'])
  const values: string[] = []
  const valueAt = new Map<string, number>()
  const value = (s: string) => {
    if (s.includes('url(')) s = s.replaceAll(origin, 'hub:').replace(/\d{15,20}/g, 'ID')
    let i = valueAt.get(s)
    if (i === undefined) valueAt.set(s, (i = values.push(s) - 1))
    return i
  }
  // The engine lists the same properties for every element, and after them the element's custom ones.
  const root = getComputedStyle(document.documentElement)
  const props: string[] = []
  for (let i = 0; i < root.length && !root[i]!.startsWith('--'); i++) props.push(root[i]!)
  const styles: number[][] = [], vars: number[][] = []
  const styleAt = new Map<string, number>(), varsAt = new Map<string, number>()
  const read = (cs: CSSStyleDeclaration): [number, number] => {
    if (cs[props.length - 1] !== props[props.length - 1] || (cs.length > props.length && !cs[props.length]!.startsWith('--'))) throw new Error('the engine listed other properties for an element than for the root')
    const style = props.map((name) => value(cs.getPropertyValue(name)))
    const styleKey = style.join()
    let s = styleAt.get(styleKey)
    if (s === undefined) styleAt.set(styleKey, (s = styles.push(style) - 1))
    const own: Array<[string, number]> = []
    for (let i = props.length; i < cs.length; i++) own.push([cs[i]!, value(cs.getPropertyValue(cs[i]!))])
    const listed = own.map((pair) => pair[0] + ':' + pair[1]).join()
    let v = varsAt.get(listed)
    if (v === undefined) {
      // By name: the order the engine lists custom properties in is its own.
      const sorted = own.sort((a, b) => (a[0] < b[0] ? -1 : 1)).flatMap(([name, at]) => [value(name), at])
      const key = sorted.join()
      v = varsAt.get(key)
      if (v === undefined) varsAt.set(key, (v = vars.push(sorted) - 1))
      varsAt.set(listed, v)
    }
    return [s, v]
  }
  const segment = (el: Element) => [el.localName, ...(el.id && !VOLATILE.test(el.id) ? ['#' + el.id] : []), ...[...el.classList].filter((c) => !VOLATILE.test(c)).map((c) => '.' + c)].join('')
  const elements: unknown[][] = []
  const walk = (el: Element, parent: number, name: string) => {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    const round = (n: number) => Math.round(n * 100) / 100
    const row: unknown[] = [parent, name, ...read(cs), round(r.x), round(r.y), round(r.width), round(r.height)]
    const pseudos: unknown[] = []
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo)
      if (ps.content !== 'none') pseudos.push(pseudo, ...read(ps))
    }
    if (cs.display === 'list-item') pseudos.push('::marker', ...read(getComputedStyle(el, '::marker')))
    if ((el.localName === 'input' || el.localName === 'textarea') && el.hasAttribute('placeholder')) pseudos.push('::placeholder', ...read(getComputedStyle(el, '::placeholder')))
    if (pseudos.length) row.push(pseudos)
    const at = elements.push(row) - 1
    const children = [...el.children].filter((c) => !SKIP.has(c.localName))
    const names = children.map(segment)
    const count = new Map<string, number>()
    for (const n of names) count.set(n, (count.get(n) ?? 0) + 1)
    const seen = new Map<string, number>()
    children.forEach((child, i) => {
      const n = names[i]!
      const nth = (seen.get(n) ?? 0) + 1
      seen.set(n, nth)
      walk(child, at, count.get(n)! > 1 ? `${n}:nth(${nth})` : n)
    })
  }
  walk(document.documentElement, -1, 'html')
  return { props, values, styles, vars, elements }
}

// ---- Coverage: which rules of which stylesheet the scenes exercised ----

type Rule = { start: number; end: number; selector: string; within: string }
// The index of the "}" that closes the "{" at `open`, past strings.
function closing(css: string, open: number): number {
  let depth = 0
  for (let i = open; i < css.length; i++) {
    const c = css[i]
    if (c === '"' || c === "'") { for (i++; css[i] !== c; i++) if (css[i] === '\\') i++ }
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
  }
  return css.length - 1
}
// The blocks of a sheet at one depth: [where it starts, its "{", its "}"].
function blocks(css: string, from: number, to: number): Array<[number, number, number]> {
  const found: Array<[number, number, number]> = []
  for (let i = from; i < to; ) {
    const open = css.indexOf('{', i), semi = css.indexOf(';', i)
    if (open < 0 || open >= to) break
    // A statement with no block (@import, @charset).
    if (css[i] === '@' && semi >= 0 && semi < open) { i = semi + 1; continue }
    const close = closing(css, open)
    found.push([i, open, close])
    i = close + 1
  }
  return found
}
// Every style rule of a sheet with the conditions it stands in. @keyframes, @font-face and @property hold none.
function styleRules(css: string, from = 0, to = css.length, within = ''): Rule[] {
  return blocks(css, from, to).flatMap(([start, open, close]): Rule[] => {
    const prelude = css.slice(start, open).trim()
    if (!prelude.startsWith('@')) return [{ start, end: close + 1, selector: prelude, within }]
    return /^@(media|supports|container|layer|scope)\b/.test(prelude) ? styleRules(css, open + 1, close, within ? `${within} ${prelude}` : prelude) : []
  })
}
// The build is one minified sheet with no mark of where a source file begins. Each source file is
// minified alone, the way the build minifies the whole, and its first blocks are looked for in the
// build from where the file before it ended: the files are in stylesheets.ts's order, so each one's
// rules are the stretch from its first block to the next file's.
async function sourceFiles(built: string): Promise<Array<{ file: string; start: number; found: boolean; rules: number }>> {
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)
  const files: Array<{ file: string; start: number; found: boolean; rules: number }> = []
  let expected = 0
  for (const file of listed) {
    const alone = (await transform(fs.readFileSync(path.join(dir, file), 'utf8'), { loader: 'css', minify: true, target: 'es2022' })).code.trim()
    let start = -1, before = 0
    for (const [from, , close] of blocks(alone, 0, alone.length).slice(0, 6)) {
      const at = built.indexOf(alone.slice(from, close + 1), Math.max(0, expected - 200))
      // Only where the file is expected: the same block further on belongs to another file.
      if (at >= 0 && Math.abs(at - before - expected) < 4000) { start = Math.max(0, at - before); break }
      before = close + 1
    }
    files.push({ file, start: start < 0 ? expected : start, found: start >= 0, rules: styleRules(alone).length })
    expected = (start < 0 ? expected : start) + alone.length
  }
  return files
}
// The first selector of a list, past the commas inside :is() and :not().
function firstOf(selectors: string): string {
  for (let i = 0, depth = 0; i < selectors.length; i++) {
    if (selectors[i] === '(' || selectors[i] === '[') depth++
    else if (selectors[i] === ')' || selectors[i] === ']') depth--
    else if (selectors[i] === ',' && depth === 0) return selectors.slice(0, i)
  }
  return selectors
}
async function writeCoverage() {
  // Runs into one folder add up (a full run in halves, SIZES=...): what an earlier one exercised is kept.
  const raw = path.join(out!, 'coverage-used.json')
  const before = fs.existsSync(raw) ? (JSON.parse(fs.readFileSync(raw, 'utf8')) as Record<string, { length: number; used: Array<[number, number]> }>) : {}
  for (const [file, sheet] of covered) {
    const old = before[file.replace(/-[\w-]{8}\.css$/, '.css')]
    if (old?.length === sheet.text.length) for (const [from, to] of old.used) sheet.used.fill(1, from, to)
  }
  const runs = (used: Uint8Array) => { const list: Array<[number, number]> = []; for (let i = 0; i < used.length; i++) if (used[i] && !used[i - 1]) { let j = i; while (used[j]) j++; list.push([i, j]) } return list }
  fs.writeFileSync(raw, JSON.stringify(Object.fromEntries([...covered].map(([file, sheet]) => [file.replace(/-[\w-]{8}\.css$/, '.css'), { length: sheet.text.length, used: runs(sheet.used) }]))))
  const main = [...covered].find(([file]) => /\/assets\/index-[\w-]+\.css$/.test(file))
  if (!main) return
  const [, { text, used }] = main
  const dumped = fs.readdirSync(out!).filter((f) => f.endsWith('.json.gz'))
  const files = await sourceFiles(text)
  const rules = styleRules(text).map((rule) => ({ ...rule, used: used[rule.start + Math.min(2, rule.end - rule.start - 1)] === 1 }))
  const fileOf = (at: number) => { let i = 0; while (i + 1 < files.length && files[i + 1]!.start <= at) i++; return i }
  const per = files.map((f) => ({ ...f, total: 0, used: 0, unused: [] as Array<{ selector: string; within: string; bytes: number }> }))
  for (const rule of rules) {
    const f = per[fileOf(rule.start)]!
    f.total++
    if (rule.used) f.used++
    else f.unused.push({ selector: rule.selector, within: rule.within, bytes: rule.end - rule.start })
  }
  // A group: the rules of one file whose subject (the last compound of the first selector) starts with the same class.
  const groups = new Map<string, { file: string; name: string; rules: number; bytes: number; examples: string[] }>()
  const states = new Map<string, number>(), conditions = new Map<string, number>()
  for (const f of per) for (const rule of f.unused) {
    const first = firstOf(rule.selector)
    const subject = first.replace(/\([^()]*\)/g, '').split(/[\s>+~]+/).at(-1) ?? first
    const name = /\.[\w-]+/.exec(subject)?.[0] ?? /^[a-z][\w-]*/.exec(subject)?.[0] ?? subject
    const key = `${f.file} ${name}`
    const g = groups.get(key) ?? { file: f.file, name, rules: 0, bytes: 0, examples: [] }
    g.rules++
    g.bytes += rule.bytes
    if (g.examples.length < 4) g.examples.push(rule.within ? `${first} (${rule.within})` : first)
    groups.set(key, g)
    for (const state of new Set(rule.selector.match(/:(hover|active|focus-visible|focus-within|focus|disabled|checked|placeholder-shown|empty)\b|\[(disabled|aria-[\w-]+|data-[\w-]+)/g) ?? ['(no state in the selector)'])) states.set(state, (states.get(state) ?? 0) + 1)
    conditions.set(rule.within || '(no condition)', (conditions.get(rule.within || '(no condition)') ?? 0) + 1)
  }
  const largest = [...groups.values()].sort((a, b) => b.rules - a.rules || b.bytes - a.bytes)
  const total = per.reduce((n, f) => n + f.total, 0), usedTotal = per.reduce((n, f) => n + f.used, 0)
  const share = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '')
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `| \`${k}\` | ${v} |`)
  const other = [...covered].filter(([file]) => file !== main[0]).map(([file, sheet]) => { const all = styleRules(sheet.text); return `| ${file.replace(/-[\w-]{8}\.css$/, '.css')} (loaded when its surface opens) | ${all.length} | ${all.filter((r) => sheet.used[r.start + 2] === 1).length} | | |` })
  fs.writeFileSync(path.join(out!, 'coverage.json'), JSON.stringify({ scenes: scenes.map((sc) => sc.name), matrix: matrix.map((m) => `${m.size.id} ${m.theme}`), files: per.map(({ file, found, rules: inSource, total: inBuild, used: exercised, unused }) => ({ file, found, inSource, inBuild, exercised, unused })) }, null, 1))
  fs.writeFileSync(path.join(out!, 'coverage.md'), [
    '# CSS rules the style snapshot exercised',
    '',
    `${new Set(dumped.map((f) => f.split('.')[0])).size} scenes in ${dumped.length} dumps (every dump in this folder). A rule counts as exercised when it matched an element in any of them (Chromium's rule usage, Playwright's CSS coverage); a rule no scene exercised is one a clean diff proves nothing about.`,
    '',
    `How a rule was traced to its file: the build is one minified sheet with no mark of its sources, so each file of stylesheets.ts was minified alone and its first block looked for in the build where the file before it ended (${per.filter((f) => f.found).length} of ${per.length} files found that way; the rest begin where the one before ended). "In the file" counts the style rules of the file minified alone: where it differs from "In the build", the build merged or dropped rules there.`,
    '',
    `**${usedTotal} of ${total} style rules exercised (${share(usedTotal, total)}).** @keyframes, @font-face and @property hold no style rule and are not counted.`,
    '',
    '| Stylesheet | In the file | In the build | Exercised | Not exercised | Share |',
    '|---|---:|---:|---:|---:|---:|',
    ...per.map((f) => `| ${f.file}${f.found ? '' : ' (start estimated)'} | ${f.rules} | ${f.total} | ${f.used} | ${f.total - f.used} | ${share(f.used, f.total)} |`),
    ...other,
    '',
    '## The 30 largest groups no scene exercised',
    '',
    'A group: the rules of one file whose subject starts with the same class. Add a scene for a group to bring it under the proof.',
    '',
    '| # | Group | Stylesheet | Rules | Bytes | For example |',
    '|---:|---|---|---:|---:|---|',
    ...largest.slice(0, 30).map((g, i) => `| ${i + 1} | \`${g.name}\` | ${g.file} | ${g.rules} | ${g.bytes} | ${g.examples.map((e) => `\`${e.replace(/\|/g, '\\|')}\``).join('; ')} |`),
    '',
    '## What the rules no scene exercised wait for',
    '',
    '| State or attribute in the selector | Rules |',
    '|---|---:|',
    ...top(states, 14),
    '',
    '| Condition around the rule | Rules |',
    '|---|---:|',
    ...top(conditions, 14),
    '',
  ].join('\n'))
}

// ---- The run ----

let folds: Array<{ f: Fold; s: Seed }> = []
const free: Array<{ f: Fold; s: Seed }> = []
const waiting: Array<(fold: { f: Fold; s: Seed }) => void> = []
const take = () => (free.length ? Promise.resolve(free.pop()!) : new Promise<{ f: Fold; s: Seed }>((resolve) => waiting.push(resolve)))
const give = (fold: { f: Fold; s: Seed }) => (waiting.length ? waiting.shift()!(fold) : free.push(fold))
const scenes = SCENES.filter((scene) => !onlyScenes || onlyScenes.test(scene.name))
const totals = { dumps: 0, elements: 0, values: 0, bytes: 0, started: 0, left: 0 }
const failed: string[] = []
const mutations = new Map<string, number>()
const covered = new Map<string, { text: string; used: Uint8Array }>()

beforeAll(async () => {
  if (!on) return
  fs.mkdirSync(out!, { recursive: true })
  totals.started = performance.now()
  folds = await foldsWithScenes(Math.max(1, Math.min(Number(process.env['STYLE_WORKERS'] ?? 3), matrix.length)))
  free.push(...folds)
}, 600_000)

afterAll(async () => {
  if (!on) return
  for (const { f } of folds) await f.stop()
  vi.useRealTimers()
  if (withCoverage) await writeCoverage()
  const seconds = Math.round((performance.now() - totals.started) / 1000)
  // One line per run: runs into one folder add up.
  const run = { scenes: scenes.map((s) => s.name), matrix: matrix.map((m) => `${m.size.id} ${m.theme}`), left: totals.left, dumps: totals.dumps, elements: totals.elements, values: totals.values, bytes: totals.bytes, seconds, failed, writes: Object.fromEntries(mutations) }
  const file = path.join(out!, 'summary.json')
  const runs = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: unknown[] }).runs : []
  fs.writeFileSync(file, JSON.stringify({ runs: [...runs, run] }, null, 1))
  console.log(`style snapshot: ${totals.dumps} dumps${totals.left ? ` (${totals.left} left for a resumed run)` : ''}, ${totals.elements} elements, ${totals.values} values, ${(totals.bytes / 1e6).toFixed(1)} MB, ${seconds} s${failed.length ? `, ${failed.length} failed` : ''} -> ${out}`)
})

async function shoot(f: Fold, s: Seed, scene: Scene, size: Size, theme: string): Promise<string | null> {
  const name = `${scene.name}.${size.id}.${theme}`
  const p = await f.page({ width: size.width, height: size.height }, { ...(theme !== 'vocorum' && { theme }), ...scene.storage }, { touch: size.touch, windows: Boolean(scene.windows) })
  // A loaded machine is slow, not wrong: each step waits longer than the kit's ten seconds. A scene
  // that still has not finished in two and a half minutes waits on something that has no limit of
  // its own (a page that does not answer): its window is closed, which ends the wait, and it fails.
  p.setDefaultTimeout(30_000)
  let stuck = false
  const watchdog = setTimeout(() => {
    stuck = true
    void p.screenshot({ path: path.join(out!, `FAILED-${name}.png`), timeout: 5000 }).catch(() => {}).finally(() => void p.context().close().catch(() => {}))
  }, 150_000)
  try {
    const cdp = await p.context().newCDPSession(p)
    if (size.insets) await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { ...size.insets, topMax: size.insets.top, bottomMax: size.insets.bottom } } as never)
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' })
    await p.clock.setFixedTime(NOW)
    if (scene.signedOut) await p.context().clearCookies()
    for (const held of HELD_BACK) await p.route(held, (r) => (r.request().method() === 'GET' ? r.continue() : r.fulfill({ status: 204 })))
    await p.route(() => true, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 204 }) : r.fallback()))
    const busy = new Set<Request>()
    let quietSince = performance.now()
    p.on('request', (r) => {
      const write = `${scene.name}: ${r.method()} ${new URL(r.url()).pathname.replace(/\d{15,20}/g, 'ID')}`
      if (r.method() !== 'GET' && !HELD_BACK.some((held) => held.test(r.url()))) mutations.set(write, (mutations.get(write) ?? 0) + 1)
      if (r.resourceType() !== 'eventsource') busy.add(r)
    })
    const done = (r: Request) => { busy.delete(r); quietSince = performance.now() }
    p.on('requestfinished', done)
    p.on('requestfailed', done)
    if (withCoverage) await p.coverage.startCSSCoverage({ resetOnNavigation: false })
    await scene.run({ p, cdp, f, s, size, phone: size.kind === 'phone', touch: size.touch })
    // A computer's pointer leaves the page. A touch screen keeps a hover where it was last tapped,
    // put back by the engine a moment after the tap or not, and a pointer outside the page does not
    // always take it away: there the pointer rests in the bottom right corner, the same place in
    // every scene, and what is hovered must be what lies under it.
    const rest = size.touch ? { x: size.width - 1, y: size.height - 1 } : null
    const away = async () => {
      await p.mouse.move(rest ? rest.x - 8 : -2, rest ? rest.y - 8 : -2)
      await p.mouse.move(rest?.x ?? -1, rest?.y ?? -1)
    }
    // '' when what is hovered is what lies under the pointer, else the two.
    const unsettled = () => p.evaluate((at) => {
      const name = (el: Element) => el.localName + [...el.classList].slice(0, 2).map((c) => '.' + c).join('')
      const hovered = [...document.querySelectorAll(':hover')]
      const under: Element[] = []
      for (let el = at && document.elementFromPoint(at.x, at.y); el; el = el.parentElement) under.push(el)
      // Over a frame the page itself has nothing hovered: the hover is the frame's document's.
      const whole = hovered.length === under.length || (under[0]?.localName === 'iframe' && hovered.length === 0)
      return whole && hovered.every((el) => under.includes(el)) ? '' : `hovered ${hovered.map(name).join(' ')}; under the pointer ${under.map(name).join(' ')}`
    }, rest)
    // At rest: fonts loaded, nothing asked of the hub for a moment, nothing moving, and the same boxes twice.
    await p.evaluate(() => document.fonts.ready.then(() => undefined))
    if (!scene.pointer) {
      await p.waitForTimeout(300)
      await away()
    }
    let last = '', hover = ''
    for (const limit = performance.now() + 40_000; ;) {
      if (performance.now() > limit) throw new Error(`never came to rest (${busy.size} requests open, ${last}${hover && `, ${hover}`})`)
      if (!scene.pointer && (hover = await unsettled())) { await away(); last = ''; await p.waitForTimeout(120); continue }
      const idle = busy.size === 0 && performance.now() - quietSince > 250
      const rest = await p.evaluate(restOf)
      if (idle && rest === last) break
      last = rest
      await p.waitForTimeout(120)
    }
    const dump = await p.evaluate(dumpPage, { origin: f.origin, text: HELD.text })
    const body = await gzip(JSON.stringify({ v: 1, scene: scene.name, size: size.id, theme, viewport: [size.width, size.height], ...dump }), { level: 9 })
    // Whole or not at all: a run stopped while writing leaves no half file for a resumed run to trust.
    fs.writeFileSync(path.join(out!, `${name}.json.gz.part`), body)
    fs.renameSync(path.join(out!, `${name}.json.gz.part`), path.join(out!, `${name}.json.gz`))
    totals.dumps++
    totals.elements += dump.elements.length
    totals.bytes += body.length
    for (const el of dump.elements) totals.values += 4 + dump.props.length + dump.vars[el[3] as number]!.length / 2 + ((el[8] as unknown[] | undefined) ?? []).reduce<number>((n, x, i, all) => (i % 3 === 1 ? n + dump.props.length + dump.vars[all[i + 1] as number]!.length / 2 : n), 0)
    if (withShots) {
      fs.mkdirSync(path.join(out!, 'shots'), { recursive: true })
      await p.screenshot({ path: path.join(out!, 'shots', `${name}.png`) })
    }
    if (withCoverage) for (const sheet of await p.coverage.stopCSSCoverage()) {
      const file = new URL(sheet.url).pathname
      const entry = covered.get(file) ?? { text: sheet.text ?? '', used: new Uint8Array((sheet.text ?? '').length) }
      for (const range of sheet.ranges) entry.used.fill(1, range.start, range.end)
      covered.set(file, entry)
    }
  } catch (error) {
    if (stuck) return `${name}: still not done after 150 s (${String(error instanceof Error ? error.message : error).split('\n')[0]})`
    if (out) await p.screenshot({ path: path.join(out, `FAILED-${name}.png`) }).catch(() => {})
    return `${name}: ${String(error instanceof Error ? error.message : error).split('\n').slice(0, 2).join(' ')}`
  } finally {
    clearTimeout(watchdog)
    await p.context().close().catch(() => {})
  }
  return null
}

for (const { size, theme } of matrix)
  (on ? test.concurrent : test.skip)(`style snapshot: ${size.id}, ${theme}`, async () => {
    const fold = await take()
    const mine: string[] = []
    try {
      for (const scene of scenes) {
        if (scene.on && !scene.on(size)) continue
        if (resume && fs.existsSync(path.join(out!, `${scene.name}.${size.id}.${theme}.json.gz`))) continue
        if ((until && realNow() > until) || (minutes && performance.now() - totals.started > minutes * 60_000)) { totals.left++; continue }
        const error = await shoot(fold.f, fold.s, scene, size, theme)
        if (error) mine.push(error)
      }
    } finally {
      failed.push(...mine)
      give(fold)
    }
    expect(mine).toEqual([])
  }, 3_600_000)

