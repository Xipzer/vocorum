import type { Message } from './api.ts'
import { waveformOf } from './waveform.ts'

// Only a voice flag classifies the message. Its words and waveform cannot turn
// an ordinary audio file into a voice note.
export const isVoiceNote = (m: Pick<Message, 'flags'>) => Boolean((m.flags ?? 0) & (1 << 13))

export function noteAttachment(m: Pick<Message, 'attachments' | 'voice_note'>) {
  const id = m.voice_note?.attachment_id
  // A note recorded here says no attachment: it is the first, and files he sent with it stand after it.
  // Never substitute another track for a transcript-only note.
  const files = id ? m.attachments?.filter(a => a.id === id) : !m.voice_note ? m.attachments?.slice(0, 1) : []
  const a = files?.length === 1 ? files[0] : undefined
  if (a && /^(audio\/[\w.+-]+|application\/ogg)$/i.test(a.content_type?.split(';')[0]?.trim() ?? '')) return a
}

export function recordingOf(m: Message) {
  if (!isVoiceNote(m)) return
  const a = noteAttachment(m)
  if (!a || a.missing || !(a.size > 0) || !/^\d{1,20}$/.test(a.id)) return
  try {
    const url = new URL(a.url, location.origin)
    if (!url.username && !url.password && url.origin === location.origin && url.pathname === `/attachments/${a.id}/${encodeURIComponent(a.filename)}` && url.searchParams.get('hm') && url.searchParams.get('ex')) return a
  } catch { /* Invalid URLs are not playback sources. */ }
}

// Only after playback starts, and only for the player's signed local attachment
// with no usable levels. Never replace the player's source or store a second copy.
export async function recoverLevels(url: string, size: number, seconds: number, signal: AbortSignal) {
  if (!(seconds > 0 && seconds <= 600) || !(size > 0 && size <= 8 * 1024 * 1024)) return
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', signal })
  if (response.status !== 200 || Number(response.headers.get('content-length')) !== size) {
    await response.body?.cancel()
    return
  }
  const bytes = await response.arrayBuffer()
  if (signal.aborted || bytes.byteLength !== size) return
  const sound = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes)
  if (signal.aborted || Math.abs(sound.duration - seconds) > 1) return
  return [...waveformOf(sound.getChannelData(0), sound.sampleRate)]
}
