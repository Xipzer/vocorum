// An avatar on a raised card of rows (members, threads, his own rows, a phone sheet's groups) has
// its own colour in every theme, a visible step off every card colour the theme draws (Discord
// Dark's phone cards and the old avatar colour were the same grey: a bare letter, no circle).
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const FILES = ['styles/01-tokens-base.css', 'theme-discord-dark.css', 'theme-discord-ash.css', 'theme-discord-onyx.css', 'theme-discord-light.css']

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

for (const file of FILES) {
  test(`${file}: the raised avatar stands off every card colour it sets`, () => {
    const css = fs.readFileSync(path.join(dir, file), 'utf8')
    const all = (name: string) => [...css.matchAll(new RegExp(`^\\s*${name}:\\s*(#[0-9a-f]{6});`, 'gim'))].map((m) => m[1]!)
    const raised = all('--avatar-raised')
    expect(raised, '--avatar-raised').toHaveLength(1)
    const cards = all('--group')
    expect(cards.length).toBeGreaterThan(0)
    for (const card of cards) expect(contrast(raised[0]!, card), `${raised[0]} on --group ${card}`).toBeGreaterThanOrEqual(1.2)
  })
}

test('every raised card of rows draws its avatars in the raised colour', () => {
  const css = FILES.slice(1).concat(['styles/49-member-rows-approvals.css', 'styles/13-sheets-menus.css', 'profile.css', 'settings.css', 'threads-panel.css']).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
  for (const card of ['.member-card', '.sheet-layer.phone .sheet-group', '.self-sheet .profile-group', '.settings-phone-group', '.side-panel .thread-group']) {
    const at = css.indexOf(`${card} {`)
    expect(at, card).toBeGreaterThanOrEqual(0)
    expect(css.slice(at, css.indexOf('}', at)), card).toContain('--avatar-bg: var(--avatar-raised)')
  }
})
