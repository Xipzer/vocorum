// What he sends goes out through here, so a message typed with no connection is not lost. It
// shows in the chat at once, sending, and is kept on this device (localStorage) until the hub has
// it: a reload, a force-quit or a restart finds it again, still sending, and it goes when the hub
// can be reached, in the order it was written, once.
//
// Once: each message carries a nonce, as Discord's do, sent with `enforce_nonce`. A hub that keeps
// them (feature `message-nonce`) answers a send it already has with that message and makes no
// second, so after a lost answer the message is simply sent again; one it had and that was deleted
// since answers 410, and the row goes without a resend. To a hub that keeps none, one that may have
// arrived goes again only when he says so. Only one window sends at a time (a lock), reading the
// list afresh for each message.
//
// A send the hub refuses (not one it never heard) stays, as Discord's: its row is marked failed
// with the hub's reason and offers Retry and Delete (FailedSend in Chat.tsx); it is kept on the list,
// marked, so a reload shows it again, and it is not sent again until he says so. A refusal that
// stands however often it is tried (no permission here, no such chat, a message the hub will not
// take) is marked so too, and is not offered Retry. A send held back as
// a secret is the exception: its words go back into the box, where the bar asks what to do.
//
// A message with files is on the list, and in the chat, from Send on (`files`), and its box is free.
// Its files go up from there (uploads.ts); once all are the hub's the message names them by id
// (`attachments`) and goes the same way as any other, and a resend with the same nonce never posts
// them twice. What he sends after it in that chat waits behind it, unless one of its files failed. The hub is told of it
// before that, and sends it by itself when this page cannot (`handOver`, when-uploaded.ts); what waits behind it goes
// the same way, in his order.
import { ApiError, api, endStuck, REACTION_WAITS_MS, within, type Attachment, type Message } from './api.ts'
import { deliveryFields, deliveryOf, goingOk, type Going } from './busy-contract.ts'
import { freeBoxes, keptDraft, writeDraft, readDraft, type DraftFile } from './draft.ts'
import { withEmoji } from './emoji.tsx'
import { allOpen, onceRead, quietly } from './device-db.ts'
import { FileGuardRefused, fileRevision, loadFiles, saveFiles, takeFiles } from './voiceDraft.ts'
import { photoLibrary } from './photos.ts'
import { bits, P } from './perms.ts'
import { heldSpans } from './SecretGuard.tsx'
import { replyIn, setReply } from './reply.ts'
import { keepText } from './keep-text.ts'
import { justSent, nowGiven, nowStands, readJustSent, wasGiven } from './just-sent.ts'
import { snowflakeGt, store } from './store.ts'
import { hubHas, hubTook, hubWaits, keepsOrder, onTurns, placeAtHub, sentBefore, takesTurns, turnsMoved, waitsTurn } from './turns.ts'
import { sendFeedback } from './haptics.ts'
import { hubNow } from './hub-clock.ts'
import { cameUp, keptPicture, pictureIs, uploadId, upSince } from './sent-files.ts'
import { isCalledOff } from './writes.ts'
import { currentInput, draftOf, inputGeneration, inputOwner, writer } from './input-owner.ts'
import { UnreadableFile } from './unreadable-file.ts'
import { letGo, uploadsOf, wentOut } from './when-uploaded.ts'
import { leftMoved, mayBeThere } from './left-behind.ts'
import { HOLD_AFTER, heldChanged, heldCount, holdsSends, holdsUnsent, onHeld, ownsUnsent, sendHeld } from './unsent.ts'

export type Outgoing = Going & {
  owner: string
  nonce: string
  author: string
  channelId: string
  content: string
  /** The server whose emoji its words may name (":party:"), when their list had not come at Send. */
  emoji?: string
  flags?: number
  reply?: { id: string; ping: boolean }
  /** Its files, already at the hub, with what he wrote about each. */
  attachments?: Attachment[]
  /** Original file bytes or library ids, retained until the message is confirmed. */
  fileKey?: string
  descriptions?: Record<string, string>
  /** A send of it went out and its answer never came: the hub may have it. */
  tried?: boolean
  /** He chose to send it although it looks like it holds a key (the hub's secret_ok). */
  secretOk?: boolean
  /** The hub refused it, and why: shown failed until he retries or deletes it. */
  failed?: string
  /** That refusal stands: trying again cannot work. */
  final?: boolean
  /** The hub was not reached, and he chose to send such messages himself (unsent.ts). */
  held?: boolean
  /** A try of it met no hub, where he sends what waits himself. */
  missed?: boolean
  /** The files it was sent with, in order, kept under `fileKey`. Until all are at the hub (`attachments`) it
   *  goes nowhere, and its row says how far they are. */
  files?: SentFile[]
  /** A voice note with files: the first of them is the recording. `marks`: when he tapped which of the others, from 1. */
  spoken?: boolean
  marks?: VoiceMark[]
  /** One of them failed and waits for his Retry: what he sent after it goes meanwhile. */
  stalled?: boolean
  /** The hub was told of it before its files were up, and sends it itself once it has them (when-uploaded.ts): what it
   *  was told each file is called there. */
  handed?: string[]
  /** He took it back: its words are in the box again, its files on their way there. `files` then has their keys alone,
   *  and `content` is empty once the device has the words in the box. */
  back?: boolean
  /** The words as he typed them, where `content` differs. */
  typed?: string
}
/** `at`: seconds into the recording. */
export type VoiceMark = { at: number; n: number }
export type SentFile = { key: string; filename: string; size: number; content_type?: string; description?: string; spoiler?: boolean; width?: number; height?: number; duration_secs?: number; waveform?: string }
const goingUp = (o: Outgoing) => Boolean(o.files && !o.attachments && !o.back)
/** Its files as its row shows them: the hub's, or until then its own (sent-files.ts). */
const shownFiles = (o: Pick<Outgoing, 'attachments' | 'files'>): Attachment[] | undefined => o.attachments ?? o.files?.map(({ key, ...f }) => ({ id: uploadId(key), url: keptPicture(uploadId(key)) ?? '', ...f }))
const IS_VOICE = 1 << 13
const shownRow = (o: Outgoing) => ({ ...o, attachments: shownFiles(o), ...(o.spoken && { flags: (o.flags ?? 0) | IS_VOICE, voice_marks: o.marks }) })

const LEGACY = 'outbox'
const PREFIX = 'outbox:send:'
// The hub's ids of the last messages that went out from here, so one is never taken for another.
const CLAIMED = 'outbox:claimed'
export const RETRY_MS = [1_000, 3_000, 10_000, 30_000] as const

// A damaged entry must neither hide its neighbours nor be deleted as a side effect of reading them.
function stored(key: string) {
  const kept = localStorage.getItem(key), later = unkept.get(key)
  const raw = later && later.over === kept ? later.now : kept
  if (raw) try { return JSON.parse(raw) } catch { /* leave the original in place */ }
}

const NO_ROOM = 'Could not save this message on this device. Free some space and try again.'
// How a message stands now, where the device had no room for it over what it holds (`over`). It goes on from here
// for this page's life, so a full device cannot stop a message that was sent before it was full.
const unkept = new Map<string, { over: string; now: string }>()

// Replaying part of an intent can turn a queued reply into an interruption,
// bypass a refusal, or send text without the files that belong with it.
function complete(o: Outgoing | null): o is Outgoing {
  const id = (v: unknown) => typeof v === 'string' && /^\d+$/.test(v)
  if (!o || o.owner !== sender() || !id(o.nonce) || !id(o.author) || !id(o.channelId) || typeof o.content !== 'string') return false
  if (o.emoji !== undefined && !id(o.emoji)) return false
  if (!goingOk(o)) return false
  if (o.flags !== undefined && !Number.isSafeInteger(o.flags)) return false
  if (o.reply !== undefined && (!id(o.reply?.id) || typeof o.reply.ping !== 'boolean')) return false
  if (o.marks !== undefined && !(Array.isArray(o.marks) && o.marks.every((m) => Number.isFinite(m?.at) && Number.isInteger(m.n)))) return false
  if ([o.final, o.secretOk, o.tried, o.held, o.missed, o.stalled, o.back, o.spoken].some(v => v !== undefined && typeof v !== 'boolean')) return false
  if (o.final && !o.failed || o.failed !== undefined && (typeof o.failed !== 'string' || !o.failed)) return false
  const files = o.attachments
  if (files !== undefined && (!Array.isArray(files) || files.some(a => !id(a?.id) || typeof a.filename !== 'string' || !a.filename || !Number.isFinite(a.size) || typeof a.url !== 'string'))) return false
  const sent = o.files
  if (sent !== undefined && (!o.fileKey || !Array.isArray(sent) || !sent.length || (files && files.length !== sent.length) || sent.some(f => typeof f?.key !== 'string' || !o.back && (typeof f.filename !== 'string' || !f.filename || !Number.isFinite(f.size))))) return false
  if (o.typed !== undefined && typeof o.typed !== 'string') return false
  if (o.handed !== undefined && (!Array.isArray(o.handed) || o.handed.some(v => typeof v !== 'string'))) return false
  if (o.fileKey !== undefined && (!(files ?? sent)?.length || (o.fileKey !== `send:${sender()}:${o.nonce}` && !installedFile(o)))) return false
  if (o.descriptions !== undefined && (!o.descriptions || typeof o.descriptions !== 'object' || Array.isArray(o.descriptions) || Object.entries(o.descriptions).some(([key, value]) => typeof value !== 'string' || !files?.some(a => a.id === key)))) return false
  return Boolean(o.content || (files ?? sent)?.length)
}

// Only split a successfully parsed legacy array, at its top-level commas.
// Keep the other entries verbatim, including nested arrays and number precision.
function legacyParts(raw: string) {
  const parts: string[] = []
  let depth = 0, start = raw.indexOf('[') + 1
  for (const match of raw.matchAll(/"(?:[^"\\]|\\.)*"|[\[\]{},]/g)) {
    const token = match[0]
    if (token === '[' || token === '{') depth++
    if (depth === 1 && (token === ',' || token === ']')) {
      parts.push(raw.slice(start, match.index))
      start = match.index! + 1
    }
    if (token === ']' || token === '}') depth--
  }
  return parts
}

