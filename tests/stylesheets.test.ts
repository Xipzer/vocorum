// The app's stylesheets load from one list in a stated order (web/src/stylesheets.ts): the base
// in web/src/styles (one numbered file per part, in the order they cascade), then surfaces,
// components and themes. A sheet imported from a component would land in the bundle by the
// accident of module order and could lose every tie to the base; a sheet nobody imports is dead
// weight that reads as live. And no rule may make the browser style or restyle the whole page:
// two have, each costing every surface until it was found (see the last test).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript-ast'
import { preprocessCSS, resolveConfig, type CSSOptions } from 'vite'
import { expect, test } from 'vitest'
import { keyed } from '../web/keyed-css.ts'
import { ambers } from './ambers-kit.ts'
import { levelsIn, looseHues, writtenLevels } from './level-source-kit.ts'
import { writtenIn, writtenStops } from './stop-source-kit.ts'

const dir = path.resolve(import.meta.dirname, '../web/src')
const under = (folder: string): string[] => fs.readdirSync(path.join(dir, folder), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? under(path.join(folder, e.name)) : [path.join(folder, e.name).split(path.sep).join('/')]))
const files = under('')
const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)

test('every stylesheet under web/src is imported once, from the one list', () => {
  expect([...listed].sort()).toEqual(files.filter((f) => f.endsWith('.css')).sort())
  expect(new Set(listed).size).toBe(listed.length)
  expect(fs.readFileSync(path.join(dir, 'main.tsx'), 'utf8')).toContain("import './stylesheets.ts'")
})

// The one exception: the terminal's screen (terminal-widget.ts) is loaded only when a terminal
// opens, and brings xterm's own sheet with it. Every rule there is scoped to .xterm and carries no
// colour of ours (its colours come from our tokens in code), so its place in the order cannot
// change anything else, and it follows xterm's version instead of a copy we would keep in step.
const LAZY_SHEETS: Record<string, string> = { 'terminal-widget.ts': "import '@xterm/xterm/css/xterm.css'" }

test('no component imports a stylesheet itself', () => {
  const importsCss = (file: string) => {
    let text = fs.readFileSync(path.join(dir, file), 'utf8')
    if (LAZY_SHEETS[file]) text = text.replace(LAZY_SHEETS[file]!, '')
    return /(^|\n)\s*import\s[^\n]*\.css['"]|import\(\s*['"][^'"]+\.css['"]/.test(text)
  }
  expect(files.filter((f) => /\.tsx?$/.test(f) && f !== 'stylesheets.ts').filter(importsCss)).toEqual([])
})

test('the lazy terminal sheet is only reached through a lazy import', () => {
  const eager = files.filter((f) => /\.tsx?$/.test(f) && f !== 'terminal-widget.ts').filter((f) => /^\s*import\s(?!type\s)[^\n]*['"]\.\/terminal-widget(\.ts)?['"]/m.test(fs.readFileSync(path.join(dir, f), 'utf8')))
  expect(eager).toEqual([])
})

test('the base loads first in its numbered order, and the themes last', () => {
  const base = listed.filter((f) => f.startsWith('styles/'))
  expect(base.length).toBeGreaterThan(0)
  // The base is the head of the list: nothing else is imported before or between its files.
  expect(listed.slice(0, base.length)).toEqual(base)
  // Its numbers are the cascade order: 01, 02, 03 and on, with none missing and none twice.
  expect(base.map((f) => Number(/^styles\/(\d\d)-[a-z0-9-]+\.css$/.exec(f)?.[1]))).toEqual(base.map((_, i) => i + 1))
  // The themes are the tail of the list, Dark first: nothing is imported after or between them.
  const themes = listed.filter((f) => f.startsWith('theme-'))
  expect(themes[0]).toBe('theme-discord-dark.css')
  expect(listed.slice(-themes.length)).toEqual(themes)
})

const split = (list: string) => {
  const parts: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) { parts.push(list.slice(from, i)); from = i + 1 }
  }
  return [...parts, list.slice(from)].map((x) => x.trim()).filter(Boolean)
}
// The compound a selector ends in: what follows its last combinator outside brackets.
const subject = (selector: string) => {
  let depth = 0, from = 0
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && /[\s>~+]/.test(c)) from = i + 1
  }
  return selector.slice(from)
}
// Without what it is not: whether a compound names a class, an id or an attribute, or at least an element.
const own = (compound: string) => compound.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')
const bare = (compound: string) => !/[.#[]/.test(own(compound))
const anyElement = (compound: string) => bare(compound) && !/(?:^|[(,\s])[a-z]/.test(own(compound))
// A sibling combinator outside brackets whose left side has no name, or one of the ways of an :is().
const afterAny = (selector: string): boolean => {
  let depth = 0, from = 0
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && /[+~]/.test(c)) { if (bare(selector.slice(from, i).trim())) return true; from = i + 1 }
    else if (depth === 0 && /[\s>]/.test(c) && !/^\s*[+~]/.test(selector.slice(i))) from = i + 1
  }
  return false
}

