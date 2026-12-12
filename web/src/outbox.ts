// What he sends goes out through here, so a message typed with no connection is not lost. It
// shows in the chat at once, sending, and is kept on this device (localStorage) until the hub has
// it: a reload, a force-quit or a restart finds it again, still sending, and it goes when the hub
// can be reached, in the order it was written, once.
//
// Once: each message carries a nonce, as Discord's do, sent with `enforce_nonce`. A hub that keeps
// them (feature `message-nonce`) answers a send it already has with that message and makes no
// second, so after a lost answer the message is simply sent again; one it had and that was deleted
// since answers 410, and the row goes without a resend. With an older hub the message is looked
// for in the chat before it is sent again: his own, after what the chat held when he wrote it,
// with the same words. Only one window sends at a
// time (a lock), reading the list afresh for each message.
//
// A send the hub refuses (not one it never heard) stays, as Discord's: its row is marked failed
// with the hub's reason and offers Retry and Delete (FailedSend in Chat.tsx); it is kept on the list,
// marked, so a reload shows it again, and it is not sent again until he says so. A refusal that
// stands however often it is tried (no permission here, no such chat, a message the hub will not
// take) is marked so too, and is not offered Retry. A send held back as
// a secret is the exception: its words go back into the box, where the bar asks what to do.
//
// A message with files goes the same way once its files are up: they are the hub's already, so
// the message names them by id, shows them in its row while it waits, and a resend with the same
// nonce never posts them twice.
import { ApiError, api, type Attachment, type Message } from './api.ts'
import { deliveryFields, type Delivery } from './busy-contract.ts'
import { writeDraft, readDraft, type DraftFile } from './draft.ts'
import { loadFiles, saveFiles } from './voiceDraft.ts'
import { photoLibrary } from './photos.ts'
import { bits, P } from './perms.ts'
import { heldSpans } from './SecretGuard.tsx'
import { snowflakeGt, store } from './store.ts'
import { ownsUnsent } from './unsent.ts'

export type Outgoing = {
  nonce: string
  author: string
  channelId: string
  content: string
  flags?: number
  reply?: { id: string; ping: boolean }
  delivery?: Delivery
  /** Its files, already at the hub, with what he wrote about each. */
  attachments?: Attachment[]
  /** Original file bytes or library ids, retained until the message is confirmed. */
  fileKey?: string
  descriptions?: Record<string, string>
  /** The newest message the chat held when he wrote it. */
  after?: string
  /** A send of it went out and its answer never came: the hub may have it. */
  tried?: boolean
  /** He chose to send it although it looks like it holds a key (the hub's secret_ok). */
  secretOk?: boolean
  /** The hub refused it, and why: shown failed until he retries or deletes it. */
  failed?: string
  /** That refusal stands: trying again cannot work. */
  final?: boolean
}

const LEGACY = 'outbox'
const PREFIX = 'outbox:send:'
// The hub's ids of the last messages that went out from here, so one is never taken for another.
const CLAIMED = 'outbox:claimed'
export const RETRY_MS = [1_000, 3_000, 10_000, 30_000] as const

function legacy(): Outgoing[] {
  const rows: unknown = JSON.parse(localStorage.getItem(LEGACY) ?? '[]')
  return Array.isArray(rows) ? rows : []
}

// One atomic storage write per intent. Never hold the network lock to append,
// and never rewrite the other window's messages when settling this one.
const read = (): Outgoing[] => {
  try {
    const records: Outgoing[] = []
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue
      const raw = localStorage.getItem(key)
      if (raw) records.push(JSON.parse(raw) as Outgoing)
    }
    records.sort((a, b) => a.nonce.length - b.nonce.length || a.nonce.localeCompare(b.nonce))
    return [...legacy(), ...records]
  } catch { return [] }
}
const update = (nonce: string, change: (o: Outgoing) => Outgoing | null) => {
  const key = PREFIX + nonce
  const raw = localStorage.getItem(key)
  if (raw) {
    const next = change(JSON.parse(raw) as Outgoing)
    if (next) localStorage.setItem(key, JSON.stringify(next))
    else localStorage.removeItem(key)
    return
  }
  const old = legacy()
  if (!old.some((o) => o.nonce === nonce)) return
  const next = old.flatMap((o) => o.nonce !== nonce ? [o] : (change(o) ?? []))
  if (next.length) localStorage.setItem(LEGACY, JSON.stringify(next))
  else localStorage.removeItem(LEGACY)
}

/** Not refused: the hub could not be reached, or was restarting, or asked to wait. */
export const unreached = (e: unknown) => e instanceof ApiError && [0, 408, 429, 502, 503, 504].includes(e.status)

