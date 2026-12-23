// A transcript and its audio are two representations of ONE explicitly flagged source message.
// Preserve the evidence across partial deliveries. A filename or transcript cannot set the flag.
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { MessageFlags } from 'discord-api-types/v10'
import { generateSnowflake } from 'discord-digital-twin/src'
import { safeFilename } from './attachments.ts'
import { MAX_POINTS, waveformBytes } from './waveform.ts'
import { waveformOfFile } from './voice-waveforms.ts'
import type { Hub } from './hub.ts'

// missing: there is no copy here. gone beside it: Discord itself said that it has none any more. Without gone it is not
// here yet, and may be all there is: a purge keeps its message, the import asks for it again.
// mirror_source: its id on Discord, where the hub had another file under that id and gave the copy one of its own.
// restored: Discord lost the file, and what stands here is a copy found elsewhere, often a smaller one. It holds what the
// lost file's size and type were, so that the copy can be taken out again and never counts as the original.
export type MirrorFile = { id: string; filename: string; size?: number; url?: string; proxy_url?: string; content_type?: string; width?: number | null; height?: number | null; duration_secs?: number; waveform?: string; missing?: boolean; gone?: boolean; mirror_voice_source?: string; mirror_source?: string; restored?: Pick<MirrorFile, 'size' | 'content_type'> }
export type MirrorVoiceNote = { duration_secs?: number; attachment_id?: string }
type Input = { id: string; flags?: number; content?: string; attachments?: MirrorFile[]; voice_note?: MirrorVoiceNote }
type Stored = { flags: number; content: string; attachments: string; extra: string | null }
export const isVoice = (flags?: number) => typeof flags === 'number' && (flags & MessageFlags.IsVoiceMessage) !== 0
const duration = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
function levels(value: unknown) {
  if (typeof value !== 'string' || value.length > 1024) return
  const n = waveformBytes(value).length
  if (n && n <= MAX_POINTS) return value
}
const audioType = (a: MirrorFile) => {
  const mime = typeof a.content_type === 'string' ? a.content_type.split(';')[0]!.trim().toLowerCase() : ''
  return mime === 'application/ogg' ? 'audio/ogg' : /^audio\/[a-z0-9.+-]+$/.test(mime) ? mime : undefined
}
export function voiceSourceFile(files: MirrorFile[], id?: string) {
  const candidates = id !== undefined ? files.filter(a => a.id === id) : files.filter(audioType)
  return candidates.length === 1 ? candidates[0] : undefined
}

// Before a raw archive upload there is no playable attachment_id yet.
// Use the descriptor we kept, even if another audio file is alongside it.
export function storedVoiceFile(files: MirrorFile[], note?: MirrorVoiceNote) {
  if (note && !note.attachment_id) return files.find(a => a.mirror_voice_source !== undefined)
  return voiceSourceFile(files, note?.attachment_id)
}

// Only the previous row of this message can supply a cached copy. An incoming ID/URL alone
// must never be promoted into a signed link to some other message's file.
async function cachedAudio(hub: Hub, messageId: string, item: MirrorFile | undefined, incoming?: string): Promise<MirrorFile | undefined> {
  if (!item || item.missing || !item.url || !/^\d{1,20}$/.test(item.id)) return
  const row = await hub.store.getAttachment(item.id)
  if (!row || !row.size || row.filename !== safeFilename(row.filename)) return
  const mime = audioType({ ...item, content_type: row.contentType })
  if (!mime) return
  let url: URL
  try { url = new URL(item.url, hub.localUrl) } catch { return }
  if (url.pathname !== `/attachments/${row.id}/${encodeURIComponent(row.filename)}`) return
  const ex = url.searchParams.get('ex'), hm = url.searchParams.get('hm')
  // Older imports used the generic 'mirror' owner. Verify their original signature even if it
  // has since expired; only bytes already attached to this row can be re-signed here.
  if (row.uploadedBy !== `mirror-voice:${messageId}` && !(row.uploadedBy === 'mirror' && hub.attachments.verify(row.id, row.filename, ex, hm, 0))) return
  const disk = await stat(path.join(hub.options.paths.attachments, row.id, row.filename)).catch(() => null)
  if (!disk?.isFile() || disk.size !== row.size) return
  if (!hub.attachments.verify(row.id, row.filename, ex, hm)) url = new URL(hub.attachments.url(row.id, row.filename))
  const local = url.pathname + url.search
  // A verified local copy can predate the levels. Fill a gap once, without
  // rewriting the recording or touching a different row under the source ID.
  const waveform = levels(row.waveform) ?? levels(item.waveform) ?? incoming
  if (waveform && waveform !== row.waveform) await hub.store.db.execute({
    sql: 'UPDATE attachments SET waveform = ? WHERE id = ? AND uploaded_by = ? AND waveform IS ?',
    args: [waveform, row.id, row.uploadedBy, row.waveform],
  })
  return { id: row.id, filename: row.filename, size: row.size, content_type: mime, url: local, proxy_url: local, ...(waveform && { waveform }) }
}