// Rules whose cost is the whole page, whatever they were written for:
// - a selector that begins with ::highlight() gives every element a highlight style to work out,
//   lit or not (settings search, Dec 2026: the main thread a sixth busier, the channel list losing
//   three times the frames when flicked);
// - a selector that ends in a bare tag after a :has() makes the browser restyle every such tag
//   whenever anything under the :has() element changes (the header's search label, Dec 2026:
//   every keystroke restyled every span on the page). One that ends in * or in :not(…) alone asks
//   every element there is (the tips' line over the message box and the list of Give to my agent, Dec 2026: each took
//   a new message at phone width in Chromium from 0.1 to some 4 ms);
// - a selector that asks what stands after just anything (`* + *`, `tr + tr > *`) and ends in any element: whatever
//   is put in anywhere has everything after it styled again (five such rules of Settings, Agents and Usage: a row that
//   came in above a chat of 90 took Chromium 8 ms, and next to nothing without them).
//   Say `:not(:first-child)`, or name what it ends in.
// - a selector that asks whether anything at all is in a part, at any depth (`:has(*)`): each element that comes or goes, anywhere,
//   is an answer to it, and WebKit goes through the whole page for each (two such rules of Settings: 2.8 ms for every change
//   of the app's page, 0.5 without them). Say `:has(> *)`, which is true for the same parts.
// - a selector that asks of any element at all what stands after it (`:has(+ .toast)`): Chromium asks it of every element of the
//   page, and from then on whatever is put in anywhere has all that stands behind it styled again (one such rule of a panel's
//   note: a picture in one row of a list of 3,000 restyled 3,004 elements, 3 without it).
// Name the place: `.settings-layer ::highlight(x)`, `.search-field .search-label`.
test('no rule styles or restyles the whole page', () => {
  const wide: string[] = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, prelude] of css.matchAll(/([^{}]+)\{/g)) {
      if (prelude!.trim().startsWith('@')) continue
      for (const selector of split(prelude!)) {
        if (/^\*?::highlight\(/.test(selector)) wide.push(`${file}: ${selector}`)
        if (afterAny(selector) && anyElement(subject(selector))) wide.push(`${file}: ${selector}`)
        if (!selector.includes(':has(')) continue
        if (/:has\((?:[^()]*[\s,])?\*\s*[),]/.test(selector.replace(/>\s*\*/g, ''))) wide.push(`${file}: ${selector}`)
        const last = subject(selector)
        if (/:has\(\s*[+~]/.test(last) && anyElement(last.replace(/:has\((?:[^()]|\([^()]*\))*\)/g, ''))) wide.push(`${file}: ${selector}`)
        const named = last.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')
        if (/^[a-z][a-z0-9]*(?![\w-])(?!.*[.#[])/.test(last) || /^(?![a-z])[^.#[]*$/.test(named)) wide.push(`${file}: ${selector}`)
      }
    }
  }
  expect(wide).toEqual([])
})

// A :has() on the page's own root is asked again at whatever comes to or leaves the page, and what hangs on its answer is
// styled anew. Each of them is here with why it costs little; what is about one part hangs on that part.
const ROOT_HAS: Record<string, string> = {
  'html:has(.settings-window)': 'ends in the title bar alone, on a computer (html[data-chrome])',
  'html:has(:is(.settings-scrim, .overlay, .image-editor-layer):not([data-leaving]))': 'ends in the title bar alone, on a computer (html[data-chrome])',
  'body:has(.delete-notices)': 'ends in the notice of a copy alone',
  '.app:has(> .chat > .chat-header)': 'direct children, and ends in the list of members alone',
  '.app:has(> .members-panel[data-column])': "a direct child, and ends in the chat's header alone",
  '.app:has(> .search-panel:not([data-leaves]))': "a direct child, and ends in the header's search alone",
}
test("no :has() hangs on the page's root but the ones here, and none inside a :not()", () => {
  const found = new Set<string>(), inNot: string[] = []
  const end = (css: string, from: number) => { let i = from, depth = 0; do { if (css[i] === '(') depth++; else if (css[i] === ')') depth-- ; i++ } while (depth); return i }
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, prelude] of css.matchAll(/([^{}]+)\{/g)) {
      const root = /(?<![\w.#-])(:root|html|body|\.app)(?![\w-])((?:\[[^\]]*\]|[.#][\w-]+|:(?!has\()[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?)*):has\(/g
      const all = [...prelude!.matchAll(root)]
      for (const m of all) found.add(`${m[1]}:has${prelude!.slice(m.index + m[0].length - 1, end(prelude!, m.index + m[0].length - 1))}`)
      // There WebKit works out every style of the page anew at each menu and sheet: 140 ms in place of 85 for a sheet that opened
      // over 200 rows, and 300 to 500 ms for the emoji on an iPad (Dec 2026). Say the exception as a rule of its own.
      for (const m of prelude!.matchAll(/:not\(/g)) if (new RegExp(root).test(prelude!.slice(m.index, end(prelude!, m.index + 4)))) inNot.push(`${file}: ${prelude!.trim()}`)
    }
  }
  expect(inNot).toEqual([])
  expect([...found].sort()).toEqual(Object.keys(ROOT_HAS).sort())
})

// The app moves at five speeds, named in styles/01-tokens-base.css: thirty one-off times had grown there
// (motion index). A new motion takes one of them. A time that stays its own is listed here
// with why; a loop's round, a wait before a motion and a thing that only waits and is then there (1ms) are not speeds.
test('a motion takes one of the shared speeds', () => {
  const own: Record<string, string> = {
    'last-read.css: last-read 1420ms linear': 'a tint that fades on one clock for every row',
    'last-read.css: 1420ms !important': 'the same, with reduced motion: a tint is not motion',
    'composer.css: rec-rise 500ms ease-out both': "Discord's film",
    'composer.css: translate 300ms cubic-bezier(0.32, 0.72, 0, 1)': 'the recorder, let go of by a finger',
    'composer.css: translate 300ms cubic-bezier(0.32, 0.72, 0, 1), scale 300ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease': 'the recorder, let go of by a finger',
    'send-choices.css: hold-fade 140ms ease-out': "the hold on Send stays as it is, by choice",
    'send-choices.css: scale 120ms': "the hold on Send stays as it is, by choice",
    'send-choices.css: background-color 90ms, scale 120ms cubic-bezier(0.34, 1.56, 0.64, 1)': 'chosen: the hold on Send as it was first',
    'send-choices.css: hold-pop 320ms cubic-bezier(0.34, 1.56, 0.64, 1) both': 'chosen: the hold on Send as it was first',
    'send-way.css: queue-why 900ms var(--ease-out)': 'a flash that points at a line, not a move',
    'styles/31-reactions.css: reaction-refused 500ms': "Discord's own shake, read from its web styles",
    'styles/32-emoji-picker.css: emoji-ring 250ms ease-out both': "Discord's own ring, read from its web styles",
    'styles/03-user-panel.css: you-cog 1100ms linear both': "Discord's film of the cog",
    'styles/36-loading.css: mark-draw 87ms cubic-bezier(0.346, 0.422, 0.664, 0.748) var(--mark-wait, 0s) backwards': 'the loading mark draws itself once: its first arm',
    'styles/36-loading.css: mark-draw-on 306ms cubic-bezier(0.241, 0.729, 0.499, 0.939) calc(var(--mark-wait, 0s) + 67ms) backwards': 'and its second',
    'styles/36-loading.css: 4s': 'how long a picture may stay, not a move',
    'styles/53-offline-skeleton-gaps.css: history-edge-pull 360ms ease-out': 'one bounce that says more is coming',
    'first/first.css: stage-left 1s linear both': 'a countdown: it is a second',
  }
  const loose: string[] = []
  const used = new Set<string>()
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, value] of css.matchAll(/[\s;{](?:transition|animation)(?:-duration)?:\s*([^;}]+)/g)) {
      if (/\binfinite\b/.test(value!)) continue
      // Each motion's first time is its length, the second its wait.
      const timed = value!.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, 'V').replace(/calc\([^)]*\)/g, 'V').split(/,(?![^(]*\))/).some((one) => { const first = one.match(/\bV\b|(?<![\w.])[\d.]+m?s\b/)?.[0]; return !!first && first !== 'V' && parseFloat(first) * (first.endsWith('ms') ? 1 : 1000) > 1 })
      if (!timed) continue
      const at = `${file}: ${value!.trim().replace(/\s+/g, ' ')}`
      if (own[at]) used.add(at)
      else loose.push(at)
    }
  }
  expect(loose).toEqual([])
  expect(Object.keys(own).filter((k) => !used.has(k)), 'no longer there: take it off the list').toEqual([])
})

