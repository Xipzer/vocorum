// Discord's default themes (Dark, Ash, Onyx, Light) are one token list with a set of values each.
// A token one theme sets and another doesn't would fall through to Vocorum's own value there, so
// every file holds exactly Dark's tokens; and the text each theme draws must stay readable on its
// own surfaces.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { contrast as contrastOf, hex as hexOf, scaleOf, SHEET } from './scale-kit.ts'

const dir = path.resolve(import.meta.dirname, '../web/src')
const THEMES = [
  { id: 'dark', name: 'Dark', file: 'theme-discord-dark.css' },
  { id: 'ash', name: 'Ash', file: 'theme-discord-ash.css' },
  { id: 'onyx', name: 'Onyx', file: 'theme-discord-onyx.css' },
  { id: 'light', name: 'Light', file: 'theme-discord-light.css' },
]

// The custom properties a theme's block sets, in the order written (a name set twice is listed twice).
function declarations(file: string, id?: string): [string, string][] {
  const css = fs.readFileSync(path.join(dir, file), 'utf8')
  const selector = id ? `:root[data-theme='${id}']` : ':root'
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`${file}: no ${selector} block`)
  return [...css.slice(start, css.indexOf('\n}', start)).matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!.trim()])
}
// The value each name ends with: the last one written wins.
const values = (file: string, id: string) => new Map(declarations(file, id))

/** What a theme sets for some devices alone: the query, and the names in the order written. */
const devices = (file: string): Array<[string, string[]]> =>
  [...fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/^@media (.+) \{\n([\s\S]*?)^\}/gm)].map((m) => [m[1]!, [...m[2]!.matchAll(/^ +(--[a-z0-9-]+):/gm)].map((n) => n[1]!)])

