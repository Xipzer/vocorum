// A voice note goes out through here, so it is never lost (docs/never-lost.md). The recording is
// written to this device before anything is sent and is let go only on the hub's answer to its
// message. It carries a nonce from the moment it is made, sent with `enforce_nonce`, so sending it
// again after a lost answer makes one message. That makes a resend safe, and so a note the hub
// never answered goes again by itself: when the hub can be reached again, when the app starts, and
// after a growing wait, whichever chat is open. A note the hub refused is not sent again until he
// says so. When the hub says the file it was given is gone (`file-gone`), this device's copy goes
// up again.
//
// He presses Send and puts the phone away, and the page stands still before the note is up, or between the upload
// and its message. So the hub has the message first, as for a file (when-uploaded.ts), and sends it by itself with the
// last byte, which iOS brings where the page cannot (away-files.ts). Both use the one nonce.
//
// A note he sent is a message from that moment: it shows in the chat as its own row, played from
// this device, sending, then waiting (the hub was not reached) or failed (the hub refused it), as a
// typed message does, until the hub's copy takes its place; a reload shows it again. What he can do
// with it is asked through unsent.ts. Each is kept under its own entry, so a chat holds as many as
// he records while the hub is away. Only a recording that was never sent (the microphone cut it
// short) or one for an agent's page waits in the message box, one a chat.
import { useEffect, useSyncExternalStore } from 'react'
import { appLetGo, heardAs } from './app-mic.ts'
import { hubReached, letGoAside, putAside } from './away-files.ts'
import { freeBoxes } from './draft.ts'
import { draftOf, inputHub, writer } from './input-owner.ts'
import { view } from './guests/view.ts'
import { ApiError, api, within, type Message } from './api.ts'
import { deliveryFields, deliveryOf, goingOk, type Delivery } from './busy-contract.ts'
import { drain, isNote, spokenFiles, RETRY_MS, keepsNonces, nonceNow, onBack, unreached } from './outbox.ts'
import { broughtNote, byName, leaves, mayBeThere } from './left-behind.ts'
import { followFork } from './queue.ts'
import { can, canSend, P } from './perms.ts'
import { keepPicture, keptPicture } from './sent-files.ts'
import { store, THREAD_TYPES } from './store.ts'
import { sendFeedback } from './haptics.ts'
import { replyIn, setReply } from './reply.ts'
import { partsKey } from './upload-parts.ts'
import { DROPPED } from './upload-stop.ts'
import { stillUp, VOICE_IN_PARTS, WHEN_UPLOADED, wentOut } from './when-uploaded.ts'
import { HOLD_AFTER, heldChanged, holdsSends, holdsUnsent, ownsUnsent } from './unsent.ts'
import { hubTook, onTurns, placeAtHub, takesTurns, turnsMoved, UNREAD, waitsTurn } from './turns.ts'
import { damagedHere, UnreadableFile, unread } from './unreadable-file.ts'
import { onBytesLost } from './device-db.ts'
import { fromApp, heldKey, listVoice, loadFiles, loadVoice, readable, recoverVoice, saveVoice, sentKey, upgradeVoice, wholeTake, voiceBox, voiceChannel, voiceKey, voiceOwner, type VoiceDraft } from './voiceDraft.ts'
import { exportOwn } from './media-export.tsx'
import { waveformOf } from './waveform.ts'

/** A kept recording and whether it is on its way now. */
export type VoiceNote = { draft?: VoiceDraft; sending: boolean }
/** How a send ended. waiting: the hub was not reached, and it goes again by itself. inChat: its row in the chat says so. */
export type VoiceOutcome = { kind: 'sent'; draft: VoiceDraft } | { kind: 'unsent'; draft: VoiceDraft; durable: boolean; waiting: boolean; inChat: boolean }
/** A target uses the original nonce for its receipt, never the channel's automatic replay. */
type Via = (content: string, attachmentIds: string[], deliveryId: string) => Promise<void>

const NONE: VoiceNote = { sending: false }
const notes = new Map<string, VoiceNote>()
const watchers = new Set<() => void>()
const heard = new Map<string, Set<(o: VoiceOutcome) => void>>()
const set = (key: string, note: VoiceNote) => {
  if (note.draft || note.sending) notes.set(key, note)
  else {
    notes.delete(key)
    for (const gone of reads) gone.add(key)
  }
  for (const w of watchers) w()
  if (holdsUnsent()) heldChanged()
  turnsMoved()
}
const watch = (w: () => void) => {
  watchers.add(w)
  return () => void watchers.delete(w)
}
const tell = (key: string, o: VoiceOutcome) => {
  for (const l of heard.get(voiceChannel(key)) ?? []) l(o)
}

const hasRecording = async (nonce: string) => {
  const from = spokenFiles(nonce)
  return Boolean(from && (await loadFiles(from))?.some((k) => isNote(k.key) && k.blob))
}

/** The message box's kept recording (`key`: voiceKey), read from the device when the box opens, and every change to it since. */
export function useVoiceNote(key: string): VoiceNote {
  useEffect(() => {
    const current = voiceOwner(key)
    void loadVoice(key).then((draft) => { if (current() && draft && !notes.has(key)) set(key, { ...NONE, draft }) }, () => {})
    void recoverVoice(key).then(async (drafts) => {
      // The app ended as its message, with files, had just taken it: it goes with that.
      const left = await Promise.all(drafts.map(async (d) => (await hasRecording(d.nonce!) ? void noteTaken(d) : d)))
      if (current()) for (const draft of left) if (draft && !notes.has(draft.key)) set(draft.key, { ...NONE, draft })
    }, () => {}) // They stay on the device, and come with the next look.
  }, [key])
  // Concurrent windows can leave more than one take. Show each in turn.
  return useSyncExternalStore(watch, () => {
    for (const [id, note] of notes) if (id === key || id.startsWith(heldKey(key, ''))) return note
    return NONE
  })
}
/** How each send of a note of this chat ends, pressed for or not. */
export function onVoiceOutcome(channelId: string, listener: (o: VoiceOutcome) => void) {
  const list = heard.get(channelId) ?? new Set()
  heard.set(channelId, list.add(listener))
  return () => void list.delete(listener)
}
/** He sent a note that is still being recorded to the end (recorder.ts): its row shows in its chat
 *  at once, sending, under the nonce it goes with, with its reply and the way it goes, and without
 *  its recording until that is kept here (deliverVoice puts it in). Nothing is stored or sent by this. */