// Discord's nonce: a number as a string, at most 25 characters; this one is a snowflake of now
// with random low bits, so two windows never make the same one.
let lastNonce = 0n
export const nonceNow = () => {
  const candidate = ((BigInt(Date.now()) - 1420070400000n) << 22n) | BigInt(Math.floor(Math.random() * 0x3fffff))
  lastNonce = candidate > lastNonce ? candidate : lastNonce + 1n
  return String(lastNonce)
}

export const sender = () => {
  const state = store.data.state
  return state && `${state.guild.id}:${state.me.id}`
}
export const once = (nonce: string) => ({ nonce, enforce_nonce: true })
export async function exclusive<T>(name: string, run: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(name, run) : await run()
}

// Who is told when a send of theirs is answered, while this page lives.
const answers = new Map<string, { sent: (m: Message) => void; refused: (e: Error) => void }>()
// A chat's message box, told when a send from it is refused: its words are in its draft again.
type Refusal = (content: string, error: string, cause: Error, sent: Outgoing, files: DraftFile[]) => void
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
type Intent = Omit<Outgoing, 'nonce' | 'author' | 'after'>
type Commit = { saved: false; error: string } | { saved: true; answer: Promise<Message> }
export function send(o: Intent, replyTo?: Message, nonce = nonceNow()): Commit {
  const me = store.data.state?.me.id
  if (!me) return { saved: false, error: "Can't reach the hub. Check the connection and try again." }
  const page = store.data.messages[o.channelId]
  const after = page?.list.findLast((m) => !m.local)?.id ?? (store.data.state?.channels.some((c) => c.id === o.channelId) ? store.lasts[o.channelId] : undefined)
  const entry: Outgoing = { ...o, nonce, author: me, ...(after && { after }) }
  try {
    localStorage.setItem(PREFIX + entry.nonce, JSON.stringify(entry))
  } catch {
    return { saved: false, error: 'Could not save this message on this device. Free some space and try again.' }
  }
  store.sendLocal(o.channelId, o.content, replyTo, o.reply?.ping ?? true, o.flags, o.delivery, undefined, entry.nonce, o.attachments)
  const answer = new Promise<Message>((sent, refused) => answers.set(entry.nonce, { sent, refused }))
  void drain()
  return { saved: true, answer }
}

function forgetFiles(key?: string) {
  if (key) void saveFiles(key, []).catch(() => store.notice('Could not clear the saved attachments on this device.'))
}

// The restored draft is the owner again. Release the old staging copy only
// once every returned file has a durable destination.
export async function returnedFiles(key: string, draft: string, files: DraftFile[]) {
  const saved = await loadFiles(draft)
  if (files.every((file) => saved?.some((f) => f.key === file.key && (f.blob || f.library || f.attachment)))) forgetFiles(key)
}

// Upload acknowledgement alone is not a message receipt. Persist the sources
// before publishing the send record. A reload can then rebuild expired uploads.
export async function sendWithFiles(o: Intent, files: DraftFile[], replyTo?: Message): Promise<Commit> {
  const owner = sender(), nonce = nonceNow()
  if (!owner) return { saved: false, error: 'Check the connection and try again.' }
  const fileKey = `send:${owner}:${nonce}`
  try {
    await saveFiles(fileKey, files.map(({ key, name, description, spoiler, library, file }) => ({ key, name, description, spoiler, library, blob: file })))
  } catch {
    return { saved: false, error: 'Could not save these attachments on this device. Free some space and try again.' }
  }
  if (sender() !== owner) {
    forgetFiles(fileKey)
    return { saved: false, error: 'The signed-in account changed.' }
  }
  const result = send({ ...o, fileKey }, replyTo, nonce)
  if (!result.saved) forgetFiles(fileKey)
  return result
}

/** The messages of a chat still to go, to show after a reload. */
export const waitingIn = (channelId: string) => read().filter((o) => o.channelId === channelId && o.author === store.data.state?.me.id)

/** The hub's copy of a message shown sending has come (live, or in a page). */
export function arrived(nonce: string, m: Message) {
  // Another window may have drained this record before our echo arrived.
  const entry = read().find((o) => o.nonce === nonce)
  if (!answers.has(nonce) && !entry) return
  claim(m.id)
  update(nonce, () => null)
  forgetFiles(entry?.fileKey)
  answers.get(nonce)?.sent(m)
  answers.delete(nonce)
}

