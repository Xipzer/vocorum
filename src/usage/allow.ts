// Usage counting: everything that may be counted, in one list shared by the hub and the app. A row is a day, a device kind, a width bucket, a surface, an action and a
// count. Nothing else is ever stored: no text, no names, no ids, and no time finer than the day.
// No imports here: the hub and the app both read this file.

// Width of the window in CSS px. `phone` is the app's own phone layout (web/src/viewport.ts);
// 2400 and 3200 are where the app adds its wide-screen columns.
export const VIEWPORTS = ['phone', '<1100', '1100-1600', '1600-2400', '2400-3200', '3200+'] as const
export type Viewport = (typeof VIEWPORTS)[number]

export function viewportBucket(width: number, phone: boolean): Viewport {
  if (phone) return 'phone'
  if (width < 1100) return '<1100'
  if (width < 1600) return '1100-1600'
  if (width < 2400) return '1600-2400'
  if (width < 3200) return '2400-3200'
  return '3200+'
}

export const DEVICES = ['phone', 'tablet', 'desktop'] as const
export type Device = (typeof DEVICES)[number]

// Whole pages: opened, and the seconds spent on them. dwell: the window is visible and in front
// (it has the keys). watch: it is visible beside the window being worked in. Never both at once.
export const PAGES = ['inbox', 'thread', 'channel', 'voice-room'] as const
export type PageSurface = (typeof PAGES)[number]
export const PAGE_ACTIONS = ['open', 'dwell', 'watch'] as const

// Side panels, by kind.
export const PANELS = ['search', 'pins', 'members', 'agent', 'threads', 'services', 'inbox', 'agents', 'machines', 'links', 'split', 'look', 'mentions', 'scheduled'] as const
export type PanelKind = (typeof PANELS)[number]

// Settings sections: the user's, the server's and a channel's.
export const SETTINGS_SECTIONS = [
  'account', 'devices', 'notifications', 'appearance', 'accessibility', 'updates', 'privacy',
  'server-overview', 'server-channels', 'server-notifications', 'server-privacy', 'server-roles', 'server-members', 'server-permissions',
  'channel-overview', 'channel-notifications', 'channel-output', 'channel-permissions', 'channel-archive', 'channel-delete',
] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

// What a built-in extension adds to the list: its own surfaces, each with the name the page shows and
// the actions it may carry. Both its halves give the same ones (src/extensions.ts, web/src/extensions.tsx).
export type Surfaces = Readonly<Record<string, { name: string; actions: readonly string[] }>>

// surface -> the actions it may carry.
export const ALLOWED: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ...Object.fromEntries(PAGES.map((p) => [p, PAGE_ACTIONS])),
  ...Object.fromEntries(PANELS.map((k) => [`panel-${k}`, ['open']])),
  // open: by a click or key. open-auto: it came by itself (an agent asked with "Open it" chosen, or with the thread).
  workspace: ['open', 'open-auto', 'close'],
  settings: ['open'],
  ...Object.fromEntries(SETTINGS_SECTIONS.map((s) => [`settings-${s}`, ['open']])),
  composer: ['send'],
  'voice-note': ['send'],
})

export const allowed = (surface: unknown, action: unknown, added: readonly Surfaces[] = []): boolean =>
  typeof surface === 'string' &&
  typeof action === 'string' &&
  ((Object.hasOwn(ALLOWED, surface) && ALLOWED[surface]!.includes(action)) || added.some((more) => Object.hasOwn(more, surface) && more[surface]!.actions.includes(action)))

// The most one row of one post may add. A post covers about a minute: dwell and watch are in seconds.
export const MAX_COUNT = 600
export const MAX_ROWS = 200

// One counted thing in a post from the app: surface, action, width bucket, count. A post
// carries no time: the hub files it under its own day as it arrives.
export type PostedRow = { s: string; a: string; v: string; n: number }
export type Posted = { device: string; rows: PostedRow[] }

// since: the hub's day (YYYY-MM-DD) counting started, or null on a hub that has never counted.
export type UsageState = { on: boolean; since: string | null }

export const RANGES = [7, 14, 30] as const

export type UsageReport = UsageState & {
  days: number
  // How many of those days counting has existed for (at least 1): what "per day" divides by.
  counted: number
  surfaces: Array<{ surface: string; opens: number; dwell: number; watch: number }>
  viewports: Array<{ viewport: string; dwell: number; watch: number }>
  devices: Array<{ device: string; dwell: number; watch: number }>
  actions: Array<{ surface: string; action: string; n: number }>
  total: { opens: number; dwell: number; watch: number; rows: number }
}
