// ffmpeg reads and turns what phones and browsers record, and makes the light copies of films. Few computers have it, and
// without it a part of the voice notes plays only where it was recorded. The hub's own is fetched when voice notes are
// turned on and stands last in the PATH: one that is installed goes first.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { HubPaths } from './config.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { keptOn, waited, whyWaits, worthIt, type Kept, type Waits } from './goes-on.ts'
import { fetchFile } from './fetch-file.ts'
import { readJson, takePlace, writeJson } from './whole-file.ts'

const run = promisify(execFile)
const WINDOWS = process.platform === 'win32'

// Built for ffmpeg-static (GPL 3), one release for every system. To move on: its version, and size and sha256 as GitHub names them.
const FROM = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1'
type Pair = Record<'ffmpeg' | 'ffprobe', [bytes: number, sha256: string]>
const BUILDS: Record<string, Pair> = {
  'linux-x64': { ffmpeg: [29_354_986, 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa'], ffprobe: [29_276_839, '25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067'] },
  'linux-arm64': { ffmpeg: [25_568_691, '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0'], ffprobe: [25_493_573, '2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8'] },
  'darwin-arm64': { ffmpeg: [19_246_198, '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa'], ffprobe: [19_207_077, 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be'] },
  'darwin-x64': { ffmpeg: [25_296_431, '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106'], ffprobe: [25_239_438, 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186'] },
  'win32-x64': { ffmpeg: [29_581_307, '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77'], ffprobe: [29_521_644, 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d'] },
}
// Windows on ARM runs what is built for the other processor, and there is none for its own.
const ARCH = WINDOWS ? 'x64' : process.arch
const build = () => BUILDS[`${process.platform}-${ARCH}`]
/** There is one for this system. */
export const FETCHED = build() !== undefined
const TOOLS = ['ffmpeg', 'ffprobe'] as const

const folder = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'ffmpeg')
const file = (paths: Pick<HubPaths, 'root'>, name: string) => path.join(folder(paths), WINDOWS ? `${name}.exe` : name)

/** From here on what this process starts finds the hub's own, also one that is still to come. */
export function findsFfmpeg(paths: Pick<HubPaths, 'root'>) {
  const now = (process.env['PATH'] ?? '').split(path.delimiter), own = folder(paths)
  if (!now.includes(own)) process.env['PATH'] = [...now, own].join(path.delimiter)
}

let there: Promise<boolean> | null = null
/** It runs here. What is missing is looked for anew each time, as it can be installed at any moment. */
export function hasFfmpeg(): Promise<boolean> {
  there ??= Promise.all(TOOLS.map((name) => run(name, ['-version'], { timeout: 5000, windowsHide: true }))).then(() => true, () => { there = null; return false })
  return there
}

/** Bytes of what is still to come; null where there is none for this system. */
export function ffmpegBytes(paths: Pick<HubPaths, 'root'>): number | null {
  const of = build()
  return of ? TOOLS.reduce((sum, name) => sum + (fs.existsSync(file(paths, name)) ? 0 : of[name][0]), 0) : null
}

// Two may fetch it at once: the hub, and the job that sets voice notes up. Each writes files of its own name, and goes on
// with what one left that has ended.
function ownPart(paths: Pick<HubPaths, 'root'>, name: string): string {
  const mine = path.join(folder(paths), `${name}.${process.pid}.gz`)
  fs.mkdirSync(folder(paths), { recursive: true })
  for (const left of fs.readdirSync(folder(paths))) {
    const pid = new RegExp(`^${name}\\.(\\d+)\\.(gz|gz\\.part|new)$`).exec(left)
    if (!pid || Number(pid[1]) === process.pid || stillRuns({ pid: Number(pid[1]), started: null })) continue
    try {
      if (pid[2] === 'gz.part' && !fs.existsSync(`${mine}.part`)) fs.renameSync(path.join(folder(paths), left), `${mine}.part`)
      else fs.rmSync(path.join(folder(paths), left), { force: true })
    } catch {} // The other one was quicker.
  }
  return mine
}

export async function fetchFfmpeg(paths: Pick<HubPaths, 'root'>, got: (bytes: number) => void = () => {}, taken?: AbortSignal): Promise<void> {
  const of = build()
  if (!of || (await hasFfmpeg())) return
  let before = 0
  for (const name of TOOLS) {
    const to = file(paths, name), [bytes, sha256] = of[name]
    if (!fs.existsSync(to)) {
      const packed = ownPart(paths, name), fresh = path.join(folder(paths), `${name}.${process.pid}.new`)
      await fetchFile({ name: `${name}.gz`, url: `${FROM}/${name}-${process.platform}-${ARCH}.gz`, bytes, sha256 }, packed, (now) => got(before + now), undefined, taken)
      await pipeline(fs.createReadStream(packed), zlib.createGunzip(), fs.createWriteStream(fresh, { mode: 0o755 }))
      // Windows gives no new file the name of one that runs: the other one was quicker, and it is the same.
      try { await takePlace(fresh, to) } catch (error) { if (!fs.existsSync(to)) throw error; fs.rmSync(fresh, { force: true }) }
      fs.rmSync(packed)
    }
    before += bytes
  }
  findsFfmpeg(paths)
}

// Where a plan or a speech server of the person's own writes voice notes out, only this is missing, and the hub gets it itself.
// Its file says that somebody asked for it: a part alone does not, voice notes that were taken back leave one too.
type Getting = { percent: number; failed?: string; waits?: Waits }
type Asked = Getting & Kept & { at: string; pid: number; started: string | null }
let job: AbortController | null = null
let last: Getting | null = null
const askedFile = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'ffmpeg.json')
const asked = (paths: Pick<HubPaths, 'root'>) => readJson<Asked | null>(askedFile(paths), null)
const doneAsking = (paths: Pick<HubPaths, 'root'>) => fs.rmSync(askedFile(paths), { force: true })

/** Begun once, however often it is asked for. */
export function getFfmpeg(paths: Pick<HubPaths, 'root'>, before: Kept = {}): void {
  if (job) return
  const all = ffmpegBytes(paths) || 1, mine = (job = new AbortController())
  const say = (next: Getting) => { last = next; writeJson(askedFile(paths), { ...before, at: new Date().toISOString(), ...thisProcess(), ...next } satisfies Asked) }
  say({ percent: 0 })
  void fetchFfmpeg(paths, (bytes) => {
    const percent = Math.min(99, Math.floor((bytes / all) * 100))
    if (job === mine && percent !== last?.percent) say({ percent })
  }, mine.signal).then(() => { if (job === mine) last = null, doneAsking(paths) }, (error: Error) => {
    if (job !== mine) return
    const waits = whyWaits(error)
    say({ percent: last?.percent ?? 0, failed: error.message, ...(waits && { waits }) })
    if (!waits) doneAsking(paths)
  }).finally(() => { if (job === mine) job = null })
}

/** Taken back: nothing of it goes on, now or later. */
export function cancelFfmpeg(paths: Pick<HubPaths, 'root'>): void {
  const mine = job
  job = last = null
  mine?.abort(new Error('It was taken back'))
  doneAsking(paths)
}

export type Sound = { there: boolean; bytes: number | null; now: Getting | null }
export async function soundNow(paths: Pick<HubPaths, 'root'>): Promise<Sound> {
  const left = job ? null : asked(paths), stood = left && waited(left)
  return { there: await hasFfmpeg(), bytes: ffmpegBytes(paths), now: stood ? { percent: left!.percent, failed: 'why' in stood ? stood.why : left!.failed!, ...('waits' in stood && stood) } : last }
}

/** For goes-on.ts: it was asked for here, and nobody is at it. */
export function ffmpegStands(paths: Pick<HubPaths, 'root'>): Waits | 'cut' | false {
  const now = job ? null : asked(paths)
  if (!now || !worthIt(now) || (!now.failed && now.pid !== process.pid && stillRuns(now))) return false
  return now.waits ?? 'cut'
}
export async function ffmpegGoesOn(paths: Pick<HubPaths, 'root'>): Promise<void> {
  const now = asked(paths)
  if (!now || !ffmpegStands(paths)) return
  if (await hasFfmpeg()) return doneAsking(paths)
  getFfmpeg(paths, keptOn(now, now.percent))
}
