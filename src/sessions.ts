// Session state for Agents and the sidebar dots: what each thread is
// doing (waiting for the owner, failed, busy, done, idle), derived from the
// messages agent bots already send. Deterministic and event-driven: it runs
// only when a message, edit, typing event or thread change arrives.

import { setTimeout as pause } from 'node:timers/promises'
import { askWords } from './ask-words.ts'
import { categoryMachine, plainName } from './category-machine.ts'
import type { AwayAs } from './computer-state.ts'
import { PROJECTS_FEATURE, projectRegistrationId } from './machine-projects.ts'
import { aliasKey, machineTrust } from './machine-trust.ts'
import { lastEnds } from './ends.ts'
import { ADMIN_MACHINE } from './admin.ts'
import { TALK_MACHINE } from './talk-post.ts'
import { Links } from './links.ts'
import { Services } from './services.ts'
import { RunJournal } from './run-journal.ts'
import { ThreadActivity } from './thread-activity.ts'
import { fromFriend } from './writer-in.ts'
import { choosesModel, contextUsed, RUN_FOOTER, threadModel, type ThreadModel } from './thread-model.ts'
import { SIGN_IN_FEATURE } from './sign-ins.ts'
import { READS_THREADS_FEATURE } from './thread-reading.ts'
import { P, THREAD_TYPES } from './access.ts'
import { computers } from './computers.ts'
import type { Hub } from './hub.ts'
import { isOffer } from './offer.ts'
import { ownWords, speaksTo } from './own-words.ts'
import { ALWAYS, permissionButton, permissionWords } from './permission-ask.ts'
import { runWords } from './run-words.ts'
import { askState } from './secret-asks.ts'
import { apostrophes } from './apostrophes.ts'
import { dropLineMarks, dropMarks, holdLiterals } from './plain-marks.ts'
import { displayText } from './hidden-words.ts'
import { coverBoxes, cutText, hideSpoilers } from './spoiler-text.ts'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { cutTo } from './signs.ts'

export type SessionState = 'waiting' | 'failed' | 'busy' | 'done' | 'idle'
export const RETRYING_FEATURE = 'session-retrying'
/** Said by an agent that, after a sign-in, moves its chats off the free model and asks the question its limit stopped again (web/src/Resume.tsx). */
export const GOES_ON_FEATURE = 'first-plan-goes-on'
// Its Kimaki puts the number of a picture tapped during a voice note into the words (`voice_marks`).
export const VOICE_MARKS_FEATURE = 'voice-marks'
// Its Kimaki starts a message's thread on the model the message names (`start`).
export const START_MODEL_FEATURE = 'start-model'
// A message waits for a computer that is away, and what goes beside it too: so these are known of one that is.
const MESSAGE_FEATURES = [VOICE_MARKS_FEATURE, START_MODEL_FEATURE]
export type Choice = { customId: string; label: string; style: number }
// Left to the next hub, which may be a newer version (carried.ts): another form of it needs another VERSION there.
export type SessionSummary = {
  activity?: { working: boolean; workers: boolean; background?: number; endsAt?: number; endsFrom?: number; source: 'agent' | 'signals' | 'stale'; quietAt?: number; outOfReach?: true; last?: { did: 'busy' | 'background'; at: number }; ended?: { how: 'finished' | 'stopped' | 'failed' | 'waiting'; at: number } }
  id: string
  title: string
  projectId: string | null
  project: string | null
  machine: string | null
  state: SessionState
  since: string
  // Source epoch milliseconds. `since` dates a display state; it is not a run clock.
  runStartedAt?: number | null
  lastMessageId: string | null
  // saidIn: the message with its words, when the buttons were sent as one of their own.
  // before: with no words at all, the last of what the agent said above its buttons.
  ask?: { text: string; messageId: string; saidIn?: string; before?: string; choices?: Choice[]; openOnly?: boolean }
  lastStep?: string
  error?: string
  // A failed run that will be tried again by itself (its Resume control's cause is `wait`): still
  // failed, but the app says "waiting to retry".
  retrying?: true
  // From the machine's bot (agent-queues.ts): a send here may ask to queue or fork; and, while
  // its list is vouched for, how many wait and until when the agent sleeps.
  sendChoice?: true
  sendAdd?: true
  queued?: number
  sleep?: { until: number; reason: string }
  // The model its agent runs on, from its bot's own lines (thread-model.ts).
  model?: ThreadModel
  // How full its context is, in percent, by its bot's own lines; compacted, until its next run says it anew (contextUsed).
  context?: number | 'compacted'
}
// For someone who sees the thread but may not read its messages: the state, without the agent's words. How long its work takes
// is one of them: an agent said it, or a job card of the thread does.
export function withoutWords({ ask: _ask, lastStep: _lastStep, error: _error, context: _context, sleep, activity, ...state }: SessionSummary): SessionSummary {
  return { ...state, ...(activity && { activity: { ...activity, endsAt: undefined, endsFrom: undefined } }), ...(sleep && { sleep: { until: sleep.until, reason: '' } }) }
}
// features: what its Kimaki can do for the app ("projects": machine-projects.ts, "reads-threads": thread-reading.ts, "first-plan-goes-on": GOES_ON_FEATURE, "voice-marks": VOICE_MARKS_FEATURE, "start-model": START_MODEL_FEATURE, "sign-in": sign-ins.ts).
export type MachineSummary = { name: string; online: boolean | null; waiting: number; running: number; failed: number; features?: string[]; registration_id?: string; /** Why it is away, and since when. */ away?: AwayAs; /** Where it can be a new channel's agent (channel-agent.ts), also while it is away. To the hub's owner alone. */ agent_guilds?: string[]; /** And where a new channel would bring it in: no agent is there yet. */ agent_joins?: string[] }

export type LiteMessage = {
  id: string
  authorId: string
  bot: boolean
  type: number
  content: string
  components: any[]
  attachments: Array<{ filename?: string }>
  timestamp: string
  // Sent to queue or fork (agent-queues.ts), and how it left the queue once its bot said so.
  delivery?: string
  outcome?: string
  // Asks him for keys (secret-asks.ts) and still waits for them.
  keys?: true
}

const TOOL_LINE = /^-# (.*(┣|◼︎|◼|■)|\*?_?thinking\b)/
const RISKY = /\b(send|pay|sign|delete|transfer|withdraw|merge|deploy)\b/i
// A question nobody answered for a week, a failure or an end nobody looked at for a week, or a
// run that went quiet for an hour is history, not something that needs the owner now. Of the week
// those days count on which he was there (days-there.ts).
const HISTORY_DAYS = 7
const BUSY_TTL = 60 * 60_000

// Markdown marks removed; mentions, channels and timestamps are kept for the
// client, which knows the names and the owner's time zone.
// Only the first PLAIN_MAX characters are read: a message has no size limit here, and the
// link and emphasis patterns take the square of its length on a long run of [ or *a.
export const PLAIN_MAX = 16_000
// A spoiler's words are hidden, not only its bars removed (spoiler-text.ts), and so are passwords and keys (hidden-words.ts).
export function plainText(text: string): string {
  const { body, restore } = holdLiterals(hideSpoilers(apostrophes(displayText(cutText(text, PLAIN_MAX)))))
  return restore(dropMarks(dropLineMarks(body)
    .replace(/\[([^\]\n]+)\]\(<?https?:\/\/[^\s)>]+>?\)/g, '$1')
    .replace(/^\s{0,3}([-*]|\d+\.)\s+/gm, '')))
    .replace(/\s+/g, ' ')
    .trim()
}

function clip(text: string, max: number) {
  return text.length > max ? `${cutTo(text, max - 1).replace(/\s+\S*$/, '')}…` : text
}

function walk(components: any[], visit: (c: any) => void) {
  for (const c of components ?? []) {
    visit(c)
    if (Array.isArray(c?.components)) walk(c.components, visit)
    if (c?.accessory) walk([c.accessory], visit)
  }
}

function interactive(c: any) {
  return !isOffer(c) && ((c.type === 2 && c.style !== 5) || (c.type >= 3 && c.type <= 8 && c.type !== 4))
}

// A failed run's own controls (Resume, a model to resume on): they offer a way out of a
// failure and ask nothing, so they keep the thread failed. custom_id run-resume:<attempt>:<cause>[:<model>].
export const RESUME = 'run-resume:'
const resumes = (c: any) => typeof c.custom_id === 'string' && c.custom_id.startsWith(RESUME)

export function hasOpenComponents(components: any[]): boolean {
  let open = false
  walk(components, (c) => {
    if (interactive(c) && !c.disabled && !resumes(c)) open = true
  })
  return open
}

function canResume(components: any[]): boolean {
  let found = false
  walk(components, (c) => {
    if (interactive(c) && !c.disabled && resumes(c)) found = true
  })
  return found
}

