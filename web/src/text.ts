// Plain text for places that cannot render markdown: session titles, reply
// previews, sheet headers. Mentions become names, markdown marks go away.

import type { Component, Message } from './api.ts'
import { cutText, hideSpoilers, SPOILER_WORD } from '../../src/spoiler-text.ts'
import { displayText } from '../../src/secret-patterns.ts'
import { goes } from './gesture.ts'
import { clock, formatted, shortDate } from './time-format.ts'
import { voiceClock } from './waveform.ts'
import { isVoiceNote, noteAttachment } from './recording.ts'
import { isSpoiler } from './spoiler-file.ts'
import { media } from './breakpoints.ts'

export { clock, clockSeconds, dateTime, dayTime, fullStamp, hourCycle, hourOptions, saveTimeFormat, savedTimeFormat, shortDate, untilTime, useTimeFormat, wallClock, weekdayTime, type TimeFormat } from './time-format.ts'

// Both previews and chat accept the same timestamp range. Outside it the
// original tag is text, never an invalid Date passed to Intl or toISOString.
export function timestampDate(seconds: string) {
  const date = new Date(Number(seconds) * 1000)
  return Number.isFinite(date.getTime()) ? date : null
}

// Limit the Markdown work after masking. Its mark patterns take the square
// of the length on a long run of * or _.
const PLAIN_MAX = 16_000
type Name = (id: string) => string | null
// Who and what the ids in a message's words are, for every line made of them: the store's people and
// chats (store.ts gives them). A caller passes its own only to say something else.
let known: { user: Name; channel: Name } = { user: () => null, channel: () => null }
export const nameWith = (names: typeof known) => { known = names }

// One conversion per original string. A pair of backslashes consumes itself,
// leaving a following tag live. Protect code and escaped punctuation before
// looking up names, and keep names opaque to subsequent replacements too.
function preview(text: string, userName: Name = known.user, channelName: Name = known.channel) {
  const literals: string[] = []
  const save = (value: string) => String.fromCodePoint(0xf0000 + literals.push(value) - 1)
  // One private-use character per literal fits inside the original length.
  // Protect source characters in that range too, so they round-trip as text.
  const masked = displayText(text)
  // A spoiler stays hidden on one line too: its words, and any name in them, become "Spoiler".
  let marked = hideSpoilers(cutText(masked, PLAIN_MAX)).replace(
    /\\([^\w\s])|```[\s\S]*?```|(`{1,2})([\s\S]*?[^`])\2(?!`)|[\u{f0000}-\u{ffffd}]/gu,
    (part, escaped?: string, ticks?: string, code?: string) => {
      if (escaped) return save(escaped)
      if (ticks && code) return save(code)
      return part.startsWith('```') ? ' ' : save(part)
    },
  )
  // A closing backtick may be beyond the cut. After the first unmatched
  // delimiter, keep possible mention openers literal rather than guessing.
  if (masked.length > PLAIN_MAX) marked = marked.replace(/`[\s\S]*$/, tail => tail.replace(/<[@#]/g, save))
  const body = marked
    .replace(/<@!?(\d+)>/g, (_, id: string) => save(`@${userName(id) ?? 'someone'}`))
    .replace(/<#(\d+)>/g, (_, id: string) => save(`#${channelName(id) ?? 'channel'}`))
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
  const restore = (s: string) => s.replace(/[\u{f0000}-\u{ffffd}]/gu, slot => literals[slot.codePointAt(0)! - 0xf0000] ?? slot)
  return { body, restore }
}

