// Voice notes recorded here before their waveform took Discord's loudness scale (waveform.ts) were
// stored as a share of their loudest stretch: speech drawn as a few spikes over flat dots. Those
// are told apart by their bytes (that scale always reaches 255; Discord's tops out at 216, full
// scale) and are made again from their audio, once, in the background after the hub starts. The
// note's message is updated where it is kept and readers are told.
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { messageToAPI } from 'discord-digital-twin/src/serializers'
import type { Hub } from './hub.ts'
import { waveformOf } from './waveform.ts'

const SCALE_TOP = 216
const RATE = 48_000

export function oldScale(base64: string): boolean {
  const bytes = Buffer.from(base64, 'base64')
  return bytes.length > 0 && Math.max(...bytes) > SCALE_TOP
}

// ffmpeg reads a note in the format its type names, never one it guesses from the bytes: a "voice
// note" from any Discord sender could otherwise be a playlist or a concat list naming other files.
const DEMUXERS: Record<string, string> = { 'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'application/ogg': 'ogg', 'audio/webm': 'webm', 'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'audio/m4a': 'mov', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/flac': 'flac' }

// The first channel of a recording as float samples, as the recording device read it. Refused for
// a type with no known format.
export async function waveformOfFile(file: string, contentType: string): Promise<string> {
  const format = DEMUXERS[contentType.split(';')[0]!.trim().toLowerCase()]
  if (!format) throw new Error(`no audio format for ${contentType || 'a file with no type'}`)
  const { stdout } = await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-f', format, '-i', file, '-vn', '-af', 'pan=mono|c0=c0', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: 60_000 })
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4))
  return Buffer.from(waveformOf(samples, RATE)).toString('base64')
}

export async function rebuildOldWaveforms(hub: Hub, log: (line: string) => void = (line) => console.log(line)) {
  const rows = (await hub.store.db.execute("SELECT CAST(id AS TEXT) AS id, filename, content_type, waveform FROM attachments WHERE waveform IS NOT NULL AND uploaded_by LIKE 'device:%'")).rows
  const old = rows.filter((r) => oldScale(String(r['waveform'])))
  if (!old.length) return 0
  try {
    await promisify(execFile)('ffmpeg', ['-version'], { timeout: 5000 })
  } catch {
    log(`[voice] ${old.length} older voice notes keep their first waveform: ffmpeg is not installed`)
    return 0
  }
  let done = 0
  for (const row of old) {
    const id = String(row['id'])
    try {
      const waveform = await waveformOfFile(path.join(hub.options.paths.attachments, id, String(row['filename'])), String(row['content_type'] ?? ''))
      await hub.store.db.execute({ sql: 'UPDATE attachments SET waveform = ? WHERE id = ?', args: [waveform, id] })
      await tellMessages(hub, id, waveform, (a) => Boolean(a.waveform))
      done++
    } catch (error) {
      log(`[voice] the waveform of voice note ${id} was not made again: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  log(`[voice] ${done} of ${old.length} older voice notes have Discord's waveform now`)
  return done
}

// The messages that carry this file get its waveform where `which` says, where they are kept, and
// their readers are told. Each is read and written under the mirror's lock for that message, so a
// mirror write to it in between is not lost. Answers the ids of the messages it changed.
async function tellMessages(hub: Hub, id: string, waveform: string, which: (a: { id: string; waveform?: string }) => boolean) {
  const prisma = hub.twin.prisma
  const told: string[] = []
  for (const { id: messageId } of await prisma.message.findMany({ where: { attachments: { contains: `"${id}"` } }, select: { id: true } })) {
    const saved = await hub.mirror.withMessage(messageId, async () => {
      const message = await prisma.message.findUnique({ where: { id: messageId } })
      const list = message ? (JSON.parse(message.attachments) as Array<{ id: string; waveform?: string }>) : []
      if (!list.some((a) => a.id === id && which(a))) return null
      return prisma.message.update({ where: { id: messageId }, data: { attachments: JSON.stringify(list.map((a) => (a.id === id && which(a) ? { ...a, waveform } : a))) } })
    })
    if (!saved) continue
    const channel = await prisma.channel.findUnique({ where: { id: saved.channelId }, select: { guildId: true } })
    const guildId = channel?.guildId ?? undefined
    const [author, member] = await Promise.all([prisma.user.findUnique({ where: { id: saved.authorId } }), guildId ? prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: saved.authorId } }, include: { user: true } }) : null])
    if (author) hub.events.send('MESSAGE_UPDATE', { ...messageToAPI(saved, author, guildId, member ?? undefined), guild_id: guildId }, { channelId: saved.channelId })
    told.push(saved.id)
  }
  return told
}

// Voice notes mirrored from Discord without its levels (mirror-voice.ts kept them only when the
// delivery carried them, from 2 Dec until they were made on arrival) get them from their audio:
// the row, and the messages that carry the file where it has none. Run once by hand
// (POST /admin/mirror/voice-waveforms); `dry` counts and changes nothing. Again, it finds nothing
// left: only a row with no waveform is taken, and only a file entry with none is filled. It answers
// the ids it filled (attachments) and changed (messages), so they can be put back one by one.
export async function fillMirroredWaveforms(hub: Hub, { dry }: { dry: boolean }) {
  const rows = (await hub.store.db.execute("SELECT CAST(id AS TEXT) AS id, filename, content_type FROM attachments WHERE waveform IS NULL AND uploaded_by LIKE 'mirror-voice:%'")).rows
  const out = { dry, found: rows.length, noFile: 0, filled: 0, failed: 0, messages: 0, ids: [] as string[], messageIds: [] as string[] }
  for (const row of rows) {
    const id = String(row['id'])
    const file = path.join(hub.options.paths.attachments, id, String(row['filename']))
    if (!(await stat(file).then((s) => s.isFile() && s.size > 0, () => false))) {
      out.noFile++
      continue
    }
    if (dry) continue
    try {
      const waveform = await waveformOfFile(file, String(row['content_type'] ?? ''))
      const changed = await hub.store.db.execute({ sql: 'UPDATE attachments SET waveform = ? WHERE id = ? AND waveform IS NULL', args: [waveform, id] })
      if (!changed.rowsAffected) continue
      out.filled++
      out.ids.push(id)
      const told = await tellMessages(hub, id, waveform, (a) => !a.waveform)
      out.messages += told.length
      out.messageIds.push(...told)
    } catch {
      out.failed++
    }
  }
  return out
}