// A Resume control whose cause is `wait` (run-resume:<attempt>:wait): the run will be tried again by itself.
function waitsToRetry(components: any[]): boolean {
  let found = false
  walk(components, (c) => {
    if (interactive(c) && !c.disabled && typeof c.custom_id === 'string' && c.custom_id.split(':')[2] === 'wait') found = true
  })
  return found
}

function containerText(components: any[]): string {
  const parts: string[] = []
  walk(components, (c) => {
    if (c.type === 10 && typeof c.content === 'string') parts.push(c.content)
  })
  return parts.join('\n')
}

function accentHue(value: number): { hue: number; chroma: number } {
  const r = (value >> 16) & 255
  const g = (value >> 8) & 255
  const b = value & 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min || 1
  const hue = ((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360
  return { hue, chroma: max - min }
}

function isErrorCallout(components: any[]) {
  let red = false
  walk(components, (c) => {
    if (c.type === 17 && typeof c.accent_color === 'number') {
      const { hue, chroma } = accentHue(c.accent_color)
      if (chroma >= 30 && (hue < 20 || hue >= 330)) red = true
    }
  })
  return red
}

// A card with an accent colour: an alert or status notice when nothing in it can be answered.
function isNoticeCard(components: any[]) {
  let accented = false
  walk(components, (c) => {
    if (c.type === 17 && typeof c.accent_color === 'number') accented = true
  })
  return accented
}

export function isToolOnly(m: LiteMessage) {
  if (!m.bot || m.attachments.length || m.components.length || !m.content) return false
  const lines = m.content.split('\n').filter((l) => l.trim())
  return lines.length > 0 && lines.every((l) => TOOL_LINE.test(l))
}

function text(m: LiteMessage) {
  return [m.content, containerText(coverBoxes(m.components))].filter(Boolean).join('\n')
}
export const wordsOf = text

function choicesOf(m: LiteMessage): Choice[] | undefined {
  const all: any[] = []
  walk(m.components, (c) => {
    if (interactive(c) && !c.disabled) all.push(c)
  })
  if (all.length === 0 || all.some((c) => c.type !== 2)) return undefined
  return all.map((c) => {
    const customId = String(c.custom_id)
    return { customId, ...(permissionButton(customId) === 'always' ? { label: ALWAYS, style: 2 } : { label: String(c.label ?? ''), style: Number(c.style ?? 2) }) }
  })
}

/** Whether he can still answer a message by a press on it. */
const answerable = (m: Pick<LiteMessage, 'keys' | 'components'>) => Boolean(m.keys) || hasOpenComponents(m.components)

// Whether a bot's message asks something of the owner that is still open: buttons or a menu to
// answer (a permission request is one), a question put as one, or the agent naming him, in its own words.
function asks(m: LiteMessage, ownerId: string) {
  if (answerable(m)) return true
  // A provider's error that happens to name him, or reads as a question, asks nothing.
  if (canResume(m.components)) return false
  const card = containerText(m.components)
  // A mention only inside an accented card (an alert) with nothing to answer is a notice.
  return speaksTo(m.content, ownerId) || (speaksTo(card, ownerId) && !isNoticeCard(m.components)) || [m.content, card].some((said) => /^\*\*Question:\*\*/m.test(ownWords(said)))
}
/** What is asked, as the lists and alerts say it. */
const line = (whole: string) => plainText(permissionWords(whole) ?? whole)
// His name takes its comma along: "<@him>, which one?" and "Which one, <@him>?"; of the two in "So, <@him>, which one?" one stays.
const asked = (m: LiteMessage, ownerId: string) => text(m)
  .replace(new RegExp(`(?<=\\S)(?:,?[ \\t]*<@!?${ownerId}>)+(?=[ \\t]*(?:[,.!?…;:)]|$))`, 'gm'), '')
  .replace(new RegExp(`(?<=^[ \\t]*)<@!?${ownerId}>[,:][ \\t]*|<@!?${ownerId}>`, 'gm'), '')

// A message he sent to fork is answered in another thread, and one that waits (queued, or added to the
// run) has not been read: neither starts a turn here until its bot says it was delivered (a fork never does).
const startsTurn = (m: Pick<LiteMessage, 'authorId' | 'type' | 'delivery' | 'outcome'>, ownerId: string) =>
  m.authorId === ownerId && (m.type === 0 || m.type === 19) && (!m.delivery || (m.delivery !== 'fork' && m.outcome === 'delivered'))
const isWaiting = (m: Pick<LiteMessage, 'delivery' | 'outcome'>) => Boolean(m.delivery) && m.delivery !== 'fork' && !m.outcome
const inTurn = (m: LiteMessage) => m.bot && (m.type === 0 || m.type === 19)
// What came after the owner's last message.
function currentTurn(messages: LiteMessage[], ownerId: string) {
  const lastOwner = messages.findLastIndex((m) => startsTurn(m, ownerId))
  return { lastOwner, turn: messages.slice(lastOwner + 1).filter(inTurn) }
}

// The message with a question's words. An agent often asks him by name and sends its buttons as a message of their
// own, with no words: one question. Only the last thing it said counts, an older mention is about something else.
function saidIn(turn: LiteMessage[], asking: LiteMessage, ownerId: string) {
  const words = (m: LiteMessage) => plainText(asked(m, ownerId).replace(RUN_FOOTER, ''))
  if (words(asking)) return asking
  const said = turn.findLast((m) => m !== asking && !isToolOnly(m) && words(m))
  return said && asks(said, ownerId) ? said : asking
}

// What stands in place of a question's buttons once it is over: which one he pressed, or that its agent took it back.
const OVER = /^-# (clicked "[\s\S]+"|no longer needed(: .+)?)$/
const isOver = (m: LiteMessage) => !m.components.length && OVER.test(m.content.trim())

// Whether something in it can be pressed or picked, or could be: then its words are a question of their own.
function offers(m: LiteMessage) {
  let any = false
  walk(m.components, (c) => { if (interactive(c)) any = true })
  return any
}

// The last thing said above a message: in a message's own words, or with `boxes` in a callout too.
const saidAbove = (turn: LiteMessage[], at: number, boxes = false) => turn.slice(0, at).findLast((m) => !isToolOnly(m) && !(boxes ? offers(m) : m.components.length) && !isOver(m) && plainText(text(m).replace(RUN_FOOTER, '')))

// The last thing a text asks, in its own sentence. "Why now?" asks the reader nothing: he is told why.
const ASKS_WORDS = 3
const askedIn = (part: string) => part.split(/(?<=[.!?…]["”’)\]]*)\s+/).findLast((s) => /\?["”’)\]]*$/.test(s) && s.split(' ').length >= ASKS_WORDS)

/** What a message says to one who reads only its question, whole: what it asks, then where it tells him about one of its
 *  buttons; without a question that alone; else its last words. */
function askingWords(content: string, labels: string[]) {
  // Covered in the whole text first: a spoiler can run over several paragraphs, and a password stand in the one after its
  // name. A block of code is left out as everywhere: taken apart at an empty line, it would be words.
  const covered = hideSpoilers(displayText(cutText(content.replace(RUN_FOOTER, ''), PLAIN_MAX))).replace(/```[\s\S]*?(?:```|$)/g, '\n\n')
  const parts = covered.split(/\n\s*\n/).map(plainText).filter(Boolean)
  const about = parts.findLast((part) => labels.some((label) => part.includes(label))), asks = parts.flatMap((part) => askedIn(part) ?? []).at(-1)
  const words = about ?? parts.findLast((part) => part.includes('?')) ?? parts.at(-1) ?? ''
  // One that asks by itself stays as it was written, unless its question would be cut off.
  const whole = !asks || clip(words, BEFORE_MAX).includes(asks) ? words : words.includes(asks) ? `${asks} ${words.replace(asks, () => '').trim()}` : `${asks} ${words}`
  // Called by his name, he is who reads it.
  return whole.replace(/^(<@!?\d+>[,:]?\s*)+/, '')
}
const BEFORE_MAX = 160
const before = (turn: LiteMessage[], asking: LiteMessage, choices: Choice[]) => {
  const at = turn.indexOf(asking), labels = choices.map((c) => c.label)
  const said = [saidAbove(turn, at, true), saidAbove(turn, at)].map((m) => (m ? text(m) : ''))
  // A callout says what is asked, or only adds to the question above it.
  return clip(askingWords(said.find((words) => words.includes('?') || labels.some((label) => words.includes(label))) ?? said[0]!, labels), BEFORE_MAX)
}

/** What he answered with a press, or its agent took back: the question in words alone that stood above its buttons, with nothing
 *  asked between. Buttons that are still open are not answered: Kimaki closes every copy of the ones he pressed. */
