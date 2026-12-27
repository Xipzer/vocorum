// `vocorum talk setup|remove|status` (preview: Linux and Apple's chip, English): talk to any thread aloud, heard and spoken
// on this computer. Setup says what it costs and under which licences, then fetches the programs and
// models from their makers, each checked against the hash written here, makes the Talk bot and starts it as
// a service. Everything is in <hub folder>/talk; remove takes the service, the bot and that folder away.
// Two strengths: Light on the processor, and Best (talk-best.ts) on an NVIDIA card, with Light beside it.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import tls from 'node:tls'
import { promisify } from 'node:util'
import { readSecret, snowflake, type HubConfig, type HubPaths } from './config.ts'
import { npmCommand } from './kimaki-setup.ts'
import { machineTrust } from './machine-trust.ts'
import { noMoreBeside } from './memory-short.ts'
import { agentServiceState, launchdFile, launchdLabel, readEnv, runningPid, serviceManager, startAgent, stopAgent, systemdFile, xml } from './platform.ts'
import { BEST_BYTES, BEST_COST, BEST_DISK_GB, bestObstacle, card, fetchBest, hasBest, lacksOfBest } from './talk-best.ts'
import { CARD_VOICE_DISK_BYTES } from './talk-card.ts'
import { TALK_MACHINE } from './talk-post.ts'
import { FIRST_VOICE, isKokoro, VOICES, type TalkVoice } from './talk/voices.ts'
import { writeWhole } from './whole-file.ts'

const run = promisify(execFile)
const repo = path.resolve(import.meta.dirname, '..')

export type TalkStrength = 'best' | 'light'
type Fetched = { name: string; url: string; bytes: number; sha256: string }
const huggingface = (repository: string, revision: string, file: string) => `https://huggingface.co/${repository}/resolve/${revision}/${file}`