// Installed file sends have a guild, author and nonce in the staging key.
// Never infer an owner from channel id, author alone, or the currently visible guild.
function installedFile(row: Outgoing) {
  const state = store.data.state
  return state?.input_guild_id && row.author === state.me.id && row.fileKey === `send:${state.input_guild_id}:${state.me.id}:${row.nonce}`
}
function recoverEntry(row: Outgoing) {
  if (!row || row.owner !== undefined || !installedFile(row)) return row
  return { ...row, owner: sender()!, failed: row.failed || 'Recovered attachment. Check the chat before retrying.' }
}

// One atomic storage write per intent. Never hold the network lock to append,
// and never rewrite the other window's messages when settling this one.
const read = (): Outgoing[] => {
  try {
    const records: Outgoing[] = []
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue
      const row = recoverEntry(stored(key))
      if (complete(row) && PREFIX + row.nonce === key) records.push(row)
    }
    records.sort((a, b) => a.nonce.length - b.nonce.length || a.nonce.localeCompare(b.nonce))
    const old = stored(LEGACY)
    return Array.isArray(old) ? [...old.map(recoverEntry).filter(complete), ...records] : records
  } catch { return [] }
}
// An obsolete action returns undefined: leave the current record byte-for-byte intact.
// `kept`: what the next start must know too: with no room for it on the device it throws, and nothing has changed.
const update = (nonce: string, change: (o: Outgoing) => Outgoing | null | undefined, kept = false) => {
  const key = PREFIX + nonce
  const raw = localStorage.getItem(key)
  const entry = raw ? recoverEntry(stored(key)) : null
  if (complete(entry) && entry.nonce === nonce) {
    const next = change(entry)
    if (next === undefined) return
    const now = next && JSON.stringify(next)
    if (!now) localStorage.removeItem(key)
    else try { keepText(key, now) } catch {
      if (kept) throw new Error(NO_ROOM)
      unkept.set(key, { over: raw!, now })
    }
    if (!now || localStorage.getItem(key) === now) unkept.delete(key)
    nowStands(key, now)
    heldChanged()
    turnsMoved()
    return true
  }
  const original = localStorage.getItem(LEGACY)
  if (!original) return
  let old: unknown
  try { old = JSON.parse(original) } catch { return }
  if (!Array.isArray(old)) return
  const index = old.findIndex(o => complete(recoverEntry(o)) && o.nonce === nonce)
  if (index < 0) return
  const replacement = change(recoverEntry(old[index]))
  if (replacement === undefined) return
  const next = legacyParts(original)
  next.splice(index, 1, ...(replacement ? [JSON.stringify(replacement)] : []))
  if (next.length) localStorage.setItem(LEGACY, `[${next.join(',')}]`)
  else localStorage.removeItem(LEGACY)
  if (!replacement) nowStands(key, null)
  turnsMoved()
  return true
}

/** Not refused: the hub could not be reached, or was restarting, or asked to wait. */
export const unreached = (e: unknown) => e instanceof ApiError && [0, 408, 429, 502, 503, 504].includes(e.status)

// Discord's nonce: a number as a string, at most 25 characters; this one is a snowflake of now
// with random low bits, so two windows never make the same one.
let lastNonce = 0n
export const nonceNow = () => {
  const candidate = ((BigInt(hubNow()) - 1420070400000n) << 22n) | BigInt(Math.floor(Math.random() * 0x3fffff))
  lastNonce = candidate > lastNonce ? candidate : lastNonce + 1n
  return String(lastNonce)
}

export const sender = () => {
  const state = store.data.state
  return state && inputOwner(state)
}
const activeWriter = (owner: string, generation: number) =>
  generation === inputGeneration() && owner === writer() && owner === sender() && currentInput()
export const once = (nonce: string) => ({ nonce, enforce_nonce: true })
export async function exclusive<T>(name: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(name, run) : await run()
}

// A PATCH cannot be replayed unattended: the message may since have changed.
// Save the proposed words, never permission to send a secret. Only the editor
// holding this version may replace or clear it, including across windows.
const volatileEdits = new Map<string, string | null>()
// Bind the reviewed revision to the proposed words in one storage write.
// Older plain strings have no proof of having seen a later edit.
const editTag = '\0edit:1:'
export type EditProposal = { text: string; stamp: string | null; attempt?: string; queueItem?: string; basedOn?: string }
const packEdit = (edit: EditProposal) => editTag + JSON.stringify(edit)
export const sameEdit = (a: EditProposal | null, b: EditProposal | null) =>
  a === b || (a !== null && b !== null && a.text === b.text && a.stamp === b.stamp && a.attempt === b.attempt && a.queueItem === b.queueItem && a.basedOn === b.basedOn)
function unpackEdit(raw: string | null): EditProposal | null {
  if (raw === null) return null
  if (raw.startsWith(editTag)) try {
    const { text, stamp, attempt, queueItem, basedOn } = JSON.parse(raw.slice(editTag.length))
    if (typeof text === 'string' && (stamp === null || typeof stamp === 'string') &&
      [attempt, queueItem, basedOn].every(v => v === undefined || typeof v === 'string')) return { text, stamp, attempt, queueItem, basedOn }
  } catch { /* legacy text */ }
  return { text: raw, stamp: null }
}
// Only the configured guild and authenticated viewer can identify an installed
// attempt. Keep the old key for locking and any staged command bytes.
function installedSender() {
  const s = store.data.state
  return s?.input_guild_id ? `${s.input_guild_id}:${s.me.id}` : undefined
}
export function editDraft(channel: string, id: string) {
  const generation = inputGeneration()
  const primary = `outbox:edit:${sender()}:${channel}:${id}`
  const legacy = installedSender() && `outbox:edit:${installedSender()}:${channel}:${id}`
  let key = primary
  try {
    if (legacy && localStorage.getItem(primary) === null && localStorage.getItem(legacy) !== null) key = legacy
  } catch { /* The editor keeps its in-memory draft. */ }
  // A window's unfinished typing is separate from a committed edit another
  // window may be retrying. It survives reload, but is never auto-submitted.
  const scratch = `${key}:typing`
  const typing = (edit: EditProposal | null) => {
    const value = edit === null ? null : packEdit(edit)
    try {
      if (value === null) sessionStorage.removeItem(scratch)
      else sessionStorage.setItem(scratch, value)
      volatileEdits.delete(scratch)
    } catch { volatileEdits.set(scratch, value) }
  }
  const read = () => unpackEdit(localStorage.getItem(key))
  const unfinished = () => unpackEdit(volatileEdits.has(scratch) ? volatileEdits.get(scratch)! : sessionStorage.getItem(scratch))
  const change = (was: EditProposal | null, next: EditProposal | null, accepted = false) => exclusive(key, async () => {
    if (generation !== inputGeneration()) throw new Error('The active account changed.')
    const current = read()
    // Several windows may receive the same acceptance. The second can retire
    // its own review, but it must never delete a replacement in shared storage.
    if (accepted && !current && !next) return
    if (!sameEdit(current, was)) throw new Error('This edit changed in another window. Keep your words and check the other window.')
    if (next === null) localStorage.removeItem(key)
    else keepText(key, packEdit(next))
  })
  return { read, change, typing, unfinished }
}

/** Edits can outlive the row that normally offers Review. Only list the
 *  current author's exact origin and channel, never another viewer's keys. */
export function editIds(channel: string) {
  const ids = new Set<string>()
  const owner = sender()
  if (!owner || owner !== writer()) return ids
  const prefix = `outbox:edit:${owner}:${channel}:`
  const add = (key: string) => {
    if (!key.startsWith(prefix)) return
    const id = key.slice(prefix.length).replace(/:typing$/, '')
    if (/^\d+$/.test(id)) ids.add(id)
  }
  try { Object.keys(localStorage).forEach(add) } catch { /* session only */ }
  try { Object.keys(sessionStorage).forEach(add) } catch { /* memory only */ }
  volatileEdits.forEach((_, key) => add(key))
  return ids
}