let running: Promise<void> | null = null
let again = false
let timer: number | undefined
let failures = 0
// Which sends crossed a transport failure. A hub that has just started can
// temporarily refuse even the owner while it is still loading permissions.
const interrupted = new Set<string>()
const retryLater = () => {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void drain(), RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)])
}

async function afterReconnect(o: Outgoing) {
  const state = await api.state().catch(() => undefined)
  if (!state || state.me.id !== o.author || store.data.state?.me.id !== o.author) return 'wait'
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
      await (locks ? locks.request('vocorum-outbox', sendAll) : sendAll())
    } while (again)
  }
  running = run().catch(() => {
    store.notice('Could not update pending messages on this device. Check storage and try again.')
  }).finally(() => { running = null })
  return running
}

async function sendAll() {
  for (;;) {
    const me = store.data.state?.me.id
    if (!me) return
    const next = read().find((o) => o.author === me && !o.failed)
    if (!next) {
      failures = 0
      return
    }
    try {
      const had = next.tried && !keepsNonces() ? await already(next) : undefined
      // Marked before it leaves: a page closed or reloaded while it is on its way may have sent
      // it, and the next page asks a hub without nonces before sending it again.
      if (!had && !next.tried && !keepsNonces()) update(next.nonce, (o) => ({ ...o, tried: true }))
      const posted = had ?? (await postWithRecovery(next))
      interrupted.delete(next.nonce)
      failures = 0
      done(next, posted)
    } catch (e) {
      if (unreached(e)) {
        // It may have arrived (marked above): before it goes again, a hub without nonces is asked.
        interrupted.add(next.nonce)
        retryLater()
        return
      }
      if (stands(e) && interrupted.has(next.nonce)) {
        const check = await afterReconnect(next)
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
    }
  }
}

const post = (o: Outgoing) => api.send(o.channelId, {
  content: o.content,
  ...once(o.nonce),
  ...(o.attachments?.length && { attachmentIds: o.attachments.map((a) => a.id) }),
  ...(o.descriptions && Object.keys(o.descriptions).length && { descriptions: o.descriptions }),
  ...(o.flags && { flags: o.flags }),
  ...(o.reply && { message_reference: { message_id: o.reply.id }, allowed_mentions: { replied_user: o.reply.ping } }),
  ...deliveryFields(o.delivery),
  ...(o.secretOk && { secret_ok: true }),
})

async function postWithRecovery(o: Outgoing) {
  try { return await post(o) } catch (e) {
    // Only the explicit file-gone refusal guarantees that no message landed.
    if (!(e instanceof ApiError && e.reason === 'file-gone' && o.fileKey && o.attachments)) throw e
    const files = await loadFiles(o.fileKey)
    if (!files || files.length !== o.attachments.length) throw e
    const attachments: Attachment[] = [], descriptions: Record<string, string> = {}
    const check = () => {
      if (store.data.state?.me.id !== o.author) throw new Error('The signed-in account changed.')
    }
    for (const [i, file] of files.entries()) {
      const before = o.attachments[i]!
      const library = file.library && await photoLibrary()
      check()
      const upload = file.blob ? await api.upload(file.blob, before.filename) :
        file.library && library ? await library.upload(file.library.id, before.filename).done : null
      if (!upload) throw new Error('The original attachment is no longer available.')
      const description = o.descriptions?.[before.id]
      if (description) descriptions[upload.id] = description
      attachments.push({ ...upload, description, spoiler: before.spoiler })
    }
    check()
    const replacement = { ...o, attachments, descriptions }
    update(o.nonce, () => replacement)
    return post(replacement)
  }
}

const claimed = (): string[] => {
  try { return JSON.parse(localStorage.getItem(CLAIMED) ?? '[]') as string[] } catch { return [] }
}
const claim = (id: string) => {
  try { localStorage.setItem(CLAIMED, JSON.stringify([...claimed().filter((x) => x !== id), id].slice(-100))) } catch { /* only a guard */ }
}

// His own message after what the chat held when he wrote it, with this nonce, or (where the hub
// keeps none) with these words and not one that an earlier send from here turned out to be.
async function already(o: Outgoing): Promise<Message | undefined> {
  const { messages } = o.after ? await api.messagesAfter(o.channelId, o.after) : await api.messages(o.channelId)
  const mine = messages.filter((m) => m.author.id === o.author && (!o.after || snowflakeGt(m.id, o.after)))
  const byNonce = mine.find((m) => m.nonce === o.nonce)
  if (byNonce || mine.some((m) => m.nonce)) return byNonce
  const taken = new Set(claimed())
  return mine.find((m) => m.content === o.content && !taken.has(m.id))
}

function done(o: Outgoing, posted: Message) {
  claim(posted.id)
  update(o.nonce, () => null)
  forgetFiles(o.fileKey)
  store.confirmNonce(posted, o.nonce)
  answers.get(o.nonce)?.sent(posted)
  answers.delete(o.nonce)
}

export const keepsNonces = () => Boolean(store.data.state?.features?.includes('message-nonce'))

/** Sent before, and deleted since: not a refusal, nothing goes back into the box. */
export class Gone extends Error {}

function gone(o: Outgoing) {
  update(o.nonce, () => null)
  forgetFiles(o.fileKey)
  store.dropNonce(o.channelId, o.nonce)
  answers.get(o.nonce)?.refused(new Gone('This message was sent and has been deleted since'))
  answers.delete(o.nonce)
}

// A refusal that the same send meets again every time: he may not write here (403), the chat is
// not there (404), or the hub will not take this message as it is (400, 413, 422). Anything else
// (a fault on the hub, a sign-in that ran out) may pass later, so it is offered Retry.
export const stands = (error: unknown) => error instanceof ApiError && [400, 403, 404, 413, 422].includes(error.status)

async function recoverAttachments(o: Outgoing): Promise<DraftFile[]> {
  if (!o.fileKey || !o.attachments) return []
  const files = await loadFiles(o.fileKey)
  if (files?.length !== o.attachments.length) return []
  const library = files.some((f) => f.library) ? await photoLibrary() : null
  return files.map(({ key, name, spoiler, description, blob, library: item }, i) => ({
    key, name, spoiler, description, attachment: o.attachments![i],
    ...(blob && { file: blob instanceof File ? blob : new File([blob], name, { type: blob.type }) }),
    ...(item && { library: item, preview: library?.thumb(item.id, 192) }),
  }))
}

async function refuse(o: Outgoing, error: Error, confirmedDenial = false) {
  answers.get(o.nonce)?.refused(error)
  answers.delete(o.nonce)
  // A held send needs its original files back before the guard can offer
  // Cancel. Without a receiving box, keep the recoverable row for Retry.
  const restore = confirmedDenial || heldSpans(error)
  const files = restore && o.attachments?.length ? await recoverAttachments(o).catch(() => []) : []
  if (o.author !== store.data.state?.me.id) return
  const listening = boxes.get(o.channelId)
  if (!restore || (o.attachments?.length && (!listening?.size || files.length !== o.attachments.length))) {
    const final = stands(error) && !o.fileKey
    update(o.nonce, (x) => ({ ...x, failed: error.message || 'Message failed to send', ...(final && { final }) }))
    store.failNonce(o.channelId, o.nonce, error.message || 'Message failed to send', final)
    return
  }
  update(o.nonce, () => null)
  store.dropNonce(o.channelId, o.nonce)
  // Its words go back where he wrote them, ahead of anything typed there since: into the open
  // message box, or into the chat's kept draft when its box is not open.
  if (listening?.size) for (const l of listening) l(o.content, error.message, error, o, files)
  else {
    const key = `draft:${o.channelId}`
    const typed = readDraft(key)
    writeDraft(key, typed ? `${o.content}\n${typed}` : o.content)
    store.notice(error.message)
  }
}

/** Retry on a failed send: it goes on the list again, sending. */
export function retry(nonce: string) {
  const o = read().find((x) => x.nonce === nonce)
  if (!o) return
  update(nonce, (x) => { const { failed: _, final: __, ...rest } = x; return rest })
  store.failNonce(o.channelId, nonce, null)
  void drain()
}

/** Delete on a failed send: it is gone, from the list and the chat. */
export function discard(nonce: string) {
  const o = read().find((x) => x.nonce === nonce)
  if (!o) return
  update(nonce, () => null)
  forgetFiles(o.fileKey)
  store.dropNonce(o.channelId, nonce)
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
  for (const l of backs) l()
}

if (typeof window !== 'undefined') {
  store.senders.push({ waitingIn, arrived })
  // What a failed row of this list offers (Chat.tsx asks through unsent.ts).
  ownsUnsent((m) => (m.local && m.nonce && read().some((o) => o.nonce === m.nonce) ? { ...(!m.local_final && { retry: () => retry(m.nonce!) }), discard: () => discard(m.nonce!) } : null))
  // The connection is back (the page's own, or the hub's), or the store has just learnt who he is.
  window.addEventListener('online', back)
  let online = store.data.online, me = store.data.state?.me.id
  store.subscribe(() => {
    const now = store.data.online, who = store.data.state?.me.id
    if ((now && !online) || (who && who !== me)) back()
    online = now
    me = who
  })
}