// The same for a motion a script runs: its time is read from the stylesheet (motionAt, sheetMotion) or
// said here.
test('a motion a script runs takes a shared speed too', () => {
  const own: Record<string, string> = {
    'App.tsx: 600': "how long Discord's Inbox button swells, from its stylesheet",
    'text.ts: 580': "Discord's paging and Jump to present on a computer, 60 fps captures",
    'text.ts: 300': "where a tap sends the list, nine jumps of Discord's iPhone app",
    'sheet-move.ts: 1000': 'a scale a finger moves along, never played',
    'Settings.tsx: Math.max(120, speed.ms * (gone ? 1 - x / w : x / w))': 'Page, over the way that is left',
    'TabPages.tsx: speed.ms && Math.max(120, speed.ms * Math.abs(goal - from))': 'Page, over the way that is left',
    'Media.tsx: 160': "a picture let go of: Discord's is not filmed yet",
    "keyboard.ts: px('--kb-duration') || 250": "the keyboard's own time, told by iOS",
    'first/moves.ts: Math.max(120, TURNS * (rest - v.turn) / 180)': "the loading mark's own turn, over the way that is left",
    'edge.ts: 1000': 'a scale a finger moves along, never played',
    'AttachSheet.tsx: 450': 'how long a photo is held, no motion',
    'CallBubble.tsx: (path.length - 1) * STEP * 1000': 'a spring worked out from how it was thrown',
    'shove.ts: 150': 'with motion reduced the shared speeds are none, and here the one fades as the other comes',
  }
  const found = files.filter((f) => /\.tsx?$/.test(f)).flatMap((file) => {
    const code = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g, '')
    return [...code.matchAll(/\b(?:duration|ms):\s*((?:[^,()}\n]|\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\))+)/g)].map((m) => m[1]!.trim()).filter((v) => /(?<![\w.])\d{2,}/.test(v)).map((v) => `${file}: ${v}`)
  })
  expect(found.filter((at) => !own[at])).toEqual([])
  expect(Object.keys(own).filter((at) => !found.includes(at)), 'no longer there: take it off the list').toEqual([])
})

// How the ways to send come was chosen by hand from two, after it had been changed along with other things: only that choice
// changes it, never a sweep over all curves.
test('the ways to send spring out of the button on the motion chosen for them', () => {
  const css = fs.readFileSync(path.join(dir, 'send-choices.css'), 'utf8')
  for (const rule of [
    '.composer .send[data-holding] { scale: 0.9; transition: scale 120ms; }',
    'transform-origin: calc(100% - 22px) calc(100% + 30px);',
    'animation: hold-pop 320ms cubic-bezier(0.34, 1.56, 0.64, 1) both;',
    'transition: background-color 90ms, scale 120ms cubic-bezier(0.34, 1.56, 0.64, 1);',
    ...[2, 3, 4].map((n) => `.hold-way:nth-last-child(${n}) .hold-way-face { animation-delay: ${40 * (n - 1)}ms; }`),
    '.hold-way[data-over] .hold-way-face { scale: 1.04; }',
    '@keyframes hold-pop { from { opacity: 0; transform: translate(0, 24px) scale(0.3); } }',
  ]) expect(css).toContain(rule)
})

// WebKit on an iPhone, an iPad and a Mac runs a move by itself on a curve of four numbers or one with a name. One made of points,
// linear(…), it leaves to the page: drawn in every other frame there, and standing still while the page is busy.
test('no move is on a curve made of points', () => {
  expect(files.filter((f) => /\.(css|tsx?)$/.test(f) && /\blinear\(/.test(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')))).toEqual([])
})

// Motion that never ends is held still while the window is not in use (styles/52-accessibility.css,
// web/src/still.ts): every endless animation reads --ambient for its play state, after the shorthand
// that would otherwise reset it.
test('every endless animation is held still with the window', () => {
  const loose: string[] = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, body] of css.matchAll(/\{([^{}]*)\}/g)) {
      const at = body!.search(/animation:\s*[^;]*\binfinite\b/)
      if (at < 0) continue
      if (!/animation-play-state:\s*var\(--ambient\b/.test(body!.slice(at))) loose.push(`${file}: ${body!.trim().slice(0, 80)}`)
    }
  }
  expect(loose).toEqual([])
})

// Its round is made a minute long (web/src/still.ts), which the short length that ends every other animation with motion
// reduced no longer reaches: it is there only while motion is not reduced, or a rule of its own takes it away.
test('every endless animation is taken away with motion reduced', () => {
  const css = files.filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n')
  const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, on, body]) => ({ on: on!.split(/,(?![^(]*\))/).map((s) => s.trim().replace(/\s+/g, ' ')), body: body! }))
  const gone = new Set(rules.filter((r) => /animation:\s*none\b/.test(r.body)).flatMap((r) => r.on).flatMap((s) => /^(?::where\(|html)?\[data-motion='reduce'\]\)? (.+)$/.exec(s)?.[1] ?? []))
  const endless = rules.filter((r) => /animation:\s*[^;]*\binfinite\b/.test(r.body)).flatMap((r) => r.on)
  expect(endless.length).toBeGreaterThan(10)
  expect(endless.filter((s) => !/^(:where\()?html:not\(\[data-motion='reduce'\]\)/.test(s) && !gone.has(s))).toEqual([])
})

// The page listens to no animation's rounds (hearNoRounds in still.ts): a handler for them would never be called.
test('nothing asks to hear the rounds of an animation', () => {
  expect(files.filter((f) => /\.tsx?$/.test(f) && f !== 'still.ts' && /animationiteration/i.test(fs.readFileSync(path.join(dir, f), 'utf8')))).toEqual([])
})

// A layer fixed to the window starts at --window-top, the one bound under the desktop app's
// title bar (0 in a browser): pinned to the window's own top it would sit behind the title bar,
// its header and buttons out of reach (the Workspace's full screen, Dec 2026). A rule that pins
// a fixed element's top to 0 (inset: 0 or top: 0) on any class that is fixed somewhere names
// the bound instead.
test('every layer fixed to the window starts under the title bar', () => {
  const rules: Array<{ file: string; selectors: string[]; body: string }> = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, prelude, body] of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) rules.push({ file, selectors: prelude!.split(',').map((s) => s.trim()), body: body! })
  }
  const last = (selector: string) => selector.split(/[\s>~+]+/).at(-1)!
  const classes = (compound: string) => [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!)
  const fixed = new Set(rules.filter((r) => /position:\s*fixed/.test(r.body)).flatMap((r) => r.selectors.flatMap((s) => classes(last(s)))))
  const atTop = rules.filter((r) => /(^|;|\s)(inset:\s*0(px)?\s*;|inset:\s*0(px)?\s*$|top:\s*0(px)?\s*(;|$))/m.test(r.body))
  const wrong = atTop.filter((r) => r.selectors.some((s) => classes(last(s)).some((c) => fixed.has(c)) && !/absolute|sticky/.test(r.body)))
  expect(wrong.map((r) => `${r.file}: ${r.selectors.join(', ')}`)).toEqual([])
})

