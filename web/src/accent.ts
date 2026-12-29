// The accent colour, apart from the theme and saved on this device: a preset or any colour he
// picks. Nothing chosen: the theme's own (cyan under Vocorum, blurple under Discord's themes). A
// choice sets the accent tokens on <html>, over any theme's sheet; /theme.js does the same before
// the first paint.
//
// Two keys. `accentColour` is this choice, for every theme. `accent` is the older one (cyan or
// pink, picked when the accent was the Vocorum theme's alone): it still means what it meant, pink
// under Vocorum only (the base sheet's data-accent=pink rule, which Discord's themes overrule), so
// a device that once picked a Vocorum accent does not turn cyan or pink under Dark.

import { useShownTheme } from './themes.ts'
import { fromOtherWindow } from './other-window.ts'

/** The presets, in the picker's order. */
export const ACCENT_PRESETS = { blurple: '#5865f2', cyan: '#00d2ff', pink: '#ff2e88', green: '#028546', violet: '#8b5cf6', white: '#f2f3f5' } as const
export type AccentPreset = keyof typeof ACCENT_PRESETS
export const ACCENT_NAMES: Record<AccentPreset, string> = { blurple: 'Blurple', cyan: 'Cyan', pink: 'Pink', green: 'Green', violet: 'Violet', white: 'White' }

const KEY = 'accentColour'
const OLD = 'accent'
const HEX = /^#[0-9a-f]{6}$/
const TOKENS = ['--accent', '--vocorum-accent', '--accent-rgb', '--accent-ink', '--on-accent', '--accent-glyph', '--busy', '--busy-rgb']

/** His choice for every theme: a preset's name, a hex, or null where nothing was chosen. */
export function savedAccent(): string | null {
  const v = localStorage.getItem(KEY)
  return v && (v in ACCENT_PRESETS || HEX.test(v)) ? v : null
}
/** The older Vocorum-only accent: pink, or null (cyan was that theme's own). */
export const oldAccent = (): 'pink' | null => (localStorage.getItem(OLD) === 'pink' ? 'pink' : null)
/** The preset the theme shows when nothing is chosen. */
export const themeAccent = (theme = document.documentElement.dataset['theme'] ?? 'vocorum'): AccentPreset => (theme === 'vocorum' ? (oldAccent() ?? 'cyan') : 'blurple')
export const accentHex = (value: string) => ACCENT_PRESETS[value as AccentPreset] ?? value

/** One accent a picker offers: `value` is what saveAccent takes (a preset's name, or his hex). */
export type AccentChoice = { id: AccentPreset | 'custom'; name: string; hex: string; value: string }
/** The presets, as every picker shows them (Appearance, the /theme card, the user panel's menu, his profile). */
export const ACCENT_SWATCHES: AccentChoice[] = (Object.keys(ACCENT_PRESETS) as AccentPreset[]).map((id) => ({ id, name: ACCENT_NAMES[id], hex: ACCENT_PRESETS[id], value: id }))
/** The presets, then his own colour when he has one: the pickers that cannot edit it still show it. */
export const accentChoices = (saved = savedAccent()): AccentChoice[] =>
  saved && !(saved in ACCENT_PRESETS) ? [...ACCENT_SWATCHES, { id: 'custom', name: 'Custom', hex: saved, value: saved }] : ACCENT_SWATCHES
/** The choice shown as on: his preset, custom for a colour of his own, else the theme's own. */
export const chosenAccent = (saved = savedAccent(), theme?: string): AccentChoice['id'] => (saved === null ? themeAccent(theme) : saved in ACCENT_PRESETS ? (saved as AccentPreset) : 'custom')

export function useChosenAccent(saved: string | null) {
  return chosenAccent(saved, useShownTheme())
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
/** How light the colour is, 0 to 1, as contrast is counted. */
function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** The ink that reads better on the colour: near-black or white, by contrast. */
export function accentInk(hex: string) {
  const l = luminance(hex)
  return (l + 0.05) / 0.053 > 1.05 / (l + 0.05) ? '#0a0a0d' : '#ffffff'
}
/** The send arrow is white on every accent but one so light that white would not be seen. */
const accentGlyph = (hex: string) => (1.05 / (luminance(hex) + 0.05) < 1.5 ? '#0a0a0d' : '#ffffff')

/** A pink he mixed himself: what is pink beside the accent takes another colour, as with the preset. */
export function nearPink(hex: string) {
  const [r, g, b] = channels(hex), most = Math.max(r, g, b), span = most - Math.min(r, g, b)
  if (span < 32) return false
  const hue = 60 * (most === r ? ((g - b) / span + 6) % 6 : most === g ? (b - r) / span + 2 : (r - g) / span + 4)
  return hue >= 290 && hue <= 350
}

function apply() {
  const root = document.documentElement
  const value = savedAccent()
  for (const t of TOKENS) root.style.removeProperty(t)
  delete root.dataset['accentNear']
  if (!value) {
    // The older choice, as it always applied: a sheet rule, which only the Vocorum theme leaves standing.
    if (oldAccent()) root.dataset['accent'] = 'pink'
    else delete root.dataset['accent']
    return
  }
  const hex = accentHex(value)
  const ink = accentInk(hex)
  root.dataset['accent'] = value in ACCENT_PRESETS ? value : 'custom'
  if (nearPink(hex)) root.dataset['accentNear'] = 'pink'
  root.style.setProperty('--accent', hex)
  root.style.setProperty('--vocorum-accent', hex)
  root.style.setProperty('--accent-rgb', channels(hex).join(' '))
  root.style.setProperty('--accent-ink', ink)
  root.style.setProperty('--on-accent', ink)
  root.style.setProperty('--accent-glyph', accentGlyph(hex))
  // Working is pink; with a pink accent it takes the cyan, so the two never read as one.
  if (value === 'pink') {
    root.style.setProperty('--busy', 'var(--cyan)')
    root.style.setProperty('--busy-rgb', '0 210 255')
  }
}

/** A pick, for every theme; null goes back to the theme's own. Either way the older key is spent. */
export function saveAccent(value: string | null) {
  if (value) localStorage.setItem(KEY, value)
  else localStorage.removeItem(KEY)
  localStorage.removeItem(OLD)
  apply()
}

if (typeof document !== 'undefined') apply()
fromOtherWindow([KEY, OLD], apply)
