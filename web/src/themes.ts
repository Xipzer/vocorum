// Themes, saved on this device, named as Discord's row: Vocorum (ours, first in the row), then
// Discord's Light, Ash, Dark and Onyx, and its colour themes. A device with no saved theme shows
// Discord's own default, Dark (DEFAULT_THEME; public/theme.js paints it before the app loads). A theme is a
// `:root[data-theme='<id>']` rule and a colour theme a `:root[data-theme-gradient='<id>']` rule
// (Design writes them from measured tables), and the picker lists what the loaded stylesheets
// hold: a theme whose sheet is not loaded is not offered, so none shows with guessed colours.
// "Same as device" follows the system: Light on a light device, the chosen theme otherwise.
// Dark was once called OG: a stored 'og' is read as 'dark' and rewritten.

import { useSyncExternalStore } from 'react'
import { fits } from './window-fits.ts'
import { fromOtherWindow } from './other-window.ts'

export type Theme = string
export type ThemeInfo = { id: Theme; label: string; chat: string; light: boolean }
export type GradientInfo = { id: string; label: string; swatch: string; base: Theme | null }

// Discord's row order, ours first. A label is the theme's own word. The browser's bar takes the theme's frame, its sheet's
// --theme-color, named here too: a start then knows its theme without a walk through the thousands of rules of the sheets.
const ORDER: Array<{ id: Theme; label: string; bar: string; light?: boolean }> = [
  { id: 'vocorum', label: 'Vocorum', bar: '#060608' },
  { id: 'light', label: 'Light', bar: '#f3f3f4', light: true },
  { id: 'ash', label: 'Ash', bar: '#2c2d32' },
  { id: 'dark', label: 'Dark', bar: '#121214' },
  { id: 'onyx', label: 'Onyx', bar: '#000000' },
]
// Ours is the base sheet, not a data-theme rule: its swatch is named here.
const BUILT_IN: Record<string, Omit<ThemeInfo, 'id' | 'label' | 'light'>> = {
  vocorum: { chat: '#0d0d10' },
}
/** What a device with no saved theme shows: Discord's own default on its desktop and phone apps. */
export const DEFAULT_THEME: Theme = 'dark'
/** Names a theme had before: what was stored or typed under them is the theme they became. */
const ALIAS: Record<string, Theme> = { og: 'dark' }
export const themeId = (name: string | null): string | null => (name ? (ALIAS[name] ?? name) : null)

const THEME_RULE = /^:root\[data-theme=['"]?([a-z0-9-]+)['"]?\]$/
const GRADIENT_RULE = /^:root\[data-theme-gradient=['"]?([a-z0-9-]+)['"]?\]$/
const words = (id: string) => id.replace(/(^|-)([a-z])/g, (_, dash: string, c: string) => (dash ? ' ' : '') + c.toUpperCase())
const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2')

type Found = { themes: Map<string, CSSStyleDeclaration>; gradients: Map<string, CSSStyleDeclaration> }
let found: (Found & { sheets: number }) | null = null
/** What the loaded stylesheets hold; read again when a sheet was added. */
function scan(): Found {
  if (found && found.sheets === document.styleSheets.length) return found
  const themes = new Map<string, CSSStyleDeclaration>()
  const gradients = new Map<string, CSSStyleDeclaration>()
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        for (const selector of rule.selectorText.split(',')) {
          const theme = THEME_RULE.exec(selector.trim())
          // A theme is the rule that sets its colours; others may change a token or two under its name.
          if (theme && !themes.has(theme[1]!) && rule.style.getPropertyValue('--bg-2')) themes.set(theme[1]!, rule.style)
          const gradient = GRADIENT_RULE.exec(selector.trim())
          if (gradient && !gradients.has(gradient[1]!)) gradients.set(gradient[1]!, rule.style)
        }
      } else if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules)
    } catch {
      // A sheet from elsewhere cannot be read: it holds no theme of ours.
    }
  }
  found = { themes, gradients, sheets: document.styleSheets.length }
  return found
}

/** The themes this build can show, in the picker's order. */
export function themes(): ThemeInfo[] {
  const { themes: sheets } = scan()
  return ORDER.filter((t) => t.id === 'vocorum' || sheets.has(t.id)).map((t) => {
    const style = sheets.get(t.id)
    const own = BUILT_IN[t.id]
    return { id: t.id, label: t.label, light: Boolean(t.light), chat: own?.chat ?? style!.getPropertyValue('--bg-2').trim() }
  })
}
/** Discord's colour themes in the app: each a gradient over a base theme. */
export function gradients(): GradientInfo[] {
  return [...scan().gradients].map(([id, style]) => ({
    id,
    label: unquote(style.getPropertyValue('--theme-name')) || words(id),
    swatch: style.getPropertyValue('--theme-gradient').trim(),
    base: themeId(style.getPropertyValue('--theme-base').trim() || null),
  }))
}