// A control that hovering brings up is brought up so only where a pointer hovers: under
// `(hover: hover)` (or a fine pointer, or html[data-desktop]). A touch screen keeps its last touch
// as a hover, so a rule outside that leaves the control up after a tap on an iPad or a phone on its
// side (mobile audit M6, the channel row's gear). Its touch route is stated beside it instead: shown
// at rest under `(hover: none)`, on the open row, a tap, or the hold menu.
test('a control that hovering brings up is brought up only where there is hover', () => {
  const loose: string[] = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const stack: string[] = []
    for (const [, before, brace] of css.matchAll(/([^{}]*)([{}])/g)) {
      if (brace === '{') { stack.push(before!.trim()); continue }
      const selector = stack.pop() ?? ''
      if (selector.startsWith('@') || !selector.includes(':hover') || !/(^|[;\s])(display|opacity|visibility)\s*:/.test(before!)) continue
      const media = stack.filter((s) => s.startsWith('@')).join(' ')
      if (/\(hover: hover\)|\(pointer: fine\)/.test(media) || selector.includes('data-desktop')) continue
      loose.push(`${file}: ${selector.replace(/\s+/g, ' ')}`)
    }
  }
  expect(loose).toEqual([])
})

// The same for what hovering paints: a fill, ring or underline. iOS keeps the last tapped element
// under :hover until something else is tapped, so a button that opened a sheet stayed lit after the
// sheet was swiped away (as his own button in the list's bar did). A press, focus or open
// state written beside the hover stays where it is; only the hover moves under `(hover: hover)`.
test('a fill that hovering paints is painted only where there is hover', () => {
  const split = (selector: string) => {
    const out: string[] = []
    let depth = 0, cur = ''
    for (const ch of selector) {
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === ',' && !depth) { out.push(cur.trim()); cur = '' } else cur += ch
    }
    return [...out, cur.trim()]
  }
  const loose: string[] = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const stack: string[] = []
    for (const [, before, brace] of css.matchAll(/([^{}]*)([{}])/g)) {
      if (brace === '{') { stack.push(before!.trim()); continue }
      const selector = stack.pop() ?? ''
      if (selector.startsWith('@') || !selector.includes(':hover')) continue
      const paints = [...before!.matchAll(/(?:^|[;\s])(?:background(?:-color)?|box-shadow|outline|text-decoration)\s*:\s*([^;]*)/g)]
        .some((m) => !/^(none|transparent|0|unset|initial|inherit)\b/.test(m[1]!.trim()))
      if (!paints) continue
      const media = stack.filter((s) => s.startsWith('@')).join(' ')
      if (/\(hover: hover\)|\(pointer: fine\)/.test(media) || selector.includes('data-desktop')) continue
      // `.a, .a:hover`: the same look at rest, so a kept hover changes nothing.
      const parts = split(selector)
      const rest = new Set(parts.filter((s) => !s.includes(':hover')))
      if (parts.filter((s) => s.includes(':hover')).every((s) => rest.has(s.replace(/:hover\b/g, '')))) continue
      loose.push(`${file}: ${selector.replace(/\s+/g, ' ')}`)
    }
  }
  expect(loose).toEqual([])
})