// Store the requested direction, not a toggle: an answer can be lost after
// the server has applied the change. Other emoji on this row are independent.
export type ReactionChange = { emoji: string; on: boolean; nonce: string }
// One goes as soon as the hub can be reached, also after a reload (`resendReactions`). What the hub refused is let go of, and said.
// Those this page is sending, by their nonce. And the last one of each emoji of a message.
const reacting = new Map<string, Promise<boolean>>(), lastReaction = new Map<string, Promise<boolean>>()
/** The hub was not reached for so long that he is not surprised with it any more. */
const tooOld = ({ nonce }: ReactionChange) => /^\d{15,20}$/.test(nonce) && hubNow() - Number((BigInt(nonce) >> 22n) + 1420070400000n) > REACTION_WAITS_MS
export function reactionDrafts(channel: string, id: string) {
  const generation = inputGeneration(), owner = sender(), installed = installedSender()
  const key = `outbox:react:${owner}:${channel}:${id}`
  const legacy = installed && `outbox:react:${installed}:${channel}:${id}`
  const active = () => owner && owner === writer() && generation === inputGeneration() && currentInput()
  const load = () => {
    const current: ReactionChange[] = JSON.parse(localStorage.getItem(key) ?? '[]')
    const saved = legacy && stored(legacy)
    const old: ReactionChange[] = Array.isArray(saved) && saved.every(r =>
      typeof r?.emoji === 'string' && r.emoji && typeof r.on === 'boolean' && typeof r.nonce === 'string' && r.nonce
    ) ? saved : []
    // The new owner key wins per emoji. A different failed reaction on the same message
    // can still belong to the prior client. Merely rendering the row changes neither key.
    const pending = [...current, ...old.filter(r => !current.some(c => c.emoji === r.emoji))]
    return { current, old, pending }
  }
  const read = () => active() ? load().pending.filter(r => !reacting.has(r.nonce)) : []
  /** Those that have not reached the hub yet, on their way or not. */
  const waiting = () => active() ? load().pending.filter(r => !tooOld(r)) : []
  const write = (target: string, rows: ReactionChange[]) => {
    if (rows.length) keepText(target, JSON.stringify(rows))
    else localStorage.removeItem(target)
  }
  const change = (choose: (rows: ReactionChange[]) => { emoji: string; next?: ReactionChange } | undefined) => {
    const update = async () => {
      if (!active()) throw new Error('The active account changed.')
      const { current, old, pending } = load()
      const action = choose(pending)
      if (!action) return
      const { emoji, next } = action
      const keep = current.filter(r => r.emoji !== emoji)
      // Save a replacement first. On dismissal or acceptance, retire the shadowed direction
      // first so removing the current entry can never uncover it, even across a reload.
      if (next) write(key, [...keep, next])
      if (legacy && old.some(r => r.emoji === emoji)) write(legacy, old.filter(r => r.emoji !== emoji))
      if (!next && keep.length !== current.length) write(key, keep)
    }
    return exclusive(key, () => legacy ? exclusive(legacy, update) : update())
  }
  const forget = (nonce: string) => change(rows => {
    const found = rows.find(r => r.nonce === nonce)
    return found && { emoji: found.emoji }
  })
  /** True: the hub took it. False: a later press took its place before it went, or it failed after that. */
  const send = (emoji: string, on: boolean, kept?: string) => {
    const nonce = kept ?? nonceNow(), sent = go(emoji, on, nonce, kept)
    reacting.set(nonce, sent)
    return sent.finally(() => { if (reacting.get(nonce) === sent) reacting.delete(nonce) })
  }
  const go = async (emoji: string, on: boolean, nonce: string, kept?: string) => {
    const lane = `${key}:${emoji}`
    // Pressed again since, or sent by another window: that says what he wants, and this one, which may wait for hours, goes no more.
    const wanted = () => load().pending.some(r => r.nonce === nonce)
    await change(rows => (kept !== undefined && !rows.some(r => r.nonce === kept) ? undefined : { emoji, next: { emoji, on, nonce } }))
    // One at a time and in the order pressed, or on and off could reach the hub the other way round.
    const turn = (lastReaction.get(lane) ?? Promise.resolve(false)).catch(() => {}).then(async () => {
      if (!active()) throw new Error('The active account changed.')
      return wanted() && api.react(channel, id, emoji, on, () => (wanted() ? undefined : '')).then(() => true, e => { if (wanted()) throw e; return false })
    })
    lastReaction.set(lane, turn)
    let took: boolean
    try { took = await turn } finally { if (lastReaction.get(lane) === turn) lastReaction.delete(lane) }
    await forget(nonce)
    return took
  }
  /** One kept from before goes again; what the hub refuses is said here. */
  const again = ({ emoji, on, nonce }: Omit<ReactionChange, 'nonce'> & { nonce?: string }): Promise<boolean> => (nonce && reacting.get(nonce)) || send(emoji, on, nonce).then(took => {
    if (took) store.reacted(channel, id, emoji, on)
    return took
  }, async e => {
    const kept = active() ? read().find(k => k.emoji === emoji) : undefined
    if (!kept || kept.on !== on || !(e instanceof ApiError)) return false
    await forget(kept.nonce)
    // 404: the message has gone meanwhile, and what he pressed on it with it.
    if (!isCalledOff(e) && e.status !== 404) notReacted(channel, { emoji, on }, e, () => void again({ emoji, on }))
    return false
  })
  return { read, waiting, forget, send, again }
}
/** What is said of one that the hub did not take. One that this message can't have (400) says why, in the hub's words: pressed again it would be the same. */
export function notReacted(chat: string, { emoji, on }: Pick<ReactionChange, 'emoji' | 'on'>, error: unknown, again: () => void) {
  if (error instanceof ApiError && error.status === 400) return store.fail(error.message, { chat })
  store.fail(`${emoji} was not ${on ? 'added' : 'removed'}.`, { chat, action: { label: 'Retry', run: again } })
}

/** Those this device still has from before, whatever chat they are in. */
function resendReactions() {
  try {
    for (const who of [sender(), installedSender()]) for (const key of who ? Object.keys(localStorage) : []) {
      const [, channel, id] = key.startsWith(`outbox:react:${who}:`) ? key.slice(`outbox:react:${who}`.length).split(':') : []
      if (!/^\d+$/.test(channel ?? '') || !/^\d+$/.test(id ?? '')) continue
      const kept = reactionDrafts(channel!, id!)
      for (const r of kept.read()) void (tooOld(r) ? kept.forget(r.nonce) : kept.again(r)).catch(() => {})
    }
  } catch { /* This device's storage does not answer. */ }
}

// Bot commands have no nonce protocol. Keep the form for review, never queue
// the operation for automatic resend: a missing answer can mean it ran.
export type CommandForm = {
  id: string; name: string; text: string
  /** The options in `text` and their values, which are what runs: words in none of them are not. */
  values?: string
  picked: Record<string, { label: string; value: string }>
  files: Record<string, { name: string; id?: string; uploading: boolean; blob?: Blob }>
  /** Which attempt this is, sent with it, so the hub can know it again after a restart. `ref`: the
   *  hub's interaction id from an answer that came back unacknowledged. */
  attempt?: string; ref?: string
}
// Run again unchanged after review, a form is the same attempt. Any edit,
// pick or newly chosen file makes it a new one he chose after the warning.
export const sameCommand = (a: CommandForm, b: CommandForm) => a.id === b.id && a.name === b.name && (a.values && b.values ? a.values === b.values : a.text === b.text) &&
  JSON.stringify(a.picked) === JSON.stringify(b.picked) && Object.keys(a.files).length === Object.keys(b.files).length &&
  Object.entries(a.files).every(([k, f]) => b.files[k]?.id === f.id && b.files[k]?.name === f.name)
// The editable form can change without changing which saved attempt it owns.
// Keep the exact storage snapshot, including picked values and upload IDs.
// No stage for text-only forms; null records an upload with no staged source.
// `unreadable`: its staged files could not be read here (the file store failed, as when a newer
// build in another tab upgraded it). It is still listed, so the warning stays, but never reviewed.
export type CommandRevision = { key: string; raw: string; generation: number; owner: string; stage?: string | null; unreadable?: true }
export type RecoveredCommand = CommandForm & { saved: CommandRevision }
/** Review or Run of a saved command whose files cannot be read on this device now. */
export class CommandUnreadable extends Error {
  constructor() { super('Couldn’t read this command’s files on this device.') }
}
export function commandDrafts(channel: string) {
  const generation = inputGeneration()
  const owner = sender() ?? ''
  const active = () => !!owner && activeWriter(owner, generation)
  const prefix = `outbox:command:${owner}:${channel}:`
  const legacy = installedSender() && `outbox:command:${installedSender()}:${channel}:`
  const owns = (key: string) => [prefix, legacy].some(p => p && key.startsWith(p) && /^\d+$/.test(key.slice(p.length)))
  const stale = () => new Error('This command was completed, dismissed or replaced in another window. Your text is still here.')
  // The person's own change (Escape, another command, a chat switch, the command gone from the list)
  // stopped it before it was sent. Said as that, never as another window.
  const cancelled = () => new Error('Not sent. The command was cancelled or is no longer available here.')
  const matches = (saved: CommandRevision) => active() && saved.generation === generation && saved.owner === owner &&
    owns(saved.key) && localStorage.getItem(saved.key) === saved.raw
  const check = async (saved: CommandRevision) => {
    if (!matches(saved)) throw stale()
    if (saved.unreadable) throw new CommandUnreadable()
    if (saved.stage === undefined) return
    const stage = await fileRevision(saved.key).catch(() => { throw new CommandUnreadable() })
    if (stage !== saved.stage || !matches(saved)) throw stale()
  }
  const read = async () => {
    const forms: RecoveredCommand[] = []
    if (!active()) return forms
    try {
      for (const key of Object.keys(localStorage)) {
        if (!owns(key)) continue
        const raw = localStorage.getItem(key)
        if (!raw) continue
        let form: CommandForm & { stage?: string }
        try { form = JSON.parse(raw) } catch { continue }
        if (typeof form?.text !== 'string' || typeof form.name !== 'string' || typeof form.id !== 'string') continue
        if (![form.files, form.picked].every(map => map && typeof map === 'object' && !Array.isArray(map))) continue
        if (Object.values(form.picked).some(p => typeof p?.label !== 'string' || typeof p.value !== 'string')) continue
        if (Object.values(form.files).some(f => typeof f?.name !== 'string' || f.uploading !== false || typeof f.id !== 'string')) continue
        const present = () => active() && localStorage.getItem(key) === raw
        const staged = Object.keys(form.files).length > 0
        let unreadable = false
        const stage = staged ? await fileRevision(key, form.stage ? undefined : present).catch(() => { unreadable = true; return undefined }) : undefined
        // A command that may have run keeps its warning even when its files cannot be read now.
        if (!present() || (!unreadable && form.stage !== undefined && stage !== form.stage)) continue
        forms.push({ ...form, saved: { key, raw, generation, owner, stage, ...(unreadable ? { unreadable: true as const } : {}) } })
      }
    } catch { /* Storage blocked: save below must fail before sending. */ }
    return active() ? forms : []
  }
  // Release a record and its staged bytes in one guarded transaction. `replace`
  // runs inside it, after the staged revision matches: the successor is published
  // there, or nothing changes. Guards return false; they never throw.
  const forget = async (saved: CommandRevision, replace?: () => boolean, refusal = stale) => {
    const remove = () => {
      if (!matches(saved) || (replace && !replace())) return false
      localStorage.removeItem(saved.key)
      return true
    }
    // Files that cannot be read here can only be left where they are; the record still goes.
    if (saved.stage === undefined || saved.unreadable) {
      if (!remove()) throw refusal()
      return
    }
    await saveFiles(saved.key, [], { expected: saved.stage, current: remove }).catch(error => {
      throw error instanceof FileGuardRefused ? refusal() : error
    })
  }
  // Stage the attempt's own bytes, unpublished. Nothing of the reviewed record changes until
  // `commit`, the last step before the command goes: a stop before that leaves it as it was.
  const prepare = async (key: string, form: CommandForm, previous: CommandRevision | undefined, live: () => boolean) => {
    const refusal = () => live() ? stale() : cancelled()
    const current = () => active() && live() && localStorage.getItem(key) === null && (!previous || matches(previous))
    if (!current()) throw refusal()
    const original: CommandForm | undefined = previous && JSON.parse(previous.raw)
    if (original && (original.id !== form.id || original.name !== form.name)) throw stale()
    if (previous) await check(previous)
    const originals = previous?.stage ? await takeFiles(previous.key) : undefined
    if (previous) await check(previous)
    if (!current()) throw refusal()
    const sources = Object.entries(form.files).flatMap(([option, file]) => {
      const old = original?.files[option]
      const blob = file.blob ?? (old && old.id === file.id && old.name === file.name ? originals?.find(f => f.key === option && f.name === file.name)?.blob : undefined)
      if (previous?.stage && !blob) throw stale()
      return blob ? [{ key: option, name: file.name, description: '', spoiler: false, blob }] : []
    })
    const stage = sources.length ? crypto.randomUUID() : Object.keys(form.files).length ? null : undefined
    const attempt = original?.attempt && sameCommand(original, form) ? original.attempt : crypto.randomUUID()
    const { ref: _ref, ...kept } = form
    const raw = JSON.stringify({ ...kept, attempt, ...(original?.attempt === attempt && original.ref && { ref: original.ref }), ...(stage && { stage }) }, (k, v) => k === 'blob' && v instanceof Blob ? undefined : v)
    if (stage) await saveFiles(key, sources, { expected: null, revision: stage, current }).catch(error => {
      throw error instanceof FileGuardRefused ? refusal() : error
    })
    const saved: CommandRevision = { key, raw, generation, owner, stage }
    let published = false
    // Before commit: the reviewed record and this attempt's staged bytes are both intact.
    const verify = async () => {
      if (published) await check(saved)
      else {
        if (previous) await check(previous)
        if (stage && await fileRevision(key).catch(() => { throw new CommandUnreadable() }) !== stage) throw stale()
      }
      if (!live()) throw cancelled()
    }
    const commit = async () => {
      await verify()
      let full = false
      const publish = () => {
        if (!current()) return false
        try { keepText(key, raw) } catch { full = true }
        return !full
      }
      const why = () => full ? new Error('Could not save this command on this device. Free some space and try again.') : refusal()
      if (previous) await forget(previous, publish, why)
      else if (!publish()) throw why()
      published = true
    }
    // Stopped before commit: only the unpublished staging goes.
    const abandon = async () => {
      if (!published && stage) await saveFiles(key, [], { expected: stage, current: () => localStorage.getItem(key) === null }).catch(() => {})
    }
    return { saved, sources, verify, attempt, commit, abandon, published: () => published }
  }
  // An answer belongs to its attempt, whoever holds the input when it comes:
  // the owner's key and exact snapshot are proof enough to settle it.
  const settle = async (saved: CommandRevision, ref?: string) => {
    const mine = () => owns(saved.key) && localStorage.getItem(saved.key) === saved.raw
    if (ref !== undefined) {
      if (!mine()) return
      const raw = JSON.stringify({ ...JSON.parse(saved.raw), ref })
      keepText(saved.key, raw)
      saved.raw = raw
      return
    }
    const remove = () => {
      if (!mine()) return false
      localStorage.removeItem(saved.key)
      return true
    }
    if (saved.stage !== undefined) await saveFiles(saved.key, [], { expected: saved.stage, current: remove })
    else remove()
  }
  // A second window can open Review while the first is still waiting for
  // its receipt. Lock the new key before publishing it and through the reply.
  // `ready` does what may still be stopped (fresh uploads); `dispatch` only sends.
  type Attempt = Awaited<ReturnType<typeof prepare>>
  const send = async <T extends { acknowledged: boolean; interactionId?: string }>(form: CommandForm, previous: CommandRevision | undefined,
    ready: (attempt: Attempt) => Promise<void>, dispatch: (attempt: Attempt) => Promise<T>, live = () => true) => {
    const key = prefix + nonceNow()
    if (previous?.key === key) throw stale()
    const run = () => exclusive(key, async () => {
      const attempt = await prepare(key, form, previous, live)
      try {
        await ready(attempt)
        await attempt.commit()
      } catch (error) {
        await attempt.abandon()
        throw error
      }
      const result = await dispatch(attempt)
      // Settled even after a handoff: a kept acknowledged attempt would later invite a second run.
      // An unacknowledged one keeps the hub's reference for after a restart.
      if (result.acknowledged) await settle(attempt.saved).catch(() => {})
      else if (result.interactionId) await settle(attempt.saved, result.interactionId).catch(() => {})
      return result
    })
    return previous ? exclusive(previous.key, run) : run()
  }
  const dismiss = (saved: CommandRevision) => exclusive(saved.key, () => forget(saved))
  // This run of the command was answered: it goes with every earlier one of it, as there is nothing left to warn
  // about. Not one begun since, or put in its place with other words, in another window: that has no answer yet.
  const ran = async (command: { id: string; name: string }, answered: CommandRevision) => {
    const at = (key: string) => key.slice(key.lastIndexOf(':') + 1)
    for (const form of await read()) {
      if (form.id !== command.id || form.name !== command.name) continue
      if (form.saved.key === answered.key ? form.saved.raw !== answered.raw : snowflakeGt(at(form.saved.key), at(answered.key))) continue
      await exclusive(form.saved.key, () => settle(form.saved)).catch(() => {})
    }
  }
  return { read, check, send, dismiss, ran }
}

