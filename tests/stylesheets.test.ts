// The app's stylesheets load from one list in a stated order (web/src/stylesheets.ts): the base
// in web/src/styles (one numbered file per part, in the order they cascade), then surfaces,
// components and themes. A sheet imported from a component would land in the bundle by the
// accident of module order and could lose every tie to the base; a sheet nobody imports is dead
// weight that reads as live. And no rule may make the browser style or restyle the whole page:
// two have, each costing every surface until it was found (see the last test).

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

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

// Rules whose cost is the whole page, whatever they were written for:
// - a selector that begins with ::highlight() gives every element a highlight style to work out,
//   lit or not (settings search, Dec 2026: the main thread a sixth busier, the channel list losing
//   three times the frames when flicked);
// - a selector that ends in a bare tag after a :has() makes the browser restyle every such tag
//   whenever anything under the :has() element changes (the header's search label, Dec 2026:
//   every keystroke restyled every span on the page).
// Name the place: `.settings-layer ::highlight(x)`, `.search-field .search-label`.
test('no rule styles or restyles the whole page', () => {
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
  const wide: string[] = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, prelude] of css.matchAll(/([^{}]+)\{/g)) {
      if (prelude!.trim().startsWith('@')) continue
      for (const selector of split(prelude!)) {
        if (/^\*?::highlight\(/.test(selector)) wide.push(`${file}: ${selector}`)
        if (selector.includes(':has(') && /^[a-z][a-z0-9]*(?![\w-])(?!.*[.#[])/.test(subject(selector))) wide.push(`${file}: ${selector}`)
      }
    }
  }
  expect(wide).toEqual([])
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
// side (mobile audit M6, the channel row's gear). The rules below predate the rule; each needs its
// owner to name the control's touch route (a hold menu, or shown at rest on touch) before it moves.
const HOVER_REVEAL_KNOWN = new Set([
  "agent-board.css: .board-line:hover .board-correct, .board-line:focus-within .board-correct",
  "calm-lists.css: .cm-row:not(.unread):is(:hover, :focus-within, .open)",
  "calm-lists.css: .cm-row.old:is(:hover, :focus-within, .open)",
  "media.css: .media-cell:hover > .image-actions, .media-cell > .image-actions:focus-visible",
  "media.css: .video-attachment:hover .video-expand, .video-expand:focus-visible",
  "running.css: .run-head[data-selecting=false] ~ .run-row:not(:hover,:focus-within) .run-box",
  "running.css: .run-head[data-selecting=true] ~ .run-row .run-pick .st, .run-row:is(:hover,:focus-within) .run-pick .st",
  "running.css: .run-row:is(:hover,:focus-within) .run-tools",
  "running.css: .run-row:is(:hover,:focus-within):has(.run-tools) .ov-age",
  "settings.css: .settings-channel:hover .settings-row-tools, .settings-row-tools:focus-within",
  "styles/02-rail-sidebar.css: .rail-item[data-muted]:not(:hover, :focus-visible, .active) .rail-guild",
  "styles/06-markdown.css: .codeblock:hover .codeblock-copy, .codeblock-copy:focus",
  "styles/15-side-panels.css: .mention-row:is(:hover, :focus-within) .mention-actions",
  "styles/18-columns.css: .col-handle:hover::after",
  "styles/24-metrics-phone.css: .system-light:hover .system-pop, .system-light:focus-visible .system-pop",
  "styles/30-message-rows.css: .ov-item:hover .ov-dismiss, .ov-dismiss:focus-visible",
  "styles/30-message-rows.css: .ov-item:hover .ov-age",
  "styles/31-reactions.css: .message:hover .reaction.add, .reaction.add:focus-visible",
  "styles/37-agent-markdown.css: .codeblock:hover .codeblock-tools, .codeblock-tools[data-failed], .codeblock-tools:focus-within",
  "styles/40-workspace.css: .media-cell:hover .open-in-workspace, .media-cell .open-in-workspace:focus-visible",
  "styles/43-inbox-requests.css: .ov-item:hover .ov-age.title-age",
])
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
      const rule = `${file}: ${selector.replace(/\s+/g, ' ')}`
      if (!HOVER_REVEAL_KNOWN.has(rule)) loose.push(rule)
    }
  }
  expect(loose).toEqual([])
})
