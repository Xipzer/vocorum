// Plain text for places that cannot render markdown: session titles, reply
// previews, sheet headers. Mentions become names, markdown marks go away.

import type { DmPreview, Message } from './api.ts'
import { apostrophes } from '../../src/apostrophes.ts'
import { isFriendUsername } from '../../src/connect-words.ts'
import { coverBoxes, cutText, hideSpoilers, SPOILER_WORD } from '../../src/spoiler-text.ts'
import { dropLineMarks, dropMarks, holdLiterals } from '../../src/plain-marks.ts'
import { CHAT_LINKS } from '../../src/chat-link.ts'
import { displayText } from '../../src/hidden-words.ts'
import { mediaType } from '../../src/media-type.ts'
import { permissionWords } from '../../src/permission-ask.ts'
import { modelWords } from '../../src/thread-model.ts'
import { componentText } from '../../src/message-words.ts'
import { NOTE, WRITTEN } from '../../src/source-line.ts'
import { away, goes } from './gesture.ts'
import { clock, formatted, nearDay, shortDate } from './time-format.ts'
import { voiceClock } from './waveform.ts'
import { isVoiceNote, noteAttachment } from './recording.ts'
import { isSpoiler, listedFiles } from './spoiler-file.ts'
import { media } from './breakpoints.ts'
import { fits } from './window-fits.ts'
import { reducedMotion } from './motion.ts'
import { goesFromHere, takenOff } from './taken-off.ts'
import { wholeAddress } from '../../src/whole-address.ts'
import { timestampDate } from '../../src/relative-time.ts'

export { ageIn, agoIn, ahead, clock, clockLeft, clockSeconds, dateTime, dayLine, dayMonth, dayTime, dayYear, fromTime, fullStamp, hourCycle, hourOptions, leftIn, listAgo, longDay, nearDay, numberText, relative, saveTimeFormat, savedTimeFormat, shortAgo, shortDate, timeLeft, timeZone, untilTime, useTimeFormat, wallClock, weekdayTime, type TimeFormat } from './time-format.ts'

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
  // Covered first: a mark read as an apostrophe must not change what counts as a secret.
  const masked = apostrophes(displayText(text))
  // A spoiler stays hidden on one line too: its words, and any name in them, become "Spoiler".
  const { body: read, save, restore } = holdLiterals(hideSpoilers(cutText(masked, PLAIN_MAX)))
  let marked = read
  // A closing backtick may be beyond the cut. After the first unmatched
  // delimiter, keep possible mention openers literal rather than guessing.
  if (masked.length > PLAIN_MAX) marked = marked.replace(/`[\s\S]*$/, tail => tail.replace(/<[@#]/g, save))
  const body = marked
    .replace(/<@!?(\d+)>/g, (_, id: string) => save(`@${userName(id) ?? 'someone'}`))
    .replace(/<#(\d+)>/g, (_, id: string) => save(`#${channelName(id) ?? 'channel'}`))
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
  return { body, restore }
}

/** A `<t:…>` stamp in a line that cannot draw one, by the seconds in it. */
export const stampWords = (tag: string, seconds: string) => {
  const date = timestampDate(seconds)
  return date ? formatted(date, 'stamp') : tag
}

export function plain(text: string, userName?: Name, channelName?: Name): string {
  const { body, restore } = preview(modelWords(text), userName, channelName)
  return restore(dropMarks(dropLineMarks(body)
    .replace(/<t:(-?\d+)(?::[tTdDfFR])?>/g, stampWords)
    .replace(/\[([^\]\n]+)\]\(<?https?:\/\/[^\s)>]+>?\)/g, '$1')
    // List items keep their marker, the number typed or a bullet, and run on with " · ".
    .replace(/^[ \t]*(?:(\d+)\.|[-*])[ \t]+(?=\S)/gm, (_, n?: string) => `\u0002${n ? `${n}.` : '•'} `)
    .replace(/(\u0002[^\n]*)(?:[ \t]*\n)+(?=\u0002)/g, '$1 · ')
    .replace(/\u0002/g, '')))
    .replace(/\s+/g, ' ')
    .trim()
}

