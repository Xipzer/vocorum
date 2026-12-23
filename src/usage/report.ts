// The usage report in words: names for what is counted, and its numbers as the Usage page shows them.

import type { Surfaces } from './allow.ts'

const NAMES: Record<string, string> = {
  inbox: 'Mentions',
  thread: 'Thread',
  channel: 'Channel',
  'voice-room': 'Voice room',
  workspace: 'Workspace',
  settings: 'Settings',
  composer: 'Message box',
  'voice-note': 'Voice note',
  'panel-links': 'Panel: linked sessions',
  'panel-look': 'Panel: preview',
  'panel-mentions': 'Panel: mentions here',
}
const ACTIONS: Record<string, string> = { open: 'opened', 'open-auto': 'opened by itself', close: 'closed', send: 'sent', act: 'used' }

const words = (id: string) => id.replace(/-/g, ' ')

export function surfaceName(surface: string, added: readonly Surfaces[] = []): string {
  const own = added.find((more) => Object.hasOwn(more, surface))
  if (own) return own[surface]!.name
  if (NAMES[surface]) return NAMES[surface]
  if (surface.startsWith('panel-')) return `Panel: ${words(surface.slice(6))}`
  if (surface.startsWith('settings-')) return `Settings: ${words(surface.slice(9))}`
  return surface
}

export const actionName = (action: string) => ACTIONS[action] ?? words(action)

export const minutes = (seconds: number) => Math.round(seconds / 60)

// One decimal under ten, whole numbers above: "0.4", "3.5", "42".
export function perDay(total: number, days: number): string {
  const value = total / Math.max(1, days)
  return value >= 10 ? String(Math.round(value)) : value === 0 ? '0' : value.toFixed(1)
}

export const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)

// since: the hub's day, YYYY-MM-DD.
export function startedText(since: string): string {
  const [year, month, day] = since.split('-').map(Number) as [number, number, number]
  return `Counting started on ${new Date(year, month - 1, day, 12).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`
}

// What the two kinds of minutes mean, in the page's words.
export const MINUTES_NOTE = 'In front: minutes the window was visible and you were working in it. Watched: minutes it was visible while you worked in another window. Nothing counts while it is hidden. If two windows are visible at once, each one counts, so watched can add up to more than the clock.'