// To move on: a new url, its size and its sha256.
const ASR = ['csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25', '52056fdc070914a48dcd68b31b44d6a6f5b85902'] as const
const KOKORO = ['onnx-community/Kokoro-82M-v1.0-ONNX', '1939ad2a8e416c0acfeecc08a694d14ef25f2231'] as const
const styleOf = ({ id, sha256 }: TalkVoice): Fetched => ({ name: `kokoro-${id.replace('_', '-')}.bin`, url: huggingface(...KOKORO, `voices/${id}.bin`), bytes: 522_240, sha256 })
const MODELS = {
  encoder: { name: 'nemotron-encoder.onnx', url: huggingface(...ASR, 'encoder.int8.onnx'), bytes: 652_916_849, sha256: '7d932213491ad355c6e5576705dc3494731a52af87d7a1b954559340147909d8' },
  decoder: { name: 'nemotron-decoder.onnx', url: huggingface(...ASR, 'decoder.int8.onnx'), bytes: 7_257_753, sha256: '0be9702c2f427a2b6bb241d298e0d3836a558de1f5b9fd3018f1cce6e2b3fa98' },
  joiner: { name: 'nemotron-joiner.onnx', url: huggingface(...ASR, 'joiner.int8.onnx'), bytes: 1_735_862, sha256: 'a35eac38a22ebceb04d230ed7afe0d68f446ba6914a036b97f14fece95967e23' },
  tokens: { name: 'nemotron-tokens.txt', url: huggingface(...ASR, 'tokens.txt'), bytes: 8_952, sha256: 'dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff' },
  voice: { name: 'kokoro-82m.onnx', url: huggingface(...KOKORO, 'onnx/model.onnx'), bytes: 325_532_232, sha256: '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb' },
  sounds: { name: 'kokoro-sounds.json', url: huggingface(...KOKORO, 'tokenizer.json'), bytes: 3_497, sha256: '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34' },
  style: styleOf(VOICES[0]),
  turn: { name: 'smart-turn-3.2.onnx', url: huggingface('pipecat-ai/smart-turn-v3', 'f766f81d3cfdf7737ac64aad813d91bbfd56bf93', 'smart-turn-v3.2-cpu.onnx'), bytes: 8_679_182, sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f' },
  vad: { name: 'silero-vad.onnx', url: huggingface('onnx-community/silero-vad', 'e71cae966052b992a7eca6b17738916ce0eca4ec', 'onnx/model.onnx'), bytes: 2_243_022, sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808' },
} satisfies Record<string, Fetched>

/** Measured on Linux x64. */
export const COST = { downloadGb: 1.1, diskGb: 1.1, memoryGb: 2.5 }
const PACKAGES = path.join(repo, 'src/talk-programs')

const LICENCES = [
  ['Hearing', 'NVIDIA Nemotron Speech Streaming en 0.6b, as the sherpa-onnx project packs it', 'NVIDIA Open Model License', 'https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b'],
  ['Voice', `Kokoro 82M by hexgrad, with its voices ${VOICES.map((v) => (v.id === FIRST_VOICE ? `${v.id} (called ${v.name} here)` : v.id)).join(', ')}`, 'Apache 2.0', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX'],
  ['Voice, letters to sounds', 'phonemizer, with eSpeak NG in it', 'Apache 2.0, and GPL 3 for eSpeak NG', 'https://github.com/espeak-ng/espeak-ng/blob/master/COPYING'],
  ['End of a turn', 'Smart Turn 3.2', 'BSD 2-Clause', 'https://huggingface.co/pipecat-ai/smart-turn-v3'],
  ['Pauses', 'Silero VAD', 'MIT', 'https://github.com/snakers4/silero-vad/blob/master/LICENSE'],
  ['Runs the models', 'ONNX Runtime', 'MIT', 'https://github.com/microsoft/onnxruntime/blob/main/LICENSE'],
  ['Joins the call', 'discord.js and @discordjs/voice', 'Apache 2.0', 'https://github.com/discordjs/discord.js/blob/main/LICENSE'],
] as const

const BEST_LICENCES = [
  ['Runs the hearing of Best', 'NVIDIA NeMo-Speech.cpp, with parts of NVIDIA CUDA in it', 'Apache 2.0, and the NVIDIA CUDA licence', 'https://github.com/NVIDIA/NeMo-Speech.cpp'],
  ['Runs the voice of Best', 'ONNX Runtime for NVIDIA cards', 'MIT', 'https://github.com/microsoft/onnxruntime/blob/main/LICENSE'],
  ['and that runs on', 'NVIDIA CUDA: its runtime, cuBLAS and cuRAND', 'NVIDIA CUDA licence', 'https://docs.nvidia.com/cuda/eula/index.html'],
  ['and on', 'NVIDIA cuDNN', 'NVIDIA licence for software development kits', 'https://pypi.org/project/nvidia-cudnn-cu13/'],
] as const

export function talkPaths(paths: HubPaths) {
  const root = path.join(paths.root, 'talk')
  return {
    root,
    env: path.join(root, 'talk.env'),
    log: path.join(root, 'talk.log'),
    pid: path.join(root, 'talk.pid'),
    ready: path.join(root, 'ready'),
    /** Its process, from its start until it ends by itself: left behind, it was killed. */
    runs: path.join(root, 'runs'),
    /** How fast this computer speaks (Speed), measured the first time after a setup. */
    speed: path.join(root, 'speed.json'),
    /** Best was chosen (its name is in it). */
    strength: path.join(root, 'strength'),
    /** The voice that was chosen, by its id. */
    voice: path.join(root, 'voice'),
    /** Light stands in for Best since it started, and why. */
    standIn: path.join(root, 'stand-in'),
    best: path.join(root, 'best'),
    models: path.join(root, 'models'),
    programs: path.join(root, 'programs'),
    voiceSource: path.join(PACKAGES, 'voice.mjs'),
  }
}
type TalkPaths = ReturnType<typeof talkPaths>
export const files = (at: TalkPaths) => Object.fromEntries(Object.entries(MODELS).map(([key, m]) => [key, path.join(at.models, m.name)])) as Record<keyof typeof MODELS, string>

const same = (a: string, b: string) => fs.existsSync(a) && fs.readFileSync(a).equals(fs.readFileSync(b))
const hasPackages = (at: TalkPaths, wanted = PACKAGES) => same(path.join(at.programs, 'package-lock.json'), path.join(wanted, 'package-lock.json')) && fs.existsSync(path.join(at.programs, 'node_modules/onnxruntime-node'))
const hasModel = (at: Pick<TalkPaths, 'models'>, m: Fetched) => fs.statSync(path.join(at.models, m.name), { throwIfNoEntry: false })?.size === m.bytes

const hasOwnVoice = (at: Pick<TalkPaths, 'env'>) => !!readEnv(at.env)['VOCORUM_TALK_VOICE']
export const strengthOf = (at: Pick<TalkPaths, 'strength'>): TalkStrength => (fs.existsSync(at.strength) ? 'best' : 'light')

// --- the voice. What is not here of the others is 0.5 MB each: it comes with a setup or with the choice, and Talk runs
// without it.

/** The one that was chosen, or null. */
export function chosenVoice(at: Pick<TalkPaths, 'voice' | 'models'>): string | null {
  const id = fs.existsSync(at.voice) ? fs.readFileSync(at.voice, 'utf8').trim() : ''
  const voice = VOICES.find((v) => v.id === id)
  return voice && hasModel(at, styleOf(voice)) ? id : null
}
export async function chooseVoice(at: TalkPaths, voice: TalkVoice) {
  const style = styleOf(voice)
  if (!hasModel(at, style)) await fetchFile(style, path.join(at.models, style.name), undefined, 2)
  writeWhole(at.voice, `${voice.id}\n`)
}
/** The voice he hears, which a choice changes; null where his own voice server has voices of another kind. */
export function voiceNow(at: TalkPaths): string | null {
  const own = readEnv(at.env)['VOCORUM_TALK_VOICE']
  const its = own ? URL.parse(own)?.searchParams.get('voice') : FIRST_VOICE
  return isKokoro(its) ? (chosenVoice(at) ?? its!) : null
}

const PACKAGES_BYTES = 120e6
/** Bytes that are still to come. */
export function lacking(at: TalkPaths, strength: TalkStrength): number {
  const light = Object.values(MODELS).reduce((sum, m) => sum + (hasModel(at, m) ? 0 : m.bytes), hasPackages(at) ? 0 : PACKAGES_BYTES)
  return strength === 'best' ? light + lacksOfBest(at.best, hasOwnVoice(at)) : light
}

/** The room there is for it: what came of a download that broke off is room it has already. */
export function roomFor(paths: HubPaths, at: TalkPaths): number {
  const { bavail, bsize } = fs.statfsSync(paths.root)
  let came = 0
  for (const dir of [at.models, at.best]) if (fs.existsSync(dir)) for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile() && entry.name.endsWith('.part')) came += fs.statSync(path.join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.size ?? 0
  return bavail * bsize + came
}

/** Why the service cannot run, or null. `wanted`: where another version than this one names its packages. */
export function talkReadiness(paths: HubPaths, wanted?: string): string | null {
  const at = talkPaths(paths)
  if (!readEnv(at.env)['TALK_BOT_TOKEN']) return 'Talk is not set up here. Run: vocorum talk setup'
  if (!hasPackages(at, wanted) || !Object.values(MODELS).every((m) => hasModel(at, m))) return 'Some of what talk runs on is missing or from an older version. Run: vocorum talk setup'
  return null
}

/** It was killed since this computer started: nothing else says so, as the one that is killed cannot. */
export function talkKilled(at: Pick<TalkPaths, 'runs'>, booted = Date.now() - os.uptime() * 1000): string | null {
  const left = fs.statSync(at.runs, { throwIfNoEntry: false })
  if (!left || left.mtimeMs < booted || runningPid(at.runs) !== null) return null
  return `Talk was stopped from outside while it ran. Most often that is the system when the memory runs out: Talk needs about ${COST.memoryGb} GB for itself. Close something else, or turn Talk off.`
}

/** Making one sentence while it also listens: how long it took, and how long that sentence sounds, in seconds; and how
 *  long after the end of that sentence it had heard it, null when it did not understand it. */
export type Speed = { made: number; sounds: number; behind: number | null }

/** What a slow computer means for him, or null. */
export function talkSlow({ made, sounds, behind }: Speed): string | null {
  if (behind === null) return 'This computer is too slow for Talk: in a trial it did not understand what was said. You can use it all the same, but much will be missing.'
  if (behind > 2) return `This computer is slow for Talk: it hears you about ${Math.round(behind)} seconds late. You can use it all the same.`
  const late = `the first words of an answer come after about ${Math.max(2, Math.round(made))} seconds`
  if (made > sounds * 0.9) return `This computer is slow for Talk: ${late}, and there are breaks between its sentences. You can use it all the same.`
  if (made > 3) return `This computer is a little slow for Talk: ${late}.`
  return null
}

export const standsIn = (at: TalkPaths) => (strengthOf(at) === 'best' && fs.existsSync(at.standIn) ? 'Best does not work on this computer now, so Light runs in its place. Talk tries Best again after your next talk.' : null)
export const runsBest = (at: TalkPaths) => strengthOf(at) === 'best' && fs.existsSync(at.ready) && !fs.existsSync(at.standIn)
export function roomForBest(at: TalkPaths, free: number): string | null {
  // A Best that is here runs without what its voice needs on the card, whose download asks for its own room.
  if (hasBest(at.best) && (lacksOfBest(at.best, hasOwnVoice(at)) === 0 || runsBest(at) || free > CARD_VOICE_DISK_BYTES)) return null
  return free > (lacking(at, 'light') ? COST.diskGb : 0) * 1e9 + (BEST_COST.diskGb + 1) * 1e9 ? null : `Best needs ${BEST_COST.diskGb} GB of disk more than Light, and some room to unpack. ${(free / 1e9).toFixed(1)} GB are free.`
}

function measured(at: TalkPaths): string | null {
  try {
    return talkSlow(JSON.parse(fs.readFileSync(at.speed, 'utf8')) as Speed)
  } catch {
    return null
  }
}

/** What is in the way on this computer, in words a person can act on. */
export function talkObstacles({ platform = process.platform, arch = process.arch, node = process.versions.node, trustsCerts = typeof tls.setDefaultCACertificates === 'function', glibc = glibcVersion(), cpu = cpuFlags(), memory = os.totalmem(), release = os.release(), chip = os.cpus()[0]?.model ?? '', free, lacks = COST.diskGb * 1e9 }: { platform?: string; arch?: string; node?: string; trustsCerts?: boolean; glibc?: string | null; cpu?: string | null; memory?: number; release?: string; chip?: string; free?: number; lacks?: number } = {}): string[] {
  const mac = platform === 'darwin' && arch === 'arm64'
  if (platform === 'darwin' && !mac && chip.startsWith('Apple')) return ["Talk needs the Node.js made for Apple's chip. This one is made for Intel, and the Mac only translates it. Install the arm64 one from https://nodejs.org, then run this again."]
  if (!mac && (platform !== 'linux' || arch !== 'x64')) return ["Talk is a preview for Linux on a 64-bit Intel or AMD computer, and for a Mac with Apple's own chip (M1 or later). This one cannot run it yet; your phone, tablet and other devices can use it with a hub on one of those."]
  const out: string[] = []
  // Darwin 23 is macOS 14: ONNX Runtime is built for that.
  if (mac && parseInt(release) < 23) out.push('Talk needs macOS 14 or later.')
  if (!trustsCerts) out.push(`Talk needs a newer Node.js: 22.19 or later, or 24.5 or later. This one is ${node}. The rest of Vocorum runs on it as it is. Install a newer one from https://nodejs.org, then run this again.`)
  const [major = 0, minor = 0] = (glibc ?? '0').split('.').map(Number)
  if (!mac && (major < 2 || (major === 2 && minor < 28))) out.push(glibc ? `Talk needs a Linux from about 2019 or later (glibc 2.28, as in Debian 10 or Ubuntu 20.04). This one has glibc ${glibc}.` : 'Talk needs a Linux with glibc, such as Ubuntu, Debian or Fedora. This one (Alpine, perhaps) has another C library.')
  if (cpu !== null && !cpu.includes('avx2')) out.push('Talk needs a processor from about 2013 or later (with AVX2) to listen in time. This one is older, or a virtual machine hides it.')
  if (memory < 3.5 * 1024 ** 3) out.push(`Talk needs about ${COST.memoryGb} GB of memory for itself. This computer has ${(memory / 1024 ** 3).toFixed(1)} GB in all.`)
  if (free !== undefined && free < lacks + 1e9) out.push(`Talk needs ${(lacks / 1e9 + 1).toFixed(1)} GB free on the disk of the hub's computer. ${(free / 1e9).toFixed(1)} GB are free.`)
  return out
}

function glibcVersion(): string | null {
  // Else the report asks the computer's DNS server who has the address of each connected device, one after the other, and the hub stands still meanwhile.
  Object.assign(process.report, { excludeNetwork: true })
  return (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime ?? null
}
function cpuFlags(): string | null {
  try {
    return /^flags\s*:(.*)$/m.exec(fs.readFileSync('/proc/cpuinfo', 'utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

export const talkTerms = (strength: TalkStrength = 'light') => `Talk to a thread aloud (preview: Linux and Mac, English)

You speak, your words are posted to the thread as your own message, and the agent's answer is read to
you. Hearing and voice run on this computer: no speech service is used. The agent's AI provider gets your
words, as it gets typed ones.

What it costs
${strength === 'best' ? `  Download   about ${(COST.downloadGb + BEST_BYTES / 1e9).toFixed(1)} GB
  Disk       about ${(COST.diskGb + BEST_DISK_GB).toFixed(1)} GB
  Memory     about ${BEST_COST.cardGb} GB on the NVIDIA graphics card and ${BEST_COST.memoryGb} GB of the computer's while you talk. After a while without a talk it is given back
  When the card cannot do it, the processor takes over, as in Light: about one core while you talk.` : `  Download   about ${COST.downloadGb} GB
  Disk       about ${COST.diskGb} GB
  Memory     about ${COST.memoryGb} GB while you talk. After a while without a talk it is given back
  Processor  about one core while you talk, next to nothing otherwise. No graphics card needed.
  With less than two free cores the answers come late and in pieces; setup tries it and says so.`}

What it fetches, each from its maker. By going on you accept their licences:
${[...LICENCES, ...(strength === 'best' ? BEST_LICENCES : [])].map(([what, name, licence, link]) => `  ${what}: ${name}\n    ${licence}: ${link}`).join('\n')}

It makes a bot called Talk, the only one that may post what you say in a talk, and only while you are in it.
Take it all away again with: vocorum talk remove
`

// --- fetching

async function sha256Of(file: string): Promise<crypto.Hash> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk as Buffer)
  return hash
}

/** Fetches a file and gives it its name only once it is whole and is the one named here. Broken off, it
 *  goes on where it stopped. */
export async function fetchFile(file: Fetched, to: string, got: (bytes: number) => void = () => {}, tries = 4, taken?: AbortSignal): Promise<void> {
  const part = `${to}.part`
  fs.mkdirSync(path.dirname(to), { recursive: true })
  for (let left = tries; ; left--) {
    try {
      let have = fs.statSync(part, { throwIfNoEntry: false })?.size ?? 0
      let hash = have ? await sha256Of(part) : crypto.createHash('sha256')
      if (have < file.bytes) {
        // Each piece has a minute to come: a connection that hangs is tried again.
        const stop = new AbortController()
        let late = setTimeout(() => stop.abort(new Error('no answer for a minute')), 60_000)
        try {
          const response = await fetch(file.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: taken ? AbortSignal.any([stop.signal, taken]) : stop.signal })
          if (!response.ok || !response.body) throw new Error(`${new URL(file.url).host} answered ${response.status}`)
          if (have && response.status !== 206) {
            have = 0
            hash = crypto.createHash('sha256')
          }
          const out = await fs.promises.open(part, have ? 'a' : 'w', 0o600)
          try {
            for await (const chunk of Readable.fromWeb(response.body as import('node:stream/web').ReadableStream) as AsyncIterable<Buffer>) {
              clearTimeout(late)
              late = setTimeout(() => stop.abort(new Error('no answer for a minute')), 60_000)
              if ((have += chunk.length) > file.bytes) break // Never more than was said: it is not the file.
              await out.appendFile(chunk)
              hash.update(chunk)
              got(have)
            }
            await out.sync()
          } finally {
            await out.close()
          }
        } finally {
          clearTimeout(late)
        }
      }
      if (have !== file.bytes || hash.digest('hex') !== file.sha256) {
        fs.rmSync(part, { force: true })
        throw new Error('it is not the file it should be')
      }
      return fs.renameSync(part, to)
    } catch (error) {
      if (taken?.aborted) throw taken.reason
      if (left <= 1) throw new Error(`${file.name} could not be downloaded: ${(error as Error).message}. Try again: it goes on where it stopped.`, { cause: error })
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
}

async function fetchPackages(at: TalkPaths) {
  const dir = `${at.programs}.part`
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  for (const file of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(PACKAGES, file), path.join(dir, file))
  const [cmd, args] = npmCommand()
  await run(cmd, [...args, 'ci', '--ignore-scripts', '--no-fund', '--no-audit', '--cache', path.join(dir, 'download')], { cwd: dir, timeout: 15 * 60_000, maxBuffer: 16 << 20 })
  fs.rmSync(path.join(dir, 'download'), { recursive: true, force: true })
  // ONNX Runtime comes with its libraries for every kind of computer: 250 MB of them for others.
  const libraries = path.join(dir, 'node_modules/onnxruntime-node/bin')
  for (const api of fs.readdirSync(libraries)) for (const system of fs.readdirSync(path.join(libraries, api))) for (const arch of fs.readdirSync(path.join(libraries, api, system))) {
    if (system !== process.platform || arch !== process.arch) fs.rmSync(path.join(libraries, api, system, arch), { recursive: true })
  }
  fs.rmSync(at.programs, { recursive: true, force: true })
  fs.renameSync(dir, at.programs)
}

// --- the bot

const reload = (config: HubConfig, paths: HubPaths) =>
  fetch(`http://127.0.0.1:${config.port}/admin/reload`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false)

async function withStore<T>(paths: HubPaths, fn: (store: import('./store.ts').HubStore) => Promise<T>): Promise<T> {
  const { outsideStore } = await import('./store.ts')
  const store = outsideStore(paths)
  await store.migrate()
  try {
    return await fn(store)
  } finally {
    store.close()
  }
}

const OTHER_BOT = 'This hub already has a Talk bot that this command did not set up, or a backup brought it back without its key. To put this one in its place: vocorum talk setup --replace'

/** A Talk bot that this program did not set up. */
export const hasOwnBot = async (paths: HubPaths, store: Pick<import('./store.ts').HubStore, 'listBots'>) => !readEnv(talkPaths(paths).env)['TALK_BOT_TOKEN'] && (await store.listBots()).some((b) => b.machine === TALK_MACHINE && !b.revokedAt)

async function checkBot(paths: HubPaths, replace: boolean) {
  if (!replace && (await withStore(paths, (store) => hasOwnBot(paths, store)))) throw new Error(OTHER_BOT)
}

export async function makeBot(config: HubConfig, paths: HubPaths, replace: boolean) {
  const at = talkPaths(paths)
  await withStore(paths, async (store) => {
    await store.ensureGuild(config.guildId, config.guildName)
    // Every server but the private Admin one and those kept for a machine the hub trusts only in part.
    const kept = new Set([...(await store.botGuilds())].filter(([machine]) => machineTrust(config, machine) === 'semi').flatMap(([, ids]) => ids))
    const guilds = (await store.listGuilds()).map((g) => g.id).filter((id) => id !== config.adminGuildId && !kept.has(id))
    const [clientId] = (readEnv(at.env)['TALK_BOT_TOKEN'] ?? '').split(':')
    const now = (await store.listBots()).find((b) => b.machine === TALK_MACHINE && !b.revokedAt)
    if (now && now.clientId === clientId) await store.setBotGuilds(TALK_MACHINE, guilds)
    else {
      if (now && !replace) throw new Error(OTHER_BOT)
      if (now) await store.revokeBot(TALK_MACHINE)
      const made = await store.addBot(TALK_MACHINE, guilds)
      const his = Object.entries(readEnv(at.env)).filter(([name]) => name.startsWith('VOCORUM_TALK_'))
      writeWhole(at.env, `# The key of this hub's Talk bot. Keep it to yourself.\nTALK_BOT_TOKEN=${made.clientId}:${made.secret}\n${his.map(([name, value]) => `${name}=${value}\n`).join('')}`)
      fs.chmodSync(at.env, 0o600)
    }
    await store.setBotUser(TALK_MACHINE, 'Talk', snowflake)
  })
  if (!(await reload(config, paths))) throw new Error('The hub is not running. Start it (vocorum restart), then run this again.')
}

async function serviceOf(paths: HubPaths) {
  const at = talkPaths(paths)
  const { serviceName } = await import('./setup.ts')
  const hub = serviceName(paths)
  const bundle = path.join(repo, 'dist/hub.mjs')
  const command = fs.existsSync(bundle) ? [process.execPath, bundle] : [process.execPath, path.join(repo, 'bin/vocorum.js')]
  // Not <hub>-talk: a Talk bot of the owner's own may run under that name.
  return { name: `${hub}-talk-preview`, description: 'Talk to a thread on Vocorum', after: hub, command: [...command, 'talk', 'run'], envFile: at.env, env: { PATH: process.env['PATH'] ?? '', VOCORUM_DIR: paths.root }, cwd: at.root, log: at.log, pid: at.pid, port: 0 }
}

// --- the commands

/** `got`: how much of the download is here, 0 to 1. */
export async function talkSetup(config: HubConfig, paths: HubPaths, { agree, strength = strengthOf(talkPaths(paths)), replace = false, service = true, say, got = () => {} }: { agree: (terms: string) => Promise<boolean>; strength?: TalkStrength; replace?: boolean; service?: boolean; say: (line: string) => void; got?: (share: number) => void }): Promise<{ service: string; slow: string | null } | null> {
  const at = talkPaths(paths)
  // What is there already needs no room.
  const free = roomFor(paths, at), lacks = lacking(at, 'light')
  const obstacles = talkObstacles(lacks ? { free, lacks } : {})
  if (strength === 'best') obstacles.push(...[bestObstacle(await card(), runsBest(at)), roomForBest(at, free)].filter((o) => o !== null))
  if (obstacles.length) throw new Error(obstacles.join('\n'))
  await checkBot(paths, replace)
  if (!(await reload(config, paths))) throw new Error('The hub is not running. Start it (vocorum restart), then run this again.')
  if (!(await agree(talkTerms(strength)))) return null

  fs.mkdirSync(at.root, { recursive: true, mode: 0o700 })
  const all = lacking(at, strength) || 1
  let here = 0
  if (!hasPackages(at)) {
    say('Getting the programs it runs on (about 120 MB)')
    await fetchPackages(at)
    got((here += PACKAGES_BYTES) / all)
  }
  for (const m of Object.values(MODELS)) {
    if (hasModel(at, m)) continue
    say(`Getting ${m.name} (${m.bytes < 1e6 ? 'small' : `${Math.round(m.bytes / 1e6)} MB`})`)
    let told = 0
    await fetchFile(m, path.join(at.models, m.name), (bytes) => {
      got((here + bytes) / all)
      const tenth = Math.floor((bytes / m.bytes) * 10)
      if (m.bytes > 1e8 && tenth > told && tenth < 10) say(`  ${(told = tenth) * 10}%`)
    })
    here += m.bytes
  }
  const best = strength === 'best' ? lacksOfBest(at.best, hasOwnVoice(at)) : 0
  if (best) {
    say(`Getting what runs on the graphics card (${(best / 1e9).toFixed(1)} GB)`)
    let told = 0
    await fetchBest(at.best, fetchFile, (bytes) => {
      got((here + bytes) / all)
      const tenth = Math.floor((bytes / best) * 10)
      if (tenth > told && tenth < 10) say(`  ${(told = tenth) * 10}%`)
    }, hasOwnVoice(at))
  }
  const styles = VOICES.map(styleOf)
  try {
    for (const style of styles) if (!hasModel(at, style)) await fetchFile(style, path.join(at.models, style.name))
  } catch (error) {
    say(`${(error as Error).message} Talk runs without it.`)
  }
  // Models of an earlier version.
  const wanted = new Set<string>([...Object.values(MODELS), ...styles].map((m) => m.name))
  for (const name of fs.readdirSync(at.models)) if (!wanted.has(name)) fs.rmSync(path.join(at.models, name))

  await makeBot(config, paths, replace)
  const talk = await serviceOf(paths)
  await stopAgent(talk)
  fs.rmSync(at.ready, { force: true })
  fs.rmSync(at.speed, { force: true })
  if (strength === 'best') fs.writeFileSync(at.strength, 'best\n')
  else for (const gone of [at.strength, at.standIn, at.best]) fs.rmSync(gone, { recursive: true, force: true })
  say('Starting it, and trying how fast this computer speaks')
  const where = await startAgent(talk, at.root, { service })
  for (let i = 0; !fs.existsSync(at.ready); i++) {
    if (i === 360) throw new Error(talkKilled(at) ?? `Talk was started but is not ready after 3 minutes. What it says is in ${at.log}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return { service: where, slow: standsIn(at) ?? measured(at) }
}

/** Stops it and takes its service away; its folder stays. */
export async function talkStop(paths: HubPaths): Promise<string[]> {
  const at = talkPaths(paths)
  const talk = await serviceOf(paths)
  const done: string[] = []
  await stopAgent(talk)
  const unit = systemdFile(talk.name)
  if (fs.existsSync(unit) && fs.readFileSync(unit, 'utf8').includes(`EnvironmentFile=${at.env}\n`)) {
    await run('systemctl', ['--user', 'disable', talk.name]).catch(() => {})
    fs.rmSync(unit)
    noMoreBeside(talk.name)
    await run('systemctl', ['--user', 'daemon-reload']).catch(() => {})
    done.push(`The service ${talk.name} is stopped and removed`)
  }
  const agent = launchdFile(talk.name)
  if (process.platform === 'darwin' && fs.existsSync(agent) && fs.readFileSync(agent, 'utf8').includes(`<string>${xml(at.log)}</string>`)) {
    fs.rmSync(agent)
    done.push(`The service ${launchdLabel(talk.name)} is stopped and removed`)
  }
  return done
}

export async function talkRemove(config: HubConfig | null, paths: HubPaths): Promise<string[]> {
  const at = talkPaths(paths)
  // One that waits to be fetched goes too, or it would come by itself.
  fs.rmSync(path.join(paths.root, 'talk-setup.json'), { force: true })
  // Only what this command set up: a Talk bot from elsewhere is left alone.
  if (!fs.existsSync(at.root)) return []
  const done = await talkStop(paths)
  const [clientId] = (readEnv(at.env)['TALK_BOT_TOKEN'] ?? '').split(':')
  const revoked = clientId && config && (await withStore(paths, async (store) => {
    const mine = (await store.listBots()).some((b) => b.machine === TALK_MACHINE && b.clientId === clientId && !b.revokedAt)
    return mine && (await store.revokeBot(TALK_MACHINE))
  }))
  if (revoked) {
    await reload(config, paths)
    done.push('The Talk bot is signed out for good: its key opens nothing any more')
  }
  fs.rmSync(at.root, { recursive: true, force: true, maxRetries: 5 })
  done.push(`${at.root} is deleted, with the programs and models in it`)
  return done
}

export async function talkStatus(paths: HubPaths): Promise<{ strength: TalkStrength; set_up: boolean; has_key: boolean; running: boolean; ready: boolean; problem: string | null; slow: string | null; log: string }> {
  const at = talkPaths(paths)
  const talk = await serviceOf(paths)
  const lacks = talkReadiness(paths)
  const problem = lacks ?? talkKilled(at)
  const running = runningPid(at.pid) !== null || ((await serviceManager()) === 'systemd' ? await run('systemctl', ['--user', 'is-active', talk.name]).then(() => true, () => false) : (await agentServiceState(talk.name)) === 'running')
  return { strength: strengthOf(at), set_up: lacks === null, has_key: !!readEnv(at.env)['TALK_BOT_TOKEN'], running, ready: running && fs.existsSync(at.ready), problem, slow: standsIn(at) ?? measured(at), log: at.log }
}
