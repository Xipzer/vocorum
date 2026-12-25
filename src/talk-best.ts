// Talk's stronger strength, Best: the hearing by NVIDIA's own program (NeMo-Speech.cpp) on an NVIDIA card. It is the
// same model as Light's, and so is the voice, which runs on the card too (talk-card.ts). What it needs, whether this computer has it, and the program itself,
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
import { CARD_VOICE_BYTES, cardVoiceIn, fetchCardVoice, hasCardVoice } from './talk-card.ts'
import { endProgram } from './talk/libs.ts'

const run = promisify(execFile)
const VERSION = '0.3.1'
const NAME = `nemo-speech-${VERSION}-linux-x86_64-cuda`
// It fetches its own model, checked against the hash written in it.
const HEARS = 'nemotron-en'
/** The voice it had until December 2026, 0.6 GB. */
const VOICE_BEFORE = ['magpie_tts_multilingual_357m', 'nemo-nano-codec-22khz-1.89kbps-21.5fps']
const PROGRAM = { name: `${NAME}.tar.gz`, url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v${VERSION}/${NAME}.tar.gz`, bytes: 704_005_317, sha256: 'b9e5e436bb0e1b1958f1a1ddaacf99f68631f0dde7cfb11ecba33464b4f6396a' }
const MODEL_BYTES = 700_000_000
const HEARS_BYTES = PROGRAM.bytes + MODEL_BYTES
export const BEST_BYTES = HEARS_BYTES + CARD_VOICE_BYTES
export const BEST_DISK_GB = 3.6
/** On top of Light: on the disk, with its archive while it is unpacked, on the card, and all of the computer's memory (measured). */
export const BEST_COST = { diskGb: 3.7, cardGb: 2.8, memoryGb: 3 }
const CARD_MB = 3_500
const FREE_MB = 2_800
/** What its hearing alone takes there (measured, with some room). */
const HEARS_MB = 1_300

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
/** Bytes of BEST_BYTES that are still to come. An installation from before its voice ran on the card has the
 *  hearing. `own`: a voice server of his own speaks, so the card needs nothing for one. */
export const lacksOfBest = (dir: string, own = false) => (hasBest(dir) ? 0 : HEARS_BYTES) + (own || hasCardVoice(dir) ? 0 : CARD_VOICE_BYTES)
/** `got`: bytes that came. Broken off, it goes on where it stopped. */
export async function fetchBest(dir: string, fetchFile: Fetch, got: (bytes: number) => void, own = false): Promise<void> {
  const heard = hasBest(dir) ? 0 : HEARS_BYTES
  await fetchHearing(dir, fetchFile, got)
  if (!own) await fetchCardVoice(dir, fetchFile, (bytes) => got(heard + bytes))
}
async function fetchHearing(dir: string, fetchFile: Fetch, got: (bytes: number) => void): Promise<void> {
  if (hasBest(dir)) return
  // An earlier version's.
  if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) if (![NAME, `${PROGRAM.name}.part`, 'models'].includes(name) && !path.join(dir, name).startsWith(cardVoiceIn(dir))) fs.rmSync(path.join(dir, name), { recursive: true })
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
    await run(programIn(dir), ['pull', HEARS], { env: surroundings(dir), timeout: 6 * 3_600_000, maxBuffer: 64 << 20 }).catch((error: { stderr?: string }) => {
      throw new Error(`${HEARS} could not be downloaded: ${String(error.stderr ?? '').trim().split('\n').at(-1)}. Run this again: it goes on where it stopped.`)
    })
  } finally {
    clearInterval(look)
  }
  fs.writeFileSync(whole(dir), '')
}

export type Card = { name: string; totalMb: number; freeMb: number }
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
  if (!running && found.freeMb < FREE_MB) return `Needs 2.8 GB free on the graphics card. Other programs leave ${(found.freeMb / 1024).toFixed(1)} GB now.`
  return null
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address() as net.AddressInfo
    server.close(() => resolve(port))
  })
})

/** Starts it and waits until it can hear; `ended` once it is gone after that. It ends with this process, and on `stop`. */
export async function startBest(dir: string, ended: (why: string) => void, { look = card, stop: enough }: { look?: () => Promise<Card | null>; stop?: AbortSignal } = {}): Promise<{ hears: string; stop(): Promise<void> }> {
  // One whose Talk was killed: it would hold its part of the card.
  const pid = path.join(dir, 'program.pid')
  const before = runningPid(pid)
  if (before) process.kill(before)
  for (const name of VOICE_BEFORE) fs.rmSync(path.join(dir, 'models/nvidia', name), { recursive: true, force: true })
  // Others may have filled the card since the last talk: it does not press them out.
  const found = before ? null : await look()
  if (found && found.freeMb < HEARS_MB) throw new Error(`other programs leave ${found.freeMb} MB of the graphics card`)
  const port = await freePort()
  enough?.throwIfAborted()
  const key = crypto.randomBytes(24).toString('hex')
  const child = spawn(programIn(dir), ['serve', '--host', '127.0.0.1', '--port', String(port), '--no-ui', '--device', 'cuda', '--asr-model', HEARS, '--asr.endpointing.enable=false', '--asr.streaming.rnnt_right_context', '1'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], env: { ...surroundings(dir), NEMO_SPEECH_HTTP_API_KEY: key } })
  if (child.pid) writePid(pid, child.pid)
  const kill = () => void child.kill()
  let stopping = false
  const stop = () => ((stopping = true), endProgram(child, kill))
  process.once('exit', kill)
  let last = ''
  child.stderr.on('data', (chunk) => (last = (last + String(chunk)).slice(-2000)))
  let gone: string | null = null
  let ready = false
  const over = (why: string) => {
    if (gone !== null) return
    gone = why
    process.off('exit', kill)
    if (ready && !stopping) ended(why)
  }
  child.once('error', (error) => over(error.message))
  child.once('exit', (code, signal) => over(`it ended (${signal ?? code}): ${last.trim().split('\n').at(-1) ?? ''}`.replaceAll(os.homedir(), '~')))
  for (const until = Date.now() + 90_000; gone === null; await new Promise((resolve) => setTimeout(resolve, 250))) {
    const answer = await fetch(`http://127.0.0.1:${port}/ready`, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : null), () => null) as { ready?: boolean } | null
    if (gone === null && !enough?.aborted && answer?.ready) {
      ready = true
      return { hears: `ws://127.0.0.1:${port}/v1/audio/transcriptions/realtime?api_key=${key}`, stop }
    }
    if (enough?.aborted || Date.now() > until) {
      await stop()
      throw enough?.reason ?? new Error('it was not ready after 90 seconds')
    }
  }
  throw new Error(gone)
}