export function plain(text: string, userName?: Name, channelName?: Name): string {
  const { body, restore } = preview(text, userName, channelName)
  return restore(body
    .replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (tag, s: string) => {
      const date = timestampDate(s)
      return date ? formatted(date, 'stamp') : tag
    })
    .replace(/\[([^\]\n]+)\]\(<?https?:\/\/[^\s)>]+>?\)/g, '$1')
    .replace(/^\s{0,3}(#{1,3}|-#|>{1,3})\s+/gm, '')
    // List items keep their marker, the number typed or a bullet, and run on with " · ".
    .replace(/^[ \t]*(?:(\d+)\.|[-*])[ \t]+(?=\S)/gm, (_, n?: string) => `\u0002${n ? `${n}.` : '•'} `)
    .replace(/(\u0002[^\n]*)(?:[ \t]*\n)+(?=\u0002)/g, '$1 · ')
    .replace(/\u0002/g, '')
    .replace(/(\*\*|__|\*|_|~~|\|\||`)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/\*\*|``?/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
}

// A Discord channel or message link, bare or in <>: its channel is the first id after the server.
const DISCORD_LINK = /<?https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d+)(?:\/\d+)?\/?>?/g
/** Plain text with no address in it, for a line too short to show one (a hover card): a Discord
 *  channel or message link becomes its channel's or thread's name when the client knows it, and
 *  any other link goes, with the brackets it leaves empty. */
export function linkless(text: string, channelName: (id: string) => string | null = () => null): string {
  return text
    .replace(DISCORD_LINK, (_, id: string) => {
      const name = channelName(id)
      return name ? `#${plain(name)}` : ''
    })
    .replace(/<?https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"]>?/g, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+([,.;:!?)\]])/g, '$1')
    .replace(/[\s:,;(-]+$/, '')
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

// The text a message carries inside its components (Discord's text displays, at any depth).
export function componentText(components: Component[] | undefined): string {
  return (components ?? [])
    .flatMap((c) => [c.type === 10 && typeof c['content'] === 'string' ? c['content'] : '', componentText(c['components']), c['accessory'] ? componentText([c['accessory']]) : ''])
    .filter(Boolean)
    .join(' ')
}

/** "A", "A and B", "A, B and C". */
export const together = (names: string[]) => [names.slice(0, -1).join(', '), ...names.slice(-1)].filter(Boolean).join(' and ')

// What a message with no text carries, named for a one-line preview.
function carried(message: Pick<Message, 'attachments' | 'flags' | 'voice_note' | 'local_voice'>): string {
  const first = message.attachments?.[0]
  if (isVoiceNote(message)) {
    // The note's player's own clock (voiceClock, rounded up as Discord's), so the two never differ (X014).
    const recording = noteAttachment(message)
    const s = recording?.duration_secs ?? message.voice_note?.duration_secs ?? message.local_voice?.duration_secs ?? 0
    return s > 0 ? `Voice message, ${voiceClock(s)}` : 'Voice message'
  }
  if (!first) return 'Message'
  const type = first.content_type ?? ''
  // A spoilered file is named Spoiler: neither its name nor what kind it is shows before a tap.
  const kind = isSpoiler(first) ? SPOILER_WORD : type.startsWith('image/') ? 'Image' : type.startsWith('video/') ? 'Video' : type.startsWith('audio/') ? 'Audio' : first.filename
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

// A message's time as Discord's head shows it: the time today, "Yesterday at" the time, else
// the date and the time.
export const headTime = (iso: string, now?: Date) => headDay(iso, now) + clock(iso)
/** The part of it before the time, empty today: compact messages show the time alone (60-compact-messages.css). */
export function headDay(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (at.toDateString() === now.toDateString()) return ''
  return at.toDateString() === yesterday.toDateString() ? 'Yesterday at ' : `${shortDate(at)} `
}

// Machine names as people say them: "desktop" reads "Desktop".
export const machineLabel = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

// How a person is shown: their display name, else their username.
export const displayName = (u: { username: string; global_name?: string | null } | undefined) => (u ? (u.global_name ?? u.username) : 'Someone')

// Scrolls glide unless the system asks for reduced motion.
export const motion = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')

const curve = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3
const bezier = (x1: number, y1: number, x2: number, y2: number) => (t: number) => {
  let lo = 0, hi = 1
  for (let i = 0; i < 20; i++) { const s = (lo + hi) / 2; if (curve(s, x1, x2) < t) lo = s; else hi = s }
  return curve((lo + hi) / 2, y1, y2)
}
// Discord's paging and Jump to present glide on a computer (60 fps captures).
const PAGE_GLIDE = { ms: 580, ease: bezier(0.23, 0.04, 0.23, 1) }
// And to where a tap sends the list on a touch screen, near or far (nine jumps on an iPhone, 20 Dec: within 2%).
export const TAP_GLIDE = { ms: 300, ease: bezier(0.42, 0, 0.58, 1) }
export type Glide = { frame: number; to: number }
// A numeric destination moves with anchored content. A live destination is
// already absolute, even if it currently has the same value as on frame one.
// Input stops a glide, so any other move of the scroll position on the way is the list keeping
// its reader in place (older history added above): the glide moves with it.
// `set` writes each position, for a caller that keeps track of the scrolls it makes.
export function glide(el: HTMLElement, to: number | (() => number), g: Glide, done?: () => void, set = (top: number) => { el.scrollTop = top }, { ms, ease } = PAGE_GLIDE) {
  cancelAnimationFrame(g.frame)
  g.to = typeof to === 'number' ? to : to()
  if (motion() === 'auto') { g.frame = 0; set(g.to); return done?.() }
  let from = el.scrollTop, shift = 0, last = from
  const start = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / ms))
    const moved = el.scrollTop - last
    if (Math.abs(moved) > 1) { shift += moved; from += moved }
    // A fixed target moves with the content; a live one (the end) is already where it should be.
    g.to = typeof to === 'number' ? to + shift : to()
    set(from + (g.to - from) * ease(t))
    last = el.scrollTop
    if (t < 1) g.frame = requestAnimationFrame(step)
    else { g.frame = 0; done?.() }
  }
  g.frame = requestAnimationFrame(step)
}
// The browser's (and Discord's) page step: 87.5% of the view.
export const pageStep = (el: HTMLElement) => el.clientHeight * 0.875

/** A fold's own transition ended or was cut short, and none took its place (folded and unfolded again half way). */
export const foldEnded = ({ target, currentTarget }: { target: EventTarget; currentTarget: Element }) =>
  target === currentTarget && !currentTarget.getAnimations().length

// Closes a dialog after its exit animation (Discord's modal and settings close).
// Phones close at once unless the same layer animates there too (`phones`).
export function leave(el: HTMLElement | null, done: () => void, ms = 100, phones = false) {
  if (!el || motion() === 'auto' || (!phones && !window.matchMedia(media('(--wide)')).matches)) return done()
  if (el.dataset['leaving'] !== undefined) return
  // The stylesheet's animations and transitions: a dialog's exit is an animation, a phone's sheet
  // slides down by a transition.
  const running = (): Animation[] => el.getAnimations?.({ subtree: true }).filter((a) => 'animationName' in a || 'transitionProperty' in a) ?? []
  const before = new Set(running())
  el.dataset['leaving'] = ''
  // Its backdrop (not one of its parts) lets a finger through to what shows under it.
  const release = goes(el, ...el.children)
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
    release()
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