export function showSending(d: { key: string; nonce: string; words?: string; reply?: string; ping?: boolean; delivery?: Delivery; durationSecs: number }) {
  holdPlace(d.nonce, voiceChannel(d.key))
  store.showNonce(voiceChannel(d.key), { nonce: d.nonce, content: d.words ?? '', ...(d.reply && { reply: { id: d.reply, ping: d.ping ?? true } }), ...(d.delivery && { delivery: d.delivery }), voice: { url: '', duration_secs: d.durationSecs } })
}
// The hub replaces the temporary row with a new id. Carry just the confirmation
// across that replacement, whichever of the event and the HTTP reply wins.
const confirmed = new Set<string>()
function confirmVoice(id: string) {
  if (confirmed.has(id)) return
  confirmed.add(id)
  window.setTimeout(() => confirmed.delete(id), 700)
}
/** The hub's row of a note plays from the recording too: its copy had to come back first (sent-files.ts). And from the
 *  same address, or what he plays of it by then would begin anew. */
function stays(d: VoiceDraft, message: Message) {
  const file = message.attachments?.[0], url = urls.get(d.key)
  if (!file) return
  keepPicture(file.id, url ?? d.blob)
  if (url && keptPicture(file.id) === url) handedOn.add(url)
}
export const voiceJustSent = (id: string) => confirmed.has(id)

/** The note shown sending had no sound after all (recorder.ts onEmpty): its row goes. */
export function retireSending(key: string, nonce: string) {
  ended(nonce)
  if (![...notes.values()].some((n) => n.draft?.nonce === nonce)) store.dropNonce(voiceChannel(key), nonce)
}
/** Kept in the box, not sent: one the microphone cut short waits for him to send, save or discard. */
export async function keepVoice(d: VoiceDraft) {
  set(d.key, { ...NONE, draft: d })
  const take = await wholeTake(await readable(d))
  if (take !== d && notes.get(d.key)?.draft === d) set(d.key, { ...NONE, draft: take })
  await saveVoice(d.key, take, undefined, ownFragments(d))
}
/** A file a note in the box speaks of (`was`) stands there under a key of its own since (`now`). */
export function sameFile(box: string, was: string, now: string) {
  for (const [id, { draft: d, sending }] of notes)
    if (d?.marks?.some((m) => m.key === was) && !sending && (id === box || id.startsWith(heldKey(box, ''))))
      void keepVoice({ ...d, marks: d.marks.map((m) => (m.key === was ? { ...m, key: now } : m)) }).catch(store.failed)
}
/** He threw it away, and may have meant something else: it comes back as one kept in the box does. */
export function offerBack(key: string, bring: () => Promise<unknown>) {
  const mine = voiceOwner(key)
  store.notice('Recording discarded', { label: 'Undo', run: () => { if (mine()) void bring().catch(() => store.fail('Could not save this recording on this device. Keep this window open.')) } })
}
// Under a name of its own, as one taken back (uploads.ts): the hub was told to take nothing under this one.
const againOf = (d: VoiceDraft) => String(BigInt(d.nonce!) + 1n)
const unsentAgain = (d: VoiceDraft, box: string) => {
  const { blob, name, meta, words, start } = d, nonce = againOf(d)
  return keepVoice({ key: heldKey(box, nonce), nonce, blob, name, meta, words, start })
}
/** A note kept in the box went with the files there: the message has it now. */
export async function noteTaken(d: VoiceDraft) {
  await saveVoice(d.key, undefined, undefined, ownFragments(d))
  set(d.key, NONE)
}
export async function discardVoice(key: string, reviewed?: () => boolean) {
  const d = notes.get(key)?.draft
  if (reviewed && (!d || !reviewed())) return false
  // A failed final save may have left only the encoder chunks. Discard
  // those in the same transaction or a reload would resurrect the note.
  const removed = await saveVoice(key, undefined, undefined, d && ownFragments(d), d && reviewed ? { draft: d, current: reviewed } : undefined)
  // Gone from the device: a try by itself that began meanwhile finds nothing there to send.
  if (removed === false || (reviewed && !reviewed() && !notes.get(key)?.sending)) return void (d && reviewed && await recheck(d))
  if (d?.nonce) sendFeedback(d.nonce, 'cancel')
  if (d) letGo(d)
  set(key, NONE)
  return true
}

const notDeleted = () => store.fail('Could not delete this voice note. Try again.')

// The recording as its row plays it, for as long as the note is kept.
const urls = new Map<string, string>()
// Those the hub's row has now.
const handedOn = new Set<string>()
const urlOf = (d: VoiceDraft) => urls.get(d.key) ?? (urls.set(d.key, URL.createObjectURL(d.blob)), urls.get(d.key)!)
/** The note is the hub's now, or gone: its row and its recording here go. */
const letGo = (d: VoiceDraft) => {
  if (!d.nonce) return
  const url = urls.get(d.key)
  // A late answer can land after a handoff, when the page shows the next
  // owner's take under the same channel and nonce. Only this owner's row
  // goes, and only the one playing this take.
  if (d.key.startsWith(`${writer()}:`)) store.dropNonce(voiceChannel(d.key), d.nonce, r => (r.local_voice?.url ?? '') === (url ?? ''))
  if (url && !handedOn.delete(url)) URL.revokeObjectURL(url)
  urls.delete(d.key)
  seen.delete(d.key)
  replaced.delete(d.key)
  unkept.delete(d.key)
}
// A take this window posted, replaced since on the device by another (recheck): the hub's
// copy of it says it went, and the replacement keeps its row.
const replaced = new Map<string, VoiceDraft>()
// An upload the hub has and this device could not write down, with the revision of the take it is of: the next try
// posts it, and the recording does not go up at every try while the device is full.
const unkept = new Map<string, { revision?: string; attachment: string }>()
// What the device keeps under this key now. This window's own copy can be older: another
// window may have sent, deleted or replaced the take since.
const onDevice = (key: string) => listVoice().then(all => all.find(d => d.key === key))
// A press on a note's row was refused: the take changed since the row was drawn (another window,
// or the account went and came back), or it is on its way. Never in silence, and never for good:
// say why, and draw the row from what the device keeps now, so the next press acts on that.
async function recheck(shown: VoiceDraft) {
  const key = shown.key, owner = voiceOwner(key)
  // As at start: a take an older writer left gets its identity before it is offered again.
  const kept = (await listVoice(d => d.key === key && isSent(d) && owner())).find(d => d.key === key)
  if (!owner()) return store.fail('This voice note belongs to another account. Switch back to it to send or delete it.')
  if (notes.get(key)?.sending) return store.fail('This voice note is being sent now.')
  if (!kept) {
    letGo(notes.get(key)?.draft ?? shown)
    set(key, NONE)
    return store.fail('This voice note was already sent or deleted in another window. Check the chat.')
  }
  if (!isSent(kept)) return store.fail('This voice note changed in another window and cannot be shown here. Reload to check it.')
  // What this window posted of a take another has replaced: the hub's answer to that still reports it sent.
  if (shown.posted?.length && kept.revision?.id !== shown.revision?.id) replaced.set(key, shown)
  offer(kept)
  store.fail('This voice note changed since it was shown. Check it, then Retry or Delete again.')
}
// Its row is drawn again in its place from the kept take: its recording, the way it goes, its
// reply, and its Retry and Delete, which act on this take.
function offer(kept: VoiceDraft) {
  const key = kept.key, old = urls.get(key)
  urls.delete(key)
  set(key, { ...NONE, draft: kept })
  const row = waitingIn(voiceChannel(key)).find(o => o.nonce === kept.nonce)
  if (row) store.redrawNonce(voiceChannel(key), row, r => (r.local_voice?.url ?? '') === (old ?? ''))
  if (old) URL.revokeObjectURL(old)
  mark(kept)
}
// Sends he pressed for show as sending; one going again by itself keeps saying it waits.
const pressed = new Set<string>()
// He takes back one the hub was told of: it is not to send it either. Whether it has, which he is told then.
const sentThere = async (d: VoiceDraft, told = Boolean(d.handed || mayBeThere(d.nonce!))) =>
  told && await wentOut({ owner: writer()!, nonce: d.nonce!, channelId: voiceChannel(d.key), keys: [], uploads: d.handed ? [d.handed] : [] })
