// Talk's stronger strength, Best: hearing and voice by NVIDIA's own program (NeMo-Speech.cpp) on an NVIDIA card.
// The hearing is the same model as Light's. What it needs, whether this computer has it, and the program itself,
// which `vocorum talk run` holds. Light is always set up beside it: it takes over where this one does not start or
// breaks off.

import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { runningPid, writePid } from './folder-owner.ts'
import { resample, VOICE_RATE } from './talk/audio.ts'
import type { Voice } from './talk/mouth.ts'

const run = promisify(execFile)
const VERSION = '0.3.1'
const NAME = `nemo-speech-${VERSION}-linux-x86_64-cuda`
// It fetches its own models, each checked against the hash written in it.
const HEARS = 'nemotron-en'
const SPEAKS = 'magpie'
const SPEAKER = 'Aria'
const PROGRAM = { name: `${NAME}.tar.gz`, url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v${VERSION}/${NAME}.tar.gz`, bytes: 704_005_317, sha256: 'b9e5e436bb0e1b1958f1a1ddaacf99f68631f0dde7cfb11ecba33464b4f6396a' }
const MODEL_BYTES = 1_368_000_000
export const BEST_BYTES = PROGRAM.bytes + MODEL_BYTES
export const BEST_DISK_GB = 2.4
/** On top of Light: on the disk, with its archive while it is unpacked, and on the card (measured). */
export const BEST_COST = { diskGb: 3.1, cardGb: 2 }
const CARD_MB = 3_500
const FREE_MB = 2_400

const programIn = (dir: string) => path.join(dir, NAME, 'bin/nemo-speech')
const surroundings = (dir: string) => ({ PATH: process.env['PATH'] ?? '', HOME: dir, NEMO_SPEECH_MODEL_DIR: path.join(dir, 'models'), ...(process.env['LD_LIBRARY_PATH'] && { LD_LIBRARY_PATH: process.env['LD_LIBRARY_PATH'] }) })
const whole = (dir: string) => path.join(dir, `whole-${VERSION}`)
export const hasBest = (dir: string) => fs.existsSync(whole(dir))

function sizeOf(dir: string): number {
  let bytes = 0
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (entry.isFile()) bytes += fs.statSync(path.join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.size ?? 0
  return bytes
}

type Fetch = typeof import('./talk-setup.ts').fetchFile
/** `got`: bytes of BEST_BYTES that are here. Broken off, it goes on where it stopped. */
export async function fetchBest(dir: string, fetchFile: Fetch, got: (bytes: number) => void): Promise<void> {
  if (hasBest(dir)) return
  // An earlier version's.
  if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) if (![NAME, `${PROGRAM.name}.part`, 'models'].includes(name)) fs.rmSync(path.join(dir, name), { recursive: true })
  if (!fs.existsSync(programIn(dir))) {
    const archive = path.join(dir, PROGRAM.name)
    await fetchFile(PROGRAM, archive, got)
    const part = path.join(dir, 'unpacked')
    fs.rmSync(part, { recursive: true, force: true })
    fs.mkdirSync(part)
    await run('tar', ['-xzf', archive, '-C', part], { timeout: 10 * 60_000 })
    fs.renameSync(path.join(part, NAME), path.join(dir, NAME))
    fs.rmSync(part, { recursive: true })
    fs.rmSync(archive)
  }
  const models = path.join(dir, 'models')
  fs.mkdirSync(models, { recursive: true })
  const look = setInterval(() => got(PROGRAM.bytes + Math.min(MODEL_BYTES, sizeOf(models))), 1000)
  try {
    for (const model of [HEARS, SPEAKS]) await run(programIn(dir), ['pull', model], { env: surroundings(dir), timeout: 6 * 3_600_000, maxBuffer: 64 << 20 }).catch((error: { stderr?: string }) => {
      throw new Error(`${model} could not be downloaded: ${String(error.stderr ?? '').trim().split('\n').at(-1)}. Run this again: it goes on where it stopped.`)
    })
  } finally {
    clearInterval(look)
  }
  fs.writeFileSync(whole(dir), '')
}

type Card = { name: string; totalMb: number; freeMb: number }
/** The NVIDIA card with the most room, by the tool that comes with its driver. */
export async function card(): Promise<Card | null> {
  // Under Windows' Linux the tool is not on every service's PATH.
  for (const tool of ['nvidia-smi', '/usr/lib/wsl/lib/nvidia-smi']) {
    const out = await run(tool, ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'], { timeout: 5000 }).catch(() => null)
    if (out) return readCards(out.stdout)
  }
  return null
}
export function readCards(text: string): Card | null {
  const cards = text.split('\n').flatMap((line) => {
    const [, name, total, free] = /^(.+), (\d+), (\d+)\s*$/.exec(line) ?? []
    return name ? [{ name, totalMb: Number(total), freeMb: Number(free) }] : []
  })
  return cards.sort((a, b) => b.freeMb - a.freeMb)[0] ?? null
}

/** Why Best cannot run here, or null. `running`: it holds its own part of the card already. */
export function bestObstacle(found: Card | null, running = false, platform: string = process.platform): string | null {
  if (platform === 'darwin') return "Needs an NVIDIA graphics card. There is no Best for Apple's chip yet."
  if (!found) return 'Needs an NVIDIA graphics card with 4 GB of memory. This computer has none, or its driver is missing.'
  if (found.totalMb < CARD_MB) return `Needs an NVIDIA graphics card with 4 GB of memory. This one has ${Math.round(found.totalMb / 1024)}.`
  if (!running && found.freeMb < FREE_MB) return `Needs 2.4 GB free on the graphics card. Other programs leave ${(found.freeMb / 1024).toFixed(1)} GB now.`
  return null
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address() as net.AddressInfo
    server.close(() => resolve(port))
  })
})

/** Starts it and waits until it can hear and speak; `ended` once it is gone after that. It ends with this process. */
export async function startBest(dir: string, ended: (why: string) => void): Promise<{ hears: string; voice: Voice; stop(): void }> {
  // One whose Talk was killed: it would hold its part of the card.
  const pid = path.join(dir, 'program.pid')
  const before = runningPid(pid)
  if (before) process.kill(before)
  const port = await freePort()
  const key = crypto.randomBytes(24).toString('hex')
  const child = spawn(programIn(dir), ['serve', '--host', '127.0.0.1', '--port', String(port), '--no-ui', '--device', 'cuda', '--asr-model', HEARS, '--asr.endpointing.enable=false', '--asr.streaming.rnnt_right_context', '1', '--tts-model', SPEAKS], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], env: { ...surroundings(dir), NEMO_SPEECH_HTTP_API_KEY: key } })
  if (child.pid) writePid(pid, child.pid)
  const stop = () => void child.kill()
  process.once('exit', stop)
  let last = ''
  child.stderr.on('data', (chunk) => (last = (last + String(chunk)).slice(-2000)))
  let gone: string | null = null
  let ready = false
  const over = (why: string) => {
    if (gone !== null) return
    gone = why
    process.off('exit', stop)
    if (ready) ended(why)
  }
  child.once('error', (error) => over(error.message))
  child.once('exit', (code, signal) => over(`it ended (${signal ?? code}): ${last.trim().split('\n').at(-1) ?? ''}`.replaceAll(os.homedir(), '~')))
  for (const until = Date.now() + 90_000; gone === null; await new Promise((resolve) => setTimeout(resolve, 250))) {
    const answer = await fetch(`http://127.0.0.1:${port}/ready`, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : null), () => null) as { ready?: boolean } | null
    if (gone === null && answer?.ready) {
      ready = true
      return { hears: `ws://127.0.0.1:${port}/v1/audio/transcriptions/realtime?api_key=${key}`, voice: speaks(port, key), stop }
    }
    if (Date.now() > until) {
      stop()
      throw new Error('it was not ready after 90 seconds')
    }
  }
  throw new Error(gone)
}

const speaks = (port: number, key: string): Voice => async (input, signal) => {
  const response = await fetch(`http://127.0.0.1:${port}/v1/audio/speech`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ input, voice: SPEAKER, language: 'en-US', response_format: 'pcm' }), signal })
  if (!response.ok) throw new Error(`it answered ${response.status}`)
  const pcm = new Int16Array(await response.arrayBuffer())
  return resample(Float32Array.from(pcm, (v) => v / 32768), 22_050, VOICE_RATE)
}
