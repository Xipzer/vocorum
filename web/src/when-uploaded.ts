// He presses Send and puts the phone away: the page stands still then, and it is what sends a message once its files are
// up. So the hub is told of the message as soon as every file of it has a place there (upload-parts.ts), and sends it by
// itself when they are whole (src/waiting-sends.ts). The page goes on as if it had not: both use the one nonce, so the
// message is there once, whoever was first (outbox.ts `handOver`, uploads.ts `tell`).
//
// What he takes back after that the hub has to let go of, or the last byte sends it all the same. Until the hub has said
// that it did, that is kept here and on this device, and no byte of those files goes up (`freed`).
import { ApiError, api, within } from './api.ts'
import { letGoAside } from './away-files.ts'
import { keepText } from './keep-text.ts'
import { store } from './store.ts'

/** The hub's word for it, among its features. */
export const WHEN_UPLOADED = 'send-when-uploaded'
/** And for one that stays behind another he sent before it (`after`). */
export const IN_ORDER = 'send-in-order'
const STILL_UP = 'upload:'
/** And for a voice note, which it takes in parts like any file then. */
export const VOICE_IN_PARTS = 'voice-in-parts'
/** How the hub is told of a file that is still on its way there. */
export const stillUp = (upload: string) => STILL_UP + upload
/** The uploads among such names. */
export const uploadsOf = (names: string[]) => names.flatMap((name) => (name.startsWith(STILL_UP) ? [name.slice(STILL_UP.length)] : []))

const PREFIX = 'outbox:let-go:'
const ANSWER_WAIT = 20_000
/** `keys`: its files, by the message box's name for each (draft.ts); `uploads`: by the hub's, those that were on their way. */
export type TakenBack = { owner: string; nonce: string; channelId: string; keys: string[]; uploads?: string[] }

// Those a full device had no room for: known for this page's life.
const unkept = new Map<string, TakenBack>()
const open = (owner: string | null | undefined): TakenBack[] => {
  const kept = Object.keys(localStorage).filter((key) => key.startsWith(PREFIX)).flatMap((key): TakenBack[] => {
    try {
      const t = JSON.parse(localStorage.getItem(key)!) as Partial<TakenBack> | null
      return typeof t?.nonce === 'string' && typeof t.channelId === 'string' && typeof t.owner === 'string' && Array.isArray(t.keys) ? [t as TakenBack] : []
    } catch { return [] }
  })
  return [...kept, ...unkept.values()].filter((t) => t.owner === owner)
}

const asking = new Map<string, Promise<'free' | 'sent'>>()
function ask(t: TakenBack) {
  const now = asking.get(t.nonce) ?? tellBoth(t)
  asking.set(t.nonce, now)
  return now
}
// The app first: with the hub out of reach and the phone put away, iOS would bring the last byte, and the hub send it.
function tellBoth(t: TakenBack) {
  const app = Promise.all((t.uploads ?? []).map(letGoAside)).catch(() => { throw new ApiError(0, 'iOS still has the file.') })
  app.catch(() => {})
  return within(ANSWER_WAIT, (signal) => api.notWhenUploaded(t.channelId, t.nonce, signal)).then(() => 'free' as const, (e: unknown) => {
    if (e instanceof ApiError && e.status === 409) return 'sent' as const
    // No such chat for him any more, or a hub that does not know of this: nothing is sent from there.
    if (e instanceof ApiError && [404, 410].includes(e.status)) return 'free' as const
    throw e
  }).then(async (said) => {
    // Two that send one file would end each other's requests.
    if (said === 'free') await app
    localStorage.removeItem(PREFIX + t.nonce)
    unkept.delete(t.nonce)
    if (said === 'sent') store.fail('It was already sent.')
    return said
  }).finally(() => asking.delete(t.nonce))
}

/** The hub is not to send this one. Its answer: it will not, or it has ('sent', which he is told). None yet: it is
 *  asked again (`letGoAgain`), also after a reload. */
export function letGo(t: TakenBack) {
  try { keepText(PREFIX + t.nonce, JSON.stringify(t)) } catch { unkept.set(t.nonce, t) }
  return ask(t)
}
const WORD_WAIT = 1_500
/** Whether it has gone out after all: its answer can have been lost on the way here. Without the hub's word it has not, and the
 *  hub is asked on. */
export const wentOut = async (t: TakenBack) =>
  await Promise.race([letGo(t).catch(() => undefined), new Promise<undefined>((go) => window.setTimeout(go, store.data.online ? WORD_WAIT : 0))]) === 'sent'
/** Whether the hub still has to answer that for this one. */
export const lettingGo = (nonce: string) => unkept.has(nonce) || localStorage.getItem(PREFIX + nonce) !== null
/** The hub can be reached again. `not`: those whose message is still on the list here (uploads.ts takes them back whole). */
export function letGoAgain(owner: string | null | undefined, not: (nonce: string) => boolean) {
  for (const t of open(owner)) if (!not(t.nonce)) void ask(t).catch(() => {})
}
/** A file may go up: nothing, or what it has to wait for first. */
export function freed(owner: string | null | undefined, key: string): Promise<unknown> | undefined {
  const by = open(owner).filter((t) => t.keys.includes(key))
  return by.length ? Promise.all(by.map(ask)) : undefined
}