// Those going again by themselves, until the message is asked for: Delete, which their rows offer, ends the try and
// takes the note out.
const stops = new Map<string, () => void>()
// Notes whose message the hub was seen to have (its live event), before the send's own answer.
const seen = new Set<string>()
// A take not yet sent still owns its encoder fragments. Those of a sent take
// went at its handover; any now under its nonce belong to a newer recording.
const ownFragments = (d: VoiceDraft) => (d.nonce && d.key !== sentKey(voiceBox(d.key), d.nonce) ? d.nonce : undefined)
// Its message, and the name its upload has.
const bodyOf = (d: VoiceDraft, attachment: string) => ({ content: d.words ?? '', nonce: d.nonce!, enforce_nonce: true, attachmentIds: [attachment], voice: true, ...(d.reply && { message_reference: { message_id: d.reply }, allowed_mentions: { replied_user: d.ping ?? true } }), ...deliveryFields(d) })
const uploadOf = (d: VoiceDraft) => partsKey(`note-${d.nonce}`, d.name)
leaves('note', () => [...notes.values()].flatMap(({ draft: d }) => (d?.wanted && isSent(d) && !seen.has(d.key) && voiceOwner(d.key)() ? [{
  nonce: d.nonce!, channelId: voiceChannel(d.key), body: d.attachment ? bodyOf(d, d.attachment) : bodyOf(d, byName(uploadOf(d))),
  files: d.attachment ? [] : [{ key: uploadOf(d), filename: d.name, type: d.blob.type || 'application/octet-stream', bytes: d.blob, voice: d.meta ?? { durationSecs: null, waveform: null } }],
}] : [])))
// The hub has this note: stop before any further upload, write or progress.
class Accepted extends Error {}
// Whether the hub's message is this take's own: it posted that upload. A take
// saved before takes recorded what they posted has only its upload to go by.
const isCopyOf = (d: VoiceDraft, message: Message) => message.attachments?.some(a =>
  d.posted ? d.posted.includes(a.id) : a.id === d.attachment) || Boolean(message.nonce && message.nonce === d.nonce && broughtNote(d.nonce, d.blob))
// A matching history row or live echo can finish the send before HTTP.
// Wake the lock holder so it can retire exactly the revision it wrote.
const awaitingReply = new Map<string, () => void>()
/** The note is a row in its chat: he sent it through the hub's own send, and it is kept until the hub has it. */
const isSent = (d: VoiceDraft) => {
  // Validate before sorting by nonce, creating a player or deciding to retry.
  // A damaged neighbour must stay in storage without joining the send queue.
  const id = (v: unknown) => typeof v === 'string' && /^\d+$/.test(v)
  if (typeof d.key !== 'string' || !d.nonce || !id(d.nonce) || !id(voiceChannel(d.key)) || d.key !== sentKey(voiceBox(d.key), d.nonce)) return false
  if (!(d.blob instanceof Blob) || !d.blob.size || typeof d.name !== 'string' || !d.name) return false
  if (d.wanted !== undefined && typeof d.wanted !== 'boolean') return false
  if (d.failed !== undefined && (typeof d.failed !== 'string' || d.wanted)) return false
  if (!goingOk(d)) return false
  if (d.reply !== undefined && !id(d.reply) || d.attachment !== undefined && !id(d.attachment)) return false
  if (d.handed !== undefined && !(typeof d.handed === 'string' && /^[0-9a-f]{32}$/.test(d.handed))) return false
  if (d.words !== undefined && typeof d.words !== 'string') return false
  if (d.ping !== undefined && typeof d.ping !== 'boolean') return false
  if (d.posted !== undefined && !(Array.isArray(d.posted) && d.posted.every(id))) return false
  return d.meta === undefined || (Number.isFinite(d.meta?.durationSecs) && typeof d.meta.waveform === 'string')
}
// Reading the recordings takes a while. One that he deleted, or that went, meanwhile was still there when the read began:
// its row came back for good, waiting, with nothing on the device to send. `gone` names those, until `use` is through.
const reads = new Set<Set<string>>()
async function keptVoice(use: (kept: VoiceDraft[], gone: ReadonlySet<string>) => void | Promise<void>) {
  const gone = new Set<string>()
  reads.add(gone)
  try { await use(await listVoice(d => isSent(d) && voiceOwner(d.key)()), gone) } finally { reads.delete(gone) }
}
/** The note as its row plays it. */
const voiceOf = (d: VoiceDraft): NonNullable<Message['local_voice']> => ({ url: urlOf(d), duration_secs: d.meta?.durationSecs || undefined, waveform: d.meta?.waveform || undefined })
/** The note's row says how it stands: on its way, waiting for the hub, or refused and why. */
const mark = (d: VoiceDraft) => {
  const channelId = voiceChannel(d.key)
  store.showWaiting(channelId)
  store.failNonce(channelId, d.nonce!, d.failed ?? null, d.final)
  store.waitNonce(channelId, d.nonce!, Boolean(d.wanted) && !pressed.has(d.key))
}

