// Talk's stronger strength, Best: the hearing by NVIDIA's own program (NeMo-Speech.cpp) on an NVIDIA card. It is the
// same model as Light's, and so is the voice, which runs on the card too (talk-card.ts). What it needs, whether this computer has it, and the program itself,
// which `vocorum talk run` holds. Light is always set up beside it: it takes over where this one does not start or
// breaks off.

import { type ChildProcess, execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { runningPid, writePid } from './folder-owner.ts'
import { falls, type Room } from './memory-room.ts'
import { CARD_VOICE_BYTES, cardVoiceIn, fetchCardVoice, hasCardVoice } from './talk-card.ts'
import { endProgram } from './talk/libs.ts'
import { flushTree } from './whole-file.ts'

const run = promisify(execFile)
const VERSION = '0.3.1'
const NAME = `nemo-speech-${VERSION}-linux-x86_64-cuda`
const HEARS = 'nemotron-en'
/** The voice it had until December 2026, 0.6 GB. */
const VOICE_BEFORE = ['magpie_tts_multilingual_357m', 'nemo-nano-codec-22khz-1.89kbps-21.5fps']
const PROGRAM = { name: `${NAME}.tar.gz`, url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v${VERSION}/${NAME}.tar.gz`, bytes: 704_005_317, sha256: 'b9e5e436bb0e1b1958f1a1ddaacf99f68631f0dde7cfb11ecba33464b4f6396a' }
/** What it knows as HEARS, in the folder where it looks for it. */
const MODEL_AT = ['nvidia/nemotron-speech-streaming-en-0.6b', 'ebe59e5a817142986528bbbee5dba8db7b38ed50'] as const
const MODEL_NAME = 'nemotron-speech-streaming-en-0.6b.q8_0.gguf'
const MODEL = { at: MODEL_AT.join('/'), name: MODEL_NAME, url: `https://huggingface.co/${MODEL_AT[0]}/resolve/${MODEL_AT[1]}/${MODEL_NAME}`, bytes: 699_872_960, sha256: 'd9a01898d2a611c8764e23a1c2f45e70bbd5a425dc4de93692ac951dd603812d' }
const HEARS_BYTES = PROGRAM.bytes + MODEL.bytes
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

type Fetch = typeof import('./fetch-file.ts').fetchFile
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
    await flushTree(part)
    fs.renameSync(path.join(part, NAME), path.join(dir, NAME))
    fs.rmSync(part, { recursive: true })
    fs.rmSync(archive)
  }
  // Its own `pull` needs curl, which a new Ubuntu does not have.
  const model = path.join(dir, 'models', MODEL.at, MODEL.name)
  if (fs.statSync(model, { throwIfNoEntry: false })?.size !== MODEL.bytes) await fetchFile(MODEL, model, (bytes) => got(PROGRAM.bytes + bytes))
  fs.writeFileSync(whole(dir), '')
}

const WSL_TOOL = '/usr/lib/wsl/lib/nvidia-smi'
export type Card = { name: string; totalMb: number; freeMb: number }
/** The NVIDIA card with the most room, by the tool that comes with its driver. */
export async function card(): Promise<Card | null> {
  if (process.platform !== 'linux') return null
  // Under Windows' Linux the tool is not on every service's PATH.
  for (const tool of ['nvidia-smi', WSL_TOOL]) {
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

const cardTool = () => spawn(fs.existsSync(WSL_TOOL) ? WSL_TOOL : 'nvidia-smi', ['--query-gpu=index,name,memory.total,memory.free', '--format=csv,noheader,nounits', '-lms', '500'], { stdio: ['ignore', 'pipe', 'ignore'] })
const ASKED_MS = 5_000
/** Where the tool ended by itself. */
const TOOL_AGAIN_MS = 30_000

/** The room on the card, by the same tool, which goes on saying it while somebody asks: a start of it for each look would
 *  take ten times as much. */
export function watchCard(start: () => ChildProcess = cardTool) {
  let tool: ChildProcess | null = null, now: (Card & { at: number }) | null = null, notBefore = -Infinity
  let unasked: NodeJS.Timeout | undefined
  const fallen = falls()
  const stop = () => {
    clearTimeout(unasked)
    tool?.kill()
    tool = now = null
  }
  const begin = () => {
    const over = () => {
      if (tool !== mine) return
      tool = now = null
      notBefore = performance.now() + TOOL_AGAIN_MS
    }
    let mine: ChildProcess, line = ''
    try {
      mine = tool = start()
    } catch {
      // Short of memory it throws at once.
      notBefore = performance.now() + TOOL_AGAIN_MS
      return
    }
    mine.once('error', over)
    mine.once('exit', over)
    mine.stdout?.on('data', (chunk) => {
      const lines = (line + String(chunk)).split('\n')
      line = lines.pop()!.slice(-500)
      for (const one of lines) {
        const card = readCards(one)
        // Of several the largest, and always the same one: each has its number in its name here.
        if (card && tool === mine && (!now || card.name === now.name || card.totalMb > now.totalMb)) now = { ...card, at: performance.now() }
      }
    })
  }
  process.once('exit', stop)
  return {
    /** `anew` as in falls. Not known: 'some', by which it goes after a while, as before. */
    room(anew = false): Room {
      if (!tool && performance.now() >= notBefore) begin()
      clearTimeout(unasked)
      unasked = setTimeout(stop, ASKED_MS).unref()
      return now && performance.now() - now.at < 5000 ? roomOnCard({ ...now, fell: fallen(now.freeMb, anew) }) : 'some'
    },
    stop,
  }
}
/** What is left beside Talk's own part. Little of it is somebody else's need only where it was more (`fell`, as in roomOf):
 *  Best may fill a small card by itself. */
export const roomOnCard = ({ totalMb, freeMb, fell = 0 }: Omit<Card, 'name'> & { fell?: number }): Room => (fell > 250 && freeMb < Math.max(1000, totalMb / 10) ? 'none' : freeMb < Math.max(1500, totalMb * 0.15) ? 'some' : 'plenty')

/** Why Best cannot run here, or null. `running`: it holds its own part of the card already. */
export function bestObstacle(found: Card | null, running = false, platform: string = process.platform): string | null {
  if (platform === 'darwin') return "Needs an NVIDIA graphics card. There is no Best for Apple's chip yet."
  if (platform === 'win32') return 'Not on Windows yet. Light runs on the processor.'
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