// The levels of a saved copy, made from its audio and kept in its row where it has none. None when
// the audio cannot be read (no ffmpeg, or not a recording).
async function madeLevels(hub: Hub, id: string, filename: string, contentType: string) {
  const made = await waveformOfFile(path.join(hub.options.paths.attachments, id, filename), contentType).then(levels, () => undefined)
  if (made) await hub.store.db.execute({ sql: 'UPDATE attachments SET waveform = ? WHERE id = ? AND waveform IS NULL', args: [made, id] })
  return made
}

export async function projectVoice(hub: Hub, m: Input, before: Stored | undefined | null, files: ReadonlyMap<string, Buffer>) {
  if (!isVoice(m.flags) && !isVoice(before?.flags)) return null
  const previous: MirrorFile[] = before ? JSON.parse(before.attachments) : []
  const previousNote: MirrorVoiceNote | undefined = before?.extra ? JSON.parse(before.extra).voice_note : undefined
  const incoming = m.attachments ?? []
  const requested = m.voice_note?.attachment_id
  const candidate = voiceSourceFile(incoming, requested)
  const old = isVoice(before?.flags) ? storedVoiceFile(previous, previousNote)
    : previous.find(a => a.id === (requested ?? candidate?.id))
  // A collision can give the local copy a different ID. Only its original
  // source can contribute bytes, duration or levels on a later delivery.
  const bound = old?.mirror_voice_source ?? old?.id
  const source = !bound ? candidate : requested && requested !== bound ? undefined : voiceSourceFile(incoming, bound)
  const sourceId = bound ?? requested ?? source?.id
  const mime = source && audioType(source)
  const matching = source && (mime || (old && source.content_type === undefined))
  const waveform = levels(old?.waveform) ?? (matching ? levels(source.waveform) : undefined)
  let copy = await cachedAudio(hub, m.id, old, waveform)
  const timingMatches = !bound || matching || (!incoming.length && requested === bound)
  const secs = duration(previousNote?.duration_secs) ?? duration(old?.duration_secs)
    ?? (timingMatches ? duration(m.voice_note?.duration_secs) ?? duration(source?.duration_secs) : undefined)
  const timing = secs === undefined ? {} : { duration_secs: secs }
  const bytes = source && files.get(source.id)
  if (!copy && source && mime && bytes?.length) {
    const free = /^\d{1,20}$/.test(source.id) && !(await hub.store.getAttachment(source.id))
    const saved = await hub.attachments.save({ id: free ? source.id : generateSnowflake(), filename: source.filename, contentType: mime, data: bytes, uploadedBy: `mirror-voice:${m.id}`, durationSecs: secs, waveform })
    const url = new URL(saved.url), local = url.pathname + url.search
    // A note mirrored without Discord's levels gets them from its audio, on the same scale, so it
    // draws its shape before it is played instead of a flat line.
    const levels = waveform ?? await madeLevels(hub, saved.id, saved.filename, mime)
    copy = { id: saved.id, filename: saved.filename, size: saved.size, content_type: mime, url: local, proxy_url: local, ...(levels && { waveform: levels }) }
  }
  // A raw archive may supply the bytes in its subsequent attachment upload. Keep the descriptor
  // for that route, with no playable URL. A transcript-only prompt needs no placeholder.
  const pending = old ?? source
  const file: MirrorFile | undefined = copy ? { ...copy, ...timing, mirror_voice_source: sourceId ?? copy.id } : pending && /^\d{1,20}$/.test(pending.id) && audioType(pending)
    ? { id: pending.id, filename: safeFilename(pending.filename), content_type: audioType(pending), url: '', proxy_url: '', missing: true, ...(old?.gone && { gone: true }), size: 0, ...timing,
        ...(waveform && { waveform }), mirror_voice_source: sourceId ?? pending.id } : undefined
  const others = m.attachments === undefined ? previous.filter((a) => a !== old) : incoming.filter((a) => a.id !== sourceId && a.id !== old?.id && (!audioType(a) || files.has(a.id)))
  return {
    flags: (m.flags ?? before?.flags ?? 0) | MessageFlags.IsVoiceMessage,
    content: m.content || before?.content || '',
    note: { ...timing, ...(copy && { attachment_id: copy.id }) } satisfies MirrorVoiceNote,
    file, others,
  }
}