// Discord voice message waveform: up to 256 loudness bytes, base64 (waveform.ts).
export async function analyse(blob: Blob): Promise<{ durationSecs: number; waveform: string }> {
  const heard = heardAs.get(blob)
  if (heard) return heard
  const context = new AudioContext()
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer())
    const bytes = waveformOf(audio.getChannelData(0), audio.sampleRate)
    return { durationSecs: Math.round(audio.duration * 100) / 100, waveform: btoa(String.fromCharCode(...bytes)) }
  } finally {
    void context.close()
  }
}

// What the notes have on their way to a chat (turns.ts).
// `ending`: sent, and its recording not whole on this device yet; it has a few seconds for that.
// `passed`: the hub was in reach and did not take it: it goes again later, and what he sent after it need not wait.
// `reading`: what the device keeps is not known yet after a start or a lost connection.
const ending = new Map<string, string>()
/** The note's place among what he sends here, from the moment he let go until it is on the list (uploads.ts). */
export const holdPlace = (nonce: string, channelId: string) => {
  ending.set(nonce, channelId)
  window.setTimeout(() => ended(nonce), 5_000)
}
export const ended = (nonce: string) => { if (ending.delete(nonce)) turnsMoved() }
const passed = new Set<string>()
// Which time the hub is in reach. A try begun before that is no word of the hub's: it fails as the connection comes back.
let reached = 0
let reading = false
takesTurns('note', (channelId) => reading ? [UNREAD] : !keepsNonces() ? [] : [
  ...[...ending].flatMap(([nonce, chat]) => (chat === channelId ? [nonce] : [])),
  ...sentIn(channelId).flatMap((d) => (d.wanted && !passed.has(d.key) && (notes.get(d.key)?.sending || resuming === 'all' || (goesAgain() && (!holdsUnsent() || fresh.has(d.key)))) ? [d.nonce!] : [])),
])
/** One that waits is tried again soon, by itself. */
const goesAgain = () => Boolean(resuming) || timer !== undefined || parked.length > 0

let timer: number | undefined
let failures = 0
// A request the hub never answers (a phone's web view put to sleep with it open) must not keep a
// note on its way for good. Past this wait it counts as not reached: the note is kept, says it
// waits, and goes again under the same nonce, which cannot make a second message.
const POST_WAIT = 90_000
const LOST_ANSWER = 'The hub did not answer. Recording kept.'

