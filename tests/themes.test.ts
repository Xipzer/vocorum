// Discord's default themes (Dark as Dark, Ash, Onyx; Light joins when its own values are ready) are
// one token list with a set of values each. A token one theme sets and another doesn't would fall through to Vocorum's own
// value there, so every file holds exactly Dark's tokens; and the text each theme draws must stay
// readable on its own surfaces.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const THEMES = [
  { id: 'dark', file: 'theme-discord-dark.css' },
  { id: 'ash', file: 'theme-discord-ash.css' },
  { id: 'onyx', file: 'theme-discord-onyx.css' },
]

// The custom properties a theme's block sets, in the order written (a name set twice is listed twice).
function declarations(file: string, id: string): [string, string][] {
  const css = fs.readFileSync(path.join(dir, file), 'utf8')
  const start = css.indexOf(`:root[data-theme='${id}'] {`)
  if (start < 0) throw new Error(`${file}: no :root[data-theme='${id}'] block`)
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

const og = declarations('theme-discord-dark.css', 'dark').map(([name]) => name)

test('the stylesheet list ends with the themes, Dark first', () => {
  const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)
  expect(listed.slice(-THEMES.length)).toEqual(THEMES.map((t) => t.file))
})

for (const { id, file } of THEMES) {
  test(`${id}: sets exactly the tokens Dark sets, in Dark's order`, () => {
    const own = declarations(file, id).map(([name]) => name)
    expect(og.filter((name) => !own.includes(name)), 'missing').toEqual([])
    expect(own.filter((name) => !og.includes(name)), 'extra').toEqual([])
    expect(own).toEqual(og)
  })

  test(`${id}: the browser bar takes the frame's colour`, () => {
    const v = values(file, id)
    expect(v.get('--theme-color')).toMatch(/^#[0-9a-f]{6}$/)
    expect(v.get('--theme-color')).toBe(v.get('--bg-0'))
  })

  test(`${id}: text is readable on the chat, and words on the accent`, () => {
    const v = values(file, id)
    for (const [ink, surface] of [['--text', '--bg-2'], ['--text-strong', '--bg-2'], ['--text-muted', '--bg-2'], ['--accent-ink', '--accent']] as const) {
      const ratio = contrast(v.get(ink)!, v.get(surface)!)
      if (ratio === null) continue
      expect(ratio, `${ink} ${v.get(ink)} on ${surface} ${v.get(surface)}`).toBeGreaterThanOrEqual(4.5)
    }
  })
}

// A name written twice in one theme silently loses its first value: the mention pill's tint was
// overwritten by the gold of a message that mentions him, so every pill in a message turned gold.
for (const { id, file } of THEMES) {
  test(`${id}: sets each token once`, () => {
    const names = declarations(file, id).map(([n]) => n)
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
  })
}

test('only Light asks for light native controls', () => {
  const scheme = (file: string) => /^\s*color-scheme:\s*([a-z ]+);/m.exec(fs.readFileSync(path.join(dir, file), 'utf8'))?.[1] ?? null
  expect(THEMES.map((t) => scheme(t.file))).toEqual(THEMES.map((t) => (t.id === 'light' ? 'light' : null)))
  expect(scheme('styles/01-tokens-base.css')).toBe('dark')
})