// Who is told when a send of theirs is answered, while this page lives.
const answers = new Map<string, { intent: Outgoing; sent: (m: Message) => void; refused: (e: Error) => void }>()

// Resolving the original caller and retiring a persisted record are separate:
// a reply still belongs to its request after another window changed the slot.
function settle(o: Outgoing, result: Message | Error) {
  const answer = answers.get(o.nonce)
  if (!answer || !sameIntent(answer.intent, o)) return
  answers.delete(o.nonce)
  if (result instanceof Error) answer.refused(result)
  else answer.sent(result)
}
// A chat's message box, told when a send from it is refused, or taken back by him (no `cause`): its words
// are in its draft again.
type Refusal = (content: string, error: string, cause: Error | null, sent: Outgoing, files: DraftFile[]) => void
const boxes = new Map<string, Set<Refusal>>()

/** The message box of a chat hears its refused sends: the words, the hub's reason, the error
 *  itself (a held-back secret carries where it is) and the send as it was. */
export function onRefused(channelId: string, listener: Refusal) {
  const set = boxes.get(channelId) ?? new Set()
  set.add(listener)
  boxes.set(channelId, set)
  return () => void set.delete(listener)
}

/** Sends a typed message, now or when the hub can be reached. Shows it at once. The promise
 *  settles if this page is still open when the hub answers. */
type Intent = Omit<Outgoing, 'nonce' | 'author' | 'owner'>
type Commit = { saved: false; error: string } | { saved: true; answer: Promise<Message> }
export function send(o: Intent, replyTo?: Message, nonce = nonceNow()): Commit {
  const me = store.data.state?.me.id
  if (!me) return { saved: false, error: "Can't reach the hub. Check the connection and try again." }
  const entry: Outgoing = { ...o, nonce, author: me, owner: sender()! }
  try {
    const key = PREFIX + entry.nonce, now = JSON.stringify(entry)
    keepText(key, now)
    justSent(key, now)
  } catch {
    return { saved: false, error: NO_ROOM }
  }
  // A voice note's row is there since he let go (uploads.ts showNote).
  if (o.spoken) store.redrawNonce(o.channelId, shownRow(entry), () => true)
  else store.sendLocal(o.channelId, o.content, replyTo, o.reply?.ping ?? true, o.flags, o.delivery, undefined, entry.nonce, shownFiles(o))
  const answer = new Promise<Message>((sent, refused) => answers.set(entry.nonce, { intent: entry, sent, refused }))
  sendFeedback(entry.nonce, 'sending')
  leftMoved()
  void drain()
  return { saved: true, answer }
}

/** The row of a voice note that is on the list in a moment. */
export const showSoon = (o: Pick<Outgoing, 'nonce' | 'channelId' | 'content' | 'reply' | 'delivery' | 'files' | 'marks'>) => store.showNonce(o.channelId, shownRow({ ...o, spoken: true } as Outgoing))

/** Who sends the files up (uploads.ts): it lets go of a message's files before their copies here go. */
let releases: (key: string) => Promise<void> | undefined = () => undefined
/** A message's files as they are here, and all of them back into the box `draft`; with `kept` only once the device has them
 *  there, else none is put there and it throws. */
type Holds = { list: (key: string) => Promise<DraftFile[]>; back: (o: Outgoing, files: DraftFile[], draft: string, kept?: boolean) => Promise<unknown> }
let holds: Holds = { list: async () => [], back: async () => {} }
export const onRelease = (release: typeof releases, held: Holds) => { releases = release; holds = held }
function forgetFiles(key?: string) {
  if (!key) return
  const clear = () => saveFiles(key, [])
  void quietly(() => releases(key)?.then(clear) ?? clear())
}

// The restored draft is the owner again. Release the old staging copy only
// once every returned file has a durable destination.
export async function returnedFiles(key: string, draft: string, files: DraftFile[]) {
  const saved = await loadFiles(draft)
  if (files.every((file) => saved?.some((f) => f.key === file.key && (f.blob || f.library || f.attachment)))) forgetFiles(key)
}

// Upload acknowledgement alone is not a message receipt. Persist the sources
// before publishing the send record. A reload can then rebuild expired uploads.
export const attachmentChanged = 'Attachment changed. Review the message and send again.'
export async function sendWithFiles(o: Intent, files: DraftFile[], replyTo?: Message, changed?: () => boolean): Promise<Commit> {
  const owner = sender(), nonce = nonceNow(), generation = inputGeneration()
  if (!owner) return { saved: false, error: 'Check the connection and try again.' }
  const fileKey = `send:${owner}:${nonce}`
  try {
    await saveFiles(fileKey, files.map(({ key, name, description, spoiler, library, file, there }) => ({ key, name, description, spoiler, library, blob: file, ...(there && { file: there.file }) })))
  } catch {
    return { saved: false, error: 'Could not save these attachments on this device. Free some space and try again.' }
  }
  if (!activeWriter(owner, generation)) {
    forgetFiles(fileKey)
    return { saved: false, error: 'The signed-in account changed.' }
  }
  // The staging write yields to the editor too. Check again immediately before
  // publishing the intent. Only this private staging copy can be discarded.
  if (changed?.()) {
    forgetFiles(fileKey)
    return { saved: false, error: attachmentChanged }
  }
  const result = send({ ...o, fileKey }, replyTo, nonce)
  if (!result.saved) forgetFiles(fileKey)
  return result
}

/** The recording among a message's files. */
export const noteKey = (nonce: string) => `note-${nonce}`
export const isNote = (key: string) => key.startsWith('note-')
/** Where the files of the message are that a recording went with, while it is on its way. */
export const spokenFiles = (nonce: string) => read().find((o) => o.nonce === nonce && o.spoken)?.fileKey