// The switch in Accessibility and the system's setting are one answer (motion.ts). A rule or a
// check that asks the system alone is one the switch does not reach.
test('reduced motion is asked of motion.ts, never of the system', () => {
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  // The kit's viewer runs in a page of its own, which has no motion.ts.
  expect(files.filter((f) => f !== 'motion.ts' && f !== 'kit-viewer.ts' && code(fs.readFileSync(path.join(dir, f), 'utf8')).includes('prefers-reduced-motion'))).toEqual([])
  // A smooth scroll is motion too: it asks motion() (text.ts) for its behaviour.
  expect(files.filter((f) => /behavior: ['"]smooth['"]|scroll-behavior: smooth/.test(code(fs.readFileSync(path.join(dir, f), 'utf8'))))).toEqual([])
})

// The reminder's, the waiting message's and the queue's last question asked for a red only Settings drew, so theirs was grey.
test('a red button is one of two, soft-danger to offer and danger to confirm, drawn the same on every surface', () => {
  const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')
  const others = files.filter((f) => f.endsWith('.tsx')).flatMap((f) => [...read(f).matchAll(/className="button\b[^"]*"/g)]
    .filter(([c]) => /danger|red|destructive/.test(c.replace(/\b(?:soft-)?danger(?![\w-])/g, ''))).map(([c]) => `${f}: ${c}`))
  expect(others).toEqual([])
  const scoped = listed.flatMap((f) => [...read(f).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter(([, rule, body]) => /[\w\]):]\s+\.button\.(?:soft-)?danger/.test(rule!) && /(?:^|[\s;])(?:background|color):/.test(body!)).map(([, rule]) => `${f}: ${rule!.trim()}`))
  expect(scoped).toEqual([])
})

// Three pages drew the same bar in three greys, for a bar need not say what it is of. What a walk reaches is read there (level-kit.ts).
test('what is drawn by a number says what it measures, or has a reason not to', () => {
  expect(writtenLevels(`const at = (x: number) => ({ left: \`\${x}%\` }), arc = <circle strokeDasharray={\`\${x} 100\`} />, loose = <circle strokeDasharray={\`\${x} 100\`} />
    const All = () => <><div className="disk"><i style={{ width: \`\${x}%\` }} /></div>
    <div data-measure="disk"><i style={{ width: \`\${x}%\` }} /><svg>{arc}</svg></div><span className={\`job-track \${on}\`}><i style={{ width: \`\${x}%\` }} /></span><i style={{ width: '40%', left: x }} />
    <i className="mark" style={at(x)} />
    <span role="meter" /></>`, 'x.tsx').map((one) => one.split(' ', 1)[0])).toEqual(['x.tsx:1', 'x.tsx:2', 'x.tsx:4', 'x.tsx:5'])
  expect(levelsIn(dir)).toEqual([])
})

// Colour says how full something is. In a tile, a glow or a word beside the bar it would be said again, and nothing on the page stood out.
test('the colours of the scale are in the drawing alone, and one sheet has them', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hues-'))
  fs.writeFileSync(path.join(folder, 'x.css'), `.page { max-width: var(--measure-wide); } /* color: var(--hue) */ .dial { stroke: var(--hue); } .bar > i { background: var(--hue); } .day { background: var(--dim); }
    .own { background: linear-gradient(90deg, var(--level-ok), var(--level-danger)); } .tile { background: color-mix(in srgb, var(--hue) 14%, transparent); }
    .glow { box-shadow: 0 0 24px var(--hue); } .word { color: var(--level-warn); }`)
  expect(looseHues(folder)).toEqual(['x.css: background: linear-gradient(90deg, var(--level-ok), var(--level-danger))', 'x.css: background: color-mix(in srgb, var(--hue) 14%, transparent)', 'x.css: box-shadow: 0 0 24px var(--hue)', 'x.css: color: var(--level-warn)'])
  fs.rmSync(folder, { recursive: true })
  expect(looseHues(dir)).toEqual([])
})

// Twenty buttons that stop something had six looks. What a walk reaches is read there (stop-kit.ts).
test('what stops or ends something is drawn by StopButton, or by the same two words', () => {
  expect(writtenStops(`<><button className="button" onClick={() => go('Stop')}>Go</button>\n<button aria-label="Stop it" /><PressButton className="button"><Icon name="stop" /></PressButton><button className="link-button soft-danger">End</button>
    <Confirm title="Stop?" action="Stop" /><Confirm title="End?" action="End" danger /><Rows actions={[{ label: 'Stop', run }, { label: 'Stop', danger: true, run }]} /></>`, 'x.tsx').map((one) => one.split(' ', 1)[0])).toEqual(['x.tsx:2', 'x.tsx:2', 'x.tsx:3', 'x.tsx:3'])
  expect(writtenIn(dir)).toEqual([])
})

type Node = { type: string; parent?: Node; selectors?: string[] }
/** Every size a sheet gives to what stands on `on`, by file and line: the class itself, and each that no className has without it. */
const sizesOn = (on: 'button' | 'icon-button', which: string, isSize: (prop: string, value: string, glyph: boolean) => boolean, left?: RegExp) => {
  // What a className can come to.
  const texts = (node: ts.Node): string[] => {
    if (ts.isStringLiteralLike(node)) return [node.text]
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return node.expression ? texts(node.expression) : ['']
    if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)]
    if (ts.isTemplateExpression(node)) return node.templateSpans.reduce((all, span) => all.flatMap((a) => texts(span.expression).map((b) => a + b + span.literal.text)), [node.head.text])
    return ['']
  }
  const words = new Map<string, boolean>()
  const read = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.initializer && node.name.getText() === 'className') for (const text of texts(node.initializer)) {
      const all = text.split(/\s+/).filter(Boolean)
      for (const word of all) words.set(word, (words.get(word) ?? true) && all.includes(on))
    }
    ts.forEachChild(node, read)
  }
  for (const file of files.filter((f) => f.endsWith('.tsx'))) read(ts.createSourceFile(file, fs.readFileSync(path.join(dir, file), 'utf8'), ts.ScriptTarget.Latest, true))
  const isOne = (selector: string): boolean => {
    const last = subject(selector), brackets = /:([a-z-]+)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g
    return !last.includes('::') && ([...last.replace(brackets, '').matchAll(/\.([\w-]+)/g)].some(([, word]) => words.get(word!))
      || [...last.matchAll(brackets)].some(([, kind, list]) => /^(?:is|where)$/.test(kind!) && split(list!).some(isOne)))
  }
  type Plugin = Extract<NonNullable<Exclude<NonNullable<CSSOptions['postcss']>, string>['plugins']>[number], { postcssPlugin: string; OnceExit?: unknown }>
  const over = (node?: Node): Node | undefined => (!node || node.type === 'rule' ? node : over(node.parent))
  const bare = (selector: string) => selector.replace(/[\s>]+svg$/, '')
  const onOne = (rule: Node | undefined, glyph: boolean): boolean => !!rule && rule.selectors!.some((one) => (bare(one) !== one) === glyph && !left?.test(one)
    && (isOne(bare(one)) || (/^&(?!.*::)/.test(subject(bare(one))) && onOne(over(rule.parent), false))))
  return async (css: string, file: string) => {
    const found: string[] = []
    const plugin: Plugin = {
      postcssPlugin: 'sizes',
      OnceExit(root) {
        root.walkDecls((decl) => {
          const rule = over(decl.parent as Node)
          if ([false, true].some((glyph) => isSize(decl.prop, decl.value, glyph) && (decl.prop.startsWith('--') || onOne(rule, glyph)))) found.push(`${file}:${decl.source!.start!.line} ${rule!.selectors!.join(', ')} { ${decl.prop}: ${decl.value} }: ${which}`)
        })
      },
    }
    await preprocessCSS(css, file, await resolveConfig({ configFile: false, css: { postcss: { plugins: [plugin] } } }, 'build'))
    return found
  }
}
const inAll = async (own: ReturnType<typeof sizesOn>, but: string[]) => (await Promise.all(listed.filter((f) => !but.includes(f)).map((f) => own(fs.readFileSync(path.join(dir, f), 'utf8'), f)))).flat()

// A button is 32 tall, and 40 where it stands alone, on every screen and every surface: the buttons' own sheet says so.
// Sixty rules gave one a size of its own, most of them too tall, and every new part brought another.
test('a button has one of two heights, and no part gives it a size of its own', async () => {
  const which = 'leave it out for 32; one that stands alone is 40 in a .modal-footer or with the word "wide"'
  // A height, room over or under the words, the words' size, and the tokens the buttons' sheet takes them from.
  const own = sizesOn('button', which, (prop, value, glyph) => !glyph && (/^(?:min-|max-)?(?:height|block-size)$|^font(?:-size)?$|^--button-(?:h|pad|font)/.test(prop)
    || /^padding(?:-top|-bottom|-block.*)?$/.test(prop) && value.match(/(?:[^\s()]|\((?:[^()]|\([^()]*\))*\))+/g)!.some((one, i) => (i % 2 === 0 || prop !== 'padding') && !/^0(?:px)?$/.test(one))))
  expect(await own('.ws-card {\n  & .ws-card-open { color: red; height: 44px }\n}\n@media print { .row > :is(a, .button):hover { padding: 8px 12px } }', 'x.css'))
    .toEqual([`x.css:2 & .ws-card-open { height: 44px }: ${which}`, `x.css:4 .row > :is(a, .button):hover { padding: 8px 12px }: ${which}`])
  expect(await own('.button > svg, .button::before, .row:has(.button), .row:not(.button) { height: 44px } .button { padding: 0 8px; width: 90px }', 'x.css')).toEqual([])
  expect(await inAll(own, ['styles/01-tokens-base.css', 'styles/07-buttons-containers.css'])).toEqual([])
})