/** Sends the note. `via`: an agent page's own send, from the box. `quiet`: not pressed for (a resend by itself): its row keeps saying it waits. */
export async function deliverVoice(given: VoiceDraft, how: { via?: Via; quiet?: boolean } = {}): Promise<'sent' | 'waiting' | 'unsent' | 'busy'> {
  const current = voiceOwner(given.key)
  if (!current()) {
    if (!how.quiet && !isSent(given) && !notes.has(given.key)) await keepVoice({ ...given, wanted: false, reason: 'Account changed. Recording kept.' })
    return 'unsent'
  }
  if (notes.get(given.key)?.sending) return 'busy'
  // By itself only where a resend cannot make a second message: the hub's own send, to a hub that keeps nonces.
  const bySelf = !how.via && keepsNonces()
  const nonce = given.nonce ?? nonceNow()
  // Through the hub's own send it is a message now, kept under its own entry; the box's is free again.
  const from = given.key
  const key = how.via ? from : sentKey(voiceBox(from), nonce)
  const previous = notes.get(key)
  const retry = !how.via && from === key
  if (previous?.sending || (retry && (!isSent(given) || (how.quiet && !given.wanted)))) return 'busy'
  const { failed: _before, final: _stood, ...again } = given
  // Storage kept less of it than was written. An upload the hub already has can still go.
  const cut = given.revision?.size !== undefined && given.revision.size !== given.blob.size
  const inReach = store.data.online && reached
  const quiet = Boolean(how.quiet)
  // A post joins a public thread and opens an archived one again: what he pressed Send on, a resend by itself does
  // too. One left or archived since is his to open: only a new press does it.
  const channelId = voiceChannel(key)
  const left = () => Boolean(store.data.state?.left_threads?.includes(channelId))
  const archived = () => Boolean(store.channel(channelId)?.thread_metadata?.archived)
  const into = quiet ? given.into : { archived: archived(), left: left() }
  let d: VoiceDraft = { ...again, key, nonce, wanted: bySelf, into }
  // Tried again by itself, it still holds nothing back: a line that swallows it would hold the words at each try.
  if (!quiet) passed.delete(key)
  set(key, { draft: d, sending: true })
  ended(nonce)
  const lostAccess = () => {
    const channel = store.channel(channelId)
    if (!channel) return true
    if (!THREAD_TYPES.has(channel.type)) return false
    return (left() && !into?.left) || (archived() && !into?.archived) || channel.permissions == null ||
      !canSend(channel) || !can(P.VIEW_CHANNEL | P.ATTACH_FILES, channel)
  }
  // Remember a withdrawal even if the grant returns before the upload does.
  let blocked = !how.via && lostAccess()
  const stopWatching = how.via ? undefined : store.subscribe(() => { blocked ||= lostAccess() })
  const checkDestination = () => {
    if (!current()) throw new ApiError(0, 'The active account changed.')
    if (how.via) return
    const pending = store.data.pendingAccess
    const guild = store.channel(channelId)?.guild_id
    if (blocked || lostAccess() || pending?.has('*') || (guild && pending?.has(guild))) {
      throw new ApiError(403, 'Thread access changed. Recording kept. Check the thread before retrying.')
    }
  }
  // The upload's own waits end it too: only `takenOut` says that he did.
  let takenOut = false, over = false, uploading: AbortController | undefined
  // The upload whose message the hub has by this try, and the step that tells it.
  let told: string | undefined, telling: Promise<void> | undefined
  const takeOut = () => {
    takenOut = true
    uploading?.abort(DROPPED)
    turnsMoved()
  }
  const checkTaken = () => { if (takenOut) throw new ApiError(0, 'Taken out.') }
  // It is up already, or goes up meanwhile; the message itself comes after what he sent before it. `there`: or it can
  // stay behind that at the hub.
  const turn = (there = false) => new Promise<void>((go) => {
    const look = () => {
      if (current() && !blocked && !takenOut && !over && !seen.has(key) && waitsTurn('note', channelId, nonce) && !(there && placeAtHub(channelId, nonce))) return
      stop()
      leave()
      go()
    }
    const stop = onTurns(look), leave = store.subscribe(() => { if (blocked || !current()) look() })
    void drain() // One a closed window left behind is nobody's until somebody asks.
    look()
  })
  const run = async (): Promise<'sent' | 'waiting' | 'unsent'> => {
    if (quiet) stops.set(key, takeOut)
    let durable = false, unwritten: unknown
    d = { ...d, blob: (await readable(given)).blob }
    // Claim the reviewed revision inside the lock. Each later write, including
    // a repair or a late refusal, must still own our last successful write.
    let saved = retry ? given : undefined
    const persist = async (fragments?: string) => {
      // Its bytes may have gone while it was going up (onBytesLost).
      d = await readable(d)
      const guard = saved && { draft: saved, current: durable ? undefined : current }
      if (await saveVoice(key, d, durable ? undefined : from, fragments, guard).catch((e) => { throw unwritten = e }) === false) return false
      if (!how.via) saved = d
      return true
    }
    const retire = () => saveVoice(key, undefined, undefined, undefined, saved && { draft: saved }).catch(() => {})
    const done = async () => {
      await retire()
      // Kept in memory only (a full disk), it is out now all the same: the app need not bring it back.
      appLetGo(nonce, false)
      if (d.handed) void letGoAside(d.handed).catch(() => {})
      failures = 0
      letGo(d)
      set(key, NONE)
      if (current()) tell(key, { kind: 'sent', draft: d })
      return 'sent' as const
    }
    const superseded = async () => {
      if (seen.has(key)) return done()
      // His press on the row: say why it did not go, and show what is kept now.
      if (retry && !quiet) {
        set(key, previous ?? NONE)
        const shown = previous?.draft ?? given
        await recheck(d.posted ? { ...shown, posted: d.posted } : shown)
        return 'unsent' as const
      }
      // Gone from the device: another window sent or settled it. Its row goes here too.
      const kept = await onDevice(key).catch(() => null)
      if (kept === undefined) {
        letGo(previous?.draft ?? d)
        set(key, NONE)
        return 'unsent' as const
      }
      // Its row was shown only by this send: it stays, with what the device keeps and its
      // Retry and Delete, never as a row on its way that nothing sends.
      if (!previous?.draft && kept && isSent(kept)) {
        offer(kept)
        return 'unsent' as const
      }
      // This window's view keeps what this take posted, so its own late
      // receipt still settles it. The guarded delete keeps the replacement.
      set(key, previous?.draft && d.posted ? { ...previous, draft: { ...previous.draft, posted: d.posted } } : previous ?? NONE)
      return 'unsent' as const
    }
    // The recording still belongs to the box. Keep Save audio available. A row shown as it was
    // sent (showSending) goes: the note is not on its way.
    const unsent = (draft: VoiceDraft, durable: boolean) => {
      store.dropNonce(channelId, nonce)
      set(key, NONE)
      set(from, { ...NONE, draft })
      tell(from, { kind: 'unsent', draft, durable, waiting: false, inChat: false })
      return 'unsent' as const
    }
    if (!quiet) {
      pressed.add(key)
      fresh.add(key)
    }
    try {
      if (seen.has(key)) return done()
      try {
        // The first write of a new take carries its own encoder fragments with it.
        if (!retry) {
          const take = await wholeTake(d)
          // Part of it is lost: it waits in the box, and he sends what there is or not.
          if (take.reason && take.reason !== d.reason) {
            const cut = { ...given, nonce, blob: take.blob, reason: take.reason, ...(take.final && { final: true }) }
            await saveVoice(from, cut, undefined, nonce)
            return unsent(cut, true)
          }
          d = { ...d, blob: take.blob }
        }
        if (!await persist(retry ? undefined : nonce)) return superseded()
        durable = true
        if (!quiet) sendFeedback(nonce, 'sending')
      } catch {
        // One the device keeps already stays as it is there, with its row: only this step could not be written.
        if (retry) {
          pressed.delete(key)
          // It goes again later, and as one the hub did not take it holds nothing back meanwhile.
          if (store.data.online && inReach === reached) passed.add(key)
          set(key, { ...NONE, draft: given })
          if (current()) mark(given)
          tell(key, { kind: 'unsent', draft: given, durable: true, waiting: quiet, inChat: quiet })
          return quiet ? 'waiting' : 'unsent'
        }
        return unsent(given, false)
      }
      if (from !== key) set(from, NONE)
      if (!d.meta) d = { ...d, meta: await analyse(d.blob).catch(() => ({ durationSecs: 0, waveform: '' })) }
      const meta = d.meta!
      if (!current()) throw new ApiError(0, 'The active account changed.')
      // As a typed message: the note shows in the chat at once, sending, played from this device,
      // while the hub converts it; the hub's message takes its place. The way it goes shows on it too.
      set(key, { draft: d, sending: true })
      // A row shown as it was sent has its recording now, kept and playable (showWaiting leaves a
      // row it finds under the nonce as it is).
      if (!how.via) store.voiceNonce(channelId, d.nonce!, voiceOf(d))
      if (!how.via) mark(d)
      const message = (attachment: string) => bodyOf(d, attachment)
      const inParts = bySelf && [WHEN_UPLOADED, VOICE_IN_PARTS].every((word) => store.data.state?.features?.includes(word))
      const early = async (upload: string, attachment: string) => {
        d = { ...d, handed: upload, posted: [...new Set([...(d.posted ?? []), attachment])] }
        set(key, { draft: d, sending: true })
        // Written down first: a page that ends now knows at its next start that the hub may have sent it, and as what.
        // Where that cannot be, the note goes when it is up, as to an older hub.
        if (!await persist().catch(() => false)) return
        putAside(upload, d.blob)
        if (told === upload) return
        // Refused, or not reached: the page's own send says so.
        void turn(true).then(async () => {
          if (over || takenOut || blocked || !current() || seen.has(key)) return
          const said = await within(POST_WAIT, (signal) => api.sendWhenUploaded(channelId, { ...message(stillUp(upload)), ...placeAtHub(channelId, nonce) }, signal))
          if ('waiting' in said) hubTook(nonce, channelId)
        }).catch(() => {})
      }
      // It was told in an earlier try: the hub may have sent it since, and then nothing goes up for it.
      const sentSince = async (): Promise<Message | void> => {
        const there = d.handed ? stillUp(d.handed) : mayBeThere(nonce) ? byName(uploadOf(d)) : undefined
        if (!bySelf || !there || d.attachment) return
        await turn()
        checkDestination()
        checkTaken()
        if (seen.has(key)) return
        try {
          const said = await within(POST_WAIT, (signal) => api.sendWhenUploaded(channelId, message(there), signal), undefined, LOST_ANSWER, 3_000)
          if (!('waiting' in said)) return said
          told = d.handed
          hubTook(nonce, channelId)
        } catch (e) {
          // Deleted since, or no word at all. Else it goes up anew: the hub no longer has what came of it, or refuses it again.
          if (unreached(e) || (e instanceof ApiError && e.status === 410)) throw e
        }
      }
      const upload = async () => {
        checkDestination()
        if (seen.has(key)) throw new Accepted()
        checkTaken()
        if (cut) throw damagedHere('voice note')
        d = await readable(d)
        const had = unkept.get(key)
        unkept.delete(key)
        const goesUp = () => api.upload(d.blob, d.name, meta, undefined, uploading = new AbortController(), inParts ? uploadOf(d) : undefined, (upload, have, attachment) => {
          hubReached(upload, have)
          return attachment && (telling = early(upload, attachment))
        })
        const attachment = had && had.revision === given.revision?.id ? had.attachment : (await goesUp().catch(async (e: unknown) => {
          // Storage can end between the look above and any read on the way up: the device's own bytes go on where these stopped.
          if (!unread(e) || seen.has(key)) throw e
          d = await readable(d)
          if (seen.has(key)) throw new Accepted()
          checkDestination()
          checkTaken()
          return goesUp()
        })).id
        if (d.handed) void letGoAside(d.handed).catch(() => {})
        if (seen.has(key)) throw new Accepted()
        d = { ...d, attachment }
        // A receipt can beat the HTTP response. Expose the actual upload to the matcher.
        if (!how.via) set(key, { draft: d, sending: true })
        sendFeedback(nonce, 'uploaded')
        return persist()
      }
      // Record the upload on this take before the hub can answer for it. A
      // receipt after reload then belongs to this take only, never to another
      // recording saved in the same slot since.
      const claim = async () => {
        if (how.via || d.posted?.includes(d.attachment!)) return true
        d = { ...d, posted: [...(d.posted ?? []), d.attachment!] }
        set(key, { draft: d, sending: true })
        return persist()
      }
      // The way it was sent with, kept with the note: a resend goes the same way, under the same nonce.
      const post = async (): Promise<Message | void> => {
        if (how.via) return how.via('', [d.attachment!], nonce)
        const receipt = new Promise<void>(resolve => awaitingReply.set(key, resolve))
        try {
          const reply = within(POST_WAIT, (signal) => api.send(channelId, message(d.attachment!), signal), undefined, LOST_ANSWER, bySelf ? 3_000 : undefined)
          return await Promise.race([receipt, reply])
        } finally { awaitingReply.delete(key) }
      }
      let posted = await sentSince()
      if (!posted) try {
        // A target's old upload may have expired. On an explicit attempt use
        // the recording itself and ask for the same receipt exactly once.
        const ready = how.via || !d.attachment ? await upload() : await persist()
        if (!ready) return superseded()
        if (!how.via) await turn()
        checkDestination()
        if (seen.has(key)) return done()
        checkTaken()
        // From here on the hub may have it before a word of his reaches it.
        stops.delete(key)
        if (!await claim()) return superseded()
        if (seen.has(key)) return done()
        posted = await post()
      } catch (e) {
        if (seen.has(key)) return done()
        if (how.via || !(e instanceof ApiError && e.reason === 'file-gone')) throw e
        // The hub has no whole file under that id, and posted nothing: the id is dropped from the
        // kept note, this device's copy goes up again and the message goes again, once.
        const { attachment: _gone, ...rest } = d
        d = rest
        set(key, { draft: d, sending: true })
        if (!await persist() || !await upload()) return superseded()
        checkDestination()
        if (seen.has(key)) return done()
        if (!await claim()) return superseded()
        if (seen.has(key)) return done()
        posted = await post()
      }
      // The gateway already confirmed it. Reapplying the HTTP copy can revive a deleted
      // note and repeat confirmation feedback after a newer transcript has arrived.
      if (seen.has(key)) return done()
      if (!current()) {
        if (how.via) {
          set(key, { ...NONE, draft: d })
          return 'unsent'
        }
        await retire()
        set(key, NONE)
        return 'sent'
      }
      if (posted || how.via) sendFeedback(nonce, 'success')
      if (posted) {
        if (d.delivery === 'fork') followFork(channelId, posted.id)
        // The hub's copy takes the row's place.
        confirmVoice(posted.id)
        stays(d, posted)
        store.confirmNonce(posted, d.nonce!)
      }
      return await done()
    } catch (e) {
      // What it writes down would come after what is done here.
      await telling
      // The hub has it: its own event said so, or it had it under this nonce and it was deleted since.
      if (seen.has(d.key)) return done()
      if (bySelf && e instanceof ApiError && e.status === 410) {
        sendFeedback(nonce, 'cancel')
        return done()
      }
      if (takenOut && await sentThere(d)) return done()
      // Its chat is gone, and the row with it: the note goes into the box of the chat he is taken to from there.
      const next = bySelf && !takenOut && e instanceof ApiError && (blocked || e.status === 404) ? await store.boxAfter(channelId, await freeBoxes()) : null
      const box = next && current() ? draftOf(next.id).slice('draft:'.length) : undefined
      // A device with no room for it there: it stays where it is, as refused.
      if (next && box && await unsentAgain(d, box).then(() => true, () => set(heldKey(box, againOf(d)), NONE))) {
        await retire()
        sendFeedback(nonce, 'error')
        store.dropNonce(channelId, nonce)
        letGo(d)
        set(key, NONE)
        next.tell('Your voice note is')
        return 'unsent'
      }
      if (takenOut && await saveVoice(key, undefined, undefined, undefined, saved && { draft: saved }).catch(notDeleted)) {
        sendFeedback(nonce, 'cancel')
        letGo(d)
        set(key, NONE)
        return 'unsent'
      }
      // Not reached, or a step of it this device could not write: it goes again by itself, waiting. Refused: it is
      // not sent again until he says so.
      const waiting = bySelf && !blocked && (unreached(e) || (unwritten !== undefined && e === unwritten))
      pressed.delete(key)
      const final = e instanceof UnreadableFile && e.damaged
      const why = unread(e) && !final ? 'This device could not read it just now.' : (e instanceof Error && e.message) || 'Message failed to send'
      d = { ...d, wanted: waiting, ...(!waiting && !how.via && { failed: why }), ...(final && { final, ...(how.via && { reason: e.message }) }) }
      const kept = await persist().catch(() => undefined)
      if (seen.has(key)) return done()
      if (kept === false) return superseded()
      // Not written: the row stands for what the device keeps, or his Retry or Delete would find another take there.
      if (kept === undefined && waiting && saved) {
        if (d.attachment && d.attachment !== saved.attachment) unkept.set(key, { revision: saved.revision?.id, attachment: d.attachment })
        d = { ...d, attachment: saved.attachment, handed: saved.handed, posted: saved.posted }
      }
      if (!waiting) sendFeedback(nonce, 'error')
      if (waiting && store.data.online && inReach === reached) passed.add(key)
      set(key, { ...NONE, draft: d })
      if (!current()) return waiting ? 'waiting' : 'unsent'
      if (!how.via) mark(d)
      tell(key, { kind: 'unsent', draft: d, durable, waiting, inChat: !how.via })
      return waiting ? 'waiting' : 'unsent'
    } finally {
      pressed.delete(key)
    }
  }
  // One window sends a note at a time: a second waits, then finds it gone.
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  try {
    const outcome = await (locks ? locks.request(`vocorum-voice:${key}`, run) : run())
    if (outcome === 'waiting') later()
    return outcome
  } finally {
    over = true
    stopWatching?.()
    if (stops.get(key) === takeOut) stops.delete(key)
  }
}

