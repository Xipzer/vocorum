// A copy of a video that every app can play, for the apps that cannot show the original (H.264 and
// H.265 on Linux, H.265 on many Windows PCs): WebM, with VP9 and Opus, which nobody has to license.
//
// Made only when a reader's app asks, once, one at a time and behind everything else the computer
// does. It is kept beside the original (`.previews`), goes with it, and is part of no backup. The
// original stays what is downloaded, and what an app that can show it plays.
import { spawn, execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { takePlace } from './whole-file.ts'

// The one ffmpeg reader each type may be read with, never one it guesses from the bytes: a file from any sender
// could otherwise be a playlist naming other files.
export const VIDEO_FORMATS: Record<string, string> = { 'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska', 'video/x-matroska': 'matroska' }
export const videoFormat = (contentType: string): string | undefined => {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  return Object.hasOwn(VIDEO_FORMATS, type) ? VIDEO_FORMATS[type] : undefined
}

export const COPY_FILE = 'playable.webm'
export const COPY_TYPE = 'video/webm'

// A phone's screen has small text, which a third less size makes hard to read; a camera's picture has none.
const SCREEN = { side: 1440, rate: 5_000_000 }
const CAMERA = { side: 1080, rate: 4_000_000 }
const HDR = new Set(['smpte2084', 'arib-std-b67'])
const MAX_PIXELS = 8192 * 8192
const MAX_WAITING = 20
const TOLD_EVERY_MS = 1000

// none: 'no_ffmpeg' | 'no_room' | 'not_a_video' | 'failed' | 'busy'
export type VideoCopy = { state: 'ready' } | { state: 'making'; done: number } | { state: 'none'; why: string }
type Row = { id: string; filename: string; contentType: string }
type Job = { row: Row; done: number; tell: Map<string, (copy: VideoCopy) => void>; stop: AbortController }

type Facts = { seconds: number; hdr: boolean; camera: boolean; fps: number; width: number; height: number }

export class VideoCopies {
  private readonly jobs = new Map<string, Job>()
  private readonly failed = new Set<string>()
  private line: Promise<unknown> = Promise.resolve()
  private tools: Promise<{ hdr: boolean } | null> | null = null

  // `roomGb`: how much must stay free on the disk.
  constructor(private readonly dir: string, private readonly roomGb = Number(process.env['VOCORUM_VIDEO_ROOM_GB'] || 10)) {}

  fileOf(id: string) {
    return path.join(this.dir, id, '.previews', COPY_FILE)
  }

  // The copy as it stands, made if it is not there. `tell` hears how far it is, and how it ends: once for each `where`,
  // however many apps ask there and however often.
  async want(row: Row, where: string, tell: (copy: VideoCopy) => void): Promise<VideoCopy> {
    if (!videoFormat(row.contentType)) return { state: 'none', why: 'not_a_video' }
    if (fs.existsSync(this.fileOf(row.id))) return { state: 'ready' }
    const running = this.jobs.get(row.id)
    if (running) {
      running.tell.set(where, tell)
      return { state: 'making', done: running.done }
    }
    if (this.failed.has(row.id)) return { state: 'none', why: 'failed' }
    if (!(await (this.tools ??= findTools().then((found) => { if (!found) this.tools = null; return found })))) return { state: 'none', why: 'no_ffmpeg' }
    if (!this.room()) return { state: 'none', why: 'no_room' }
    if (this.jobs.size >= MAX_WAITING) return { state: 'none', why: 'busy' }
    // Asked for twice while the tools were looked for.
    if (this.jobs.has(row.id)) return this.want(row, where, tell)
    const job: Job = { row, done: 0, tell: new Map([[where, tell]]), stop: new AbortController() }
    this.jobs.set(row.id, job)
    this.line = this.line.then(async () => {
      const ends = await this.make(job).catch((error): VideoCopy => {
        if (!job.stop.signal.aborted) console.warn(`[video] no copy of ${row.id}:`, error instanceof Error ? error.message : error)
        return { state: 'none', why: 'failed' }
      })
      this.jobs.delete(row.id)
      if (ends.state === 'none' && ends.why === 'failed' && !job.stop.signal.aborted) this.failed.add(row.id)
      for (const each of job.tell.values()) each(ends)
    })
    return { state: 'making', done: 0 }
  }

  // `bytes`: what is about to be written as well.
  private room(bytes = 0) {
    const { bavail, bsize } = fs.statfsSync(this.dir)
    return bavail * bsize > this.roomGb * 1e9 + bytes
  }

  private async make(job: Job): Promise<VideoCopy> {
    const { row, stop } = job
    if (stop.signal.aborted) return { state: 'none', why: 'failed' }
    if (!this.room()) return { state: 'none', why: 'no_room' }
    const format = videoFormat(row.contentType)!
    const input = path.join(this.dir, row.id, row.filename)
    const facts = await factsOf(input, format)
    if (!facts) return { state: 'none', why: 'failed' }
    // A long one can take gigabytes: they must fit above what stays free.
    if (!this.room(copyBytes(facts))) return { state: 'none', why: 'no_room' }
    if (facts.hdr && !(await this.tools)!.hdr) return { state: 'none', why: 'no_ffmpeg' }
    const file = this.fileOf(row.id)
    const folder = path.dirname(file)
    await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })
    // What a hub that stopped in the middle left here.
    for (const name of await fs.promises.readdir(folder)) if (name.startsWith('playable.') && name !== COPY_FILE) await fs.promises.rm(path.join(folder, name), { force: true })
    const temp = path.join(folder, `playable.${crypto.randomBytes(4).toString('hex')}.tmp.webm`)
    try {
      let told = 0
      await run(['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', ...copyArgs(input, format, facts), temp], {
        timeoutMs: Math.ceil((60 + facts.seconds * 4) * 1000),
        signal: stop.signal,
        progress: (seconds) => {
          job.done = Math.min(0.99, Math.max(job.done, seconds / facts.seconds))
          if (performance.now() - told < TOLD_EVERY_MS) return
          told = performance.now()
          for (const each of job.tell.values()) each({ state: 'making', done: job.done })
        },
      })
      if (!(await fs.promises.stat(temp)).size) return { state: 'none', why: 'failed' }
      await fs.promises.chmod(temp, 0o600)
      await takePlace(temp, file)
      return { state: 'ready' }
    } finally {
      await fs.promises.rm(temp, { force: true })
    }
  }

  // Its original goes: nothing is made of it any more.
  forget(id: string) {
    this.jobs.get(id)?.stop.abort()
    this.failed.delete(id)
  }

  async stop() {
    for (const job of this.jobs.values()) job.stop.abort()
    await this.line
  }
}