// An icon alone is a button of 32 with a glyph of 20, and a finger's 44 is only its reach: the header's sheet says so,
// 27-states.css where a glyph is larger. A hundred and fifty icons brought a size with them, from 14 to 24.
const ICONS_OF_THEIR_OWN = new RegExp([
  '\\.composer\\b|\\.footer-line\\b|\\.attach-quick\\b', // the message box and its sheet
  '\\.lightbox-bar\\b', // the picture viewer
  '\\.voice-view\\b', // a call
  '\\.icon-button\\.menu\\b|\\.search-panel\\.whole-page > \\.panel-head > \\.panel-back\\b', // the arrow back of a phone's chat, and before an iPad's search field
  '\\.user-panel\\b|#desktop-alerts\\b', // the You bar and the title bar
  '\\.channel-page-acts\\b', // the head of a channel's page
  '\\.category-add\\b|\\.dm-new\\b|\\.share-file\\b|\\.hold-row-quick\\b', // rows lower than 32
  '\\.mark-trigger\\b', // 32 with the border round it
].join('|'))
test('an icon alone is a button of one size, and no part gives it or its glyph another', async () => {
  const which = 'leave it out for 32 with a glyph of 20; --hit: 44px on what it stands in gives it a finger\'s room, a margin takes it away'
  const own = sizesOn('icon-button', which, (prop, _, glyph) => (glyph ? /^(?:min-|max-)?(?:width|height)$/ : /^(?:min-|max-)?(?:width|height|inline-size|block-size)$|^aspect-ratio$|^padding/).test(prop), ICONS_OF_THEIR_OWN)
  expect(await own('.row {\n  & .file-download { width: 44px; margin: 0 }\n}\n.composer .send, .panel-head > .icon-button > svg { height: 22px }', 'x.css'))
    .toEqual([`x.css:2 & .file-download { width: 44px }: ${which}`, `x.css:4 .composer .send, .panel-head > .icon-button > svg { height: 22px }: ${which}`])
  expect(await own('.composer .send, .icon-button::before, .row:has(.icon-button), .icon-button > .count { height: 44px }', 'x.css')).toEqual([])
  expect(await inAll(own, ['styles/04-chat-header.css', 'styles/27-states.css'])).toEqual([])
})
test('no button brings a size in the markup, nor the icon of one that is an icon alone', () => {
  const own = (text: string, file: string) => {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), found: string[] = []
    const read = (node: ts.Node, alone: boolean) => {
      const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
      const said = (name: string) => tag?.attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText() === name)?.getText() ?? ''
      const sized = alone && tag?.tagName.getText() === 'Icon' ? said('size') : /[\s"'`](?:icon-)?button[\s"'`]/.test(said('className')) && /\b(?:height|font|padding)\w*:/i.test(said('style')) ? said('style') : ''
      if (sized) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${sized}`)
      ts.forEachChild(node, (child) => read(child, alone || /\bicon-button\b/.test(said('className'))))
    }
    read(source, false)
    return found
  }
  expect(own('<><button className="icon-button" style={{ width: 24, height: 24 }} onClick={() => go()}>\n<Icon name="close" size={16} /></button><button className="button"><Icon name="plus" size={16} />New</button></>', 'x.tsx'))
    .toEqual(['x.tsx:1 style={{ width: 24, height: 24 }}', 'x.tsx:2 size={16}'])
  expect(files.filter((f) => f.endsWith('.tsx')).flatMap((f) => own(fs.readFileSync(path.join(dir, f), 'utf8'), f))).toEqual([])
})

// Which surface lies over which is stated once, as the --z- tokens in the base sheet, lowest first.
test('every layer over other surfaces has its place in the one order', () => {
  const css = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const loose = listed.flatMap((f) => [...css(f).matchAll(/z-index:\s*(\d+)/g)].filter((m) => Number(m[1]) > 9).map((m) => `${f}: ${m[1]}`))
  expect(loose).toEqual([])
  const order = [...css('styles/01-tokens-base.css').matchAll(/(--z-[\w-]+):\s*(\d+)/g)].map((m) => [m[1]!, Number(m[2])] as const).filter(([, at]) => at > 9)
  expect(order).toEqual([...order].sort((a, b) => a[1] - b[1]))
  expect(new Set(order.map(([, at]) => at)).size).toBe(order.length)
  const all = listed.map(css).join('')
  expect(order.filter(([name]) => !all.includes(`var(${name})`)).map(([name]) => name)).toEqual([])
})

// A name nobody sets draws nothing and fails without a word: Setup and health's error had no tint.
test('every token a sheet reads is set somewhere, or has a fallback', () => {
  const css = listed.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n')
  const code = files.filter((f) => /\.tsx?$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
  const read = new Set([...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]!))
  const set = (name: string) => new RegExp(`${name}\\s*:|@property ${name}\\b`).test(css) || code.includes(name)
  expect([...read].filter((name) => !set(name))).toEqual([])
})

test('every class and attribute a sheet names is given by some part', () => {
  // A part goes and its rules stay, and read as if something still wore them. A name put together on the spot (`tk-${kind}`,
  // `${kind}-panel`) is known by the half that is written.
  const css = listed.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n')
  const code = [...files.filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(dir, f)), path.join(dir, '../index.html')].map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  // Neither a selector (`closest('.card')`) nor the count of what was drawn gives one.
  const words = new Set(code.replace(/\bdrawn\('[\w-]+'\)/g, '').match(/(?<![\w.-])[\w-]+|(?<=dataset\.)\w+/g))
  const dress = [...code.matchAll(/className=\{/g)].map((m) => { let end = m.index + m[0].length, deep = 1; while (deep) { if (code[end] === '{') deep++; if (code[end] === '}') deep--; end++ } return code.slice(m.index, end) }).join('\n')
  const starts = new Set([...dress.matchAll(/([A-Za-z][\w-]*)\$\{/g)].map((m) => m[1]!)), ends = new Set([...code.matchAll(/\}((?:-|[A-Z])[\w-]*)/g)].map((m) => m[1]!))
  const given = (name: string) => words.has(name)
    || [...starts].some((s) => name.startsWith(s) && (s.endsWith('-') || /^\d+$/.test(name.slice(s.length))))
    || [...ends].some((e) => name.endsWith(e) && words.has(name.slice(0, -e.length)))
  const heads = [...css.matchAll(/([^{};]+)\{/g)].map((m) => m[1]!).filter((h) => !h.trim().startsWith('@'))
  const classes = new Set(heads.flatMap((h) => [...h.replace(/\[[^\]]*\]/g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]!)))
  const kept = new Set(heads.flatMap((h) => [...h.matchAll(/\[(data-[\w-]+)/g)].map((m) => m[1]!)))
  expect(classes.size).toBeGreaterThan(1000)
  expect([...classes].filter((c) => !given(c)).map((c) => `.${c}`)).toEqual([])
  expect([...kept].filter((a) => !given(a) && !given(a.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase()))).map((a) => `[${a}]`)).toEqual([])
})

// `.unread` was a part's own class for an hour, the room of a value on its way, and every unread chat, server and direct
// message was drawn as that room: a grey block that breathes.
test('a word that marks many kinds of element is no part\'s own class', () => {
  const marks = new Map<string, Set<string>>(), own = new Map<string, string>()
  const plain = String.raw`(?:::?[\w-]+(?:\([^)]*\))?)*`
  for (const file of listed) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, head] of text.matchAll(/([^{};]+)\{/g)) for (const one of head!.trim().split(/,(?![^(]*\))/)) {
      const alone = new RegExp(String.raw`^(?::where\(.*\)\s+)?\.([\w-]+)${plain}$`).exec(one.trim())
      if (alone) own.set(alone[1]!, `${file}: ${one.trim()}`)
      for (const [, kind, more] of one.matchAll(/\.([\w-]+)((?:\.[\w-]+)+)/g)) for (const word of more!.slice(1).split('.')) marks.set(word, (marks.get(word) ?? new Set()).add(kind!))
    }
  }
  expect(marks.get('unread')!.size).toBeGreaterThan(3)
  expect([...own].filter(([word]) => (marks.get(word)?.size ?? 0) > 3).map(([word, rule]) => `${word} (${rule}) also marks ${[...marks.get(word)!].join(', ')}`)).toEqual([])
})

// The rules of a sheet that name one class and nothing else, by class: they reach every element with that word on it.
const alone = () => {
  const all = new Map<string, Set<string>>()
  for (const file of listed) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, head] of text.matchAll(/([^{};]+)\{/g)) for (const one of head!.trim().split(/,(?![^(]*\))/)) {
      const name = /^(?::where\(.*\)\s+)?\.([\w-]+)(?:::?[\w-]+(?:\([^)]*\))?)*$/.exec(one.trim())?.[1]
      if (name) all.set(name, (all.get(name) ?? new Set()).add(file))
    }
  }
  return all
}

test('a word an element gets only at times is styled with its element, not by itself', () => {
  // `row${unread ? ' unread' : ''}`: such a word says how something is, and the next part may say it too.
  const states = new Set<string>()
  for (const file of files.filter((f) => f.endsWith('.tsx'))) for (const [, words] of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/[?:&|]\s*'\s([a-z][\w -]*)'/g)) for (const word of words!.split(' ')) if (word) states.add(word)
  expect(states.has('unread')).toBe(true)
  // Of one part each, or a kind of its own that another takes on: all looked through. Not to be added to.
  const known = ['category', 'channel', 'dashboard-scrim', 'drop-after', 'drop-before', 'mention-row', 'muted', 'spoiler', 'spoiler-block']
  expect([...alone()].filter(([name]) => states.has(name) && !known.includes(name)).map(([name, sheets]) => `.${name} in ${[...sheets].join(', ')}`)).toEqual([])
})

test('a part takes no class name that another sheet has already', () => {
  // The numbered sheets share theirs. These parts add to them on purpose; a new part finds a name of its own.
  const known = ['author', 'button', 'channel', 'channel-start', 'composer', 'composer-box', 'dm-add', 'embed-card', 'ephemeral', 'file-link', 'footer', 'message', 'message-body', 'message-head', 'meta-line',
    'notice', 'panel-subhead', 'relay', 'sheet', 'subtext', 'text-file-body', 'titlebar-controls', 'update-progress', 'voice-strip-channel']
  // What the system asks for stands over every part, whoever's it is.
  const parts = [...alone()].map(([name, sheets]) => [name, new Set([...sheets].filter((f) => f !== 'contrast.css'))] as const)
  expect(parts.filter(([name, sheets]) => sheets.size > 1 && [...sheets].some((f) => !f.startsWith('styles/')) && !known.includes(name)).map(([name, sheets]) => `.${name} in ${[...sheets].join(', ')}`)).toEqual([])
})

test('the room for the clock at the top of the screen is asked for by one name', () => {
  // --screen-top (01-tokens-base.css). A page corner's roundness (--page-r) is read off the device itself.
  const asks = listed.flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter((line) => line.includes('env(safe-area-inset-top') && !/--(screen-top|page-r):/.test(line)).map((line) => `${file}: ${line.trim()}`))
  expect(asks).toEqual([])
})

test('the room at the foot of a page is asked for by one name', () => {
  // --page-foot, --sheet-foot and --foot-room (01-tokens-base.css). What stands at the end of every surface is read in
  // page-foot.browser.test.ts; written by hand, the next page would have a number of its own again. These keep clear of the home bar in another way.
  const known = [
    // The frame round a whole screen, a drawer or a dialog: what is in it ends above the home bar, and has its own foot.
    '.call-bubble-layer', '.image-editor', '.talk-screen', '.terminal-page', '.workspace-pop.full', '.workspace-pop.wsp-sheet .wsp-body', '.side-panel.dashboard-panel:not(.popout)', '.modal',
    // A bar at the foot, and the emoji that go by under theirs.
    '.footer', '.archived-bar', '.output-bar', '.voice-dock-bar', '.sheet-layer.phone .emoji-picker .emoji-rail', '.attach-sheet.content .emoji-drawer .emoji-rail',
    '.attach-sheet.content .emoji-drawer .emoji-scroll', ".attach-sheet.content[data-height='full'] .emoji-drawer .emoji-scroll",
    // A word that passes.
    '.side-panel > .cm-toast',
  ]
  const asks = listed.flatMap((file) => [...fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)/g)]
    .filter(([, , rule]) => rule!.split(';').some((line) => /^\s*(padding|margin)/.test(line) && line.includes('env(safe-area-inset-bottom'))).map(([, name]) => name!.trim().replace(/\s+/g, ' ')))
  expect(asks.filter((name) => !known.includes(name)), 'a foot written by hand').toEqual([])
  expect(known.filter((name) => !asks.includes(name)), 'named here, and written by hand no more').toEqual([])
})

test('a place counted from the end names the elements it counts', () => {
  // Without a tag or a class of its own, `:nth-last-child(2)` is asked of every element of the app, wherever its rule means it,
  // and WebKit then styles all rows of a chat again for each message that comes: a third more work with 480 rows.
  const bare = listed.flatMap((file) => [...fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[\s>+~,(])\*?:nth-last-(?:child|of-type)[^{;]*\{/gm)].map((m) => `${file}: ${m[0].trim()}`))
  expect(bare).toEqual([])
})

test('a height of the keyboard is known only to what asks for it', () => {
  // Written at each of its moves. One that is inherited has every element under it styled again: on the root the whole
  // page, 190 to 250 ms of its time on an iPhone, before the message box could set off. How long the keyboard takes and
  // by which curve are the same at every move, and are inherited.
  const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
  const app = fs.readFileSync(path.resolve(dir, '../../apps/desktop/src-tauri/photos/ios/Sources/Keyboard.swift'), 'utf8')
  const passed = [...read('pass-down.ts').matchAll(/'(--kb-[\w-]+)'/g)]
  const written = [app, ...files.filter((f) => /\.tsx?$/.test(f)).map(read)].flatMap((text) => [...text.matchAll(/setProperty\(\s*'(--kb-[\w-]+)'/g)])
  const alone = new Set(listed.flatMap((f) => [...read(f).matchAll(/@property\s+(--kb-[\w-]+)\s*\{[^}]*inherits:\s*false/g)].map((m) => m[1]!)))
  const names = new Set([...written, ...passed].map((m) => m[1]!).filter((name) => !['--kb-duration', '--kb-curve'].includes(name)))
  expect(names.size).toBeGreaterThan(2)
  expect([...names].filter((name) => !alone.has(name))).toEqual([])
})

test('figures of one width are for numbers, never for words that run on', () => {
  // A Mac draws every space of such a line a sixth of a pixel wider than it measures it. After twenty words the last space
  // is gone and what follows, a name or a number of its own look, stands over the last letter.
  const known = ['.num', '.sem-num', '.timestamp-mention', '.md-table .num', '.channel .meta', '.voice-time, .voice-speed', '.pdf-pager .num', '.recording-label .num',
    '.login-head > .retry-status', '.search-tab-room > span', '.attach-length', '.cm-time', '.cm-count', '.upload-retry-in', '.command-receipt small', '.wait-badge', '.colour-hex input']
  const uses = listed.flatMap((file) => [...fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*tabular-nums/g)].map((m) => m[1]!.trim().replace(/\s+/g, ' ')))
  expect(uses.filter((rule) => !known.includes(rule) && !rule.endsWith('> .row-time'))).toEqual([])
})

// They are all white, as in Discord: colour stands on the pages, not on the way to them. The open page's alone has the accent's.
test('no sign in the list of Settings has a colour of its own but the open page’s', () => {
  const rules = [...fs.readFileSync(path.join(dir, 'settings.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const own = rules.filter(([, of, says]) => /\.settings-(nav-item|phone-row)\b/.test(of!) && /data-icon|nth-|aria-current/.test(of!) && /svg/.test(of!) && /(^|[\s;])(color|fill|stroke|opacity):/.test(says!))
  expect(own.map(([, of]) => of!.trim())).toEqual([".settings-nav-item[aria-current='page']:not(.red) > svg:first-child"])
})

// Backup, Setup and health and Updates each had a map of their own, or none, and the same tick was then another green.
test('how something stands has one sign and one colour on every page of Settings that says it', () => {
  const said = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
  const pages = ['SettingsBackup.tsx', 'SettingsHealth.tsx', 'HubUpdate.tsx', 'MoveFromDiscord.tsx']
  expect(pages.filter((file) => !/<StateSign |state=\{stands\(/.test(said(file)))).toEqual([])
  // None names a sign of the map itself, but for a server on its way over, whose sign says which part of it stands so, and
  // the arrow of an update, which is its button too.
  const map = said('state-sign.tsx'), signs = [...map.slice(map.indexOf('STATE_SIGNS'), map.indexOf('as const')).matchAll(/\['([\w-]+)', '/g)].map((m) => m[1]!).filter((sign) => sign !== 'download')
  expect(signs).toContain('tick')
  expect(pages.filter((file) => file !== 'MoveFromDiscord.tsx').flatMap((file) => signs.filter((sign) => new RegExp(`name=(\\{[^}]*)?["']${sign}["']|\\['${sign}'`).test(said(file))).map((sign) => `${sign} in ${file}`))).toEqual([])
  // And no sheet gives them another colour.
  const rules = listed.flatMap((file) => [...said(file).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)])
  const coloured = rules.filter(([, of, says]) => /(^|[\s;])(color|fill|stroke):/.test(says!) && (/\.state-sign/.test(of!) || (/\.(settings-health-row|update-state|settings-item)\b/.test(of!) && /svg/.test(of!))))
  expect(coloured.map(([, of]) => of!.trim()).sort()).toEqual(['.state-sign.danger', '.state-sign.info', '.state-sign.ok', '.state-sign.warn'])
})

