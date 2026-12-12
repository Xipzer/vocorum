// Plain text for places that cannot render markdown: session titles, reply
// previews, sheet headers. Mentions become names, markdown marks go away.

import type { Component, Message } from './api.ts'

// Only the first PLAIN_MAX characters are read, as the hub does: every use is a line or a
// snippet, and the mark patterns take the square of the length on a long run of * or _.
const PLAIN_MAX = 16_000
export function plain(text: string, userName: (id: string) => string | null = () => null, channelName: (id: string) => string | null = () => null): string {
  return text
    .slice(0, PLAIN_MAX)
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${userName(id) ?? 'someone'}`)
    .replace(/<#(\d+)>/g, (_, id: string) => `#${channelName(id) ?? 'channel'}`)
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/<t:(-?\d+)(?::\w)?>/g, (_, s: string) => formatted(new Date(Number(s) * 1000), 'stamp'))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]\n]+)\]\(<?https?:\/\/[^\s)>]+>?\)/g, '$1')
    .replace(/^\s{0,3}(#{1,3}|-#|>{1,3})\s+/gm, '')
    // List items keep their marker, the number typed or a bullet, and run on with " · ".
    .replace(/^[ \t]*(?:(\d+)\.|[-*])[ \t]+(?=\S)/gm, (_, n?: string) => `\u0002${n ? `${n}.` : '•'} `)
    .replace(/(\u0002[^\n]*)(?:[ \t]*\n)+(?=\u0002)/g, '$1 · ')
    .replace(/\u0002/g, '')
    .replace(/(\*\*|__|\*|_|~~|\|\||`)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/\*\*|``?/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// A line between two linked sessions: the session it is read from is "this session", and a channel
// the viewer cannot see is "another session", as the hub says for session IDs it cannot place.
export function sessionLine(text: string, here: string, userName: (id: string) => string | null, channelName: (id: string) => string | null): string {
  return plain(text, userName, (id) => (id === here ? '\u0000' : (channelName(id) ?? '\u0001')))
    .replace(/#\u0000/g, 'this session')
    .replace(/#\u0001/g, 'another session')
}

const IS_VOICE = 1 << 13

// The text a message carries inside its components (Discord's text displays, at any depth).
export function componentText(components: Component[] | undefined): string {
  return (components ?? [])
    .flatMap((c) => [c.type === 10 && typeof c['content'] === 'string' ? c['content'] : '', componentText(c['components']), c['accessory'] ? componentText([c['accessory']]) : ''])
    .filter(Boolean)
    .join(' ')
}

// What a message with no text carries, named for a one-line preview.
function carried(message: Pick<Message, 'attachments' | 'flags'>): string {
  const first = message.attachments?.[0]
  if (!first) return 'Message'
  if (((message.flags ?? 0) & IS_VOICE) !== 0) {
    const s = Math.round(first.duration_secs ?? 0)
    return s ? `Voice message, ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Voice message'
  }
  const type = first.content_type ?? ''
  const kind = type.startsWith('image/') ? 'Image' : type.startsWith('video/') ? 'Video' : type.startsWith('audio/') ? 'Audio' : first.filename
  return message.attachments.length > 1 ? `${kind} and ${message.attachments.length - 1} more` : kind
}

// The web addresses a message gives, each once, as its Links row shows them: those in its words
// and in the text of its components (bare, <bare>, or [words](url), whose words name it), then
// its embeds' own. An address written as code is not a link, as the chat does not make it one.
// The embed of an address lends it its title and picture.
const URL_IN_TEXT = /\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)|<(https?:\/\/[^\s>]+)>|(https?:\/\/[^\s<]+[^\s<.,:;"')\]!?*_~|])/g
export type FoundLink = { url: string; title?: string; picture?: string }
export function linksOf(message: Pick<Message, 'content' | 'embeds' | 'components'>): FoundLink[] {
  const text = `${message.content}\n${componentText(message.components)}`.replace(/```[\s\S]*?```|`[^`\n]+`/g, ' ')
  const found = new Map<string, string | undefined>()
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const url = (m[2] ?? m[3] ?? m[4])!
    if (!found.has(url) || (m[1] && !found.get(url))) found.set(url, m[1] ? plain(m[1]) : found.get(url))
  }
  for (const e of message.embeds ?? []) if (e.url && /^https?:\/\//i.test(e.url) && !found.has(e.url)) found.set(e.url, undefined)
  return [...found].map(([url, words]) => {
    const embed = message.embeds?.find((e) => e.url === url)
    const picture = embed?.thumbnail?.proxy_url ?? embed?.thumbnail?.url ?? embed?.image?.proxy_url ?? embed?.image?.url
    const title = embed?.title ?? words
    return { url, ...(title && { title }), ...(picture && { picture }) }
  })
}

// One line for a message where only text fits (a reply, a mention, a bookmark): its text,
// else the text inside its components, else what it carries.
export function summary(message: Pick<Message, 'content' | 'attachments' | 'flags' | 'components'>, userName?: (id: string) => string | null, channelName?: (id: string) => string | null): string {
  return plain(message.content, userName, channelName) || plain(componentText(message.components), userName, channelName) || carried(message)
}

// A project's wallpaper hue, from a fixed set that keeps clear of the status colours.
const HUES = ['0 210 255', '255 46 136', '64 224 160', '255 140 50', '120 140 255', '255 92 92', '230 200 60', '80 170 255']
export function wallHue(name: string): string {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return HUES[h % HUES.length]!
}

// Dates as text. toLocaleString and its kin build a new formatter on every call (20 to 50
// microseconds each), and rows ask on every redraw: one formatter of each kind is kept instead,
// and made again when the computer's time zone or summer time changes, since a formatter keeps
// the zone it was made in.
const KINDS = {
  time: { hour: '2-digit', minute: '2-digit', hour12: false }, // 15:45
  date: {}, // 24/11/2026, as the computer writes it
  stamp: { dateStyle: 'medium', timeStyle: 'short' }, // 24 Nov 2026, 15:45
  day: { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }, // Fri 4 Dec 12:05
  full: { dateStyle: 'full', timeStyle: 'short' }, // Saturday 12 December 2026 at 09:41
} satisfies Record<string, Intl.DateTimeFormatOptions>
let offset = NaN
let formats: Partial<Record<keyof typeof KINDS, Intl.DateTimeFormat>> = {}
function formatted(date: Date, kind: keyof typeof KINDS): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date'
  const now = new Date().getTimezoneOffset()
  if (now !== offset) {
    offset = now
    formats = {}
  }
  return (formats[kind] ??= new Intl.DateTimeFormat(undefined, KINDS[kind])).format(date)
}
export const clock = (iso: string) => formatted(new Date(iso), 'time')
// A day and time without the separators some languages put between them: "Fri 4 Dec 12:05".
export const dayTime = (date: Date) => formatted(date, 'day').replace(/,/g, '')
export const shortDate = (date: Date) => formatted(date, 'date')
// The whole date and time, as Discord's tooltip on a message's time and its <t:…:F> stamps read.
export const fullStamp = (iso: string) => formatted(new Date(iso), 'full')
// A message's time as Discord's head shows it: the time today, "Yesterday at" the time, else
// the date and the time.
export function headTime(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (at.toDateString() === now.toDateString()) return clock(iso)
  if (at.toDateString() === yesterday.toDateString()) return `Yesterday at ${clock(iso)}`
  return `${shortDate(at)} ${clock(iso)}`
}

// Machine names as people say them: "desktop" reads "Desktop".
export const machineLabel = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

// How a person is shown: their display name, else their username.
export const displayName = (u: { username: string; global_name?: string | null } | undefined) => (u ? (u.global_name ?? u.username) : 'Someone')

// Scrolls glide unless the system asks for reduced motion.
export const motion = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')

// Discord's paging and Jump to present glide (60 fps captures): 580 ms, cubic-bezier(0.23, 0.04, 0.23, 1).
const GLIDE_MS = 580
const curve = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3
const ease = (t: number) => {
  let lo = 0, hi = 1
  for (let i = 0; i < 20; i++) { const s = (lo + hi) / 2; if (curve(s, 0.23, 0.23) < t) lo = s; else hi = s }
  return curve((lo + hi) / 2, 0.04, 1)
}
export type Glide = { frame: number; to: number }
// Scrolls el to to() over GLIDE_MS; to() is read every frame so a growing list still lands at the end.
// Input stops a glide, so any other move of the scroll position on the way is the list keeping
// its reader in place (older history added above): the glide moves with it.
// `set` writes each position, for a caller that keeps track of the scrolls it makes.
export function glide(el: HTMLElement, to: () => number, g: Glide, done?: () => void, set = (top: number) => { el.scrollTop = top }) {
  cancelAnimationFrame(g.frame)
  g.to = to()
  if (motion() === 'auto') { g.frame = 0; set(g.to); return done?.() }
  let from = el.scrollTop, shift = 0, last = from
  const start = performance.now(), fixed = g.to
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / GLIDE_MS))
    const moved = el.scrollTop - last
    if (Math.abs(moved) > 1) { shift += moved; from += moved }
    // A fixed target moves with the content; a live one (the end) is already where it should be.
    const target = to()
    g.to = target === fixed ? target + shift : target
    set(from + (g.to - from) * ease(t))
    last = el.scrollTop
    if (t < 1) g.frame = requestAnimationFrame(step)
    else { g.frame = 0; done?.() }
  }
  g.frame = requestAnimationFrame(step)
}
// The browser's (and Discord's) page step: 87.5% of the view.
export const pageStep = (el: HTMLElement) => el.clientHeight * 0.875

// Closes a dialog after its exit animation (Discord's modal and settings close).
// Phones close at once unless the same layer animates there too (`phones`).
export function leave(el: HTMLElement | null, done: () => void, ms = 100, phones = false) {
  if (!el || motion() === 'auto' || (!phones && !window.matchMedia('(min-width: 768px)').matches)) return done()
  if (el.dataset['leaving'] !== undefined) return
  // The stylesheet's animations and transitions: a dialog's exit is an animation, a phone's sheet
  // slides down by a transition.
  const running = (): Animation[] => el.getAnimations?.({ subtree: true }).filter((a) => 'animationName' in a || 'transitionProperty' in a) ?? []
  const before = new Set(running())
  // On its way out it is already gone for clicks, keys and assistive tech.
  el.dataset['leaving'] = ''
  el.inert = true
  el.setAttribute('aria-hidden', 'true')
  // The exit is over when the animations it started are. They run on the page's frames, which
  // come late on a busy device: `ms` from the click would cut them short (a phone's sheet, whose
  // slide iOS starts once the busy page hands it over, was taken away 85% of the way down). The
  // timer is for a layer with no exit animation, and for a page that draws no frames (a hidden
  // tab), where they never end.
  const started = running().filter((a) => !before.has(a))
  let over = false
  const end = () => {
    if (over) return
    over = true
    window.clearTimeout(timer)
    done()
  }
  const timer = window.setTimeout(end, started.length ? ms + 1000 : ms)
  if (started.length) void Promise.allSettled(started.map((a) => a.finished)).then(end)
}

// Kimaki keeps a project channel's folder in the topic as <kimaki><directory>…</directory><app>…</app></kimaki>.
// A person reads the folder; the tags and the app id are for the bot. Other topic text stays as written.
export function topicText(topic?: string | null): string {
  if (!topic) return ''
  return topic
    .replace(/<kimaki>([\s\S]*?)<\/kimaki>/g, (_, inner: string) => (/<directory>([\s\S]*?)<\/directory>/.exec(inner)?.[1] ?? '').trim().replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~'))
    .trim()
}