/** The most its copy takes. */
export const copyBytes = ({ seconds, camera }: Pick<Facts, 'seconds' | 'camera'>) => (seconds * ((camera ? CAMERA : SCREEN).rate + 128_000)) / 8

export function copyArgs(input: string, format: string, facts: Facts): string[] {
  const { side, rate } = facts.camera ? CAMERA : SCREEN
  const fit = (w: string, h: string) => `w='if(gt(iw,ih),-2,min(${side},iw))'${w}:h='if(gt(iw,ih),min(${side},ih),-2)'${h}`
  const picture = facts.hdr
    // Its light worked out anew: turned over as it is, it comes out grey.
    ? [`zscale=${fit('', '')}:t=linear:npl=203`, 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=mobius:desat=0', 'zscale=t=bt709:m=bt709:r=tv', 'format=yuv420p']
    : [`scale=${fit('', '')}`, 'format=yuv420p']
  if (facts.fps > 60.5) picture.push('fps=60')
  return [
    '-protocol_whitelist', 'file', '-f', format, '-max_pixels', String(MAX_PIXELS), '-i', input,
    // The picture and one sound, without the place and the phone the original names.
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', picture.join(','),
    '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-tile-columns', '2', '-threads', String(Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2)))),
    '-b:v', String(rate), '-crf', '33', '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', '-f', 'webm',
  ]
}

async function findTools(): Promise<{ hdr: boolean } | null> {
  try {
    const { stdout: encoders } = await promisify(execFile)('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 5000 })
    if (!/\blibvpx-vp9\b/.test(encoders) || !/\blibopus\b/.test(encoders)) return null
    const { stdout: filters } = await promisify(execFile)('ffmpeg', ['-hide_banner', '-filters'], { timeout: 5000 })
    await promisify(execFile)('ffprobe', ['-version'], { timeout: 5000 })
    return { hdr: /\bzscale\b/.test(filters) && /\btonemap\b/.test(filters) }
  } catch {
    return null
  }
}

async function factsOf(input: string, format: string): Promise<Facts | null> {
  const { stdout } = await promisify(execFile)('ffprobe', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-f', format, '-show_entries', 'format=duration:format_tags:stream=codec_type,width,height,color_transfer,avg_frame_rate', '-of', 'json', input], { timeout: 15_000, killSignal: 'SIGKILL' })
  const said = JSON.parse(stdout) as { format?: { duration?: string; tags?: Record<string, string> }; streams?: Array<{ codec_type?: string; width?: number; height?: number; color_transfer?: string; avg_frame_rate?: string }> }
  const video = said.streams?.find((s) => s.codec_type === 'video')
  const seconds = Number(said.format?.duration)
  if (!video?.width || !video.height || !(seconds > 0)) return null
  const [n = 0, d = 1] = (video.avg_frame_rate ?? '').split('/').map(Number)
  // A camera names itself in its files; a recording of the screen does not.
  const camera = Object.keys(said.format?.tags ?? {}).some((tag) => /(?:^|\.)(?:make|model|camera[._].*)$/i.test(tag))
  return { seconds, hdr: HDR.has(video.color_transfer ?? ''), camera, fps: d ? n / d : 0, width: video.width, height: video.height }
}

// ffmpeg, behind everything else this computer does. On Linux in a share of its own, not the hub's.
async function run(args: string[], { timeoutMs, signal, progress }: { timeoutMs: number; signal: AbortSignal; progress: (seconds: number) => void }) {
  const behind = await (own ??= findOwn())
  const [program, ...rest] = [...behind, 'ffmpeg', ...args]
  const child = spawn(program!, rest, { stdio: ['ignore', 'pipe', 'ignore'], timeout: timeoutMs, killSignal: 'SIGKILL', signal })
  let left = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    left += text
    const lines = left.split('\n')
    left = lines.pop()!
    for (const line of lines) if (line.startsWith('out_time_us=')) { const at = Number(line.slice(12)); if (at > 0) progress(at / 1e6) }
  })
  const code = await new Promise<number | null>((resolve, reject) => child.on('error', reject).on('close', resolve))
  if (code !== 0) throw new Error(`ffmpeg ended with ${code}`)
}

let own: Promise<string[]> | null = null
async function findOwn(): Promise<string[]> {
  const works = async (words: string[]) => promisify(execFile)(words[0]!, [...words.slice(1), 'true'], { timeout: 5000 }).then(() => true, () => false)
  const nice = process.platform === 'win32' ? [] : ['nice', '-n', '19']
  if (process.platform !== 'linux') return nice
  // It takes this process's place in the scope: ending the child ends ffmpeg. A file made to need much memory gets no more than its share.
  const scope = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', 'CPUWeight=1', '-p', 'IOWeight=1', '-p', 'MemoryMax=4G', ...nice]
  return (await works(scope)) ? scope : nice
}