// WCAG contrast of two solid colours; null when either is not a six-digit hex (a translucent value).
function luminance(hex: string): number | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return null
  const [r, g, b] = m.slice(1).map((c) => {
    const v = parseInt(c, 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
function contrast(a: string, b: string): number | null {
  const [la, lb] = [luminance(a), luminance(b)]
  if (la === null || lb === null) return null
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const dark = declarations('theme-discord-dark.css', 'dark').map(([name]) => name)

const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
/** What a token is in the app, and on an agent's page: in our own look, then in each theme. */
const inApp = (token: string) => [undefined, ...THEMES].map((t) => new Map(declarations(t?.file ?? 'styles/01-tokens-base.css', t?.id)).get(token))
const onPages = (token: string) => [undefined, ...THEMES].map((t) => new Map(declarations('../workspace-kit/v3/kit.css', t?.id)).get(token))
/** What there is to measure, by its name in code. */
const MEASURES = [.../type Measure = (.+)/.exec(read('Measure.tsx'))![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!)

// styles/68-measures.css: colour says how full something is, the accent how much there was of it, and all else that is measured is white.
test('what fills up towards something bad is named in the sheet, what is counted has the accent, all else that is measured is white, and nothing has a hue of its own', () => {
  const having = (low: string) => new Set(SHEET.split('\n').filter((line) => line.includes(`{ --low: var(${low});`)).flatMap((line) => [...line.matchAll(/\[data-measure='([a-z]+)'\]/g)].map((m) => m[1]!)))
  const scale = having('--level-ok'), accent = having('--accent-mark')
  expect(MEASURES.filter((name) => scale.has(name))).toEqual(['context', 'memory', 'cpu', 'gpu', 'disk', 'session', 'week', 'spend'])
  expect(MEASURES.filter((name) => accent.has(name))).toEqual(['share', 'use'])
  expect(MEASURES.filter((name) => !scale.has(name) && !accent.has(name))).toEqual(['speed', 'first', 'cache'])
  expect([scale.size, accent.size]).toEqual([8, 2])
  for (const file of ['styles/01-tokens-base.css', ...THEMES.map((t) => t.file)]) expect([...read(file).matchAll(/--measure-(?!wide\b)[a-z]+/g)].map(String), file).toEqual([])
})

test('what waits has the same amber on an agent\'s page as in the app', () => {
  expect(onPages('--vk-waiting').map((v) => v?.replace('--vk-', '--'))).toEqual(inApp('--needs-bar'))
})

test('Vocorum supplies the shared quote, control and label colours', () => {
  const base = new Map(declarations('styles/01-tokens-base.css'))
  for (const token of ['--quote-bar', '--radio-ring', '--on-accent', '--on-ok']) {
    expect(base.get(token), token).toBeTruthy()
    expect(dark).toContain(token)
  }
})

// The page's first colour (index.html, the web app's manifest) is the default theme's ground; the
// apps read it from index.html at build time for the colour before the page draws (ground.rs).
test("the page's first colour is the default theme's ground", () => {
  const id = /^export const DEFAULT_THEME: Theme = '([a-z0-9-]+)'$/m.exec(fs.readFileSync(path.join(dir, 'themes.ts'), 'utf8'))![1]!
  const theme = THEMES.find((t) => t.id === id)!
  const ground = values(theme.file, id).get('--theme-color')
  const html = fs.readFileSync(path.resolve(dir, '../index.html'), 'utf8')
  expect(/<meta name="theme-color" content="(#[0-9a-f]{6})" \/>/.exec(html)![1]).toBe(ground)
  const manifest = JSON.parse(fs.readFileSync(path.resolve(dir, '../public/manifest.webmanifest'), 'utf8'))
  expect([manifest.background_color, manifest.theme_color]).toEqual([ground, ground])
})

test('the stylesheet list ends with the themes, Dark first', () => {
  const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)
  expect(listed.slice(-THEMES.length)).toEqual(THEMES.map((t) => t.file))
})

// Discord builds each theme on a few greys and lays one grey over them, thinner or thicker, for cards, fields and
// lines. A colour that is none of these stands out among the rest, or two heights look like one.
const STEPS: Record<string, string[]> = {
  dark: ['#121214', '#1a1a1e', '#202024', '#242429', '#28282d', '#2c2d32', '#2e2e33'],
  ash: ['#2c2d32', '#323339', '#36373e', '#393a41', '#3c3d45', '#3f4048'],
  onyx: ['#000000', '#0a0a0c', '#121214', '#17181b'],
  light: ['#f3f3f4', '#fbfbfb', '#ffffff'],
}
const OVER = [151, 151, 159], THICK = [0, 0.04, 0.08, 0.122, 0.161, 0.2, 0.239, 0.28]
/** Greys that are no ground and no line: what is written or drawn on one. */
const DRAWN = /ink$|text|^--on-|-sub$|placeholder|members-head|quote-bar|^--spine$|scrollbar|radio-ring|ansi|switch-knob|code-com|spoiler/
/** What other things lie on is a step itself; a card, a field or a line is the grey laid over one. */
const GROUND = /^--(bg-\d|sheet|panel-bg|page-bg|menu-bg|list-panel|float-bg|float-well|composer-bg|card-surface)$/
/** Code has a tint of its own in every theme. */
const CODE = /^--code-(bg|line)$/
for (const { id, name, file } of THEMES) test(`${name}: every ground and line it sets is one of its own steps`, () => {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const lay = (from: number[][]) => from.flatMap((c) => THICK.map((a) => c.map((v, i) => v + a * (OVER[i]! - v))))
  const grounds = STEPS[id]!.map(rgb), laid = lay(lay(grounds))
  const off = [...read(file).matchAll(/^\s*(--[a-z0-9-]+): (#[0-9a-f]{6});/gm)].filter(([, token, hex]) => {
    const c = rgb(hex!)
    if (DRAWN.test(token!) || CODE.test(token!) || Math.max(...c) - Math.min(...c) > 16) return false
    return !(GROUND.test(token!) ? grounds : laid).some((step) => step.every((v, i) => Math.abs(v - c[i]!) <= 2.4))
  })
  expect(off.map(([, token, hex]) => `${token} ${hex}`)).toEqual([])
})

// Light's grounds are nearly white, so a sign or a card that was white as well was not there at all.
test('what has a ground of its own is seen on what it stands on, in every theme', () => {
  const STANDS: Array<[what: string, on: string[]]> = [
    ['--start-fill', ['--bg-2']], ['--first-card', ['--bg-1', '--bg-2']], ['--button-fill', ['--settings-bg', '--sheet']],
  ]
  for (const { id, name, file } of THEMES) {
    const own = values(file, id)
    const solid = (token: string): string => { const v = own.get(token)!, to = /^var\((--[a-z0-9-]+)\)$/.exec(v); return to ? solid(to[1]!) : v }
    const over = (of: string, under: string) => {
      const m = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(of)
      return m ? `#${[1, 3, 5].map((at, i) => Math.round(Number(m[i + 1]) * Number(m[4]) + parseInt(under.slice(at, at + 2), 16) * (1 - Number(m[4]))).toString(16).padStart(2, '0')).join('')}` : of
    }
    for (const [what, on] of STANDS) for (const ground of on) expect(contrast(over(solid(what), solid(ground)), solid(ground)), `${name}: ${what} on ${ground}`).toBeGreaterThan(1.04)
  }
})

/** A grey a rule may write itself, by file, with the reason: everything else a rule fills or lines comes from a token. */
const WRITTEN: Record<string, Array<[string, string]>> = {
  'attach-sheet.css': [['#fff', 'the mark on a chosen photo']],
  'composer.css': [['#fff', 'the knob of a slider'], ['#000', 'a press darkens the accent']],
  'image-editor.css': [['#fff', 'the crop, over a picture'], ['rgb(255 255 255', 'its thirds, over a picture']],
  'media.css': [['#000', 'behind a picture or a film'], ['#141414', 'the strip under a picture'], ['rgb(255 255 255', 'the track of a film'], ['rgb(152 152 160', "the line of the strip of new messages, over the accent's own fill"]],
  'profile.css': [['rgb(255 255 255', "a ring over the person's own colour"]],
  'settings.css': [['#fff', 'paper under a code, and a knob'], ['#99aab5', 'a role without a colour']],
  'styles/21-members-presence.css': [['#fff', 'the picture of a sign']],
  'styles/27-states.css': [['#000', 'a press darkens the accent']],
  'styles/29-panel-head-empty-states.css': [['#000', 'a press darkens the green']],
  'styles/34-warnings-inbox-errors.css': [['#000', 'a press darkens the red']],
  'styles/52-accessibility.css': [['#000', 'a press darkens the red']],
  'styles/53-offline-skeleton-gaps.css': [['#e9fff4', 'the light as the hub comes back'], ['rgb(255 255 255', 'the light as the hub comes back']],
  'terminal.css': [['#000', 'a press darkens the red']],
  'voice-note.css': [['#fff', 'the number on a picture']],
  'wait-ring.css': [['#000', 'the red while it waits'], ['#fff', 'the light that runs over it']],
}
test('a rule takes its grounds and lines from the theme, never a grey of its own', () => {
  const files = [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, 'styles')).map((name) => `styles/${name}`)]
    .filter((name) => name.endsWith('.css') && !/theme-discord|colour-themes|01-tokens-base/.test(name))
  const own: string[] = [], used = new Set<string>()
  for (const file of files) for (const [line, prop, value] of read(file).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?<=[{;\s])(background(?:-color)?|border(?:-[a-z]+)*|box-shadow|--[a-z-]+):\s*([^;{}]+)/g)) {
    if (/mask|^--(end|list-ends)$/.test(prop!) || prop === 'border-radius') continue
    // Shades: a shadow, and a veil behind a dialog or under words on a picture.
    let left = value!.replace(/rgb\(0 0 0 \/ (?:calc\([^)]*(?:\([^)]*\))?[^)]*\)|[^)]*)\)/g, '')
    // What stands behind a token's name is for Vocorum's own theme, which sets no such token.
const NAMED = /var\((--[a-z0-9-]+), ((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/
    while (NAMED.test(left)) left = left.replace(NAMED, (_, token: string, or: string) => (dark.includes(token) ? '' : or))
    for (const [grey] of left.matchAll(/#[0-9a-f]{3,8}\b|\bwhite\b|\bblack\b|rgba?\((?=\d)[^/)]*/g)) {
      const hex = grey.startsWith('#') ? (grey.length < 6 ? [...grey.slice(1, 4)].map((c) => parseInt(c + c, 16)) : [1, 3, 5].map((i) => parseInt(grey.slice(i, i + 2), 16))) : /\d/.test(grey) ? grey.match(/\d+/g)!.map(Number) : [0, 0, 0]
      if (Math.max(...hex) - Math.min(...hex) > 28) continue
      const known = WRITTEN[file]?.find(([start]) => grey.startsWith(start))
      if (known) used.add(`${file} ${known[0]}`)
      else own.push(`${file}: ${line!.replace(/\s+/g, ' ').slice(0, 120)}`)
    }
  }
  expect(own).toEqual([])
  expect(Object.entries(WRITTEN).flatMap(([file, list]) => list.map(([start]) => `${file} ${start}`)).filter((one) => !used.has(one)), 'named, but written no longer').toEqual([])
})

for (const { id, name, file } of THEMES) {
  test(`${name}: sets exactly the tokens Dark sets, in Dark's order`, () => {
    const own = declarations(file, id).map(([token]) => token)
    expect(dark.filter((token) => !own.includes(token)), 'missing').toEqual([])
    expect(own.filter((token) => !dark.includes(token)), 'extra').toEqual([])
    expect(own).toEqual(dark)
  })

  // Told in one theme alone, a phone showed a computer's colours in the others.
  test(`${name}: says for a phone and an iPad what Dark says for them`, () => {
    // White under the first screens' cards on a phone: they lie on the frame's grey there.
    const alone = id === 'light' ? ['--first-card'] : []
    const own = devices(file).map(([at, tokens]) => [at, tokens.filter((token) => !alone.includes(token))])
    expect(own).toEqual(devices('theme-discord-dark.css'))
  })

  test(`${name}: the browser bar takes the frame's colour`, () => {
    const v = values(file, id)
    expect(v.get('--theme-color')).toMatch(/^#[0-9a-f]{6}$/)
    expect(v.get('--theme-color')).toBe(v.get('--bg-0'))
  })

  test(`${name}: text is readable on the chat, and words on the accent`, () => {
    const v = values(file, id)
    for (const [ink, surface] of [['--text', '--bg-2'], ['--text-strong', '--bg-2'], ['--text-muted', '--bg-2'], ['--accent-ink', '--accent']] as const) {
      const ratio = contrast(v.get(ink)!, v.get(surface)!)
      if (ratio === null) continue
      expect(ratio, `${ink} ${v.get(ink)} on ${surface} ${v.get(surface)}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  // A step line keeps a colour per kind of step in every theme, each one readable on the chat.
  test(`${name}: each kind of step line is readable on the chat`, () => {
    const v = Object.fromEntries(values(file, id))
    for (const step of ['--step-write', '--step-read', '--step-web', '--step-agent']) {
      const ratio = contrast(v[step]!, v['--bg-2']!)
      expect(ratio, `${step} ${v[step]} on --bg-2 ${v['--bg-2']}`).not.toBeNull()
      expect(ratio!, `${step} ${v[step]} on --bg-2 ${v['--bg-2']}`).toBeGreaterThanOrEqual(4.5)
    }
    expect(new Set(['--step-write', '--step-read', '--step-web', '--step-agent'].map((step) => v[step])).size).toBe(4)
  })

  test(`${name}: a bar is seen at each step of the scale and in white, on its track and on all it lies on`, () => {
    const { at, white, grounds } = scaleOf(file), steps = Array.from({ length: 101 }, (_, i) => at(i / 100))
    for (const { ground, track } of grounds) for (const [what, under] of [['ground', ground], ['track', track]] as const) {
      const weak = [...steps, white].map((c, i) => [contrastOf(c, under), i] as const).sort((a, b) => a[0] - b[0])[0]!
      expect(weak[0], `${weak[1] > 100 ? 'white' : `${weak[1]}%, ${hexOf(steps[weak[1]]!)}`} on the ${what} ${hexOf(under)}`).toBeGreaterThanOrEqual(3)
    }
  })

  // Code colours: readable on the code block, comments aside (Discord draws them quieter).
  test(`${name}: code colours are readable on the code block`, () => {
    const v = Object.fromEntries(values(file, id))
    for (const token of ['--code-kw', '--code-lit', '--code-str', '--code-num', '--code-fn', '--code-type', '--code-prop', '--code-tag', '--code-attr', '--code-add', '--code-del']) {
      const ratio = contrast(v[token]!, v['--code-bg']!)
      expect(ratio, `${token} ${v[token]} on --code-bg ${v['--code-bg']}`).not.toBeNull()
      expect(ratio!, `${token} ${v[token]} on --code-bg ${v['--code-bg']}`).toBeGreaterThanOrEqual(4.5)
    }
  })
}

// A name written twice in one theme silently loses its first value: the mention pill's tint was
// overwritten by the gold of a message that mentions him, so every pill in a message turned gold.
for (const { id, name, file } of THEMES) {
  test(`${name}: sets each token once`, () => {
    const names = declarations(file, id).map(([n]) => n)
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
  })
}

// Discord's --shadow-high, read from its web styles and measured on its message menu, emoji picker and Threads:
// ours was four times as dark beside a menu.
test("what floats casts Discord's shadow in every dark theme, and so does a side panel over the chat", () => {
  const shadow = '0 12px 24px rgb(0 0 0 / 0.24)'
  expect(new Map(declarations('styles/01-tokens-base.css')).get('--shadow-float')).toBe(shadow)
  for (const { id, file } of THEMES.filter((t) => t.id !== 'light')) expect(values(file, id).get('--shadow-float'), id).toBe(shadow)
  // Pages in the Workspace, on the kit's newest version: earlier ones keep drawing as they did.
  const kit = '../workspace-kit/v3/kit.css'
  expect(new Map(declarations(kit)).get('--vk-shadow-float')).toBe(shadow)
  expect(values(kit, 'light').get('--vk-shadow-float')).toBe(values('theme-discord-light.css', 'light').get('--shadow-float'))
  // The split panel scales the same numbers by whether it floats and by the theme: arithmetic cannot scale a token.
  expect(fs.readFileSync(path.join(dir, 'styles/59-wide.css'), 'utf8').replace(/calc\(var\(--panel-floats\) \* (\d+)\)/g, '$1px').replace(/calc\(([\d.]+) \* var\(--shade\)\)/g, '$1')).toContain(`box-shadow: ${shadow};`)
})

test('only Light asks for light native controls', () => {
  const scheme = (file: string) => /^\s*color-scheme:\s*([a-z ]+);/m.exec(fs.readFileSync(path.join(dir, file), 'utf8'))?.[1] ?? null
  expect(THEMES.map((t) => scheme(t.file))).toEqual(THEMES.map((t) => (t.id === 'light' ? 'light' : null)))
  expect(scheme('styles/01-tokens-base.css')).toBe('dark')
})

// A theme's phone block (or any other media block) only sets tokens on its own root: the parts read
// them (24-metrics-phone.css), so no theme carries selectors another theme would have to copy.
for (const { id, file } of THEMES) {
  test(`${id}: its media blocks set only tokens on the theme's root`, () => {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/@media[^{]*\{([\s\S]*?)\n\}/g)) {
      const rules = [...m[1]!.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      for (const [, selector, body] of rules) {
        expect(selector!.trim()).toBe(`:root[data-theme='${id}']`)
        for (const line of body!.split(';').map((l) => l.trim()).filter(Boolean)) expect(line).toMatch(/^--[a-z0-9-]+:/)
      }
    }
  })
}

// Dark's and Onyx's are measured on Discord's iPhone. A card that is hardly another colour than its sheet (Light's was 251 on 255)
// leaves a menu's groups unseen, and one darker than the sheet looks sunk into it.
for (const { id, file } of THEMES) {
  test(`${id}: on a phone and an iPad a card stands out from its sheet, its rule from the card, and its words are readable`, () => {
    const css = fs.readFileSync(path.join(dir, file), 'utf8'), block = /@media \(max-width: 767px\)[^{]*\(min-height: 600px\) \{([\s\S]*?)\n\}/.exec(css)![1]!
    const at = (name: string) => new RegExp(`${name}: (#[0-9a-f]{6});`).exec(block)![1]!, on = values(file, id)
    const [sheet, card, rule] = [at('--sheet'), at('--group'), at('--group-line')]
    expect(contrast(sheet, card)!).toBeGreaterThanOrEqual(id === 'onyx' ? 1.08 : 1.1)
    expect(contrast(card, rule)!).toBeGreaterThanOrEqual(1.1)
    if (id !== 'light') expect(luminance(card)!).toBeGreaterThan(luminance(sheet)!)
    for (const ink of ['--text-strong', '--text', '--text-muted']) expect(contrast(on.get(ink)!, card)!, ink).toBeGreaterThanOrEqual(4.5)
    // The ring of a choice that is still open is seen, and is no louder than that: what is chosen stands out by its fill.
    const ring = /@media \(max-width: 767px\), \(pointer: coarse\) and \(max-height: 599px\) \{[\s\S]*?--radio-ring: (#[0-9a-f]{6});/.exec(css)![1]!
    expect(contrast(ring, card)!, 'the ring of a choice').toBeGreaterThanOrEqual(3)
    expect(contrast(ring, card)!, 'the ring of a choice').toBeLessThan(3.3)
  })
}
