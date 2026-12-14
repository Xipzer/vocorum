// A voice note goes out through here, so it is never lost (docs/never-lost.md). The recording is
// written to this device before anything is sent and is let go only on the hub's answer to its
// message. It carries a nonce from the moment it is made, sent with `enforce_nonce`, so sending it
// again after a lost answer makes one message. That makes a resend safe, and so a note the hub
// never answered goes again by itself: when the hub can be reached again, when the app starts, and
// after a growing wait, whichever chat is open. A note the hub refused is not sent again until he
// says so. When the hub says the file it was given is gone (`file-gone`), this device's copy goes
// up again.
//
// A note he sent is a message from that moment: it shows in the chat as its own row, played from
// this device, sending, then waiting (the hub was not reached) or failed (the hub refused it), as a
// typed message does, until the hub's copy takes its place; a reload shows it again. What he can do
// with it is asked through unsent.ts. Each is kept under its own entry, so a chat holds as many as
// he records while the hub is away. Only a recording that was never sent (the microphone cut it
// short) or one for an agent's page waits in the message box, one a chat.
import { useEffect, useSyncExternalStore } from 'react'
import { ApiError, api, type Message } from './api.ts'
import { deliveryFields, type Delivery } from './busy-contract.ts'
import { RETRY_MS, keepsNonces, nonceNow, onBack, unreached } from './outbox.ts'
import { followFork } from './queue.ts'
import { store } from './store.ts'
import { ownsUnsent } from './unsent.ts'
import { heldKey, listVoice, loadVoice, recoverVoice, saveVoice, sentKey, voiceBox, voiceChannel, voiceKey, type VoiceDraft } from './voiceDraft.ts'
import { waveformOf } from './waveform.ts'

/** A kept recording and whether it is on its way now. */
export type VoiceNote = { draft?: VoiceDraft; sending: boolean }
/** How a send ended. waiting: the hub was not reached, and it goes again by itself. inChat: its row in the chat says so. */
export type VoiceOutcome = { kind: 'sent'; draft: VoiceDraft } | { kind: 'unsent'; draft: VoiceDraft; durable: boolean; waiting: boolean; inChat: boolean }
/** Another way to post the note than the hub's own send (an agent's page): no nonce, so never by itself, and no row. */
type Via = (content: string, attachmentIds: string[]) => Promise<void>

const NONE: VoiceNote = { sending: false }
const notes = new Map<string, VoiceNote>()
const watchers = new Set<() => void>()
const heard = new Map<string, Set<(o: VoiceOutcome) => void>>()
const set = (key: string, note: VoiceNote) => {
  if (note.draft || note.sending) notes.set(key, note)
  else notes.delete(key)
  for (const w of watchers) w()
}
const watch = (w: () => void) => {
  watchers.add(w)
  return () => void watchers.delete(w)
}
const tell = (key: string, o: VoiceOutcome) => {
  for (const l of heard.get(voiceChannel(key)) ?? []) l(o)
}