// Pressed a moment ago and still being tried, where he sends what waits himself (unsent.ts).
const fresh = new Set<string>()
const untimed = () => {
  window.clearTimeout(timer)
  timer = undefined
}
const later = () => {
  untimed()
  if (holdsUnsent() && failures >= HOLD_AFTER) {
    fresh.clear()
    turnsMoved()
    return heldChanged()
  }
  timer = window.setTimeout(() => { timer = undefined; void resumeVoice() }, RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)])
}

// `all`: also those that waited for his press. `again`: asked for while one was going, and with which.
let resuming: false | 'fresh' | 'all' = false
let again: boolean | undefined
// Those behind a message that is not through yet: the notes of other chats do not wait for that one.
let parked: VoiceDraft[] = []
const behind = (d: VoiceDraft) => waitsTurn('note', voiceChannel(d.key), d.nonce!)
/** Every note he sent that the hub has not answered goes again, in any chat, oldest first, until one cannot reach the hub. */
export async function resumeVoice(all = !holdsUnsent()) {
  const state = store.data.state
  if (!state || !keepsNonces()) return
  if (resuming) {
    again ||= all
    return
  }
  resuming = all ? 'all' : 'fresh'
  parked = []
  untimed()
  try {
    const mine = voiceKey(inputHub(state), state.me.id, '')
    await keptVoice(async (kept, gone) => {
      const waiting = kept.filter((d) => !gone.has(d.key) && (all || fresh.has(d.key)) && d.wanted === true && isSent(d) && d.key.startsWith(mine)).sort((a, b) => (BigInt(a.nonce!) < BigInt(b.nonce!) ? -1 : 1))
      // Pressed for: one that must wait its turn still goes when that comes.
      if (all && holdsUnsent()) for (const d of waiting) fresh.add(d.key)
      for (const d of waiting) {
        if (gone.has(d.key)) continue
        // One behind another that waits keeps its place too.
        if (behind(d) || parked.some((p) => voiceChannel(p.key) === voiceChannel(d.key))) parked.push(d)
        else if ((await deliverVoice(d, { quiet: true })) === 'waiting') return
      }
    })
  } finally {
    resuming = false
    const next = again
    again = undefined
    if (next !== undefined) void resumeVoice(next)
    turnsMoved()
  }
}

