// Voice notes recorded here before their waveform took Discord's loudness scale (waveform.ts) were
// stored as a share of their loudest stretch: speech drawn as a few spikes over flat dots. Those
// are told apart by their bytes (that scale always reaches 255; Discord's tops out at 216, full
// scale) and are made again from their audio, once, in the background after the hub starts. The
// note's message is updated where it is kept and readers are told.
import { execFile } from 'node:child_process'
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

// The first channel of a recording as float samples, as the recording device read it.
export async function waveformOfFile(file: string): Promise<string> {
  const { stdout } = await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-i', file, '-vn', '-af', 'pan=mono|c0=c0', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: 60_000 })
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4))
  return Buffer.from(waveformOf(samples, RATE)).toString('base64')
}

export async function rebuildOldWaveforms(hub: Hub, log: (line: string) => void = (line) => console.log(line)) {
  const rows = (await hub.store.db.execute("SELECT CAST(id AS TEXT) AS id, filename, waveform FROM attachments WHERE waveform IS NOT NULL AND uploaded_by LIKE 'device:%'")).rows
  const old = rows.filter((r) => oldScale(String(r['waveform'])))
  if (!old.length) return 0
  try {
    await promisify(execFile)('ffmpeg', ['-version'], { timeout: 5000 })
  } catch {
    log(`[voice] ${old.length} older voice notes keep their first waveform: ffmpeg is not installed`)
    return 0
  }
  const prisma = hub.twin.prisma
  let done = 0
  for (const row of old) {
    const id = String(row['id'])
    try {
      const waveform = await waveformOfFile(path.join(hub.options.paths.attachments, id, String(row['filename'])))
      await hub.store.db.execute({ sql: 'UPDATE attachments SET waveform = ? WHERE id = ?', args: [waveform, id] })
      for (const message of await prisma.message.findMany({ where: { attachments: { contains: `"${id}"` } } })) {
        const list = JSON.parse(message.attachments) as Array<{ id: string; waveform?: string }>
        if (!list.some((a) => a.id === id && a.waveform)) continue
        const saved = await prisma.message.update({ where: { id: message.id }, data: { attachments: JSON.stringify(list.map((a) => (a.id === id ? { ...a, waveform } : a))) } })
        const channel = await prisma.channel.findUnique({ where: { id: saved.channelId }, select: { guildId: true } })
        const guildId = channel?.guildId ?? undefined
        const [author, member] = await Promise.all([prisma.user.findUnique({ where: { id: saved.authorId } }), guildId ? prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: saved.authorId } }, include: { user: true } }) : null])
        if (author) hub.events.send('MESSAGE_UPDATE', { ...messageToAPI(saved, author, guildId, member ?? undefined), guild_id: guildId }, { channelId: saved.channelId })
      }
      done++
    } catch (error) {
      log(`[voice] the waveform of voice note ${id} was not made again: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  log(`[voice] ${done} of ${old.length} older voice notes have Discord's waveform now`)
  return done
}