/** The messages of his whose files are still going up. */
export const uploadingNow = () => read().filter((o) => goingUp(o) && o.author === store.data.state?.me.id)
/** Those of a draft that the page may have ended before they were moved: sent with a message, or taken back. */
export const strayFiles = (draft: string) => read().filter((o) => o.files && !o.attachments && (o.fileKey === draft || draftOf(o.channelId) === draft)).map((o) => {
  const box = draftOf(o.channelId), keys = o.files!.map((f) => f.key).filter((key) => !o.back || !isNote(key))
  return o.back ? { from: o.fileKey!, to: box, keys } : { from: box, to: o.fileKey!, keys }
})
// The hub has its files: their pictures in the row are drawn from the ones he sent, and each ring has its tick.
const picturesAre = (o: Outgoing, now: Attachment[]) => {
  if (o.files?.length !== now.length) return
  o.files.forEach((f, i) => {
    const here = uploadId(f.key), there = now[i]!.id
    pictureIs(here, there)
    cameUp([here, there], upSince(here))
  })
}
const ofNote = (f?: Pick<SentFile, 'duration_secs' | 'waveform'>) => ({ ...(f?.duration_secs && { duration_secs: f.duration_secs }), ...(f?.waveform && { waveform: f.waveform }) })
/** A message whose files are all at the hub now: it takes its turn. */
export function filesUp(nonce: string, attachments: Attachment[]) {
  let up: Outgoing | undefined
  update(nonce, ({ stalled: _, ...o }) => {
    if (!goingUp(o) || attachments.length !== o.files!.length) return
    const about = attachments.map((a, i) => ({ ...a, ...(o.files![i]!.description && { description: o.files![i]!.description }), ...(o.files![i]!.spoiler && { spoiler: true }), ...ofNote(o.files![i]!) }))
    return up = { ...o, attachments: about, descriptions: Object.fromEntries(about.flatMap((a) => (a.description ? [[a.id, a.description]] : []))) }
  })
  if (!up) return
  const answer = answers.get(nonce)
  if (answer) answer.intent = up
  picturesAre(up, attachments)
  store.redrawNonce(up.channelId, shownRow(up), () => true)
  void drain()
}
/** Tells the hub of it before its files are up: once it has them whole it sends the message by itself, whatever has
 *  become of this page (when-uploaded.ts). `files`: what each is called there; none for one that only waits behind another.
 *  Here it goes on as if the hub had not been told: both use the one nonce. 'sent': the hub has it, and it is done with
 *  here. 'waits': it will. 'later': it is not its turn, or the hub was not reached. 'refused': as it will be when the page
 *  sends it, and he is told of it then. */
export async function handOver(nonce: string, files: string[] = [], limit = ANSWER_WAIT): Promise<'sent' | 'waits' | 'later' | 'refused'> {
  const o = selected(nonce), generation = inputGeneration()
  if (!o || !activeWriter(o.owner, generation) || !keepsNonces()) return 'later'
  // What he sent before it in that chat is still on its way: the smaller of the two would be whole, and sent, first. So it
  // stays behind that one there, once the hub has it. One the hub was told of had its turn: a start asks about that
  // before the voice notes of the device are read.
  const place = placeAtHub(o.channelId, nonce)
  if (!o.handed && !place) return 'later'
  const answer = answers.get(nonce), up = goingUp(o)
  if (answer && sameIntent(answer.intent, o)) answer.intent = o
  try {
    if (o.emoji) await spellOut(o)
    // Kept before it leaves: a page that ends in between leaves word that the hub may have it.
    if (!update(nonce, (row) => (goingUp(row) === up && sameAttempt(row, o) ? { ...row, handed: files } : undefined), true)) return 'later'
    const body = up ? early(o, files) : bodyOf(o)
    const said = await within(limit, (signal) => api.sendWhenUploaded(o.channelId, { ...body, ...(place ?? (keepsOrder() && { after: sentBefore(o.channelId, nonce) })) }, signal))
    if (!activeWriter(o.owner, generation)) return 'later'
    if ('waiting' in said) {
      hubTook(nonce, o.channelId)
      return 'waits'
    }
    done(o, said)
    void drain()
    return 'sent'
  } catch (e) {
    return unreached(e) ? 'later' : 'refused'
  }
}
// What waits behind such a message with nothing of its own to go up, a word he sent after his film: the hub is told of
// it too. Not where he sends himself what waits (unsent.ts). One it could not be told of now has its turn at the next
// change of the list, or when the hub is back.
const telling = new Set<string>()
function handBehind() {
  let here: Set<string> | undefined
  if (!keepsOrder() || holdsUnsent() || !hubWaits((nonce) => (here ??= new Set(read().map((o) => o.nonce))).has(nonce))) return
  for (const { nonce, channelId } of mine()) {
    if (telling.has(nonce) || hubHas(nonce) || !hubHas(sentBefore(channelId, nonce) ?? '')) continue
    telling.add(nonce)
    void handOver(nonce).then((said) => { if (said === 'later') telling.delete(nonce) })
  }
}
/** What the hub has to let go of, for one of these he takes back. */
export function handed(nonce: string) {
  const o = selected(nonce)
  return o && (o.handed || mayBeThere(nonce)) && goingUp(o) ? ofHub(o) : undefined
}
/** Those on their way as the app would tell the hub of them (left-behind.ts). `named`: what the hub is to call a file of
 *  this device, by its key; undefined: it is not read back yet. */
export const leaving = (named: (key: string) => string | undefined) => read().filter((o) => o.author === store.data.state?.me.id && o.owner === sender() && !o.failed && !o.back && !o.stalled && !isHeld(o)).flatMap((o) => {
  const names = goingUp(o) ? o.files!.flatMap((f) => named(f.key) ?? []) : undefined
  return names && names.length < o.files!.length ? [] : [{ nonce: o.nonce, channelId: o.channelId, body: names ? early(o, names) : bodyOf(o), keys: names ? o.files!.map((f) => f.key) : [] }]
})
/** What the hub was told the files of one are called. */
export const handedAs = (nonce: string) => selected(nonce)?.handed
const ofHub = ({ owner, nonce, channelId, files, handed }: Outgoing) => ({ owner, nonce, channelId, keys: files?.map((f) => f.key) ?? [], uploads: uploadsOf(handed ?? []) })
// It leaves the list and was not sent: the hub is not to send it either.
const notSent = (o: Outgoing) => { if (o.handed || mayBeThere(o.nonce)) void letGo(ofHub(o)).catch(() => {}) }
/** A file of it failed (`on`), or goes up again: what he sent after it need not wait for his Retry. */
export function filesStall(nonce: string, on: boolean) {
  if (update(nonce, ({ stalled, ...o }) => (goingUp(o) && Boolean(stalled) !== on ? { ...o, ...(on && { stalled: true }) } : undefined)) && on) void drain()
}
/** Its files as they are here now: a reload has them again a moment after its row. */
export function redrawFiles(nonce: string) {
  const o = selected(nonce)
  if (o && goingUp(o)) store.redrawNonce(o.channelId, shownRow(o), () => true)
}
// What goes back to him is a reply again, unless he has started another by now.
const answersAgain = (o: Outgoing) => { if (o.reply && !replyIn(o.channelId)) setReply(o.channelId, o.reply) }
/** Not sent after all, while its files were going up: its row goes and its words are in the box again, ahead of
 *  what is typed there. `files` takes the files back to that box; the record stays until they are there. */
export function takeBack(nonce: string, files: (o: Outgoing, box: string) => Promise<unknown>) {
  let o: Outgoing | undefined
  // Of the record only the way back is left. That is shorter than what stood there, so a full device can write it
  // too, and the message cannot go after all at the next start.
  update(nonce, (row) => {
    if (!goingUp(row)) return
    o = row
    const { owner, author, channelId, fileKey, marks } = row
    return { owner, nonce, author, channelId, content: row.typed ?? row.content, fileKey, ...(marks && { marks }), files: row.files!.map(({ key }) => ({ key }) as SentFile), back: true }
  })
  if (!o) return
  const was = o
  settle(was, new Gone('This send was cancelled.'))
  sendFeedback(nonce, 'cancel')
  store.dropNonce(was.channelId, nonce)
  answersAgain(was)
  wordsBack(was)
  // Once the box has them on the device they are his to change there, and no start brings them a second time. The
  // box writes a moment after it is told, and not while a command stands in it: then the record keeps them.
  window.setTimeout(() => {
    const words = was.typed ?? was.content
    if (words && standIn(keptDraft(draftOf(was.channelId)), words)) update(nonce, (row) => (row.back && row.content ? { ...row, content: '' } : undefined))
  }, 100)
  returned(was, files)
  void drain()
}
// Whether words put back into a box stand there: ahead of what was typed, as wordsBack puts them. "ok" is in "Looking" too.
const standIn = (box: string, words: string) => !words || box === words || box.startsWith(`${words}\n`)
// Into the open message box, or into the chat's kept draft when its box is not open, ahead of what is typed there.
const wordsBack = (o: Outgoing, cause: Error | null = null, files: DraftFile[] = []) => {
  const listening = boxes.get(o.channelId), box = draftOf(o.channelId), words = o.typed ?? o.content
  if (listening?.size) for (const l of listening) l(words, cause?.message ?? '', cause, o, files)
  else if (words) {
    const typed = readDraft(box)
    writeDraft(box, typed ? `${words}\n${typed}` : words)
  }
}
/** Words he said and did not send. */
export function wordsInto(channelId: string, words: string) {
  const me = store.data.state?.me.id
  if (me) wordsBack({ channelId, content: words, nonce: '', author: me, owner: sender()! })
}
const returned = (o: Outgoing, files: (o: Outgoing, box: string) => Promise<unknown>) => void files(o, draftOf(o.channelId)).then(() => {
  // Words a full device could not keep in their box have the record's room now.
  if (update(o.nonce, (row) => (row.back ? null : undefined))) writeDraft(draftOf(o.channelId), readDraft(draftOf(o.channelId)))
}, () => { /* the next start brings them */ })
/** What was taken back and had not reached its box yet; at a start (`first`) its words too, where the box had no room for them. */
export function finishTakingBack(files: (o: Outgoing, box: string) => Promise<unknown>, first = false) {
  for (const o of read()) {
    if (!o.back) continue
    if (first && !standIn(readDraft(draftOf(o.channelId)), o.typed ?? o.content)) wordsBack(o)
    returned(o, files)
  }
}

