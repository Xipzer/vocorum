// Discord's default themes (Dark, Ash, Onyx, Light) are one token list with a set of values each.
// A token one theme sets and another doesn't would fall through to Vocorum's own value there, so
// every file holds exactly Dark's tokens; and the text each theme draws must stay readable on its
// own surfaces.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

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
/** The list of what is measured: a line each, which says what it stands for. */
const MEASURES = [...read('styles/01-tokens-base.css').matchAll(/^  --measure-([a-z]+): #[0-9a-f]{6}; \/\* .+ \*\/$/gm)].map((m) => m[1]!)

test('a measure stands in one list: with the tokens, in the rules that give it its hue, and by name for the code', () => {
  const sheet = read('styles/68-measures.css')
  // A part that names none of the others is a speed.
  expect([...sheet.matchAll(/^\[data-measure(?:='([a-z]+)')?\] \{ --hue: var\(--measure-([a-z]+)\); \}$/gm)].map((m) => [m[1] ?? 'speed', m[2]])).toEqual(MEASURES.map((name) => [name, name]))
  expect([.../type Measure = (.+)/.exec(read('Measure.tsx'))![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1])).toEqual(MEASURES)
  for (const { file, id } of THEMES) expect(declarations(file, id).flatMap(([token]) => /^--measure-([a-z]+)$/.exec(token)?.[1] ?? []), file).toEqual(MEASURES)
})

// A chart in a page that an agent made (web/workspace-kit, `measure`).
test('what a page in the Workspace measures has the hue it has in the app, in every theme', () => {
  const kit = '../workspace-kit/v3/kit.css', ours = new Map(declarations(kit))
  const hues = (own: Map<string, string>, token: string) => MEASURES.map((name) => own.get(`${token}${name}`) ?? ours.get(`${token}${name}`))
  expect(hues(ours, '--vk-measure-')).toEqual(hues(new Map(declarations('styles/01-tokens-base.css')), '--measure-'))
  for (const { id, file } of THEMES) expect(hues(values(kit, id), '--vk-measure-'), id).toEqual(hues(values(file, id), '--measure-'))
  expect([...read(kit).matchAll(/^\[data-vk-measure='([a-z]+)'\] \{ --vk-hue: var\(--vk-measure-([a-z]+)\); \}$/gm)].map((m) => [m[1], m[2]])).toEqual(MEASURES.map((name) => [name, name]))
  expect([.../const MEASURES = \[(.+)\]/.exec(read('../workspace-kit/v3/kit.js'))![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1])).toEqual(MEASURES)
  // And whoever makes a page can read which there are.
  const told = /\*\*What a series measures\*\*[\s\S]*?\n\n/.exec(read('../workspace-kit/README.md'))![0]
  expect([...told.matchAll(/`([a-z]+)`/g)].map((m) => m[1]).filter((word) => word !== 'measure')).toEqual(MEASURES)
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

for (const { id, name, file } of THEMES) {
  test(`${name}: sets exactly the tokens Dark sets, in Dark's order`, () => {
    const own = declarations(file, id).map(([token]) => token)
    expect(dark.filter((token) => !own.includes(token)), 'missing').toEqual([])
    expect(own.filter((token) => !dark.includes(token)), 'extra').toEqual([])
    expect(own).toEqual(dark)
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

  // styles/68-measures.css: a measure is known by its hue, so each has its own, and amber and red are left to what is wrong.
  test(`${name}: each measure has a cool hue of its own, seen on a card`, () => {
    const v = values(file, id), hues = [...v].filter(([token]) => token.startsWith('--measure-'))
    expect(new Set(hues.map(([, hue]) => hue)).size).toBe(MEASURES.length)
    for (const [token, hue] of hues) {
      expect(contrast(hue, v.get('--group')!)!, `${token} ${hue} on --group ${v.get('--group')}`).toBeGreaterThanOrEqual(3)
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hue.slice(i, i + 2), 16))
      expect(b! / Math.max(r!, g!), `${token} ${hue} is a warm one`).toBeGreaterThan(0.8)
    }
    // What takes the place of a hue is seen as well, and on the track of its bar too, where a breath of it lies.
    const plain = (token: string) => v.get(token)!.replace(/^var\((.+)\)$/, (_, name: string) => v.get(name)!), group = v.get('--group')!
    const track = (hue: string) => `#${[1, 3, 5].map((i) => Math.round(parseInt(group.slice(i, i + 2), 16) * 0.83 + parseInt(hue.slice(i, i + 2), 16) * 0.17).toString(16).padStart(2, '0')).join('')}`
    for (const [token, breath] of [['--warn-icon', '--warn'], ['--danger-icon', '--danger-icon']] as const) expect(contrast(plain(token), track(plain(breath)))!, token).toBeGreaterThanOrEqual(3)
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