/** The message box's kept recording (`key`: voiceKey), read from the device when the box opens, and every change to it since. */
export function useVoiceNote(key: string): VoiceNote {
  useEffect(() => {
    void loadVoice(key).then((draft) => { if (draft && !notes.has(key)) set(key, { ...NONE, draft }) }, () => {})
    void recoverVoice(key).then((drafts) => {
      for (const draft of drafts) set(draft.key, { ...NONE, draft })
    }, () => store.notice('Could not check this device for interrupted recordings.'))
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
export function showSending(d: { key: string; nonce: string; reply?: string; ping?: boolean; delivery?: Delivery; durationSecs: number }) {
  store.showNonce(voiceChannel(d.key), { nonce: d.nonce, content: '', ...(d.reply && { reply: { id: d.reply, ping: d.ping ?? true } }), ...(d.delivery && { delivery: d.delivery }), voice: { url: '', duration_secs: d.durationSecs } })
}
/** The note shown sending had no sound after all (recorder.ts onEmpty): its row goes. */
export function retireSending(key: string, nonce: string) {
  if (![...notes.values()].some((n) => n.draft?.nonce === nonce)) store.dropNonce(voiceChannel(key), nonce)
}
/** Kept in the box, not sent: one the microphone cut short waits for him to send, save or discard. */
export async function keepVoice(d: VoiceDraft) {
  set(d.key, { ...NONE, draft: d })
  await saveVoice(d.key, d)
}
export async function discardVoice(key: string) {
  const d = notes.get(key)?.draft
  // A failed final save may have left only the encoder chunks. Discard
  // those in the same transaction or a reload would resurrect the note.
  await saveVoice(key, undefined, undefined, d?.nonce)
  if (d) letGo(d)
  set(key, NONE)
}

// The recording as its row plays it, for as long as the note is kept.
const urls = new Map<string, string>()
const urlOf = (d: VoiceDraft) => urls.get(d.nonce!) ?? (urls.set(d.nonce!, URL.createObjectURL(d.blob)), urls.get(d.nonce!)!)
/** The note is the hub's now, or gone: its row and its recording here go. */
const letGo = (d: VoiceDraft) => {
  if (!d.nonce) return
  store.dropNonce(voiceChannel(d.key), d.nonce)
  const url = urls.get(d.nonce)
  if (url) URL.revokeObjectURL(url)
  urls.delete(d.nonce)
  seen.delete(d.nonce)
}
// Sends he pressed for show as sending; one going again by itself keeps saying it waits.
const pressed = new Set<string>()
// Notes whose message the hub was seen to have (its live event), before the send's own answer.
const seen = new Set<string>()
/** The note is a row in its chat: he sent it through the hub's own send, and it is kept until the hub has it. */
const isSent = (d: VoiceDraft) => Boolean(d.nonce && d.key === sentKey(voiceBox(d.key), d.nonce))
/** The note as its row plays it. */
const voiceOf = (d: VoiceDraft): NonNullable<Message['local_voice']> => ({ url: urlOf(d), duration_secs: d.meta?.durationSecs || undefined, waveform: d.meta?.waveform || undefined })
/** The note's row says how it stands: on its way, waiting for the hub, or refused and why. */
const mark = (d: VoiceDraft) => {
  const channelId = voiceChannel(d.key)
  store.showWaiting(channelId)
  store.failNonce(channelId, d.nonce!, d.failed ?? null)
  store.waitNonce(channelId, d.nonce!, Boolean(d.wanted) && !pressed.has(d.key))
}

// Discord voice message waveform: up to 256 loudness bytes, base64 (waveform.ts).
async function analyse(blob: Blob): Promise<{ durationSecs: number; waveform: string }> {
  const context = new AudioContext()
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer())
    const bytes = waveformOf(audio.getChannelData(0), audio.sampleRate)
    return { durationSecs: Math.round(audio.duration * 100) / 100, waveform: btoa(String.fromCharCode(...bytes)) }
  } finally {
    void context.close()
  }
}

let timer: number | undefined
let failures = 0

/** Sends the note. `via`: an agent page's own send, from the box. `quiet`: not pressed for (a resend by itself): its row keeps saying it waits. */
export async function deliverVoice(given: VoiceDraft, how: { via?: Via; quiet?: boolean } = {}): Promise<'sent' | 'waiting' | 'unsent' | 'busy'> {
  if (notes.get(given.key)?.sending) return 'busy'
  // By itself only where a resend cannot make a second message: the hub's own send, to a hub that keeps nonces.
  const bySelf = !how.via && keepsNonces()
  const nonce = given.nonce ?? nonceNow()
  // Through the hub's own send it is a message now, kept under its own entry; the box's is free again.
  const from = given.key
  const key = how.via ? from : sentKey(voiceBox(from), nonce)
  const { failed: _before, ...again } = given
  let d: VoiceDraft = { ...again, key, nonce, wanted: bySelf }
  set(key, { draft: d, sending: true })
  const quiet = Boolean(how.quiet)
  const channelId = voiceChannel(key)
  const run = async (): Promise<'sent' | 'waiting' | 'unsent'> => {
    let durable = false
    const done = async () => {
      await saveVoice(key).catch(() => {})
      failures = 0
      letGo(d)
      set(key, NONE)
      tell(key, { kind: 'sent', draft: d })
      return 'sent' as const
    }
    if (!quiet) pressed.add(key)
    try {
      if (quiet) {
        // Another window may have sent it while this one waited its turn: the device's storage says.
        const kept = await listVoice()
        if (!kept.some((k) => k.key === key)) {
          letGo(d)
          set(key, NONE)
          return 'sent'
        }
      }
      try {
        await saveVoice(key, d, from)
        durable = true
      } catch {
        // The recording still belongs to the box. Keep Save audio available. A row shown as it was
        // sent (showSending) goes: the note is not on its way.
        store.dropNonce(channelId, nonce)
        set(key, NONE)
        set(from, { ...NONE, draft: given })
        tell(from, { kind: 'unsent', draft: given, durable: false, waiting: false, inChat: false })
        return 'unsent'
      }
      if (from !== key) set(from, NONE)
      if (!d.meta) d = { ...d, meta: await analyse(d.blob).catch(() => ({ durationSecs: 0, waveform: '' })) }
      const meta = d.meta!
      // As a typed message: the note shows in the chat at once, sending, played from this device,
      // while the hub converts it; the hub's message takes its place. The way it goes shows on it too.
      set(key, { draft: d, sending: true })
      // A row shown as it was sent has its recording now, kept and playable (showWaiting leaves a
      // row it finds under the nonce as it is).
      if (!how.via) store.voiceNonce(channelId, d.nonce!, voiceOf(d))
      if (!how.via) mark(d)
      const upload = async () => {
        d = { ...d, attachment: (await api.upload(d.blob, d.name, meta)).id }
        await saveVoice(key, d).catch(() => {})
      }
      // The way it was sent with, kept with the note: a resend goes the same way, under the same nonce.
      const post = (): Promise<Message | void> => how.via ? how.via('', [d.attachment!]) : api.send(channelId, { content: '', nonce: d.nonce, enforce_nonce: true, attachmentIds: [d.attachment!], voice: true, ...(d.reply && { message_reference: { message_id: d.reply }, allowed_mentions: { replied_user: d.ping ?? true } }), ...deliveryFields(d.delivery) })
      if (!d.attachment) await upload()
      else await saveVoice(key, d).catch(() => {})
      let posted: Message | void
      try {
        posted = await post()
      } catch (e) {
        if (!(e instanceof ApiError && e.reason === 'file-gone')) throw e
        // The hub has no whole file under that id, and posted nothing: the id is dropped from the
        // kept note, this device's copy goes up again and the message goes again, once.
        const { attachment: _gone, ...rest } = d
        d = rest
        await saveVoice(key, d).catch(() => {})
        await upload()
        posted = await post()
      }
      if (posted) {
        if (d.delivery === 'fork') followFork(channelId, posted.id)
        // The hub's copy takes the row's place.
        store.confirmNonce(posted, d.nonce!)
      }
      return await done()
    } catch (e) {
      // The hub has it: its own event said so, or it had it under this nonce and it was deleted since.
      if (seen.has(d.nonce!) || (bySelf && e instanceof ApiError && e.status === 410)) return done()
      // Not reached: it goes again by itself, waiting. Refused: it is not sent again until he says so.
      const waiting = bySelf && unreached(e)
      pressed.delete(key)
      d = { ...d, wanted: waiting, ...(!waiting && !how.via && { failed: (e instanceof Error && e.message) || 'Message failed to send' }) }
      await saveVoice(key, d).catch(() => {})
      set(key, { ...NONE, draft: d })
      if (!how.via) mark(d)
      tell(key, { kind: 'unsent', draft: d, durable, waiting, inChat: !how.via })
      return waiting ? 'waiting' : 'unsent'
    } finally {
      pressed.delete(key)
    }
  }
  // One window sends a note at a time: a second waits, then finds it gone.
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  const outcome = await (locks ? locks.request(`vocorum-voice:${key}`, run) : run())
  if (outcome === 'waiting') later()
  return outcome
}

const later = () => {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void resumeVoice(), RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)])
}

