// The usage report in words: names for what is counted, and its numbers as the Usage page shows them.

import { duration } from '../duration.ts'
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
  return words(surface).replace(/^./, (c) => c.toUpperCase())
}

export const actionName = (action: string) => ACTIONS[action] ?? words(action)

/** Time spent: "<1m", "12m", "1h 45m". */
export const spent = (seconds: number) => (seconds < 30 ? '<1m' : duration(seconds * 1000, 'minute'))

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