/** In every chat: how many he sent are still to go, how many failed, and the recordings he never sent. */
export async function notesHere() {
  const state = store.data.state
  if (!state) return { waits: 0, failed: 0, unsent: 0 }
  const mine = voiceKey(inputHub(state), state.me.id, ''), kept = (await listVoice()).filter((d) => d.key.startsWith(mine)), sent = kept.filter(isSent), waits = sent.filter((d) => d.wanted && d.failed === undefined).length
  return { waits, failed: sent.length - waits, unsent: kept.length - sent.length }
}
/** His sent notes kept for this chat, oldest first. */
const sentIn = (channelId: string) => {
  const state = store.data.state
  if (!state) return []
  const box = `${voiceKey(inputHub(state), state.me.id, channelId)}:`
  return [...notes.values()].flatMap((n) => (n.draft && n.draft.key.startsWith(box) && !seen.has(n.draft.key) && isSent(n.draft) ? [n.draft] : [])).sort((a, b) => (BigInt(a.nonce!) < BigInt(b.nonce!) ? -1 : 1))
}
/** His sent notes of this chat, as their rows show them. */
const waitingIn = (channelId: string) => sentIn(channelId).map((d) => ({ nonce: d.nonce!, content: d.words ?? '', ...(d.reply && { reply: { id: d.reply, ping: d.ping ?? true } }), ...(d.delivery && { delivery: d.delivery }), voice: voiceOf(d), ...(d.failed !== undefined && { failed: d.failed, final: d.final }), waiting: Boolean(d.wanted) && !pressed.has(d.key) }))
/** Save audio: the recording as a file, from this device. */
const saveAudio = (d: VoiceDraft) => {
  if (exportOwn(d.blob, d.name)) return
  const a = document.createElement('a')
  a.href = urlOf(d)
  a.download = d.name
  a.click()
}