// It was white in Devices, and in Updates, in a notice and in docked chats each page gave it a grey of its own.
test('the sign of a device is drawn in one place, in one colour', () => {
  const said = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
  // Its name alone goes further, into a menu or a button.
  expect(files.filter((file) => file.endsWith('.tsx') && /<Icon\s[^>]*name=\{deviceIcon\(/.test(said(file)))).toEqual(['device-sign.tsx'])
  const rules = listed.flatMap((file) => [...said(file).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)])
  expect(rules.filter(([, of, says]) => /\.device-sign(?!\))/.test(of!) && /(^|[\s;])(color|fill|stroke|opacity):/.test(says!)).map(([, of]) => of!.trim())).toEqual(['.device-sign'])
})

// The pale amber is lost on a light card, and that of words is brown there: what is thin and warns, a dot, a line or a bar, is
// drawn in --warn-icon.
test('no words are in the pale amber, and nothing thin is drawn in it or in that of words', () => {
  const { words, drawn } = ambers(dir)
  expect(words).toEqual([])
  expect(drawn).toEqual([
    'empty.css: .lit-icon > i:nth-of-type(2)', // a sparkle, no warning
    'logs.css: .log-row[data-hit] mark', // the word that was searched, dark on it
    'profile.css: .chip-dot.idle', // away, in Discord's yellow
    'styles/21-members-presence.css: .presence.idle, .status-icon.idle, .system-light.green.idle > i',
    "styles/32-emoji-picker.css: :where(html:not([data-motion='reduce'])) .emoji-cell[data-ring]::after", // Discord's ring round a new favourite
    'styles/50-narrow-header-admin.css: .rail-item.admin.active .rail-guild:not(.has-icon)', // the Admin server's sign
  ])
})

