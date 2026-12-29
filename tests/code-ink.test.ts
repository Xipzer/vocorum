import fs from 'node:fs'
import { expect, test } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8')
const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const ratio = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05) }

// Comments and a log's times stood at 2.3 to 4 against the ground of a code block in the four dark themes.
test('every word of code can be read on the ground of a code block, 4.5 to 1, in the themes', () => {
  const faint: string[] = []
  for (const theme of ['light', 'ash', 'dark', 'onyx']) {
    const css = read(`theme-discord-${theme}.css`), ground = /--code-bg: (#[\da-f]{6});/.exec(css)![1]!
    const inks = [...css.matchAll(/--(code-(?!bg|line|tool)[\w-]+): (#[\da-f]{6});/g)]
    expect(inks.length).toBeGreaterThan(5)
    for (const [, name, ink] of inks) if (ratio(ink!, ground) < 4.5) faint.push(`${theme} ${name} ${ratio(ink!, ground).toFixed(1)}`)
  }
  const base = read('styles/01-tokens-base.css')
  if (ratio(/--code-com: (#[\da-f]{6});/.exec(base)![1]!, '#0d0e14') < 4.5) faint.push('vocorum code-com')
  expect(faint).toEqual([])
})