let resuming = false
/** Every note he sent that the hub has not answered goes again, in any chat, oldest first, until one cannot reach the hub. */
export async function resumeVoice() {
  const state = store.data.state
  if (resuming || !state || !keepsNonces()) return
  resuming = true
  window.clearTimeout(timer)
  try {
    const mine = voiceKey(state.guild.id, state.me.id, '')
    const waiting = (await listVoice()).filter((d) => d.key.startsWith(mine) && d.wanted && isSent(d)).sort((a, b) => (BigInt(a.nonce!) < BigInt(b.nonce!) ? -1 : 1))
    for (const d of waiting) if ((await deliverVoice(d, { quiet: true })) === 'waiting') return
  } finally {
    resuming = false
  }
}

/** His sent notes kept for this chat, oldest first. */
const sentIn = (channelId: string) => {
  const state = store.data.state
  if (!state) return []
  const box = `${voiceKey(state.guild.id, state.me.id, channelId)}:`
  return [...notes.values()].flatMap((n) => (n.draft && n.draft.key.startsWith(box) && isSent(n.draft) ? [n.draft] : [])).sort((a, b) => (BigInt(a.nonce!) < BigInt(b.nonce!) ? -1 : 1))
}
/** Save audio: the recording as a file, from this device. */
const saveAudio = (d: VoiceDraft) => {
  const a = document.createElement('a')
  a.href = urlOf(d)
  a.download = d.name
  a.click()
}

