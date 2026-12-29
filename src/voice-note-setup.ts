// Voice notes written out on the hub's own computer ("Do it on this computer", under a note no AI plan could listen to):
// what is fetched, from whom and with which hash, where it lies, and how it goes away again. Running it is
// voice-notes.ts, in a process of its own (voice-note-writer.ts).

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { whyWaits, type Kept, type Waits } from './goes-on.ts'
import type { HubPaths } from './config.ts'
import { whyNot } from './fetch-words.ts'
import { fetchFfmpeg, ffmpegBytes, hasFfmpeg } from './ffmpeg.ts'
import { thisProcess, stillRuns } from './folder-owner.ts'
import { fetchFile } from './fetch-file.ts'
import { startRecogniser } from './voice-note-writer.ts'
import { flushTree, writeWhole } from './whole-file.ts'

const run = promisify(execFile)

// To move on: a new version, and the size and sha256 of each file as its maker publishes them.
const VERSION = '0.4.0'
type File = { name: string; url: string; bytes: number; sha256: string }
const program = (system: string, ending: string, bytes: number, sha256: string): File => {
  const name = `nemo-speech-${VERSION}-${system}-cpu.${ending}`
  return { name, url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v${VERSION}/${name}`, bytes, sha256 }
}
const PROGRAMS: Record<string, File> = {
  'linux-x64': program('linux-x86_64', 'tar.gz', 8_746_220, '1cb7836283671914dc3148dba30ddf56a213a02309db26441856643fa4e82739'),
  'linux-arm64': program('linux-aarch64', 'tar.gz', 8_215_281, 'e8d6b3bf345ff29b2d635429782db5dc1fd47ff54161ec0b1014f9ec26ff7996'),
  'win32-x64': program('windows-x86_64', 'zip', 7_921_002, '4b63d229e79ac286db87f9363e319eba04054011c8b6b03db7efbfcaf2634918'),
  'win32-arm64': program('windows-aarch64', 'zip', 7_039_366, '6de6bbc83bfee70e2709ecf8872ae89a0a9665afb9cd8dc1b44b25151cc823aa'),
  'darwin-arm64': program('macos-aarch64', 'tar.gz', 6_182_401, '84ba541819788123f6950afa125d37c878c1ddb2e31b533aea66e2e045eb7934'),
  'darwin-x64': program('macos-x86_64', 'tar.gz', 7_080_771, '5aec456bb39b9cc8a9d3ccd1d7af18bda4682b97446f19ff355281391c582859'),
}
/** Tried on a real computer of the kind. */
const WORKED = ['linux-x64', 'win32-x64', 'darwin-arm64']
/** 32 languages. A file of numbers: nothing in it runs. Licence OpenMDW 1.1. */
const MODEL: File = {
  name: 'nemotron-3.5-asr-streaming-0.6b.q8_0.gguf',
  url: 'https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b/resolve/ea30d66debe3740a08b573244286791d423d6b3e/nemotron-3.5-asr-streaming-0.6b.q8_0.gguf',
  bytes: 742_090_464,
  sha256: '3fc991d3badad7277c11030a7519832cddaf2057aafed6d4b25147e953a070b1',
}
const DISK_GB = 0.8
const MEMORY_GB = 4

export function voiceNotePaths(paths: Pick<HubPaths, 'root'>) {
  const root = path.join(paths.root, 'voice-notes')
  const folder = path.join(root, `program-${VERSION}`)
  return { root, folder, /** Written once it has started here. */ works: path.join(folder, 'works'), program: path.join(folder, 'bin', process.platform === 'win32' ? 'nemo-speech.exe' : 'nemo-speech'), model: path.join(root, MODEL.name), state: path.join(paths.root, 'voice-notes.json') }
}

export const hasRecogniser = (paths: Pick<HubPaths, 'root'>): boolean => fs.existsSync(voiceNotePaths(paths).works) && fs.existsSync(voiceNotePaths(paths).model)

/** Bytes that are still to come. */
export const lackingBytes = (paths: Pick<HubPaths, 'root'>) => {
  const at = voiceNotePaths(paths)
  const file = PROGRAMS[`${process.platform}-${process.arch}`]
  return (fs.existsSync(at.program) ? 0 : (file?.bytes ?? 0)) + (fs.existsSync(at.model) ? 0 : MODEL.bytes)
}

/** Why it cannot run on this computer, or null. */
export function voiceNoteObstacle({ system = `${process.platform}-${process.arch}`, memory = os.totalmem(), free }: { system?: string; memory?: number; free?: number } = {}): string | null {
  if (!WORKED.includes(system)) return 'It does not run on this kind of computer yet.'
  // What the system says is a little less than what is in the computer.
  if (memory < (MEMORY_GB - 0.4) * 1024 ** 3) return `It needs a computer with ${MEMORY_GB} GB of memory. This one has ${(memory / 1024 ** 3).toFixed(1)}.`
  if (free !== undefined && free < (DISK_GB + 1) * 1e9) return `It needs ${DISK_GB} GB of disk and some room. ${(free / 1e9).toFixed(1)} GB are free.`
  return null
}

// --- what the owner chose, until it is there. On the disk: a hub started again goes on with it.

/** The agent's message that a note could not be turned into text. */
export type Note = { channel: string; message: string }
export type VoiceNoteState = Kept & {
  /** This one press: a job that finds another here ends. */
  id: string
  at: string
  pid?: number
  started?: string | null
  percent?: number
  failed?: string
  waits?: Waits
  done?: true
  /** The notes he pressed at: done by themselves once it is there. Taken off before they are pressed, so never twice. */
  notes?: Note[]
}
export const readState = (paths: Pick<HubPaths, 'root'>): VoiceNoteState | null => {
  try { return JSON.parse(fs.readFileSync(voiceNotePaths(paths).state, 'utf8')) as VoiceNoteState } catch { return null }
}
export const writeState = (paths: Pick<HubPaths, 'root'>, state: VoiceNoteState | null) =>
  state ? writeWhole(voiceNotePaths(paths).state, JSON.stringify(state)) : fs.rmSync(voiceNotePaths(paths).state, { force: true })
/** A job is at it, or about to. */
export const atWork = (state: VoiceNoteState): boolean => !state.failed && !state.done && (state.pid ? stillRuns(state as { pid: number; started: string | null }) : Date.now() - Date.parse(state.at) < 30_000)

/** `got`: how much of it is here, 0 to 1. */
export async function fetchRecogniser(paths: Pick<HubPaths, 'root'>, got: (share: number) => void = () => {}): Promise<void> {
  const at = voiceNotePaths(paths)
  const file = PROGRAMS[`${process.platform}-${process.arch}`]
  const { bavail, bsize } = fs.statfsSync(paths.root)
  const obstacle = voiceNoteObstacle(lackingBytes(paths) ? { free: bavail * bsize } : {})
  if (obstacle || !file) throw new Error(obstacle ?? 'It does not run on this kind of computer yet.')
  fs.mkdirSync(at.root, { recursive: true, mode: 0o700 })
  // An earlier version's.
  for (const name of fs.readdirSync(at.root)) if (![path.basename(at.folder), `${file.name}.part`, MODEL.name, `${MODEL.name}.part`].includes(name)) fs.rmSync(path.join(at.root, name), { recursive: true, force: true })
  // It reads what phones record, for this and for playing it.
  const sound = (await hasFfmpeg()) ? 0 : (ffmpegBytes(paths) ?? 0)
  const all = sound + file.bytes + MODEL.bytes
  await fetchFfmpeg(paths, (bytes) => got(bytes / all))
  if (!fs.existsSync(at.program)) {
    const archive = path.join(at.root, file.name)
    const part = path.join(at.root, 'unpacked')
    // Only what is the file named here is ever unpacked.
    await fetchFile(file, archive, (bytes) => got((sound + bytes) / all))
    fs.mkdirSync(part)
    // Windows has a tar of its own that reads zip; one of Git's, first in the PATH, does not.
    const tar = process.platform === 'win32' ? path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32\\tar.exe') : 'tar'
    await run(tar, ['-xf', archive, '-C', part], { timeout: 5 * 60_000 })
    await flushTree(part)
    fs.renameSync(path.join(part, fs.readdirSync(part)[0]!), at.folder)
    for (const gone of [part, archive]) fs.rmSync(gone, { recursive: true, force: true })
  }
  if (!fs.existsSync(at.model)) await fetchFile(MODEL, at.model, (bytes) => got((sound + file.bytes + bytes) / all))
  const trial = await startRecogniser({ program: at.program, model: at.model, dir: at.root })
  trial.stop()
  fs.writeFileSync(at.works, '')
}

/** `vocorum voice-notes setup --for-app <id>`, started by the hub. */
export async function setupJob(paths: HubPaths, id: string): Promise<void> {
  let percent = 0
  const say = (next: Partial<VoiceNoteState>) => {
    const state = readState(paths)
    if (state?.id !== id) {
      console.log('Another choice was made: this one ends.')
      process.exit(0)
    }
    const { pid: _, started: __, failed: ___, waits: ____, ...rest } = state
    writeState(paths, { ...rest, at: new Date().toISOString(), percent, ...next })
  }
  say(thisProcess())
  try {
    await fetchRecogniser(paths, (share) => {
      if (Math.floor(share * 98) <= percent) return
      percent = Math.floor(share * 98)
      say(thisProcess())
    })
    say({ done: true })
  } catch (error) {
    const waits = whyWaits(error)
    say({ failed: whyNot(error), ...(waits && { waits }) })
    throw error
  }
}

/** Its folder, what fetches it, and the choice. What runs of it ends with the hub, or is ended by it (voice-notes.ts). */
export function removeRecogniser(paths: Pick<HubPaths, 'root'>): boolean {
  const at = voiceNotePaths(paths)
  const state = readState(paths)
  writeState(paths, null)
  if (state?.pid && atWork(state)) try { process.kill(state.pid) } catch { /* it just ended */ }
  const there = fs.existsSync(at.root)
  fs.rmSync(at.root, { recursive: true, force: true, maxRetries: 5 })
  return there
}
