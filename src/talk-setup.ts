// `vocorum talk setup|remove|status` (preview: Linux, English): talk to any thread aloud, heard and spoken
// on this computer. Setup says what it costs and under which licences, then fetches the programs and
// models from their makers, each checked against the hash written here, makes the Talk bot and starts it as
// a service. Everything is in <hub folder>/talk; remove takes the service, the bot and that folder away.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { promisify } from 'node:util'
import { readSecret, snowflake, type HubConfig, type HubPaths } from './config.ts'
import { npmCommand } from './kimaki-setup.ts'
import { machineTrust } from './machine-trust.ts'
import { agentServiceState, readEnv, runningPid, serviceManager, startAgent, stopAgent, systemdFile } from './platform.ts'
import { TALK_MACHINE } from './talk-post.ts'
import { writeWhole } from './whole-file.ts'

const run = promisify(execFile)
const repo = path.resolve(import.meta.dirname, '..')

type Fetched = { name: string; url: string; bytes: number; sha256: string }
const huggingface = (repository: string, revision: string, file: string) => `https://huggingface.co/${repository}/resolve/${revision}/${file}`

// To move on: a new url, its size and its sha256.
const ASR = ['csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25', '52056fdc070914a48dcd68b31b44d6a6f5b85902'] as const
const KOKORO = ['onnx-community/Kokoro-82M-v1.0-ONNX', '1939ad2a8e416c0acfeecc08a694d14ef25f2231'] as const
const MODELS = {
  encoder: { name: 'nemotron-encoder.onnx', url: huggingface(...ASR, 'encoder.int8.onnx'), bytes: 652_916_849, sha256: '7d932213491ad355c6e5576705dc3494731a52af87d7a1b954559340147909d8' },
  decoder: { name: 'nemotron-decoder.onnx', url: huggingface(...ASR, 'decoder.int8.onnx'), bytes: 7_257_753, sha256: '0be9702c2f427a2b6bb241d298e0d3836a558de1f5b9fd3018f1cce6e2b3fa98' },
  joiner: { name: 'nemotron-joiner.onnx', url: huggingface(...ASR, 'joiner.int8.onnx'), bytes: 1_735_862, sha256: 'a35eac38a22ebceb04d230ed7afe0d68f446ba6914a036b97f14fece95967e23' },
  tokens: { name: 'nemotron-tokens.txt', url: huggingface(...ASR, 'tokens.txt'), bytes: 8_952, sha256: 'dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff' },
  voice: { name: 'kokoro-82m.onnx', url: huggingface(...KOKORO, 'onnx/model.onnx'), bytes: 325_532_232, sha256: '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb' },
  sounds: { name: 'kokoro-sounds.json', url: huggingface(...KOKORO, 'tokenizer.json'), bytes: 3_497, sha256: '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34' },
  style: { name: 'kokoro-af-heart.bin', url: huggingface(...KOKORO, 'voices/af_heart.bin'), bytes: 522_240, sha256: 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b' },
  turn: { name: 'smart-turn-3.2.onnx', url: huggingface('pipecat-ai/smart-turn-v3', 'f766f81d3cfdf7737ac64aad813d91bbfd56bf93', 'smart-turn-v3.2-cpu.onnx'), bytes: 8_679_182, sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f' },
  vad: { name: 'silero-vad.onnx', url: huggingface('onnx-community/silero-vad', 'e71cae966052b992a7eca6b17738916ce0eca4ec', 'onnx/model.onnx'), bytes: 2_243_022, sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808' },
} satisfies Record<string, Fetched>

/** Measured on Linux x64. */
const COST = { downloadGb: 1.1, diskGb: 1.1, memoryGb: 2.5 }
const PACKAGES = path.join(repo, 'src/talk-programs')

const LICENCES = [
  ['Hearing', 'NVIDIA Nemotron Speech Streaming en 0.6b, as the sherpa-onnx project packs it', 'NVIDIA Open Model License', 'https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b'],
  ['Voice', 'Kokoro 82M', 'Apache 2.0', 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX'],
  ['Voice, letters to sounds', 'phonemizer, with eSpeak NG in it', 'Apache 2.0, and GPL 3 for eSpeak NG', 'https://github.com/espeak-ng/espeak-ng/blob/master/COPYING'],
  ['End of a turn', 'Smart Turn 3.2', 'BSD 2-Clause', 'https://huggingface.co/pipecat-ai/smart-turn-v3'],
  ['Pauses', 'Silero VAD', 'MIT', 'https://github.com/snakers4/silero-vad/blob/master/LICENSE'],
  ['Runs the models', 'ONNX Runtime', 'MIT', 'https://github.com/microsoft/onnxruntime/blob/main/LICENSE'],
  ['Joins the call', 'discord.js and @discordjs/voice', 'Apache 2.0', 'https://github.com/discordjs/discord.js/blob/main/LICENSE'],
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
    models: path.join(root, 'models'),
    programs: path.join(root, 'programs'),
    voiceSource: path.join(PACKAGES, 'voice.mjs'),
  }
}
type TalkPaths = ReturnType<typeof talkPaths>
export const files = (at: TalkPaths) => Object.fromEntries(Object.entries(MODELS).map(([key, m]) => [key, path.join(at.models, m.name)])) as Record<keyof typeof MODELS, string>

const same = (a: string, b: string) => fs.existsSync(a) && fs.readFileSync(a).equals(fs.readFileSync(b))
const hasPackages = (at: TalkPaths) => same(path.join(at.programs, 'package-lock.json'), path.join(PACKAGES, 'package-lock.json')) && fs.existsSync(path.join(at.programs, 'node_modules/onnxruntime-node'))
const hasModel = (at: TalkPaths, m: Fetched) => fs.statSync(path.join(at.models, m.name), { throwIfNoEntry: false })?.size === m.bytes

/** Why the service cannot run, or null. */
export function talkReadiness(paths: HubPaths): string | null {
  const at = talkPaths(paths)
  if (!readEnv(at.env)['TALK_BOT_TOKEN']) return 'Talk is not set up here. Run: vocorum talk setup'
  if (!hasPackages(at) || !Object.values(MODELS).every((m) => hasModel(at, m))) return 'Some of what talk runs on is missing or from an older version. Run: vocorum talk setup'
  return null
}

/** It was killed since this computer started: nothing else says so, as the one that is killed cannot. */
export function talkKilled(at: Pick<TalkPaths, 'runs'>, booted = Date.now() - os.uptime() * 1000): string | null {
  const left = fs.statSync(at.runs, { throwIfNoEntry: false })
  if (!left || left.mtimeMs < booted || runningPid(at.runs) !== null) return null
  return `Talk was stopped from outside while it ran. Most often that is Linux when the memory runs out: Talk needs about ${COST.memoryGb} GB for itself. Close something else, or turn Talk off: vocorum talk remove`
}

/** Making one sentence while it also listens: how long it took, and how long that sentence sounds, in seconds. */
export type Speed = { made: number; sounds: number }

/** What a slow computer means for him, or null. */
export function talkSlow({ made, sounds }: Speed): string | null {
  const late = `the first words of an answer come after about ${Math.max(2, Math.round(made))} seconds`
  if (made > sounds * 0.9) return `This computer is slow for Talk: ${late}, and there are breaks between its sentences. You can use it all the same.`
  if (made > 3) return `This computer is a little slow for Talk: ${late}.`
  return null
}

function measured(at: TalkPaths): string | null {
  try {
    return talkSlow(JSON.parse(fs.readFileSync(at.speed, 'utf8')) as Speed)
  } catch {
    return null
  }
}

/** What is in the way on this computer, in words a person can act on. */
export function talkObstacles({ platform = process.platform, arch = process.arch, node = process.versions.node, trustsCerts = typeof tls.setDefaultCACertificates === 'function', glibc = glibcVersion(), cpu = cpuFlags(), memory = os.totalmem(), free }: { platform?: string; arch?: string; node?: string; trustsCerts?: boolean; glibc?: string | null; cpu?: string | null; memory?: number; free?: number } = {}): string[] {
  if (platform !== 'linux' || arch !== 'x64') return ['Talk is a preview for Linux on a 64-bit Intel or AMD computer. A Mac or Windows computer cannot run it yet; your phone, tablet and other devices can use it with a hub on Linux.']
  const out: string[] = []
  if (!trustsCerts) out.push(`Talk needs a newer Node.js: 22.19 or later, or 24.5 or later. This one is ${node}. The rest of Vocorum runs on it as it is. Install a newer one from https://nodejs.org, then run this again.`)
  const [major = 0, minor = 0] = (glibc ?? '0').split('.').map(Number)
  if (major < 2 || (major === 2 && minor < 28)) out.push(glibc ? `Talk needs a Linux from about 2019 or later (glibc 2.28, as in Debian 10 or Ubuntu 20.04). This one has glibc ${glibc}.` : 'Talk needs a Linux with glibc, such as Ubuntu, Debian or Fedora. This one (Alpine, perhaps) has another C library.')
  if (cpu !== null && !cpu.includes('avx2')) out.push('Talk needs a processor from about 2013 or later (with AVX2) to listen in time. This one is older, or a virtual machine hides it.')
  if (memory < 3.5 * 1024 ** 3) out.push(`Talk needs about ${COST.memoryGb} GB of memory for itself. This computer has ${(memory / 1024 ** 3).toFixed(1)} GB in all.`)
  if (free !== undefined && free < (COST.diskGb + 1) * 1e9) out.push(`Talk needs ${COST.diskGb} GB of disk, and some room to unpack. ${(free / 1e9).toFixed(1)} GB are free.`)
  return out
}

const glibcVersion = () => (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime ?? null
function cpuFlags(): string | null {
  try {
    return /^flags\s*:(.*)$/m.exec(fs.readFileSync('/proc/cpuinfo', 'utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

export const talkTerms = () => `Talk to a thread aloud (preview: Linux, English)

You speak, your words are posted to the thread as your own message, and the agent's answer is read to
you. Hearing and voice run on this computer: no speech service is used. The agent's AI provider gets your
words, as it gets typed ones.

What it costs
  Download   about ${COST.downloadGb} GB
  Disk       about ${COST.diskGb} GB
  Memory     about ${COST.memoryGb} GB, all the time it is on
  Processor  about one core while you talk, next to nothing otherwise. No graphics card needed.
  Not tried on small computers: with less than two free cores the answers come late and in pieces.

What it fetches, each from its maker. By going on you accept their licences:
${LICENCES.map(([what, name, licence, link]) => `  ${what}: ${name}\n    ${licence}: ${link}`).join('\n')}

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
export async function fetchFile(file: Fetched, to: string, got: (bytes: number) => void = () => {}, tries = 4): Promise<void> {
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
          const response = await fetch(file.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: stop.signal })
          if (!response.ok || !response.body) throw new Error(`${new URL(file.url).host} answered ${response.status}`)
          if (have && response.status !== 206) {
            have = 0
            hash = crypto.createHash('sha256')
          }
          const out = await fs.promises.open(part, have ? 'a' : 'w', 0o600)
          try {
            for await (const chunk of response.body) {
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
      if (left <= 1) throw new Error(`${file.name} could not be downloaded: ${(error as Error).message}. Run this again: it goes on where it stopped.`)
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

async function checkBot(paths: HubPaths, replace: boolean) {
  if (replace || readEnv(talkPaths(paths).env)['TALK_BOT_TOKEN']) return
  await withStore(paths, async (store) => {
    if ((await store.listBots()).some((b) => b.machine === TALK_MACHINE && !b.revokedAt)) throw new Error(OTHER_BOT)
  })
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
      writeWhole(at.env, `# The key of this hub's Talk bot. Keep it to yourself.\nTALK_BOT_TOKEN=${made.clientId}:${made.secret}\n`)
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

export async function talkSetup(config: HubConfig, paths: HubPaths, { agree, replace = false, service = true, say }: { agree: (terms: string) => Promise<boolean>; replace?: boolean; service?: boolean; say: (line: string) => void }): Promise<{ service: string; slow: string | null } | null> {
  const at = talkPaths(paths)
  // What is there already needs no room.
  const { bavail, bsize } = fs.statfsSync(paths.root)
  const obstacles = talkObstacles(talkReadiness(paths) ? { free: bavail * bsize } : {})
  if (obstacles.length) throw new Error(obstacles.join('\n'))
  await checkBot(paths, replace)
  if (!(await reload(config, paths))) throw new Error('The hub is not running. Start it (vocorum restart), then run this again.')
  if (!(await agree(talkTerms()))) return null

  fs.mkdirSync(at.root, { recursive: true, mode: 0o700 })
  if (!hasPackages(at)) {
    say('Getting the programs it runs on (about 120 MB)')
    await fetchPackages(at)
  }
  for (const m of Object.values(MODELS)) {
    if (hasModel(at, m)) continue
    say(`Getting ${m.name} (${m.bytes < 1e6 ? 'small' : `${Math.round(m.bytes / 1e6)} MB`})`)
    let told = 0
    await fetchFile(m, path.join(at.models, m.name), (bytes) => {
      const tenth = Math.floor((bytes / m.bytes) * 10)
      if (m.bytes > 1e8 && tenth > told && tenth < 10) say(`  ${(told = tenth) * 10}%`)
    })
  }
  // Models of an earlier version.
  const wanted = new Set<string>(Object.values(MODELS).map((m) => m.name))
  for (const name of fs.readdirSync(at.models)) if (!wanted.has(name)) fs.rmSync(path.join(at.models, name))

  await makeBot(config, paths, replace)
  const talk = await serviceOf(paths)
  await stopAgent(talk)
  fs.rmSync(at.ready, { force: true })
  fs.rmSync(at.speed, { force: true })
  say('Starting it, and trying how fast this computer speaks')
  const where = await startAgent(talk, at.root, { service })
  for (let i = 0; !fs.existsSync(at.ready); i++) {
    if (i === 360) throw new Error(talkKilled(at) ?? `Talk was started but is not ready after 3 minutes. What it says is in ${at.log}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return { service: where, slow: measured(at) }
}

export async function talkRemove(config: HubConfig | null, paths: HubPaths): Promise<string[]> {
  const at = talkPaths(paths)
  // Only what this command set up: a Talk bot from elsewhere is left alone.
  if (!fs.existsSync(at.root)) return []
  const talk = await serviceOf(paths)
  const done: string[] = []
  await stopAgent(talk)
  const unit = systemdFile(talk.name)
  if (fs.existsSync(unit) && fs.readFileSync(unit, 'utf8').includes(`EnvironmentFile=${at.env}\n`)) {
    await run('systemctl', ['--user', 'disable', talk.name]).catch(() => {})
    fs.rmSync(unit)
    await run('systemctl', ['--user', 'daemon-reload']).catch(() => {})
    done.push(`The service ${talk.name} is stopped and removed`)
  }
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

export async function talkStatus(paths: HubPaths): Promise<{ set_up: boolean; running: boolean; ready: boolean; problem: string | null; slow: string | null; log: string }> {
  const at = talkPaths(paths)
  const talk = await serviceOf(paths)
  const missing = talkReadiness(paths)
  const problem = missing ?? talkKilled(at)
  const running = runningPid(at.pid) !== null || ((await serviceManager()) === 'systemd' ? await run('systemctl', ['--user', 'is-active', talk.name]).then(() => true, () => false) : (await agentServiceState(talk.name)) === 'running')
  return { set_up: missing === null, running, ready: running && fs.existsSync(at.ready), problem, slow: measured(at), log: at.log }
}