/** In every chat: how many are still to go, and how many failed. */
export function unsentHere() {
  const rows = read().filter((o) => o.author === store.data.state?.me.id && !o.back), failed = rows.filter((o) => o.failed).length
  return { waits: rows.length - failed, failed }
}
/** The messages of a chat still to go, to show after a reload. */
export const waitingIn = (channelId: string) => read().filter((o) => o.channelId === channelId && !o.back && o.author === store.data.state?.me.id).map((o) => (isHeld(o) ? { ...shownRow(o), waiting: true } : shownRow(o)))

/** The hub's copy of a message shown sending has come (live, or in a page). */
export function arrived(nonce: string, m: Message) {
  if (m.author.id !== store.data.state?.me.id) return
  const flight = inFlight?.nonce === nonce ? inFlight : undefined
  const caller = answers.get(nonce)?.intent
  // A repeat of an already answered request is not a receipt for whatever
  // now occupies its slot. Another window may still have its own caller.
  if (!flight && !caller && claimed().includes(m.id)) return
  const original = flight ?? caller ?? selected(nonce)
  if (!original || original.owner !== sender() || original.author !== m.author.id || original.channelId !== m.channel_id) return
  // Of a voice note alone voice-outbox.ts hears.
  if ((m.flags ?? 0) & IS_VOICE && !original.spoken) return
  if (flight) {
    inFlight = undefined
    received?.()
  }
  settle(original, m)
  picturesAre(original, m.attachments)
  claim(m.id)
  if (!update(nonce, row => sameIntent(row, original) ? null : undefined)) return
  sendFeedback(nonce, 'success')
  forgetFiles(original.fileKey)
  // The hub sent it by itself (handOver): what waited behind it here goes now.
  if (!flight) void drain()
}

let running: Promise<void> | null = null
let inFlight: Outgoing | undefined
// How long the hub has to answer one send, with a floor of 2 kB/s for a slow uplink. Past that it goes again
// under its nonce: the hub answers with the message it has, or takes it now. Without an end, one request
// that died without a word held every later message back, in every chat and window, until a reload.
const ANSWER_WAIT = 20_000
// The send now with the hub. `asking` ends its request; `received` only stops waiting for its answer: the
// message is in the chat, and what waits behind it goes now.
let asking: AbortController | undefined
// When it went, by both clocks: the page's own stands still while a phone sleeps, and the device's may be set back.
let asked = { page: 0, device: 0 }
let received: (() => void) | undefined
let again = false
let timer: number | undefined
let failures = 0
// Which sends crossed a transport failure. A hub that has just started can
// temporarily refuse even the owner while it is still loading permissions.
const interrupted = new Set<string>()
const retryLater = () => {
  window.clearTimeout(timer)
  if (holdsUnsent() && failures >= HOLD_AFTER) return hold()
  timer = window.setTimeout(() => void drain(), RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)])
}

const isHeld = (o: Outgoing) => Boolean(o.held) && !o.failed && holdsUnsent()
const mine = () => read().filter((o) => o.author === store.data.state?.me.id && !o.failed && !o.back && !goingUp(o))
// What he sends behind a message whose files are going up waits for it, in that chat.
const behind = (o: Outgoing, rows: Outgoing[]) => rows.slice(0, rows.indexOf(o)).some((r) => r.channelId === o.channelId && r.author === o.author && goingUp(r) && !r.failed && !r.stalled)
// And behind a voice note he sent before it (turns.ts). `parked`: some do, and nothing else is left to go.
let parked = false
const onTheirWay = (channelId: string) => read().filter((o) => o.channelId === channelId && o.author === store.data.state?.me.id && o.owner === sender() && !o.failed && !o.back && !o.stalled && !isHeld(o)).map((o) => o.nonce)
takesTurns('typed', onTheirWay)
onTurns(() => {
  handBehind()
  if (!parked) return
  parked = false
  void drain()
})
/** Whether this one of his does. */
export function waitsBehind(nonce: string) {
  const rows = read(), o = rows.find((r) => r.nonce === nonce)
  return Boolean(o && !goingUp(o) && behind(o, rows))
}
/** Everything still to go waits for him now. */
function hold() {
  for (const o of mine()) if (!o.held && update(o.nonce, (x) => (sameAttempt(x, o) ? { ...x, held: true } : undefined))) store.waitNonce(o.channelId, o.nonce, true)
}
// The page before ended in the first tries of one that met no hub: it and what was written behind it wait for him, as they
// would have a few seconds on. One cut off before its answer goes again: the hub may have it.
const looked = new Set<string>()
function heldOver() {
  const owner = sender()
  if (!owner || looked.has(owner)) return
  looked.add(owner)
  if (holdsUnsent() && mine().some((o) => o.missed)) hold()
}
/** He sends what waits: in the order it was written. */
function release() {
  for (const o of mine()) if (o.held && update(o.nonce, ({ held: _, missed: __, ...x }) => x)) store.waitNonce(o.channelId, o.nonce, false)
  failures = 0
  void drain()
}

async function afterReconnect(o: Outgoing) {
  const state = await within(ANSWER_WAIT, (signal) => api.state(undefined, signal)).catch(() => undefined)
  if (!state || inputOwner(state) !== o.owner || sender() !== o.owner || state.me.id !== o.author) return 'wait'
  const thread = state.threads.find((c) => c.id === o.channelId)
  const channel = thread ?? state.channels.find((c) => c.id === o.channelId)
  if (!channel) return 'refused'
  if (channel.permissions == null) return 'retry'
  const allowed = bits(channel.permissions)
  return allowed & (P.ADMINISTRATOR | (thread ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES)) ? 'retry' : 'refused'
}

/** Sends what waits, in order, until the list is empty or the hub cannot be reached. */
export function drain(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  window.clearTimeout(timer)
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  const run = async () => {
    do {
      again = false
      // The lock may be granted after this window has changed accounts.
      const generation = inputGeneration()
      const runOwned = () => generation === inputGeneration() ? sendAll() : undefined
      await (locks ? locks.request('vocorum-outbox', runOwned) : runOwned())
    } while (again)
  }
  running = run().catch(() => {
    // The device did not take or let go of a line of the list. Said once, if messages wait and trying again did not help.
    if (!mine().length) return
    if (failures === 2) store.fail('Could not update pending messages on this device. Check storage and try again.')
    retryLater()
  }).finally(() => {
    running = null
    // Asked for between the last look and here: nothing else would send that one.
    if (again) void drain()
  })
  return running
}

async function sendAll() {
  // A caller can lose its record while waiting for the other window's lock,
  // before any request starts. There will be no HTTP callback in that case.
  const owner = inputGeneration()
  for (const { intent } of answers.values()) {
    if (activeWriter(intent.owner, owner) && !pending(intent)) settle(intent, new Gone('This send was cancelled.'))
  }
  for (;;) {
    const me = store.data.state?.me.id
    if (!me) return
    heldOver()
    const generation = inputGeneration()
    const rows = read()
    const ready = rows.filter((o) => o.author === me && !o.failed && !o.back && !isHeld(o) && !goingUp(o) && !behind(o, rows))
    const next = ready.find((o) => !waitsTurn('typed', o.channelId, o.nonce))
    if (!next) {
      handBehind()
      parked = ready.length > 0
      failures = 0
      return
    }
    inFlight = next
    // Keep the caller bound to this attempt, including its own replacement
    // upload IDs if the hub asks us to rebuild an expired file.
    const answer = answers.get(next.nonce)
    if (answer && sameIntent(answer.intent, next)) answer.intent = next
    try {
      if (next.emoji) await spellOut(next)
      if (!activeWriter(next.owner, generation)) return
      // Enumerating localStorage is not a snapshot. Another window can
      // replace or cancel this entry while we read its neighbours.
      if (!pending(next)) {
        settle(next, new Gone('This send was cancelled.'))
        if (read().some(row => row.nonce === next.nonce && !row.failed)) return
        continue
      }
      // A hub without nonces would make a second copy: one that may have arrived there goes again only on his
      // word. Marked before it leaves, since the page can end while it is on its way.
      if (!keepsNonces()) {
        if (next.tried) throw new Unconfirmed()
        if (!update(next.nonce, o => sameAttempt(o, next) ? { ...o, tried: true } : undefined, true)) continue
      }
      const posted = await postWithRecovery(next, generation)
      if (!activeWriter(next.owner, generation)) return
      interrupted.delete(next.nonce)
      failures = 0
      if (!inFlight) continue
      if (!posted || !pending(next)) {
        // A late answer must not consume a replacement with the same nonce.
        if (posted) claim(posted.id)
        settle(next, posted ?? new Gone('This send was cancelled.'))
        if (read().some(row => row.nonce === next.nonce)) return
        // Another window heard of it first and took it off the list: the hub has it, and here its live event may never come.
        if (posted) store.confirmNonce(posted, next.nonce)
        else store.dropNonce(next.channelId, next.nonce)
        continue
      }
      done(next, posted)
    } catch (e) {
      if (!activeWriter(next.owner, generation)) return
      if (!inFlight) continue
      if (!pending(next)) { settle(next, new Gone('This send was cancelled.')); return }
      if (unreached(e)) {
        interrupted.add(next.nonce)
        if (holdsUnsent()) update(next.nonce, (o) => (!o.missed && sameAttempt(o, next) ? { ...o, missed: true } : undefined))
        retryLater()
        return
      }
      if (stands(e) && interrupted.has(next.nonce)) {
        const check = await afterReconnect(next)
        if (!activeWriter(next.owner, generation)) return
        if (!pending(next)) { settle(next, new Gone('This send was cancelled.')); continue }
        if (check === 'wait') { retryLater(); return }
        interrupted.delete(next.nonce)
        // Read the persisted send again: its echo may have arrived while the
        // permission check was in flight. Retry once, never spin on bad input.
        if (check === 'retry') continue
        await refuse(next, e as Error, true)
        continue
      }
      interrupted.delete(next.nonce)
      // Sent before, and deleted since: it is not sent again, and its row goes.
      if (e instanceof ApiError && e.status === 410) gone(next)
      else await refuse(next, e instanceof Error ? e : new Error(String(e)))
    } finally { inFlight = undefined }
  }
}