/** Plain text with no address in it, for a line too short to show one (a hover card): a link
 *  to a chat or a message becomes its channel's or thread's name when the client knows it, and
 *  any other link goes, with the brackets it leaves empty. */
export function linkless(text: string, channelName: (id: string) => string | null = () => null): string {
  return text
    .replace(CHAT_LINKS, (_, id: string) => {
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

export { askWords, saidIn, together } from '../../src/ask-words.ts'
export { messageWords } from '../../src/message-words.ts'

// What a message with no text carries, named for a one-line preview.
function carried(message: Pick<Message, 'attachments' | 'components' | 'flags' | 'voice_note' | 'local_voice'>): string {
  const first = listedFiles(message)[0]
  if (isVoiceNote(message)) {
    // The note's player's own clock (voiceClock, rounded up as Discord's), so the two never differ (X014).
    const recording = noteAttachment(message)
    const s = recording?.duration_secs ?? message.voice_note?.duration_secs ?? message.local_voice?.duration_secs ?? 0
    return s > 0 ? `Voice message, ${voiceClock(s)}` : 'Voice message'
  }
  if (!first) return 'Message'
  const type = mediaType(first)
  // A spoilered file is named Spoiler: neither its name nor what kind it is shows before a tap.
  const kind = isSpoiler(first) ? SPOILER_WORD : type === 'image' ? 'Image' : type === 'video' ? 'Video' : type === 'audio' ? 'Audio' : first.filename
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
    if (!wholeAddress(url)) continue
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
export function summary(message: Pick<Message, 'content' | 'attachments' | 'flags' | 'components'> & { author?: Pick<Message['author'], 'writer'> }, userName?: (id: string) => string | null, channelName?: (id: string) => string | null): string {
  return plain(lineWords(message.content, message.author?.writer), userName, channelName) || plain(componentText(coverBoxes(message.components)), userName, channelName) || carried(message)
}

/** What a line that ends in "…" is given of `text`: more than any screen shows, not all of it, and some words at a time. The
 *  browser measures every letter in it, also the thousands past its end, and Safari's engine finds the place of the "…" by
 *  measuring the piece it falls in again and again: in one piece, a chat's folded lines cost it more than all the rest. */
export function lineOf(text: string) {
  const most = Math.ceil(Math.max(screen.width, screen.height) / 3)
  const words = text.length > most ? `${text.slice(0, most).replace(/[\uD800-\uDBFF]$/, '')}…` : text
  return words.match(/.{40}\S*\s*|.+/gs) ?? []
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
  const near = nearDay(iso, now)
  return near === 'Today' ? '' : near ? `${near} at ` : `${shortDate(new Date(iso))} `
}

export { machineLabel } from '../../src/shown-name.ts'

// How a person is shown: their display name, else their username.
export const displayName = (u: { username: string; global_name?: string | null } | undefined) => (u ? (u.global_name ?? u.username) : 'Someone')
/** Their user name, as it can be shown. A friend with a Vocorum of their own has none here. */
export const handleOf = (u: { username: string }) => (isFriendUsername(u.username) ? undefined : u.username)

/** What another agent wrote, as its own words: a prompt the chat's bot wrote out for it (Kimaki's formatEcho) is small print
 *  after a mark, and says under it where it is from and that it waits. The head above and the queue say that. `notes`: what Kimaki says of it stays, as the small line it is. */
export function agentWords(content: string, notes = false): string {
  if (!content.startsWith('-# » ')) return content
  const lines = content.split('\n').filter((line) => !/^-# (Queued at position \d|from .+ · (thread|session) )/.test(line))
  const words = lines.findLastIndex((line, i) => i === 0 || !NOTE.test(line)) + 1
  return [lines.slice(0, words).map((line) => line.replace(/^-# /, '')).join('\n').replace(/^» (\*\*[^*\n]+:\*\*)?\s*/, ''), ...(notes ? lines.slice(words) : [])].join('\n')
}

/** A folder as it is said: from the home of the computer it is on, which begins with `~`. */
export const fromHome = (path: string) => path.replace(/^(?:\/(?:home|Users)\/[^/]+|[a-z]:\\Users\\[^\\]+)(?=[\\/]|$)/i, '~')

/** The words of a message for one line: what an agent asks to be allowed as its card says it, another agent's without the marks of the bot that wrote them out, also when it is not known which one it was. */
export const lineWords = (content: string, writer?: object) => permissionWords(content) ?? (writer || WRITTEN.test(content) ? agentWords(content) : content)

/** What a list's line says of a chat's last message, in the Messages list and on a thread's card: its words, else how many files it has. */
export const lineText = (last: Pick<DmPreview, 'content' | 'attachments' | 'writer'>, userName?: Name, channelName?: Name) =>
  plain(lineWords(last.content, last.writer), userName, channelName) || (last.attachments ? `${last.attachments} ${last.attachments === 1 ? 'file' : 'files'}` : '')

// Scrolls glide unless reduced motion is asked for.
export const motion = (): ScrollBehavior => (reducedMotion() ? 'auto' : 'smooth')

const curve = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3
const bezier = (x1: number, y1: number, x2: number, y2: number) => (t: number) => {
  let lo = 0, hi = 1
  for (let i = 0; i < 20; i++) { const s = (lo + hi) / 2; if (curve(s, x1, x2) < t) lo = s; else hi = s }
  return curve((lo + hi) / 2, y1, y2)
}
// Discord's paging and Jump to present glide on a computer (60 fps captures).
const PAGE_GLIDE = { ms: 580, ease: bezier(0.23, 0.04, 0.23, 1) }
// And to where a tap sends the list on a touch screen, near or far (nine jumps on an iPhone: within 2%).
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

/** It folds or unfolds still. What else is on it (a glide with its list, room that is kept in it) is no part of that. */
export const folding = (box: Element) => box.getAnimations().some((a) => a instanceof CSSTransition)
/** A fold's own transition ended or was cut short, and none took its place (folded and unfolded again half way). */
export const foldEnded = ({ target, currentTarget }: { target: EventTarget; currentTarget: Element }) => target === currentTarget && !folding(currentTarget)

// Closes a dialog after its exit animation (Discord's modal and settings close).
// Phones close at once unless the same layer animates there too (`phones`).
// Not closed after all, it comes in again and `stays` (taken-off.ts). `waits`: what opened it, pressed until then (layers.ts).
// `page`: one that was pushed over another, which is his again at once, also under what is left of it (nav-slide.ts).
export function leave(el: HTMLElement | null, done: () => void, ms = 100, phones = false, stays = () => {}, waits?: () => (gone: boolean) => void, page = false) {
  if (!el || document.hidden || motion() === 'auto' || (!phones && !fits(media('(--wide)')))) return done()
  if (el.dataset['leaving'] !== undefined) return
  // The stylesheet's animations and transitions: a dialog's exit is an animation, a phone's sheet
  // slides down by a transition.
  const running = (): Animation[] => el.getAnimations?.({ subtree: true }).filter((a) => 'animationName' in a || 'transitionProperty' in a) ?? []
  const before = new Set(running())
  goesFromHere(() => { el.dataset['leaving'] = '' })
  // Its backdrop (not one of its parts) lets a finger through to what shows under it. So does a part that is clear itself
  // (data-clear, the stage of a picture): what it carries is drawn.
  const release = page ? away(el) : goes(el, ...[...el.children].flatMap((part) => (part.hasAttribute('data-clear') ? [...part.children] : part))), served = waits?.()
  // The exit is over when the animations it started are. They run on the page's frames, which
  // come late on a busy device: `ms` from the click would cut them short (a phone's sheet, whose
  // slide iOS starts once the busy page hands it over, was taken away 85% of the way down). The
  // timer is for a layer with no exit animation. A page that is not seen draws no frames, so there
  // they never end: it goes at once, or he would come back to what he has closed.
  const started = running().filter((a) => !before.has(a))
  let over = false
  const end = () => {
    if (over) return
    over = true
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', unseen)
    release()
    done()
    takenOff(() => !el.isConnected, () => {
      delete el.dataset['leaving']
      served?.(false)
      stays()
    }, () => served?.(true))
  }
  const unseen = () => { if (document.hidden) end() }
  document.addEventListener('visibilitychange', unseen)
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