const has = (id: string | null): id is string => ORDER.some((t) => t.id === id)
/** The theme he chose (a dark one while "Same as device" is on and the device is light). */
export function savedTheme(): Theme {
  const stored = localStorage.getItem('theme')
  const saved = themeId(stored)
  if (saved !== stored && saved) localStorage.setItem('theme', saved)
  return has(saved) ? saved : DEFAULT_THEME
}
export const sameAsDevice = () => localStorage.getItem('themeAuto') === 'on'
export function savedGradient(): string | null {
  const saved = localStorage.getItem('themeGradient')
  return saved && scan().gradients.has(saved) ? saved : null
}

const lightDevice = () => typeof matchMedia === 'function' && fits('(prefers-color-scheme: light)')
/** The theme on screen now. */
export const shownTheme = (): Theme => (sameAsDevice() && lightDevice() ? 'light' : savedTheme())

// A system appearance change can arrive while any of the pickers is open.
// Publish after applying the new theme, without changing the saved choice.
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => void listeners.delete(notify)
}
export const useShownTheme = () => useSyncExternalStore(subscribe, () => document.documentElement.dataset['theme'] ?? 'vocorum')

// A different preset can keep the same base. Subscribe to the displayed
// name itself so the list also updates while its detail page is open.
export const useThemeLabel = (enabled: boolean) => useSyncExternalStore(subscribe, () => {
  if (!enabled) return undefined
  const { theme = 'vocorum', themeGradient } = document.documentElement.dataset
  const preset = themeGradient && gradients().find(g => g.id === themeGradient)
  if (preset) return preset.label
  const label = ORDER.find(t => t.id === theme)?.label
  return label && sameAsDevice() ? `${label} (device)` : label
})

function show() {
  const root = document.documentElement
  const theme = shownTheme()
  if (theme === 'vocorum') delete root.dataset['theme']
  else root.dataset['theme'] = theme
  const gradient = savedGradient()
  if (gradient) root.dataset['themeGradient'] = gradient
  else delete root.dataset['themeGradient']
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ORDER.find((t) => t.id === theme)!.bar)
  for (const notify of listeners) notify()
}

// A colour theme brings its base theme and leaves "Same as device"; that switch leaves the colour theme. What each put away is kept
// until he chooses a theme himself, so that None, or the switch off again, gives back what he had.
const PUT_AWAY = 'themeBefore', GRADIENT_AWAY = 'themeGradientBefore'
function bringBack() {
  const kept = localStorage.getItem(PUT_AWAY)
  localStorage.removeItem(PUT_AWAY)
  if (kept === null) return
  const [theme, auto] = kept.split(' ')
  if (theme && has(theme)) localStorage.setItem('theme', theme)
  else localStorage.removeItem('theme')
  if (auto) localStorage.setItem('themeAuto', 'on')
}

export function applyTheme(theme: Theme) {
  for (const key of ['themeGradient', PUT_AWAY, GRADIENT_AWAY]) localStorage.removeItem(key)
  // Every choice is saved, Vocorum too: no saved theme means the default, which is not Vocorum.
  localStorage.setItem('theme', theme)
  show()
}
export function setSameAsDevice(on: boolean) {
  if (on) {
    const gradient = localStorage.getItem('themeGradient')
    if (gradient) {
      localStorage.setItem(GRADIENT_AWAY, gradient)
      localStorage.removeItem('themeGradient')
      bringBack()
    }
    localStorage.setItem('themeAuto', 'on')
  } else {
    localStorage.removeItem('themeAuto')
    const gradient = localStorage.getItem(GRADIENT_AWAY)
    if (gradient) return applyGradient(gradient)
  }
  show()
}
/** A colour theme, with the base theme it is drawn over where its sheet names one. */
export function applyGradient(id: string | null) {
  localStorage.removeItem(GRADIENT_AWAY)
  if (id) {
    if (!localStorage.getItem('themeGradient')) localStorage.setItem(PUT_AWAY, `${localStorage.getItem('theme') ?? ''} ${localStorage.getItem('themeAuto') ?? ''}`)
    localStorage.setItem('themeGradient', id)
  } else {
    localStorage.removeItem('themeGradient')
    bringBack()
  }
  const base = id ? gradients().find((g) => g.id === id)?.base : null
  if (base && has(base)) {
    // A preset must keep the base it was made for, even on a device in light mode.
    localStorage.removeItem('themeAuto')
    localStorage.setItem('theme', base)
  }
  show()
}

if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') {
  show()
  if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', show)
  fromOtherWindow(['theme', 'themeAuto', 'themeGradient'], show)
}