const bodyOf = (o: Outgoing, attachmentIds = o.attachments?.map((a) => a.id)) => ({
  content: o.content,
  ...once(o.nonce),
  ...(attachmentIds?.length && { attachmentIds }),
  ...(o.descriptions && Object.keys(o.descriptions).length && { descriptions: o.descriptions }),
  ...(o.flags && { flags: o.flags }),
  ...(o.reply && { message_reference: { message_id: o.reply.id }, allowed_mentions: { replied_user: o.reply.ping } }),
  ...deliveryFields(o),
  ...(o.secretOk && { secret_ok: true }),
  ...(o.spoken && { voice: true, ...(o.marks?.length && { marks: o.marks }) }),
})
// Before its files are up: `names` is what the hub is to call them.
const early = (o: Outgoing, names: string[]) => bodyOf({ ...o, descriptions: Object.fromEntries(names.flatMap((name, i) => (o.files![i]?.description ? [[name, o.files![i]!.description!]] : []))) }, names)
const post = (o: Outgoing) => Promise.race([new Promise<undefined>(seen => { received = () => seen(undefined) }), within(ANSWER_WAIT + o.content.length / 2, (signal) => api.send(o.channelId, bodyOf(o), signal, keepsNonces()), (asked = { page: performance.now(), device: Date.now() }, asking = new AbortController()))])

// Words that may name one of the server's emoji (":party:") are kept and shown as typed until its list has come.
// They wait only a moment for it: a list that does not come, or is refused, lets them go as they are.
const EMOJI_WAIT = 5_000
async function spellOut(o: Outgoing) {
  const late = new AbortController()
  const content = await within(EMOJI_WAIT, () => withEmoji(o.content, o.emoji!), late).catch((error) => {
    // The hub cannot be reached at all, so nothing goes yet: the list may still come before the words do.
    if (error instanceof ApiError && error.status === 0 && !late.signal.aborted) throw error
    return o.content
  })
  const changed = content !== o.content, typed = o.typed ?? (changed ? o.content : undefined)
  if (!update(o.nonce, ({ emoji: _, ...row }) => (sameAttempt(row, o) ? { ...row, content, ...(typed !== undefined && { typed }) } : undefined))) return
  Object.assign(o, { content }, typed !== undefined && { typed })
  delete o.emoji
  if (changed) store.redrawNonce(o.channelId, shownRow(o), () => true)
}

async function postWithRecovery(o: Outgoing, generation: number) {
  try { return await post(o) } catch (e) {
    // Only the explicit file-gone refusal guarantees that no message landed.
    if (!(e instanceof ApiError && e.reason === 'file-gone' && o.fileKey && o.attachments)) throw e
    const { fileKey } = o
    // Read until all of them can be: where they cannot, the hub's refusal stands, with its Retry.
    const files = await onceRead(async () => {
      const kept = await loadFiles(fileKey)
      if (!kept) return null
      return await allOpen(kept) ? kept : undefined
    })
    const owned = () => inFlight === o && activeWriter(o.owner, generation) && pending(o)
    if (!owned()) return
    if (!files || files.length !== o.attachments.length) throw e
    const attachments: Attachment[] = [], descriptions: Record<string, string> = {}
    for (const [i, file] of files.entries()) {
      const before = o.attachments[i]!
      const library = file.library && await photoLibrary()
      if (!owned()) return
      const upload = file.blob ? await api.upload(file.blob, before.filename, file.note) :
        file.library && library ? await library.upload(file.library.id, before.filename).done : null
      if (!upload) throw new Error('The original attachment is no longer available.')
      const description = o.descriptions?.[before.id]
      if (description) descriptions[upload.id] = description
      attachments.push({ ...upload, description, spoiler: before.spoiler, ...(file.note && ofNote(before)) })
    }
    if (!owned()) return
    // Persist the replacement on the exact live intent, retaining the tried marker on old
    // hubs. Re-read it immediately before dispatch: update can find a deleted record.
    if (!update(o.nonce, row => sameAttempt(row, o) ? { ...row, attachments, descriptions } : undefined)) return
    Object.assign(o, { attachments, descriptions })
    if (owned()) return post(o)
  }
}

const claimed = (): string[] => {
  try { return JSON.parse(localStorage.getItem(CLAIMED) ?? '[]') as string[] } catch { return [] }
}
const claim = (id: string) => {
  try { localStorage.setItem(CLAIMED, JSON.stringify([...claimed().filter((x) => x !== id), id].slice(-100))) } catch { /* only a guard */ }
}

class Unconfirmed extends Error {
  constructor() { super('Could not confirm this send. Check the chat before retrying.') }
}

function done(o: Outgoing, posted: Message) {
  settle(o, posted)
  picturesAre(o, posted.attachments)
  if (!update(o.nonce, row => sameAttempt(row, o) ? null : undefined)) return
  sendFeedback(o.nonce, 'success')
  claim(posted.id)
  forgetFiles(o.fileKey)
  store.confirmNonce(posted, o.nonce)
}

export const keepsNonces = () => Boolean(store.data.state?.features?.includes('message-nonce'))

/** Sent before, and deleted since: not a refusal, nothing goes back into the box. */
export class Gone extends Error {}

function gone(o: Outgoing) {
  settle(o, new Gone('This message was sent and has been deleted since'))
  if (!update(o.nonce, row => sameAttempt(row, o) ? null : undefined)) return
  sendFeedback(o.nonce, 'cancel')
  forgetFiles(o.fileKey)
  store.dropNonce(o.channelId, o.nonce)
}

// A refusal that the same send meets again every time: he may not write here (403), the chat is
// not there (404), or the hub will not take this message as it is (400, 413, 422). Anything else
// (a fault on the hub, a sign-in that ran out) may pass later, so it is offered Retry.
export const stands = (error: unknown) => error instanceof ApiError && [400, 403, 404, 413, 422].includes(error.status)

async function recoverAttachments(o: Outgoing): Promise<DraftFile[]> {
  if (!o.fileKey || !o.attachments) return []
  const files = await takeFiles(o.fileKey)
  if (files?.length !== o.attachments.length) return []
  const library = files.some((f) => f.library) ? await photoLibrary() : null
  return files.map(({ key, name, spoiler, description, blob, file, library: item }, i) => ({
    key, name, spoiler, description, attachment: o.attachments![i],
    ...(blob && { file: blob instanceof File ? blob : new File([blob], name, { type: blob.type }) }),
    ...(!blob && file && { there: { file, at: o.attachments![i]! } }),
    ...(item && { library: item, preview: library?.thumb(item.id, 192) }),
  }))
}

const sameIntent = (row: Outgoing, o: Outgoing) => row.nonce === o.nonce && row.channelId === o.channelId &&
  row.author === o.author && row.owner === o.owner && row.fileKey === o.fileKey &&
  row.delivery === o.delivery && row.content === o.content && row.flags === o.flags && row.secretOk === o.secretOk &&
  row.reply?.id === o.reply?.id && row.reply?.ping === o.reply?.ping && row.spoken === o.spoken && JSON.stringify([row.marks, row.start]) === JSON.stringify([o.marks, o.start]) &&
  row.attachments?.length === o.attachments?.length && !row.attachments?.some((a, i) =>
    a.id !== o.attachments?.[i]?.id || row.descriptions?.[a.id] !== o.descriptions?.[a.id])
const sameAttempt = (row: Outgoing, o: Outgoing) => !row.failed && sameIntent(row, o)
function pending(o: Outgoing) {
  const row = recoverEntry(stored(PREFIX + o.nonce))
  return row ? complete(row) && sameAttempt(row, o) : read().some(entry => sameAttempt(entry, o))
}

// One window sends for all. Words that go back to the person go to the window they were written in, if it is
// still open: it has their message box, and what is typed there would be kept over them.
const windows = typeof window !== 'undefined' && window.BroadcastChannel ? new BroadcastChannel('vocorum-outbox') : undefined
const HAND_WAIT = 500
const LET_GO_WAIT = 3_000
type Handed = { refused: string; error: { status: number; message: string; reason?: string; body?: unknown }; denied: boolean } | { taken: string }
const handedBack = (o: Outgoing, error: Error, denied: boolean) => new Promise<boolean>((resolve) => {
  if (!windows || !(error instanceof ApiError)) return resolve(false)
  const end = (taken: boolean) => {
    window.clearTimeout(late)
    windows.removeEventListener('message', heard)
    resolve(taken)
  }
  const heard = (e: MessageEvent<Handed>) => { if ('taken' in e.data && e.data.taken === o.nonce) end(true) }
  const late = window.setTimeout(() => end(false), HAND_WAIT)
  windows.addEventListener('message', heard)
  const { status, message, reason, body } = error
  windows.postMessage({ refused: o.nonce, error: { status, message, reason, body }, denied } satisfies Handed)
})
windows?.addEventListener('message', (e: MessageEvent<Handed>) => {
  if (!('refused' in e.data)) return
  const { refused, error, denied } = e.data
  const mine = answers.get(refused)?.intent
  // That chat is no longer open here: the window that asks may have it, and has the files as well.
  if (!mine || !boxes.get(mine.channelId)?.size || !pending(mine)) return
  void refuse(mine, new ApiError(error.status, error.message, error.reason, error.body), denied).then(() => {
    if (!pending(mine)) windows.postMessage({ taken: refused } satisfies Handed)
  })
})

// Its chat is gone, and with it the row and the box: all he wrote there that is not sent goes, in its order, into the box of
// the chat he is taken to from there.
async function elsewhere(o: Outgoing, generation: number) {
  const next = await store.boxAfter(o.channelId, await freeBoxes())
  if (!next || !activeWriter(o.owner, generation)) return false
  const box = draftOf(next.id), rows: Outgoing[] = []
  for (const row of read()) {
    if (row.channelId !== o.channelId || row.author !== o.author || row.owner !== o.owner || row.back) continue
    const files = row.fileKey ? await holds.list(row.fileKey).catch(() => []) : []
    // Files that this device cannot read now, or has no room for there, stay with their row.
    if (files.length !== (row.files ?? row.attachments ?? []).length) continue
    if (files.length && await holds.back({ ...row, channelId: next.id }, files, box, true).then(() => false, () => true)) continue
    if (!activeWriter(o.owner, generation)) return true
    rows.push(row)
  }
  if (!rows.length) return false
  // First where they go, and once the device has them there off the list: a page that ends in between has them twice.
  const words = rows.map((row) => row.typed ?? row.content).filter(Boolean).join('\n\n')
  if (!standIn(readDraft(box), words)) wordsBack({ ...o, channelId: next.id, typed: undefined, content: words })
  // An open box writes them a moment later.
  for (let i = 0; i < 20 && !standIn(keptDraft(box), words); i++) await new Promise((go) => window.setTimeout(go, 50))
  if (!activeWriter(o.owner, generation)) return true
  if (!standIn(keptDraft(box), words)) return false
  for (const row of rows) {
    if (!update(row.nonce, (now) => (sameIntent(now, row) ? null : undefined))) continue
    settle(row, new Gone('The chat it was for is gone.'))
    notSent(row)
    sendFeedback(row.nonce, 'error')
    forgetFiles(row.fileKey)
    store.dropNonce(row.channelId, row.nonce)
  }
  next.tell(rows.length > 1 ? 'Your messages are' : rows[0]!.spoken ? 'Your voice note is' : 'Your message is')
  return !pending(o)
}

