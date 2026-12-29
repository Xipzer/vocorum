// The Mentions page's rules, kept apart from the page so they can be tested:
// - repeats: the same alert, from the same author in the same chat, is one row. Two mentions
//   repeat when their text is equal once numbers, dates, times, links and ids are set aside.
// - needs you: a mention that asks him something comes first. It has buttons or a menu still
//   to answer, or its last line is a question; and he has not read it, or its agent still waits
//   on that very message. (A mention alone is not enough: every alert mentions him.)
// - groups: one per chat, newest first, each with its mentions newest first. A folded line
//   goes where its newest one goes.
// - density: All shows everything; Hide routine leaves out routine lines (a bot's alert that came
//   3 times or more, folded, and asks nothing); Focus shows only what needs him and what is kept.
//   What is kept (asks him something, or failed) shows in every mode.
// - errors: a run's Resume controls, a red callout (a container whose accent is red), or a first
//   line that says so ("Error…", "❌…", "…ended with an error"). They need him as a question does.
// - old FYI: a mention that is not kept and is older than OLD_DAYS. "Clear old FYI" reads them. A
//   chat's read position is one place, so in each chat it moves to its newest old FYI that is older
//   than every unread kept mention there: a question or failure is never read by it.
// - dismissed: a mention he dismisses leaves the page for good, on every device, with the repeats
//   folded into its line. A chat's dismiss takes its lines shown; "Dismiss all" takes everything
//   that does not need him in the servers shown, the lines a mode hides too.

import type { Component, Mention } from './api.ts'
import { hubNow } from './hub-clock.ts'
import { displayText } from '../../src/hidden-words.ts'
import { hideSpoilers } from '../../src/spoiler-text.ts'
import { modelWords } from '../../src/thread-model.ts'
import { messageWords, plain } from './text.ts'

const MONTHS = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/g
const DAYS = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\b(today|yesterday|tomorrow)\b/g

/** A mention's text with what changes from one run of an alert to the next set aside. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[@#]!?&?\d+>/g, '@')
    .replace(/https?:\/\/\S+/g, 'url')
    .replace(MONTHS, '‹m›')
    .replace(DAYS, '‹d›')
    .replace(/\b[0-9a-f]{7,}\b/g, '#')
    .replace(/[+-]?\d+(?:[.,:/-]\d+)*(?:st|nd|rd|th|h|m|s|ms|%|\s?[ap]m\b)?/g, '#')
    // "1 day", "20 days": one word after a number, singular or plural.
    .replace(/# ([a-z]+?)s\b/g, '# $1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Text that is the same alert again: same author, same chat, same words once normalised. */
export const repeatKey = (m: Mention) => `${m.channel.id}|${m.message.author.id}|${normalise(m.message.content)}`