function answered(turn: LiteMessage[], ownerId: string): (m: LiteMessage) => boolean {
  return (m) => {
    if (m.keys || hasOpenComponents(m.components)) return false
    const at = turn.indexOf(m), next = turn.findIndex((o, i) => i > at && (isOver(o) || hasOpenComponents(o.components)))
    return next >= 0 && isOver(turn[next]!) && !turn.slice(at + 1, next).some((o) => !isToolOnly(o) && (asks(o, ownerId) || plainText(o.content).includes('?')))
  }
}

// What still asks something of him stands in there. A card that asks for keys waits for them whatever he writes meanwhile.
function askedTurn(messages: LiteMessage[], ownerId: string) {
  const { lastOwner, turn } = currentTurn(messages, ownerId)
  const keys = turn.some((m) => asks(m, ownerId)) ? -1 : messages.findLastIndex((m, i) => i < lastOwner && Boolean(m.keys) && inTurn(m))
  return keys < 0 ? turn : messages.slice(keys).filter(inTurn)
}

// The rules, newest information first. `messages` is oldest first.
export function deriveState(messages: LiteMessage[], ownerId: string, { typingUntil = 0, now = Date.now(), history = now - HISTORY_DAYS * 86_400_000 }: { typingUntil?: number; now?: number; /** What is from before is no longer asked of him. */ history?: number } = {}): Pick<SessionSummary, 'retrying' | 'state' | 'since' | 'ask' | 'lastStep' | 'error'> {
  const { lastOwner, turn: since } = currentTurn(messages, ownerId)
  const turn = askedTurn(messages, ownerId), last = since.at(-1)
  const at = (m: LiteMessage | undefined) => m?.timestamp ?? messages.at(-1)?.timestamp ?? new Date(now).toISOString()

  // Waiting: any bot message in the current turn that still asks for the owner.
  const done = answered(turn, ownerId)
  const asking = turn.findLast((m) => asks(m, ownerId) && !done(m))
  const fresh = (iso: string, ttl: number) => now - new Date(iso).getTime() < ttl, stands = (iso: string) => new Date(iso).getTime() > history
  if (asking && stands(asking.timestamp)) {
    const said = saidIn(turn, asking, ownerId)
    const whole = asked(said, ownerId)
    const choices = choicesOf(asking), all = line(whole)
    // One too long for a line would be cut off before its question.
    const body = all.length > BEFORE_MAX && !permissionWords(whole) && askedIn(all) ? askingWords(whole, choices?.map((c) => c.label) ?? []) : all
    const above = !body && choices ? before(turn, asking, choices) : ''
    const draftInTurn = turn.some((m) => m.attachments.some((a) => /\.(md|eml)$/i.test(a.filename ?? '')))
    // A question too long to be read whole here is answered where it can be read, and so is one about sudo: also where only
    // its code says so, or what stands above buttons sent alone, with a command that is a message of its own between them.
    const to = turn.indexOf(asking), from = said !== asking ? turn.indexOf(said) : body ? to : Math.max(0, turn.indexOf(saidAbove(turn, to)!))
    const sudo = [whole, ...turn.slice(from, to).filter((m) => !isToolOnly(m)).map(text)].some((words) => /\bsudo\b/i.test(words))
    const openOnly = Boolean(choices && (draftInTurn || whole.length > PLAIN_MAX || sudo || choices.some((c) => RISKY.test(c.label))))
    // Buttons not offered here are not sent along: with no words anywhere, their labels are the question.
    return { state: 'waiting', since: asking.timestamp, ask: { text: clip(body || (openOnly && askWords({ text: '', before: above, choices })) || '', 160), messageId: asking.id, ...(above && { before: above }), ...(said !== asking && { saidIn: said.id }), ...(choices && !openOnly && { choices }), ...(openOnly && { openOnly }) } }
  }
  if (asking) return { state: 'idle', since: asking.timestamp }
  if (last && stands(last.timestamp) && (isErrorCallout(last.components) || canResume(last.components) || /^(\*\*)?(error\b|.*ended with an error)/i.test(plainText(last.content)))) {
    return { state: 'failed', since: last.timestamp, error: clip(plainText(runWords(last.components, text(last))), 160), ...(waitsToRetry(last.components) && { retrying: true as const }) }
  }
  const step = [...turn].reverse().find(isToolOnly)
  const lastStep = step ? plainText(step.content.split('\n').filter((l) => l.trim()).at(-1)!.replace(/^-#\s*(┣|◼︎|◼|■)?\s*/, '')) : undefined
  if (typingUntil > now) return { state: 'busy', since: at(last ?? messages[lastOwner]), ...(lastStep && { lastStep }) }
  if (last && isToolOnly(last) && fresh(last.timestamp, BUSY_TTL)) return { state: 'busy', since: last.timestamp, ...(lastStep && { lastStep }) }
  if (lastOwner >= 0 && !last && now - new Date(messages[lastOwner]!.timestamp).getTime() < 10 * 60_000) return { state: 'busy', since: messages[lastOwner]!.timestamp }
  if (last && RUN_FOOTER.test(last.content) && stands(last.timestamp)) return { state: 'done', since: last.timestamp }
  return { state: 'idle', since: at(last) }
}

const RECENT = 30
// What a state is worked out from: a message's embeds and mentions can be long, and say nothing of a run.
const READ = { id: true, authorId: true, type: true, content: true, components: true, attachments: true, timestamp: true, extra: true } as const
// How far back an opened thread is searched for its model's provider (lookOlder).
const OLDER_DAYS = 30
const WARM_DAYS = 30
// After a restart all devices and bots come back within these first seconds, and each asks for much.
const COMING_BACK_MS = 10_000
// Between two looks nobody waits for: the hub answers meanwhile.
const UNHURRIED_MS = 20
const TYPING_MS = 12_000
const idAt = (ms: number) => String((BigInt(ms) - 1420070400000n) << 22n)

export class Sessions {
  readonly activity: ThreadActivity

  private published = new Map<string, SessionSummary>()
  private stepExpiry = new Map<string, NodeJS.Timeout>()
  private summaries = new Map<string, SessionSummary>()
  // Threads whose agent last posted through Discord (a mirrored bot), not through the hub.
  private viaDiscord = new Set<string>()
  // Thread -> the machine whose hub credential last posted in it. Machines share the hub's bot
  // user, so where several are in one server the posts alone cannot say whose a thread is.
  private postedBy = new Map<string, string>()
  // Thread -> its model as last read, so a thread whose recent chat names none keeps it.
  private models = new Map<string, ThreadModel | null>()
  private contexts = new Map<string, NonNullable<SessionSummary['context']>>()
  // When the chat last said that another model was chosen, and how full its context is: a word of its computer from before gives way.
  private saidAt = new Map<string, { model: number; context: number }>()
  // Thread -> the model an older line named (lookOlder), null once looked and none found.
  private older = new Map<string, ThreadModel | null>()
  // Thread -> what can still be answered in this turn further up than recent() reads, newest first, and up to where that was looked for.
  private asked = new Map<string, { upTo: string; ids: string[] }>()
  // Thread -> until when its bot is typing, on the monotonic clock (a short wait, not a stamp).
  private typing = new Map<string, number>()
  private timers = new Map<string, NodeJS.Timeout>()
  private unobserve: (() => void) | null = null
  private health: NodeJS.Timeout | null = null
  private lastMachines = ''
  private pending = new Map<string, Promise<void>>()
  private dirty = new Set<string>()
  private botMachines: string[] = []
  private aliases: Record<string, string> = {}
  // Server and category in small letters -> whose it is, of those no name tells (learnCategories).
  private learned = new Map<string, { id: string; machine: string }>()
  private byDiscordBot = new Map<string, string>()
  private byGuild = new Map<string, string>()
  /** The one machine that posts as the hub bot in a guild: Talk and every other with a user of its own does not. */
  private asHubBot = new Map<string, string>()
  readonly links: Links
  readonly services: Services
  readonly journal: RunJournal

  constructor(
    private readonly hub: Hub,
    private readonly emit: (event: string, data: unknown) => void,
  ) {
    this.links = new Links(hub, (counts) => emit('SESSION_LINKS', counts))
    this.services = new Services(hub, emit, this.links)
    this.activity = new ThreadActivity((machine, ids, reset) => {
      // Nobody knows any more what its agents do: nor what they were thinking.
      if (reset && this.activity.isStale(machine)) this.hub.liveRuns.machineGone(machine)
      if (reset) for (const s of this.summaries.values()) {
        if (s.machine?.toLowerCase() === machine && (s.state === 'busy' || s.state === 'waiting' || this.published.get(s.id)?.activity?.working)) ids.add(s.id)
      }
      for (const id of ids) {
        const summary = this.summaries.get(id)
        if (summary?.machine?.toLowerCase() === machine) this.publish(summary)
      }
    }, hub.options.silence)
    this.journal = new RunJournal(hub.options.paths.root,
      (id) => this.summaries.has(id),
      (id) => { void this.journalChanged(id).catch((error) => console.error('[sessions]', error)) })
  }

  // A complete activity report covers the machine's idle threads too. When
  // it expires, old recordings still cannot speak for a disconnected writer.
  private usesJournal(machine: string | null, id: string) {
    return !this.activity.get(machine, id) && !this.activity.isStale(machine)
  }

  private async journalChanged(id: string) {
    const summary = this.summaries.get(id)
    if (summary && !this.usesJournal(summary.machine, id)) return
    const startedAt = await this.journal.startedAt(id)
    if (this.stopped) return
    if ((this.summaries.get(id)?.runStartedAt ?? null) !== startedAt) await this.recompute(id)
  }

  // Someone opened a thread. A silent run need not have recent chat for warm() to find on a cold hub.
  async focused(userId: string, id: string) {
    if (!(await this.hub.access.can(userId, id, P.READ_MESSAGE_HISTORY))) return
    await this.journalChanged(id)
    await this.lookOlder(id)
  }

  private get prisma() {
    return this.hub.twin.prisma
  }

  async reloadBots() {
    this.botMachines = (await this.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => b.machine)
    const machineBots = await this.hub.mirror.machineBots()
    this.aliases = Object.fromEntries(Object.entries(machineBots).map(([machine, bot]) => [aliasKey(bot.name), machine]))
    this.byDiscordBot = new Map(Object.entries(machineBots).map(([machine, bot]) => [bot.discord_user_id, machine]))
    // A guild only one machine's hub bot is in: the hub bot's posts there are that machine's.
    const inGuild = new Map<string, string[]>()
    for (const machine of this.botMachines) {
      for (const guild of await this.hub.guildsOf(machine)) inGuild.set(guild, [...(inGuild.get(guild) ?? []), machine])
    }
    const ownUsers = await this.hub.store.botUsers()
    const alone = (counts: (machine: string) => boolean) => new Map([...inGuild].flatMap(([guild, all]) => {
      const machines = all.filter(counts)
      return machines.length === 1 ? [[guild, machines[0]!] as const] : []
    }))
    this.byGuild = alone(() => true)
    this.asHubBot = alone((machine) => !ownUsers.has(machine) && ![TALK_MACHINE, ADMIN_MACHINE].includes(machine.toLowerCase()))
    await this.learnCategories()
  }

  // A machine name as registered (its case), when it is still a registered machine.
  registered(name: string | null | undefined) {
    return name ? (this.botMachines.find((m) => m.toLowerCase() === name.toLowerCase()) ?? null) : null
  }

  // The machine a category stands for, when it is one the hub knows (a
  // registered bot, or a machine's Discord bot name: a mirrored "Kimaki
  // Laptop" category is the machine whose Discord bot is "Laptop"). Other
  // "Kimaki ..." categories are project groups, not machines.
  machineOf(category: string, guildId?: string | null): string | null {
    const machine = this.named(category, guildId) ?? this.registered(this.learned.get(`${guildId ?? ''} ${category.trim().toLowerCase()}`)?.machine)
    return machine && this.routesTo(machine, guildId) ? machine : null
  }

  /** By the name alone. Who sees the category may see that computer and write to it, which no more than a name gives. */
  named(category: string, guildId?: string | null): string | null {
    const machine = this.registered(machineName(category, this.botMachines, this.aliases))
    return machine && this.routesTo(machine, guildId) ? machine : null
  }

  // Kimaki names its category after the computer, or after its bot on Discord, and the hub can know that computer by
  // another word than both: set up under a name of its own, moved here from Discord. Such a category is of the one
  // computer that says it has projects in it, or whose own name it bears.
  async learnCategories() {
    const channels = await this.hub.twin.channels.all()
    const categories = channels.filter((c) => c.type === 4 && /^\s*kimaki\s/i.test(c.name ?? '') && !this.registered(machineName(c.name!, this.botMachines, this.aliases)))
    const nodes = this.hub.queues.machineNodes(), next: typeof this.learned = new Map(), twice = new Set<string>()
    for (const c of categories) {
      const own = plainName((c.name ?? '').trim().replace(/^kimaki\s+/i, ''))
      // What a computer says of a server it has no work in counts for nothing: it could take another's category away.
      const here = (machines: string[]) => machines.filter((m) => this.routesTo(m, c.guildId))
      const named = here(nodes.filter((n) => own && plainName(n.hostname) === own).map((n) => n.machine))
      const working = here([...new Set(channels.filter((i) => i.parentId === c.id).flatMap((i) => this.hub.inbox.projectsIn(i.id)))])
      const of = working.length ? working : named, machine = of.length === 1 ? this.registered(of[0]) : null
      const key = `${c.guildId ?? ''} ${(c.name ?? '').trim().toLowerCase()}`
      if (machine && next.has(key) && next.get(key)!.machine !== machine) twice.add(key)
      if (machine) next.set(key, { id: c.id, machine })
    }
    // Two of one name in a server, each of another computer: the name says neither.
    for (const key of twice) next.delete(key)
    const said = JSON.stringify([...next])
    if (said === JSON.stringify([...this.learned])) return
    this.learned = next
    this.hub.events.send('CATEGORY_MACHINES', {}, { shape: async (userId) => this.categoriesFor(await this.hub.access.listedChannels(userId), await this.hub.visibleMachines(userId)) })
  }

  /** The categories the page cannot tell by their names, for one person. */
  categoriesFor(listed: { has(id: string): boolean }, machines: ReadonlySet<string>): Record<string, string> {
    return Object.fromEntries([...this.learned.values()].flatMap(({ id, machine }) => (listed.has(id) && machines.has(machine.toLowerCase()) ? [[id, machine]] : [])))
  }

  // A dedicated server cannot route work elsewhere via a category name or a mirrored author.
  // Likewise its own machine has no authority over an identically named category in another server.
  routesTo(machine: string, guildId: string | null | undefined) {
    const { config } = this.hub.options
    const only = guildId ? this.byGuild.get(guildId) : undefined
    if (only && machineTrust(config, only) === 'semi') return only === machine
    return machineTrust(config, machine) === 'full'
  }

  // The machine a bot's message is from: its machine's Discord bot, or the hub bot (which every
  // hub-minted machine posts as) in a guild where only one does. Where none does, the only one there: the hub's admin in
  // its own server, or one that got a user of its own later and whose older posts are the hub bot's. The one rule for
  // session threads and services.
  machineOfAuthor(authorId: string, guildId: string | null | undefined): string | null {
    const machine = this.byDiscordBot.get(authorId) ?? (authorId === this.hub.options.config.botUserId && guildId ? (this.asHubBot.get(guildId) ?? this.byGuild.get(guildId)) : undefined)
    return machine && this.routesTo(machine, guildId) ? machine : null
  }

  /** The only computer of a guild: the hub bot there is its. Bots of others may have posted there too (writerMachine in the page's store.ts). */
  onlyMachineIn(guildId: string): string | null {
    const machine = this.asHubBot.get(guildId)
    return machine && this.routesTo(machine, guildId) ? machine : null
  }

  // The machine whose agent last posted in a thread.
  private machineOfPosts(messages: LiteMessage[], guildId: string | null) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!
      if (!m.bot) continue
      const machine = this.machineOfAuthor(m.authorId, guildId)
      if (machine) return machine
    }
    return null
  }

  private stopped = false

  async start() {
    this.stopped = false
    this.journal.start()
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS thread_machines (thread TEXT PRIMARY KEY, machine TEXT NOT NULL, at INTEGER NOT NULL)')
    for (const r of (await this.hub.store.db.execute('SELECT thread, machine FROM thread_machines')).rows) this.postedBy.set(String(r['thread']), String(r['machine']))
    await this.reloadBots()
    void this.links.start()
    void this.services.start()
    this.unobserve = this.hub.twin.observeDispatches((event, data: any) => {
      this.links.observe(event, data)
      this.services.observe(event, data)
      const channelId: string | undefined = event.startsWith('THREAD_') || event.startsWith('CHANNEL_') ? data?.id : data?.channel_id
      if (!channelId) return
      if (event === 'TYPING_START') this.types(channelId, TYPING_MS)
      if (event === 'MESSAGE_CREATE' && data?.author?.bot) this.typing.delete(channelId)
      if (/^(MESSAGE_(CREATE|UPDATE|DELETE)|TYPING_START|THREAD_(CREATE|UPDATE|DELETE))$/.test(event)) void this.recompute(channelId)
    })
    this.health = setInterval(() => { void this.learnCategories().catch((error) => console.error('[sessions]', error)); this.checkMachines(); this.lapse() }, 10_000)
    this.health.unref()
  }

  // Over a restart of the hub (carried.ts): the states as they were, until each is worked out again (warm).
  leave() {
    const now = performance.now()
    return {
      summaries: [...this.summaries.values()],
      viaDiscord: [...this.viaDiscord],
      removed: [...this.left],
      // Looked up in all a chat said for a month, for each agent that works: not again after every update. Only what
      // was found: an empty one may be a search still on its way, and nobody would look again.
      older: [...this.older].flatMap(([id, model]): Array<[string, ThreadModel]> => (model && this.summaries.has(id) ? [[id, model]] : [])),
      typing: [...this.typing].flatMap(([id, until]): Array<[string, number]> => (until > now ? [[id, until - now]] : [])),
      machines: this.lastMachines ? (JSON.parse(this.lastMachines) as MachineSummary[]) : [],
    }
  }
  // `older`, `removed`: a hub from before leaves none.
  hold({ summaries, viaDiscord, removed = [], older = [], typing, machines }: ReturnType<Sessions['leave']>) {
    this.machinesThen = machines
    this.viaDiscord = new Set(viaDiscord)
    this.left = new Set(removed)
    this.older = new Map(older)
    for (const [id, left] of typing) this.types(id, left)
    for (const s of summaries) {
      this.summaries.set(s.id, s)
      this.published.set(s.id, this.project(s))
      if (s.model) this.models.set(s.id, s.model)
      if (s.context !== undefined) this.contexts.set(s.id, s.context)
    }
  }
  private machinesThen: MachineSummary[] = []

  /** From before this moment nothing is asked of him any more. */
  private history = (now = Date.now()) => this.hub.daysThere.ago(HISTORY_DAYS, now)

  // Nothing happens in a thread nobody answers, so nothing else would look at its question again.
  private lapse() {
    const history = this.history()
    for (const s of this.summaries.values()) if ((s.state === 'waiting' || s.state === 'failed') && Date.parse(s.since) <= history) void this.recompute(s.id)
  }

  private types(channelId: string, ms: number) {
    this.typing.set(channelId, performance.now() + ms)
    clearTimeout(this.timers.get(channelId))
    this.timers.set(channelId, setTimeout(() => void this.recompute(channelId), ms + 50).unref())
  }

  /** Every chat that could be at work has been looked at: until then list() lacks some, after a crash all of them. */
  warmed = false

  // Every open thread's state, worked out once the hub is up: with a large
  // imported history this takes tens of seconds and keeps the database busy,
  // so nothing at start (remote machines connecting) waits for it.
  async warm(comingBackMs = COMING_BACK_MS) {
    // Threads active in the last 30 days, or since he was last there for long enough; an older one joins when something happens in it.
    const since = idAt(Math.min(this.history(), Date.now() - WARM_DAYS * 86_400_000))
    const threads = (await this.prisma.channel.findMany({ where: { guildId: { in: [...this.hub.guildIds] }, OR: [{ type: { in: [...THREAD_TYPES] } }, { id: { in: this.hub.agentChats.all() } }], archived: false }, select: { id: true, lastMessageId: true } })).filter((t) => t.lastMessageId && compareSnowflakes(t.lastMessageId, since) >= 0).sort((a, b) => compareSnowflakes(b.lastMessageId!, a.lastMessageId!))
    // Most were left by the last hub, with nobody at work and nothing said since: those stand. An update may
    // read them otherwise, so they are looked at too, once whoever comes back has been answered.
    const later = new Set(threads.filter((t) => this.stands(t.id, t.lastMessageId)).map((t) => t.id))
    for (const id of new Set([...threads.map((t) => t.id), ...this.summaries.keys()])) if (!later.has(id)) await this.look(id)
    this.warmed = true
    void pause(comingBackMs, undefined, { ref: false }).then(async () => {
      for (const id of later) await this.look(id, UNHURRIED_MS)
    })
  }

  private async look(id: string, rest = 0) {
    if (this.stopped) return
    await this.recompute(id, { quiet: true }).catch((error) => console.error('[sessions]', error))
    await (rest ? pause(rest, undefined, { ref: false }) : new Promise((resolve) => setImmediate(resolve)))
  }

  private stands(id: string, lastMessageId: string | null) {
    const kept = this.summaries.get(id)
    return !!kept && kept.lastMessageId === lastMessageId && (kept.state === 'idle' || kept.state === 'done') && kept.runStartedAt == null && !this.published.get(id)?.activity?.working
  }

  stop() {
    this.stopped = true
    this.activity.stop()
    for (const timer of this.stepExpiry.values()) clearTimeout(timer)
    this.stepExpiry.clear()
    this.journal.stop()
    this.unobserve?.()
    this.links.stop()
    this.services.stop()
    if (this.health) clearInterval(this.health)
    for (const timer of this.timers.values()) clearTimeout(timer)
  }

  list(): SessionSummary[] {
    return [...this.published.values()]
  }

  // A machine's hub credential posts in a channel (before the message is written, so the state
  // worked out from it already knows whose thread it is). Kept for threads only. A machine whose Kimaki says what it
  // runs takes a thread over from another only while it runs it: else it is an agent's word to the one that works there.
  async posted(channelId: string, machine: string | undefined) {
    if (!machine || this.postedBy.get(channelId) === machine) return
    if (this.worksIn(channelId) && this.activity.get(machine, channelId)?.running === false) return
    const channel = await this.prisma.channel.findUnique({ where: { id: channelId }, select: { id: true, type: true } })
    if (!channel || !this.hub.agentChats.has(channel)) return
    this.postedBy.set(channelId, machine)
    await this.hub.store.db.execute({ sql: 'INSERT INTO thread_machines (thread, machine, at) VALUES (?, ?, ?) ON CONFLICT(thread) DO UPDATE SET machine = excluded.machine, at = excluded.at', args: [channelId, machine, Date.now()] })
  }

  /** Whose credential wrote here as the one that works here. */
  worksIn(channelId: string): string | null {
    return this.registered(this.postedBy.get(channelId))
  }

  /** Who the agents' messages are by: the hub's bot, and the machines' own on Discord. */
  agentAuthors() {
    return [this.hub.options.config.botUserId, ...this.byDiscordBot.keys()]
  }

  /** As the devices were told it: with the word of its own computer (project). */
  toldOf(id: string): SessionSummary | undefined {
    return this.published.get(id) ?? this.summaryOf(id)
  }

  summaryOf(id: string): SessionSummary | undefined {
    return this.summaries.get(id)
  }

  // Threads whose place names a removed computer: once worked out anew that is all that says whose they were.
  private left = new Set<string>()

  /** Its computer was removed, or one of that name was added. */
  computerChanged(name: string) {
    if (this.hub.gone.has(name)) {
      this.activity.forget(name)
      this.activity.forget(name, true)
      this.activity.untold(name)
    }
    for (const s of this.summaries.values()) if (s.machine?.toLowerCase() === name) this.publish(s)
    else if (this.left.has(s.id)) void this.recompute(s.id)
  }

  /** By its computer's own word: no run and no subagent of it goes on, and none waits for him. False while that computer is silent. */
  atRest(id: string): boolean {
    const machine = this.summaries.get(id)?.machine ?? null, now = this.activity.get(machine, id)
    return !!now && !this.activity.isStale(machine) && !now.running && !now.workers && !now.waiting
  }

  // A summary with the queue fields as the machine's bot last said them.
  private withQueue(summary: SessionSummary): SessionSummary {
    const { sendChoice: _, sendAdd: __, queued: ___, sleep: ____, ...rest } = summary
    return { ...rest, ...this.hub.queues.summary(summary.id, summary.machine, this.viaDiscord.has(summary.id)) }
  }

  // Never use a bot-supplied id to pick an audience. Bind the report to this
  // thread's independently resolved machine, then use normal session delivery.
  private project(stored: SessionSummary): SessionSummary {
    const summary = this.runsOn(stored)
    // Nobody is there to take his answer, or to try again.
    if (this.hub.gone.has(summary.machine) || this.left.has(summary.id)) return { ...summary, state: 'idle', runStartedAt: null, activity: { working: false, workers: false, source: 'signals' } }
    const owner = this.activity.get(summary.machine, summary.id)
    if (this.activity.isStale(summary.machine)) {
      // What it asked still waits for him, whoever knew of it, until he writes there. What it did may be over: that is said, and when it was.
      const said = this.activity.lastDid(summary.machine, summary.id)
      const last = said?.did === 'waiting' && Date.parse(summary.since) > said.at ? undefined : said, did = last?.did
      return { ...summary, state: did === 'waiting' ? 'waiting' : summary.state === 'busy' ? 'idle' : summary.state, runStartedAt: null,
        activity: { working: false, workers: false, source: 'stale', ...(last && { outOfReach: true as const }), ...(last && did && did !== 'waiting' && { last: { did, at: last.at } }) } }
    }
    // A report describes execution, not whether the person has answered a
    // question in chat. Keep that question until the conversation resolves it.
    const waiting = summary.state === 'waiting' || owner?.waiting
    const ended = this.activity.ended(summary.machine, summary.id), quietAt = this.activity.quietAt(summary.machine)
    const workers = owner?.workers ?? false
    // Subagents it left in the background are its background work, not the agent at work.
    const background = owner?.background
    const working = owner ? (workers && !background) || (owner.running && !owner.waiting) :
      !waiting && summary.state !== 'failed' && (summary.runStartedAt != null || this.hub.liveRuns.read(summary.id).run !== null ||
        (this.typing.get(summary.id) ?? 0) > performance.now() || (summary.state === 'busy' && !!summary.lastStep && Date.parse(summary.since) + 18_000 > Date.now()))
    const state = waiting ? 'waiting' : working ? 'busy' : owner && summary.state === 'busy' ? 'idle' : summary.state
    // Of all that goes on beside it what ends last. Its computer leaves out what reports to a job card: the card tells that.
    const ends = background ? lastEnds([owner.endsAt && owner.endsFrom ? { from: owner.endsFrom, to: owner.endsAt } : null, ...this.hub.jobs.ends(summary.id)]) : null
    return { ...summary, state, runStartedAt: owner ? (owner.running || (workers && !background) ? owner.startedAt ?? null : null) : summary.runStartedAt,
      activity: { working, workers, source: owner ? 'agent' : 'signals', ...(background && { background, ...(ends && { endsAt: ends.to, endsFrom: ends.from }) }), ...(owner?.running && quietAt !== undefined && { quietAt }), ...(ended && { ended }) } }
  }

  /** What its agent runs on by the newer word: its computer's, or the chat's. The end of a run names what that one ran on, and is no choice. */
  private runsOn(summary: SessionSummary): SessionSummary {
    const now = this.activity.now(summary.machine, summary.id)
    if (!now) return summary
    const said = this.saidAt.get(summary.id), { model: chat, context: _, ...rest } = summary, same = chat?.id === now.model
    const model = said && said.model > now.at ? chat : { provider: now.provider, id: now.model, ...(now.effort && { effort: now.effort }), ...(same && chat.name && { name: chat.name }), ...(chat?.agent && { agent: chat.agent }) }
    // One without a number may not have measured yet: of the same model, what the chat said last still holds.
    const context = (said && said.context > now.at) || (same && now.context === undefined) ? summary.context : now.context === null ? 'compacted' : now.context
    return { ...rest, ...(model && { model }), ...(context !== undefined && { context }) }
  }

  private publish(summary: SessionSummary, quiet = false) {
    const next = this.project(summary)
    clearTimeout(this.stepExpiry.get(next.id))
    this.stepExpiry.delete(next.id)
    if (next.activity?.source === 'signals' && next.lastStep && next.state === 'busy' && next.runStartedAt == null) {
      const remains = Date.parse(next.since) + 18_000 - Date.now()
      if (remains > 0) this.stepExpiry.set(next.id, setTimeout(() => {
        const current = this.summaries.get(next.id)
        if (current) this.publish(current)
      }, remains).unref())
    }
    const before = this.published.get(summary.id)
    if (JSON.stringify(before) === JSON.stringify(next)) return
    this.published.set(summary.id, next)
    if (quiet && !next.activity?.working && next.state !== 'waiting' && !before) return
    this.emit('SESSION_STATE', next)
    if (before?.machine !== next.machine || before?.state !== next.state || before?.activity?.working !== next.activity?.working) this.checkMachines()
  }

  /** A job card of the thread was told anew: where another end counts now, the thread is told with it. */
  jobTold(id: string) {
    const summary = this.summaries.get(id)
    if (summary && this.activity.get(summary.machine, id)?.background) this.publish(summary)
  }

  liveChanged(id: string) {
    const summary = this.summaries.get(id)
    if (summary) this.publish(summary)
    else void this.recompute(id)
  }

  // The machine's bot said hello, left, or reported: only those fields change.
  queueChanged(ids: Iterable<string>) {
    for (const id of ids) {
      const before = this.summaries.get(id)
      if (!before) continue
      // Whose thread it is may only now be known: the machine that reports a list for it.
      if (!before.machine) {
        void this.recompute(id)
        continue
      }
      const summary = this.withQueue(before)
      if (JSON.stringify(before) === JSON.stringify(summary)) continue
      this.summaries.set(id, summary)
      this.publish(summary)
    }
  }

  // A fresh connection can have missed the end of a run. Read the current bound
  // record before handing it a clock; a cached UI state is not a start event.
  async forView(visible: Set<string>, readable: Set<string>) {
    const sessions: SessionSummary[] = []
    for (const s of this.summaries.values()) {
      if (!visible.has(s.id)) continue
      const readClock = (s.state === 'busy' || s.runStartedAt != null) && this.usesJournal(s.machine, s.id)
      const session = this.project(readClock ? { ...s, runStartedAt: await this.journal.startedAt(s.id) } : s)
      sessions.push(readable.has(s.id) ? session : withoutWords(session))
    }
    return sessions
  }

  // An answer may already be in history while its state change is still being
  // derived. Let the running read and one coalesced follow-up publish first: they
  // saw everything written before this was asked, also when a third is running by now.
  async questionSettled(id: string) {
    for (let i = 0; i < 2; i++) await this.pending.get(id)
    return true
  }

  // Coalesces bursts (a streaming agent edits its message many times a second):
  // one run at a time per thread, and one more after it if anything arrived meanwhile.
  recompute(channelId: string, { quiet = false } = {}): Promise<void> {
    const running = this.pending.get(channelId)
    if (running) {
      this.dirty.add(channelId)
      return running
    }
    const job = this.compute(channelId, quiet)
      .catch(() => {})
      .finally(() => {
        this.pending.delete(channelId)
        if (this.dirty.delete(channelId)) void this.recompute(channelId)
      })
    this.pending.set(channelId, job)
    return job
  }

  // The thread's recent conversation, oldest first: to its end, or up to one message.
  private async recent(channelId: string, upTo?: string): Promise<LiteMessage[]> {
    const found = await this.prisma.message.findMany({ where: { channelId, ...(upTo && { id: { lte: upTo } }) }, orderBy: { id: 'desc' }, take: RECENT, select: READ })
    // A board carrier is not part of the conversation.
    const carriers = this.hub.boards.carriers(found.map((r) => r.id))
    // Nor is a Workspace card (workspace-items.ts): the hub posts it for the agent, it says nothing of the run.
    // One that asks for keys counts while it waits for them.
    const rows = found.filter((r) => !carriers.has(r.id) && !r.extra?.includes('"workspace":{') && askState(r.extra) !== 'over' && !fromFriend(r.extra))
    const authors = await this.hub.twin.users.get(rows.map((r) => r.authorId))
    return rows.reverse().map((r) => ({
      id: r.id,
      authorId: r.authorId,
      bot: authors.get(r.authorId)?.bot === true,
      type: r.type,
      content: r.content,
      components: safeJson(r.components),
      attachments: safeJson(r.attachments),
      timestamp: r.timestamp.toISOString(),
      ...deliveryOf(r.extra),
      ...(askState(r.extra) === 'open' && { keys: true as const }),
    }))
  }

  // An agent goes on after it has asked. What he can answer by a press stays open, however much came after it, until he does
  // or writes: past what recent() read it is looked for here, once for each stretch of the turn, and handed over with the
  // words above it. The newest one, or the one named.
  private async askedAbove(channelId: string, messages: LiteMessage[], one?: string): Promise<LiteMessage[]> {
    const { ownerUserId } = this.hub.options.config, oldest = messages[0]?.id
    if (!oldest || messages.some((m) => startsTurn(m, ownerUserId))) {
      this.asked.delete(channelId)
      return oldest ? this.keysAbove(channelId, oldest, one) : []
    }
    const known = this.asked.get(channelId), since = idAt(this.history())
    let ids = known?.ids.filter((id) => id > since) ?? [], upTo = oldest
    if (known?.upTo !== oldest) {
      const rows = await this.hub.twin.readBeside<{ id: string; authorId: string; type: number; components: string; extra: string | null }>(`SELECT id, authorId, type, components, extra FROM Message
        WHERE channelId = ? AND id >= ? AND id < ? AND (authorId = ? OR components LIKE '%"custom_id"%' OR extra LIKE '%"secret_ask":{%') ORDER BY id DESC`, [channelId, known?.upTo ?? since, oldest, ownerUserId])
      const his = rows.findIndex((r) => startsTurn({ ...r, ...deliveryOf(r.extra) }, ownerUserId))
      const turn = rows.slice(0, his < 0 ? undefined : his)
      const found = turn.filter((r) => answerable({ components: safeJson(r.components), keys: askState(r.extra) === 'open' || undefined })).map((r) => r.id)
      ids = his < 0 ? [...found, ...ids.filter((id) => !known || id < known.upTo)] : found
      // One of his that still waits starts a turn once it is delivered: from there on it is read again until then.
      upTo = turn.findLast((r) => r.authorId === ownerUserId && isWaiting(deliveryOf(r.extra)))?.id ?? oldest
    }
    this.asked.set(channelId, { upTo, ids })
    for (const id of ids.filter((i) => !one || i === one)) {
      const above = await this.recent(channelId, id), asking = above.at(-1)
      if (asking?.id === id && inTurn(asking) && answerable(asking)) return above
      ids.splice(ids.indexOf(id), 1)
    }
    return this.keysAbove(channelId, oldest, one)
  }

  // Also from before what he wrote last.
  private async keysAbove(channelId: string, oldest: string, one?: string): Promise<LiteMessage[]> {
    const keys = this.hub.secretAsks.open(channelId)
    return keys && BigInt(keys) > BigInt(idAt(this.history())) && BigInt(keys) < BigInt(oldest) && (!one || one === keys) ? this.recent(channelId, keys) : []
  }

  // The words of one question of a thread while it is open: null once it is answered or gone, also
  // when a newer one is open beside it.
  async question(channelId: string, messageId: string): Promise<string | null> {
    const { ownerUserId } = this.hub.options.config
    const recent = await this.recent(channelId)
    const above = recent.some((m) => m.id === messageId) ? [] : await this.askedAbove(channelId, recent, messageId)
    const turn = askedTurn([...above, ...recent], ownerUserId)
    const open = turn.find((m) => m.id === messageId && asks(m, ownerUserId) && !answered(turn, ownerUserId)(m))
    if (!open) return null
    const choices = choicesOf(open)
    return askWords({ text: clip(line(asked(saidIn(turn, open, ownerUserId), ownerUserId)), 160), before: choices && before(turn, open, choices), choices }) ?? ''
  }

  // Its agent's posts, its category, the credential that posted here, or a queue report.
  private behind(thread: { id: string; guildId: string | null }, messages: LiteMessage[], category: string | null | undefined): string | null {
    const source = this.registered(this.hub.agentChats.machineOf(thread.id)) ?? this.machineOfPosts(messages, thread.guildId) ?? (category ? this.machineOf(category, thread.guildId) : null) ?? this.registered(this.postedBy.get(thread.id)) ?? this.registered(this.hub.queues.reporter(thread.id))
    return source && this.routesTo(source, thread.guildId) ? source : null
  }

  /** The computer whose agent works in a chat, also in a closed one, which has no summary. */
  async machineAt(channelId: string): Promise<string | null> {
    const summary = this.summaryOf(channelId)
    if (summary) return summary.machine
    const thread = await this.prisma.channel.findUnique({ where: { id: channelId } })
    if (!thread || !this.hub.agentChats.has(thread) || !this.hub.guildIds.has(thread.guildId ?? '')) return null
    const parent = !THREAD_TYPES.has(thread.type) ? thread : thread.parentId ? await this.prisma.channel.findUnique({ where: { id: thread.parentId } }) : null
    const category = parent?.parentId ? await this.prisma.channel.findUnique({ where: { id: parent.parentId } }) : null
    return this.behind(thread, await this.recent(channelId), category?.name)
  }

  private async compute(channelId: string, quiet: boolean) {
    const { config } = this.hub.options
    const thread = await this.prisma.channel.findUnique({ where: { id: channelId } })
    if (!thread || !this.hub.agentChats.has(thread) || !this.hub.guildIds.has(thread.guildId ?? '') || thread.archived) {
      this.viaDiscord.delete(channelId)
      this.published.delete(channelId)
      this.models.delete(channelId)
      this.contexts.delete(channelId)
      this.saidAt.delete(channelId)
      this.older.delete(channelId)
      this.asked.delete(channelId)
      if (this.summaries.delete(channelId) && !quiet) this.emit('SESSION_STATE', { id: channelId, removed: true })
      return
    }
    const messages = await this.recent(channelId)
    // A channel where an agent talks is its own project.
    const parent = !THREAD_TYPES.has(thread.type) ? thread : thread.parentId ? await this.prisma.channel.findUnique({ where: { id: thread.parentId } }) : null
    const category = parent?.parentId ? await this.prisma.channel.findUnique({ where: { id: parent.parentId } }) : null
    // deriveState counts in wall time, as the stamps of its messages do: the typing that is left
    // (kept on the monotonic clock) is handed to it as a wall time.
    const now = Date.now()
    const typingLeft = (this.typing.get(channelId) ?? 0) - performance.now()
    const derive = (said: LiteMessage[]) => deriveState(said, config.ownerUserId, { typingUntil: typingLeft > 0 ? now + typingLeft : 0, now, history: this.history(now) })
    let derived = derive(messages)
    const above = derived.state === 'waiting' ? [] : await this.askedAbove(channelId, messages)
    if (above.length) derived = derive([...above, ...messages])
    const lines = this.agentLines(messages), said = lines.map((m) => m.content), model = this.modelOf(channelId, said), context = contextUsed(said) ?? this.contexts.get(channelId)
    if (context !== undefined) this.contexts.set(channelId, context)
    const last = (says: (line: string) => boolean) => Date.parse(lines.findLast((m) => says(m.content))?.timestamp ?? '') || 0
    this.saidAt.set(channelId, { model: last(choosesModel), context: last((line) => contextUsed([line]) !== undefined) })
    const machine = this.behind(thread, messages, category?.name)
    if (!machine && category?.name && this.hub.gone.has(machineName(category.name, [...this.hub.gone.names], this.aliases))) this.left.add(channelId)
    else this.left.delete(channelId)
    // Opening a thread, editing a tool line and reconnecting can all change `since`.
    // None can create a clock. A bound source can also report a run before any text arrives.
    const readClock = (quiet || derived.state === 'busy' || this.journal.cached(channelId)) && this.usesJournal(machine, channelId)
    const runStartedAt = readClock ? await this.journal.startedAt(channelId) : null
    if (this.stopped) return
    if (runStartedAt !== null && (derived.state === 'idle' || derived.state === 'done')) {
      derived.state = 'busy'
    }
    // Its agent's newest post came from a machine's Discord bot (mirrored), not from the hub's.
    const agent = [...messages].reverse().find((m) => m.bot && (this.byDiscordBot.has(m.authorId) || m.authorId === config.botUserId))
    if (agent && this.byDiscordBot.has(agent.authorId)) this.viaDiscord.add(channelId)
    else this.viaDiscord.delete(channelId)
    const summary: SessionSummary = this.withQueue({
      id: channelId,
      title: plainText(thread.name ?? '') || 'untitled',
      projectId: parent?.id ?? null,
      project: parent?.name ?? null,
      machine,
      lastMessageId: thread.lastMessageId,
      ...derived,
      runStartedAt,
      ...(model && { model }),
      ...(context !== undefined && { context }),
    })
    this.summaries.set(channelId, summary)
    this.publish(summary, quiet)
    // Lists show its model beside it. After a start of the hub a long run's recent steps name none.
    if (!model?.provider && (derived.state === 'busy' || derived.state === 'waiting')) void this.lookOlder(channelId).catch(() => this.older.delete(channelId))
  }

  private agentLines(messages: LiteMessage[]) {
    return messages.filter((m) => m.bot && (m.authorId === this.hub.options.config.botUserId || this.byDiscordBot.has(m.authorId)))
  }
  // The recent chat's model, filled in from what was read before (the last result, or an older line
  // looked up when the thread was opened). Nothing here reads past the recent messages.
  private modelOf(channelId: string, contents: string[]) {
    const last = this.models.get(channelId), older = this.older.get(channelId)
    const known = last && older && last.id === older.id ? { ...last, provider: last.provider ?? older.provider, agent: last.agent ?? older.agent } : (last ?? older ?? null)
    const model = threadModel(contents, known)
    this.models.set(channelId, model)
    return model
  }

  // Once per thread, when someone opens it, or while its agent works or asks, and its recent chat named
  // no model with its provider: the newest lines of the last 30 days that do. A run's footer names the
  // model it ran on, also after a switch no line told of. Never for every thread at a start.
  private async lookOlder(channelId: string) {
    if (this.older.has(channelId) || this.models.get(channelId)?.provider) return
    this.older.set(channelId, null)
    const authors = this.agentAuthors()
    const since = new Date(Date.now() - OLDER_DAYS * 86_400_000).toISOString().replace('Z', '+00:00')
    const newest = (lines: string, take: number) => this.hub.twin.readBeside<{ id: string; content: string }>(`SELECT id, content FROM Message
      WHERE channelId = ? AND authorId IN (${authors.map(() => '?').join()}) AND timestamp >= ? AND (extra IS NULL OR extra NOT LIKE '%"writer":{"friend"%') AND (${lines}) ORDER BY id DESC LIMIT ${take}`, [channelId, ...authors, since])
    const [footer, named] = await Promise.all([
      newest(`content LIKE '-# *%' AND content LIKE '% ⋅ %'`, 1),
      newest(`content LIKE '-# *using %' OR content LIKE 'Model set for this session:%' OR content LIKE '-# Switched model to %'
        OR (content LIKE '-# retrying %' AND content LIKE '%' || char(10) || '-# Switched to %') OR (content LIKE '-# ✗ %' AND content LIKE '%' || char(10) || '-# Resumed on %')`, 2),
    ])
    const rows = [...named, ...footer].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    const line = threadModel(rows.map(row => row.content))
    if (!line) return
    const used = contextUsed(rows.map((row) => row.content))
    if (used !== undefined && !this.contexts.has(channelId)) this.contexts.set(channelId, used)
    const { next: _, ...older } = line
    this.older.set(channelId, older)
    await this.recompute(channelId)
  }

  /** A bot said hello, and what it can do. */
  async botSays(key: string, features: readonly string[]) {
    await this.hub.store.setBotTakes(key.split(':')[0]!, MESSAGE_FEATURES.filter((feature) => features.includes(feature)))
  }

  async machines(sessions: Iterable<SessionSummary> = this.published.values()): Promise<MachineSummary[]> {
    const categories = (await this.hub.twin.channels.all()).filter((c) => c.type === 4 && this.hub.guildIds.has(c.guildId ?? '')).sort((a, b) => a.position - b.position)
    await this.reloadBots()
    const bots = (await this.hub.store.listBots()).filter((b) => !b.revokedAt)
    const connected = this.hub.twin.connectedGatewayTokens()
    const counts = new Map<string, Pick<MachineSummary, 'waiting' | 'running' | 'failed'>>()
    for (const { machine, state, activity } of sessions) {
      if (state === 'busy' && activity && !activity.working) continue
      if (!machine || (state !== 'waiting' && state !== 'busy' && state !== 'failed')) continue
      const key = machine.toLowerCase()
      const total = counts.get(key) ?? { waiting: 0, running: 0, failed: 0 }
      total[state === 'busy' ? 'running' : state]++
      counts.set(key, total)
    }
    const agentGuilds = await this.hub.channelAgents.guilds(bots), agentJoins = await this.hub.channelAgents.joins(bots)
    // A machine in several guilds has a category in each: list it once.
    const seen = new Set<string>()
    const summary = (name: string): MachineSummary => {
      const bot = bots.find((b) => b.machine.toLowerCase() === name.toLowerCase())
      const key = bot && `${bot.clientId}:${bot.secretHash}`
      // On its way back after a restart of the hub: what it can do is as it was.
      const then = this.hub.carried.holds(name) ? this.machinesThen.find((m) => m.name === name) : undefined
      const here = this.hub.queues.connected(name)
      const reads = here ? this.hub.threadReading.offered(name, key) : then?.features?.includes(READS_THREADS_FEATURE)
      const goesOn = here ? this.hub.queues.hasFeature(name, GOES_ON_FEATURE, key) : then?.features?.includes(GOES_ON_FEATURE)
      const signs = here ? this.hub.queues.hasFeature(name, SIGN_IN_FEATURE, key) : then?.features?.includes(SIGN_IN_FEATURE)
      const takes = MESSAGE_FEATURES.filter((feature) => here ? this.hub.queues.hasFeature(name, feature, key) : (then?.features ?? bot?.takes)?.includes(feature))
      const online = key ? connected.has(key) || this.hub.carried.holds(name) : null
      const can = [...(key && this.hub.machineProjects.available(name, key) ? [PROJECTS_FEATURE] : []), ...(reads ? [READS_THREADS_FEATURE] : []), ...(goesOn ? [GOES_ON_FEATURE] : []), ...takes, ...(signs ? [SIGN_IN_FEATURE] : [])]
      return {
        name,
        online,
        ...(online === false && { away: this.hub.computerStates.away(name) }),
        ...(bot && { registration_id: projectRegistrationId(bot.clientId) }),
        ...(counts.get(name.toLowerCase()) ?? { waiting: 0, running: 0, failed: 0 }),
        ...(then?.features && { features: then.features }),
        ...(then?.agent_guilds && { agent_guilds: then.agent_guilds }),
        ...(can.length > 0 && { features: can }),
        ...(agentGuilds.has(name.toLowerCase()) && { agent_guilds: agentGuilds.get(name.toLowerCase())! }),
        ...(agentJoins.get(name.toLowerCase())?.length && { agent_joins: agentJoins.get(name.toLowerCase())! }),
      }
    }
    const listed = categories.flatMap((category) => {
      const name = this.machineOf(category.name ?? '', category.guildId)
      if (!name || seen.has(name.toLowerCase())) return []
      seen.add(name.toLowerCase())
      return [summary(name)]
    })
    // A machine whose Kimaki answers in Home #general (kimaki-general.ts, --default-channel) may
    // have no category: its hub bot names it. The hub's own bots are no machines, and a bot with a
    // name of its own (an assistant) is one only once its Kimaki has said hello.
    const ownUsers = await this.hub.store.botUsers()
    const kimaki = (machine: string) => this.hub.queues.helloed(machine) || this.hub.inbox.speaksDelivery(machine)
    for (const bot of bots) {
      const key = bot.machine.toLowerCase()
      if (seen.has(key) || key === TALK_MACHINE || key === ADMIN_MACHINE) continue
      if (ownUsers.has(bot.machine) && !kimaki(bot.machine)) continue
      seen.add(key)
      listed.push(summary(bot.machine))
    }
    return listed
  }

  /** How each computer is, and whether the hub has an agent at all. */
  async computers(machines?: MachineSummary[]) {
    const [list, general] = [machines ?? await this.machines(), this.hub.options.config.generalAgent]
    // Home's agent with a name of its own is not listed until its Kimaki has said hello.
    const unlisted = general && !list.some((m) => m.name === general.machine) && [...this.hub.botTokens.values()].includes(general.machine)
    return computers(unlisted ? [...list, { name: general.machine, online: false }] : list, this.hub.options.paths, general)
  }

  private lastAgent: string | null = null
  private checkingMachines = false
  private machinesDirty = false
  checkMachines() {
    if (this.checkingMachines) {
      this.machinesDirty = true
      return
    }
    this.checkingMachines = true
    void this.machines().then(async (machines) => {
      const { agent } = await this.computers(machines)
      if (this.stopped) return
      if (agent !== this.lastAgent) this.hub.events.send('HOME_AGENT', { agent }, { guildId: this.hub.options.config.guildId })
      this.lastAgent = agent
      const key = JSON.stringify(machines)
      if (key === this.lastMachines) return
      this.lastMachines = key
      this.emit('MACHINES_UPDATE', machines)
    }).catch((error) => console.error('[machines]', error)).finally(() => {
      this.checkingMachines = false
      if (this.machinesDirty && !this.stopped) {
        this.machinesDirty = false
        this.checkMachines()
      }
    })
  }
}

// Agent bots name a category after their machine: a category is a machine when
// its name is a registered bot's machine, or starts with "Kimaki " (Kimaki's own naming).
// aliases: a machine's Discord bot name (lower case) -> the machine.
export function machineName(category: string, botMachines: string[] = [], aliases: Record<string, string> = {}): string | null {
  return categoryMachine(category, botMachines, aliases) ?? /^kimaki\s+(.+)$/i.exec(category.trim())?.[1]!.trim() ?? null
}

export function deliveryOf(extra: string | null): Pick<LiteMessage, 'delivery' | 'outcome'> {
  if (!extra?.includes('"delivery"')) return {}
  try {
    const parsed = JSON.parse(extra) as { delivery?: unknown; delivery_outcome?: unknown }
    return { ...(typeof parsed.delivery === 'string' && { delivery: parsed.delivery }), ...(typeof parsed.delivery_outcome === 'string' && { outcome: parsed.delivery_outcome }) }
  } catch {
    return {}
  }
}

function safeJson(value: string) {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}