if (typeof window !== 'undefined') {
  // The chat shows his notes that wait or failed, as rows, and the hub's copy of one takes its
  // row's place: then the hub has it, whether or not the answer to the send ever came.
  store.senders.push({
    waitingIn: (channelId) => sentIn(channelId).map((d) => ({ nonce: d.nonce!, content: '', ...(d.reply && { reply: { id: d.reply, ping: d.ping ?? true } }), ...(d.delivery && { delivery: d.delivery }), voice: voiceOf(d), ...(d.failed !== undefined && { failed: d.failed }), waiting: Boolean(d.wanted) && !pressed.has(d.key) })),
    arrived: (nonce) => {
      const note = [...notes.values()].find((n) => n.draft?.nonce === nonce && isSent(n.draft))
      const d = note?.draft
      if (!d) return
      // On its way now: that send ends it, knowing the hub has it. Waiting: it is let go here.
      seen.add(nonce)
      if (note.sending) return
      void saveVoice(d.key).catch(() => {})
      letGo(d)
      set(d.key, NONE)
      tell(d.key, { kind: 'sent', draft: d })
    },
  })
  ownsUnsent((m) => {
    const d = m.local && m.local_voice && m.nonce ? sentIn(m.channel_id).find((x) => x.nonce === m.nonce) : undefined
    if (!d) return null
    return { retry: () => void deliverVoice(d), discard: () => void discardVoice(d.key).catch(() => {}), more: [{ label: 'Save audio', icon: 'download', run: () => saveAudio(d) }] }
  })
  // The hub can be reached again, or the app has just learnt who he is (its start): what the device
  // keeps is read (nothing is opened for someone signed out), each note's chat shows it when it is
  // loaded, and the ones that wait go again.
  const start = () => {
    if (!store.data.state) return
    void listVoice().then((kept) => {
      for (const d of kept) {
        if (notes.has(d.key)) continue
        set(d.key, { ...NONE, draft: d })
        if (isSent(d)) store.showWaiting(voiceChannel(d.key))
      }
      void resumeVoice()
    })
  }
  onBack(start)
  start()
}