/** Lines that say something: Kimaki's footer (-# …), empty lines and the fences of a block of code left out. */
const lines = (content: string) => content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('-#') && !/^`{3,}\S*$/.test(l))

/** The first line, as one plain line (the row), with people and channels named as the chat names them; the whole text is shown when opened. */
export const firstLine = (content: string) => plain(lines(hideSpoilers(displayText(content)))[0] ?? '')
/** Its lines as plain text, the way they were written. Spoilers first: one can run over several lines. */
export const allLines = (content: string) => modelWords(hideSpoilers(displayText(content))).split('\n').map((l) => plain(l)).filter(Boolean).join('\n')

const ANSWERED = new Set([5]) // a link button opens a page; it does not answer anything
/** Buttons or menus that still take an answer: not disabled, and not links. */
export function actionable(components: Component[] | undefined): boolean {
  for (const c of components ?? []) {
    if (c.type === 2 && !c['disabled'] && !ANSWERED.has(c['style'] as number)) return true
    if ([3, 5, 6, 7, 8].includes(c.type) && !c['disabled']) return true
    if (actionable(c['components'] as Component[] | undefined)) return true
    if (c['accessory'] && actionable([c['accessory'] as Component])) return true
  }
  return false
}

/** Its last line asks something. */
export const asks = (content: string) => plain(lines(content).at(-1) ?? '').endsWith('?')

/** Asks him something: buttons or menus still to answer, or a last line that is a question. */
export const isAsk = (m: Mention) => actionable(m.message.components) || asks(messageWords(m.message))

// Every component, nested rows, sections and accessories included.
export function walk(components: Component[] | undefined, fn: (c: Component) => void) {
  for (const c of components ?? []) {
    fn(c)
    walk(c['components'] as Component[] | undefined, fn)
    if (c['accessory']) walk([c['accessory'] as Component], fn)
  }
}
// Red: a hue within 30° of pure red, not a grey.
function red(colour: number) {
  const [r, g, b] = [(colour >> 16) & 255, (colour >> 8) & 255, colour & 255]
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  if (d < 30) return false
  const hue = ((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360
  return hue < 20 || hue >= 330
}
/** Something failed: see the top of the file. */
export function isError(m: Mention) {
  let found = false
  walk(m.message.components, (c) => {
    if ((c.type === 2 || c.type === 3) && typeof c['custom_id'] === 'string' && c['custom_id'].startsWith('run-resume:') && !c['disabled']) found = true
    if (c.type === 17 && typeof c['accent_color'] === 'number' && red(c['accent_color'])) found = true
  })
  const first = plain(lines(m.message.content.replace(/<@!?\d+>/g, ''))[0] ?? '')
  return found || /^(error\b|❌)|\bended with an error\b/i.test(first)
}

/** Shown in every mode, whatever else the rules say. */
export const kept = (m: Mention) => isAsk(m) || isError(m)

export type Fold = { latest: Mention; rest: Mention[] }

/** Routine: a bot's line that came 3 times or more (a fold of 3 or more) and is not kept. */
export const routine = (f: Fold) => f.rest.length >= 2 && Boolean(f.latest.message.author.bot) && !kept(f.latest)

export type Density = 'all' | 'quiet' | 'focus'
export const DENSITIES: Array<{ id: Density; label: string }> = [{ id: 'all', label: 'All' }, { id: 'quiet', label: 'Hide routine' }, { id: 'focus', label: 'Focus' }]
/** A folded line shown in this mode; `needs` is what needs him (needsYou). */
export const shown = (f: Fold, d: Density, needs: Set<string>) => d === 'all' || kept(f.latest) || needs.has(f.latest.message.id) || (d === 'quiet' && !routine(f))
/** The groups with only the lines this mode shows; groups left empty go. */
export const showing = (groups: Group[], d: Density, needs: Set<string>) =>
  groups.flatMap((g) => {
    const folds = g.folds.filter((f) => shown(f, d, needs))
    return folds.length ? [{ ...g, folds, newest: folds[0]!.latest }] : []
  })
export type Group = { channelId: string; folds: Fold[]; newest: Mention }

/** Repeats folded into their newest; the order of the newest kept. `list` is newest first. */
export function foldRepeats(list: Mention[]): Fold[] {
  const out: Fold[] = []
  const at = new Map<string, Fold>()
  for (const m of list) {
    const text = m.message.content.trim()
    const key = text ? repeatKey(m) : null
    const fold = key ? at.get(key) : undefined
    if (fold) fold.rest.push(m)
    else {
      const f = { latest: m, rest: [] }
      out.push(f)
      if (key) at.set(key, f)
    }
  }
  return out
}

/** The mentions that need him: see the top of the file. */
export function needsYou(list: Mention[], unread: (m: Mention) => boolean, awaited: (m: Mention) => boolean): Set<string> {
  return new Set(list.filter((m) => (unread(m) || awaited(m)) && kept(m)).map((m) => m.message.id))
}

/** One group per chat, ordered by its newest mention; repeats folded inside each, unless `fold` is false. */
export function groupByChat(list: Mention[], fold = true): Group[] {
  const by = new Map<string, Mention[]>()
  for (const m of list) {
    const l = by.get(m.channel.id)
    if (l) l.push(m)
    else by.set(m.channel.id, [m])
  }
  return [...by.entries()].map(([channelId, ms]) => ({ channelId, folds: fold ? foldRepeats(ms) : ms.map((m) => ({ latest: m, rest: [] })), newest: ms[0]! }))
}

/** The groups split in two: what needs him (a folded line whose newest needs him) and the rest. */
export function splitNeeds(list: Mention[], needs: Set<string>): { asking: Group[]; others: Group[] } {
  const asking: Group[] = []
  const others: Group[] = []
  for (const g of groupByChat(list)) {
    const yes = g.folds.filter((f) => needs.has(f.latest.message.id))
    const no = g.folds.filter((f) => !needs.has(f.latest.message.id))
    if (yes.length) asking.push({ ...g, folds: yes, newest: yes[0]!.latest })
    if (no.length) others.push({ ...g, folds: no, newest: no[0]!.latest })
  }
  return { asking, others }
}

/** Every mention of the lines given, the repeats folded into them too. */
export const mentionsOf = (folds: Fold[]): Mention[] => folds.flatMap((f) => [f.latest, ...f.rest])

/** An FYI is old after 2 days: by then it has been acted on or is out of date. */
export const OLD_DAYS = 2
const DAY = 86_400_000
export const isOld = (m: Mention, now = hubNow()) => !kept(m) && now - Date.parse(m.message.timestamp) > OLD_DAYS * DAY

const newer = (a: string, b: string) => a.length > b.length || (a.length === b.length && a > b)
/** Where each chat's read position moves to clear its old FYI, and the mentions that clears. */
export function clearPlan(list: Mention[], unread: (m: Mention) => boolean, now = hubNow()): { to: Record<string, string>; cleared: Mention[] } {
  const floor = new Map<string, string>()
  for (const m of list) if (unread(m) && kept(m)) {
    const at = floor.get(m.channel.id)
    if (!at || newer(at, m.message.id)) floor.set(m.channel.id, m.message.id)
  }
  const to: Record<string, string> = {}
  for (const m of list) {
    if (!unread(m) || !isOld(m, now)) continue
    const below = floor.get(m.channel.id)
    if (below && !newer(below, m.message.id)) continue
    const at = to[m.channel.id]
    if (!at || newer(m.message.id, at)) to[m.channel.id] = m.message.id
  }
  const cleared = list.filter((m) => unread(m) && to[m.channel.id] !== undefined && !newer(m.message.id, to[m.channel.id]!))
  return { to, cleared }
}