async function refuse(o: Outgoing, error: Error, confirmedDenial = false) {
  const generation = inputGeneration()
  if (error instanceof ApiError && error.status === 404 && await elsewhere(o, generation)) return
  // A held send needs its original files back before the guard can offer
  // Cancel. Without a receiving box, keep the recoverable row for Retry.
  // A voice note stays in the chat, as one without files does.
  const restore = !o.spoken && (confirmedDenial || heldSpans(error))
  if (restore && !answers.has(o.nonce) && await handedBack(o, error, confirmedDenial)) return store.dropNonce(o.channelId, o.nonce)
  const files = restore && o.attachments?.length ? await recoverAttachments(o).catch(() => []) : []
  if (!activeWriter(o.owner, generation) || o.author !== store.data.state?.me.id) return
  settle(o, error)
  if (!pending(o)) return
  sendFeedback(o.nonce, 'error')
  const listening = boxes.get(o.channelId)
  if (!restore || (o.attachments?.length && (!listening?.size || files.length !== o.attachments.length))) {
    const final = (stands(error) && !o.fileKey) || error instanceof UnreadableFile
    update(o.nonce, (x) => ({ ...x, failed: error.message || 'Message failed to send', ...(final && { final }), ...(error instanceof Unconfirmed && { tried: undefined }) }))
    store.failNonce(o.channelId, o.nonce, error.message || 'Message failed to send', final)
    return
  }
  update(o.nonce, () => null)
  notSent(o)
  store.dropNonce(o.channelId, o.nonce)
  // Its words go back where he wrote them.
  answersAgain(o)
  wordsBack(o, error, files)
  if (!listening?.size) store.fail(error)
}

// A nonce present in both storage formats is ambiguous. Never let an
// action for one entry fall through to the other or release its files.
function selected(nonce: string) {
  const rows = read().filter(o => o.nonce === nonce)
  return rows.length === 1 ? rows[0] : undefined
}

function act(o: Outgoing, generation: number, retrying: boolean) {
  if (!activeWriter(o.owner, generation) || o.author !== store.data.state?.me.id) return
  if (!selected(o.nonce)) return
  const applied = update(o.nonce, x => {
    if (!sameIntent(x, o) || x.failed !== o.failed || x.final !== o.final || x.tried !== o.tried) return
    if (!retrying) return null
    const { failed: _, final: __, held: ___, missed: ____, ...rest } = x
    return rest
  })
  if (!applied) return
  if (retrying) {
    store.failNonce(o.channelId, o.nonce, null)
    store.waitNonce(o.channelId, o.nonce, false)
    sendFeedback(o.nonce, 'sending')
    void drain()
  } else {
    // Read before the device lets go of them: the Undo has them from here.
    const files = o.fileKey ? holds.list(o.fileKey).catch(() => []) : Promise.resolve([])
    settle(o, new Gone('This send was cancelled.'))
    notSent(o)
    sendFeedback(o.nonce, 'cancel')
    void files.then(() => forgetFiles(o.fileKey))
    store.dropNonce(o.channelId, o.nonce)
    // Back in the box as with Cancel, and not on its way again: that takes his Send.
    store.notice('Message deleted', { label: 'Undo', run: () => {
      if (activeWriter(o.owner, generation)) void wentOut(ofHub(o)).then((sent) => {
        if (sent || !activeWriter(o.owner, generation)) return
        answersAgain(o)
        wordsBack(o)
        return files.then((all) => holds.back(o, all, draftOf(o.channelId)))
      }).catch(store.failed)
    } })
  }
}

export function retry(nonce: string) {
  const o = selected(nonce)
  if (o) act(o, inputGeneration(), true)
}

/** Delete on a failed send: it is gone, from the list and the chat. */
export function discard(nonce: string) {
  const o = selected(nonce)
  if (o) act(o, inputGeneration(), false)
}

// Others that wait for the hub (files going up) hear when it can be reached again.
const backs = new Set<() => void>()
export function onBack(listener: () => void) {
  backs.add(listener)
  return () => void backs.delete(listener)
}
const back = () => {
  for (const o of read()) if (!o.failed && o.author === store.data.state?.me.id) interrupted.add(o.nonce)
  void drain()
  // A send left unanswered went out on the connection that has just been lost: it goes again now. One
  // that has only just gone (the page's first connection comes right after it) is on its way.
  if (keepsNonces() && Math.max(performance.now() - asked.page, Date.now() - asked.device) > 3_000) asking?.abort()
  endStuck()
  resendReactions()
  for (const l of backs) l()
  remind()
}
// Back in reach with messages that wait for him: said once, and again only when there are more.
let reminded = 0
const remind = () => {
  if (!store.data.online) return
  const held = heldCount(), more = held > reminded
  reminded = held
  if (more) store.notice(`Connected. ${held === 1 ? '1 message is' : `${held} messages are`} waiting to send.`, { label: held === 1 ? 'Send' : 'Send all', run: sendHeld })
}

if (typeof window !== 'undefined') {
  store.senders.push({ waitingIn, arrived })
  // What localStorage lost as the page before ended (just-sent.ts) comes as from another window. His words may stand in
  // the box again, as it lost that they had left it. Of one it did not lose they left it in the same step: the words
  // there now are his next message.
  void readJustSent().then((all) => {
    const put = (key: string, now: string) => {
      const was = localStorage.getItem(key)
      if (now) keepText(key, now)
      else localStorage.removeItem(key)
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue: was, newValue: now || null }))
    }
    for (const { key, now } of all) {
      if (localStorage.getItem(key) !== null || localStorage.getItem(LEGACY)?.includes(key.slice(PREFIX.length))) continue
      if (wasGiven(key)) {
        nowStands(key, null)
        continue
      }
      const o = JSON.parse(now) as Outgoing, box = `draft:${o.owner}:${o.channelId}`, words = (o.typed ?? o.content).trim(), typed = localStorage.getItem(box)?.trim()
      if (typed && !o.back && words.startsWith(typed)) put(box, '')
      put(key, now)
      nowGiven(key)
    }
    if (all.length) void drain()
  }).catch(() => { /* as it was without it */ })
  // What a failed row of this list offers (Chat.tsx asks through unsent.ts).
  ownsUnsent(m => {
    if (!m.local || m.local_voice || !m.nonce) return null
    const o = selected(m.nonce)
    if (!o || o.channelId !== m.channel_id || o.author !== m.author.id || o.content !== m.content ||
      o.delivery !== deliveryOf(m) || o.failed !== m.local_failed || (o.attachments?.length ?? 0) !== m.attachments.length ||
      o.attachments?.some((file, i) => file.id !== m.attachments[i]?.id)) return null
    // A row or an already open touch sheet may outlive this exact version.
    const generation = inputGeneration()
    return { ...(!m.local_final && !o.final && { retry: () => act(o, generation, true) }), discard: () => act(o, generation, false) }
  })
  // Another window has written, sent, marked or let go of one. The hub's copy takes the place of one that was
  // sent; a row still here a moment later was deleted there.
  window.addEventListener('storage', (e) => {
    if (!e.key?.startsWith(PREFIX)) return
    const nonce = e.key.slice(PREFIX.length)
    const row = (raw: string | null) => {
      try {
        const o = recoverEntry(JSON.parse(raw ?? 'null'))
        return complete(o) ? o : undefined
      } catch { /* a damaged entry shows nothing */ }
    }
    const was = row(e.oldValue), now = row(e.newValue)
    if (!was) {
      if (now && !now.back && now.author === store.data.state?.me.id) store.showNonce(now.channelId, shownRow(now))
      return
    }
    const answer = answers.get(nonce)
    if (now?.back) return store.dropNonce(now.channelId, nonce, (r) => !r.local_voice)
    if (now) {
      if (answer && sameIntent(answer.intent, was)) answer.intent = now
      if (goingUp(was) !== goingUp(now)) store.redrawNonce(now.channelId, shownRow(now), (r) => !r.local_voice)
      if (now.failed !== was.failed) store.failNonce(now.channelId, nonce, now.failed ?? null, now.final)
      if (now.held !== was.held) store.waitNonce(now.channelId, nonce, isHeld(now))
      turnsMoved()
      return heldChanged()
    }
    // The hub sent it by itself and that window heard of it first, or he took it back there: nothing of it goes up here.
    if (goingUp(was)) void releases(was.fileKey!)
    heldChanged()
    turnsMoved()
    const gone = () => {
      if (stored(e.key!)) return
      if (!store.data.online) return void window.setTimeout(gone, LET_GO_WAIT)
      store.dropNonce(was.channelId, nonce, (r) => !r.local_voice)
    }
    window.setTimeout(gone, LET_GO_WAIT)
  })
  holdsSends({
    count: () => mine().filter(isHeld).length,
    send: release,
    // What is on its way has its answer first; only what waits for its next try is held.
    hold: () => { if (!running && failures) { window.clearTimeout(timer); hold() } },
  })
  onHeld(remind)
  // The connection is back (the page's own, or the hub's), or the store has just learnt who he is.
  window.addEventListener('online', back)
  let online = store.data.online, me = store.data.state?.me.id
  store.subscribe(() => {
    const now = store.data.online, who = store.data.state?.me.id
    const returns = (now && !online) || (who && who !== me)
    // Before it is acted on: what it tells the store comes round to here again at once.
    online = now
    me = who
    if (returns) back()
  })
}