if (typeof window !== 'undefined') {
  // The chat shows his notes that wait or failed, as rows, and the hub's copy of one takes its
  // row's place: then the hub has it, whether or not the answer to the send ever came.
  store.senders.push({
    waitingIn,
    arrived: function arrived(nonce, message): boolean | void {
      const state = store.data.state
      if (!state || message.author.id !== state.me.id || !((message.flags ?? 0) & (1 << 13))) return
      const box = voiceKey(inputHub(state), state.me.id, message.channel_id)
      const note = notes.get(sentKey(box, nonce))
      const d = note?.draft
      if (!d || !isSent(d) || seen.has(d.key)) return
      // Only this take's own copy. A slot reused since (a replacement saved by
      // another window, then a reload) keeps its take beside the hub's copy.
      const earlier = replaced.get(d.key)
      if (!isCopyOf(d, message) && earlier && isCopyOf(earlier, message)) {
        replaced.delete(d.key)
        confirmVoice(message.id)
        sendFeedback(nonce, 'success')
        tell(d.key, { kind: 'sent', draft: earlier })
        return false
      }
      if (!isCopyOf(d, message)) {
        // This window's copy of the take can be older than the device's: another
        // window may have posted or settled it since. The device's decides.
        void onDevice(d.key).then(kept => {
          if (notes.get(d.key) !== note || seen.has(d.key) || !voiceOwner(d.key)()) return
          if (!kept) {
            if (note.sending) return
            letGo(d)
            set(d.key, NONE)
          } else if (isSent(kept) && isCopyOf(kept, message)) {
            set(d.key, { ...note, draft: kept })
            arrived(nonce, message)
          }
        }, () => {})
        return false
      }
      // On its way now: that send ends it, knowing the hub has it. Waiting: it is let go here.
      if (note.sending && d.delivery === 'fork') followFork(message.channel_id, message.id)
      confirmVoice(message.id)
      stays(d, message)
      sendFeedback(nonce, 'success')
      seen.add(d.key)
      if (note.sending) {
        awaitingReply.get(d.key)?.()
        return turnsMoved()
      }
      void saveVoice(d.key, undefined, undefined, undefined, { draft: d }).catch(() => {})
      letGo(d)
      set(d.key, NONE)
      tell(d.key, { kind: 'sent', draft: d })
    },
  })
  ownsUnsent((m) => {
    const d = m.local && m.local_voice && m.nonce ? sentIn(m.channel_id).find((x) => x.nonce === m.nonce) : undefined
    if (!d || m.author.id !== store.data.state?.me.id || m.local_voice?.url !== urls.get(d.key) || deliveryOf(m) !== d.delivery || m.local_failed !== d.failed) return null
    // A row or an open sheet may outlive this take and this login.
    const owner = voiceOwner(d.key)
    // The take he sees, as this window's own tries have left it since: at each the note is written anew. One that came from
    // elsewhere has another recording at its row (`offer`).
    const shown = urls.get(d.key)
    const standing = () => {
      const note = notes.get(d.key)
      return owner() && urls.get(d.key) === shown && note?.draft && note.draft.nonce === d.nonce && !note.sending && !seen.has(d.key) ? note.draft : undefined
    }
    // A newly opened window can see the durable row of a send in progress.
    // One the hub has sent asks for its message instead.
    const undo = (d: VoiceDraft) => {
      store.notice('Message deleted', { label: 'Undo', run: () => {
        if (owner()) void sentThere(d, true).then((sent) => {
          if (sent || !owner()) return
          if (d.reply && !replyIn(m.channel_id)) setReply(m.channel_id, { id: d.reply, ping: d.ping ?? true })
          return unsentAgain(d, voiceBox(d.key))
        }).catch(store.failed)
      } })
    }
    const discard = async (now: VoiceDraft) => {
      if (await sentThere(now)) return void deliverVoice(now)
      // A try can have begun while the hub was asked.
      if (standing() !== now) return void recheck(now)
      if (await discardVoice(d.key, () => standing() === now)) undo(now)
    }
    return {
      ...(!d.final && { retry: () => { const now = standing(); void (now ? deliverVoice(now) : recheck(d)) } }),
      discard: () => {
        const going = owner() && urls.get(d.key) === shown ? stops.get(d.key) : undefined
        if (going) { going(); return undo(notes.get(d.key)?.draft ?? d) }
        const now = standing()
        if (!now) return void recheck(d)
        const locks = navigator.locks
        void (locks ? locks.request(`vocorum-voice:${d.key}`, { ifAvailable: true }, lock => lock ? discard(now) : store.fail('This voice note is being sent from another window.')) : discard(now)).catch(notDeleted)
      },
      ...(!d.final && { more: [{ label: 'Save Audio', icon: 'download', run: () => { if (owner()) saveAudio(d) } }] }),
    }
  })
  // The hub can be reached again, or the app has just learnt who he is (its start): what the device
  // keeps is read (nothing is opened for someone signed out), each note's chat shows it when it is
  // loaded, and the ones that wait go again.
  let moved: string | undefined
  const start = () => {
    const state = store.data.state
    if (!state) return
    const mine = voiceKey(inputHub(state), state.me.id, '')
    const current = voiceOwner(mine)
    // Nothing of his waits in a view of what somebody else sees (guests/view.ts), and it has no device store.
    if (view || !current()) return
    const known = () => {
      if (!reading) return
      reading = false
      turnsMoved()
    }
    reading = true
    reached++
    passed.clear()
    window.setTimeout(known, 2_000) // A device that does not answer holds nothing back.
    // The notes of a build from before hubs had a name of their own move once. Refused, they stay where they are till next time.
    const upgrade = state.input_guild_id && moved !== mine ? upgradeVoice(state.input_guild_id, state.me.id, inputHub(state)).then(() => { if (current()) moved = mine }, () => {}) : Promise.resolve()
    void upgrade.then(fromApp).then(() => keptVoice((kept, gone) => {
      if (!current()) return
      for (const d of kept) {
        if (typeof d.key !== 'string' || !d.key.startsWith(mine) || notes.has(d.key) || gone.has(d.key)) continue
        set(d.key, { ...NONE, draft: d })
        if (isSent(d)) store.showWaiting(voiceChannel(d.key))
      }
      void resumeVoice()
    })).finally(known)
  }
  holdsSends({
    count: () => [...notes.values()].filter(({ draft: d, sending }) => d?.wanted && !sending && !fresh.has(d.key) && !seen.has(d.key) && isSent(d) && voiceOwner(d.key)()).length,
    send: () => {
      failures = 0
      passed.clear()
      void resumeVoice(true)
    },
    hold: () => {
      untimed()
      again = undefined
      fresh.clear()
      turnsMoved()
    },
  })
  onTurns(() => {
    if (!resuming && parked.some((d) => !behind(d))) void resumeVoice()
  })
  // A note's row plays, and its Retry sends, what the device keeps. One on its way reads that itself (deliverVoice).
  onBytesLost(async () => {
    for (const [key, { draft: was }] of [...notes]) {
      const old = urls.get(key), kept = was && await readable(was)
      if (!kept || kept.blob === was.blob) continue
      if (old && urls.get(key) === old) {
        urls.delete(key)
        store.voiceNonce(voiceChannel(key), kept.nonce!, voiceOf(kept))
        URL.revokeObjectURL(old)
      }
      const now = notes.get(key)
      if (now?.draft === was && !now.sending) set(key, { ...now, draft: { ...was, blob: kept.blob } })
    }
  })
  onBack(start)
  start()
}
