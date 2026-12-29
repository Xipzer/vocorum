// The words of a failure: what failed in a few words, detail only when it changes what he
// would do. Shared by every error the app shows (ErrorPill.tsx, ErrorRow.tsx).

import { TOO_LARGE_FOR_FRIEND } from '../../src/connect-words.ts'

// A reason worth his line, in our words: a cause we know (no access, a file too large, no connection) is said
// the one way below. Anything else, a server's sentence or an engine's ("Load failed", "The network connection
// was lost.", an SSL complaint, a status code), is not his to read: the note says only what failed, and the
// raw reason is its title. An allow-list, so a string no one has seen yet can never reach his line.
const KNOWN: [RegExp, string][] = [
  [/failed to fetch|\bload failed\b|network ?error|network connection was lost|internet connection appears to be offline|not connected to the internet|\b(ssl|tls)\b|secure connection|certificate|ECONN\w*|ETIMEDOUT|timed? ?out|could not connect|can['’]t reach the hub|couldn’t connect to the hub/i, 'Couldn’t connect to the hub.'],
  [/missing permissions|cannot send( messages)? here|don['’]t have permission|no permission|not permitted/i, 'You can’t post here.'],
  [/disk of the hub.s computer is full/i, 'The disk of the hub’s computer is full.'],
  [/^A file for a friend can have up to/, TOO_LARGE_FOR_FRIEND],
  [/too large|payload too big|file size/i, 'The file is too large.'],
  [/rate ?limit|too many requests|slow ?mode/i, 'Too many at once. Wait a moment.'],
  [/microphone stopped/i, 'The microphone stopped.'],
  [/recording was interrupted/i, 'The recording was interrupted.'],
  [/thread (is )?(archived|locked|closed)/i, 'The thread is closed.'],
  [/thread access changed/i, 'Thread access changed.'],
  [/account changed/i, 'The account changed.'],
  [/hub is on another computer now/i, 'Your hub is on another computer now.'],
  [/damaged on this device/i, 'It was damaged on this device.'],
]
export const reasonFor = (why: string | undefined) => (why ? KNOWN.find(([cause]) => cause.test(why))?.[1] : undefined)

const GONE = /^(unknown \w+|not found)\b/i, REFUSED = /^missing permissions?\b/i
const GONE_SAID = 'It is no longer there.', AWAY_SAID = "Can't reach the hub."
/** A change that may have been made: said alone, as "It was not changed." before it would be the opposite. */
export const UNSURE = 'The hub did not answer. The change may have been made: check before trying again.'
const ENGINE = new Set(['TypeError', 'SyntaxError', 'RangeError', 'ReferenceError', 'NetworkError', 'UnknownError', 'InvalidStateError'])
// A browser has many names for its own (a full disk, a closed database): one class holds them all.
const ofEngine = (error: Error) => ENGINE.has(error.name) || (typeof DOMException !== 'undefined' && error instanceof DOMException)
// 502 and 504 also come from the app when the hub is away ("Can't reach the hub. …", protocol.rs) and from a hub whose
// machine, or Discord, did not answer: that is a sentence. "connect ECONNREFUSED …" and "…: fetch failed" are none,
// nor is "Bad gateway".
const SENTENCE = /^(?!.*\(os error)[A-Z][^\s:_{}]*(\s+[^\s:_{}]+){2,}$/

/** Why something failed, in words for him, or nothing. The app's own words are said as they are, and so is what the hub
 *  refuses in a sentence ("You can keep 500 bookmarks. Remove one to save another."). A hub that broke, an engine's
 *  words, and the hub's terms for a thing that is gone or not allowed are not his to read. */
export function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error === 'string' ? error : ''
  const said = error.message.trim()
  if (ofEngine(error)) return reasonFor(said) ?? ''
  // The app says above everything that the hub is away, and when it is back: here the few words are enough.
  if (said.startsWith(AWAY_SAID)) return AWAY_SAID
  // An ApiError's status; not imported, as this file is in the hub's own build too.
  const status = (error as { status?: unknown }).status
  if (typeof status !== 'number' || !status) return said
  if (status === 500 || ((status === 502 || status === 504) && !SENTENCE.test(said))) return ''
  return GONE.test(said) ? GONE_SAID : REFUSED.test(said) ? 'You don’t have permission.' : said
}

/** What the app around the page answers when it could not do something: a plain string, its own sentence ("Only attachments
 *  can be copied") or its machinery's ("error sending request for url (…)"). The second is not his to read. */
export const appSaid = (why: unknown) => (typeof why !== 'string' ? undefined : SENTENCE.test(why.trim()) ? why.trim() : reasonFor(why))

/** What the desktop app answers when he cancelled an update where the system asks for his password (not_installed.rs). */
export const UPDATE_CANCELLED = 'The update was cancelled and stays ready.'
// He called it off himself (writes.ts, or in the system's own window): there is nothing to say.
const calledOff = (error: unknown) => error === UPDATE_CANCELLED || (stopped(error) && !(error as Error).message)
// One that stopped on its way, or was never answered, says itself what became of it.
const stopped = (error: unknown) => error instanceof Error && ((error as { reason?: unknown }).reason === 'called-off' || error.message === UNSURE)

// Said by the request itself, where who asked has no words of its own.
const byRequest = (error: unknown) => (error instanceof Error ? (error as { notDone?: string }).notDone : undefined)

/** A failure as he reads it; empty for a press he called off. */
export function failureText(error: unknown, what = byRequest(error)) {
  if (calledOff(error) || error === '') return ''
  const why = reasonOf(error)
  // Neither of these alone says what.
  return (why === GONE_SAID || why === AWAY_SAID) && what ? `${what} ${why}` : why || what || 'That didn’t work.'
}

/** `what` was not done, and why where there is a reason for him: "The message was not pinned. It is no longer there." */
export const because = (what: string, error: unknown) => stopped(error) ? (error as Error).message : `${what} ${reasonOf(error)}`.trim()

/** What a small pill says, drawn: one sentence alone has no full stop there, as a title has none. Several keep theirs. */
export const saidAlone = (words: string) => (/[.!?…]\s/.test(words) ? words : words.replace(/(?<!\.)\.$/, ''))

const AWAY = /\b(reach|connect to) the hub\b/i
/** `what` could not be loaded, for NotLoaded.tsx. A hub that is away is no reason of its own: the app says that once, above
 *  everything, and Retry stands beside this. A refusal is ("You don’t have permission."). */
export const couldNotRead = (what: string, error: unknown) => AWAY.test(reasonOf(error)) ? what : because(what, error)