// Rows reach into the gap between them with a ::before or an ::after (52-accessibility.css). What is drawn with the same one is
// placed as the reach is: the count at the end of a row in Settings stood over the row's corner. The row's other one is free.
test('what a row reaches with is not what it draws with', () => {
  const rules = listed.flatMap((file) => [...fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .flatMap(([, of, says]) => split(of!).flatMap(keyed).map((one) => ({ file, one, says: says! }))))
  /** `.service-agent::after`: the class of what a selector ends in, and which of the two it is. */
  const part = (one: string) => {
    const [, row, of] = /^(.*)(::before|::after)$/s.exec(one) ?? []
    const name = row && /\.[\w-]+/.exec(own(subject(row.replace(/:where\((.*)\)$/s, '$1'))))
    return name ? `${name[0]}${of}` : ''
  }
  const reaches = new Set(rules.filter(({ says }) => /var\(--row-(reach|strip)\b/.test(says)).map(({ one }) => part(one)).filter(Boolean))
  expect(reaches.size).toBeGreaterThan(12)
  // None of these is a reach at the same time: a row in a tree has a child for it, a server gives it up for the line where
  // another lands, and the people on a card stand in no panel.
  const apart = /\.tree\b|\[data-drop|\.member-card/
  const draws = rules.filter(({ one, says }) => reaches.has(part(one)) && !apart.test(one) && /(^|[\s;])(content:(?!\s*(''|none))|(background|border(?!-radius)|outline|box-shadow)[\w-]*:)/.test(says))
  expect(draws.map(({ file, one }) => `${file}: ${one}`)).toEqual([])
})
