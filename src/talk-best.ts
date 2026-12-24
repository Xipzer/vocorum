// Talk's stronger hearing, Best: the same model as Light's, run by NVIDIA's own program (NeMo-Speech.cpp) on an
// NVIDIA card. What it needs, whether this computer has it, and the program itself, which `vocorum talk run` holds.
// Light is always beside it: it takes over where this one does not start or breaks off.

import { execFile, spawn } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const VERSION = '0.3.1'
const NAME = `nemo-speech-${VERSION}-linux-x86_64-cuda`
export const BEST = {
  program: { name: `${NAME}.tar.gz`, url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v${VERSION}/${NAME}.tar.gz`, bytes: 704_005_317, sha256: 'b9e5e436bb0e1b1958f1a1ddaacf99f68631f0dde7cfb11ecba33464b4f6396a' },
  model: { name: 'nemotron-en-q8.gguf', url: 'https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b/resolve/ebe59e5a817142986528bbbee5dba8db7b38ed50/nemotron-speech-streaming-en-0.6b.q8_0.gguf', bytes: 699_872_960, sha256: 'd9a01898d2a611c8764e23a1c2f45e70bbd5a425dc4de93692ac951dd603812d' },
}
/** The program unpacked, beside its archive while it is made, and the memory it takes on the card (measured). */
export const BEST_COST = { diskGb: 2.4, cardGb: 1.1 }
const CARD_MB = 3_500
const FREE_MB = 1_800
export const bestProgram = (models: string) => path.join(models, NAME, 'bin/nemo-speech')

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
export function bestObstacle(found: Card | null, running = false): string | null {
  if (!found) return 'Needs an NVIDIA graphics card with 4 GB of memory. This computer has none, or its driver is missing.'
  if (found.totalMb < CARD_MB) return `Needs an NVIDIA graphics card with 4 GB of memory. This one has ${Math.round(found.totalMb / 1024)}.`
  if (!running && found.freeMb < FREE_MB) return `Needs 1.8 GB free on the graphics card. Other programs leave ${(found.freeMb / 1024).toFixed(1)} GB now.`
  return null
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address() as net.AddressInfo
    server.close(() => resolve(port))
  })
})

/** Starts it and waits until it hears; `ended` once it is gone after that. It ends with this process. */
export async function startBest(models: string, ended: (why: string) => void): Promise<{ url: string; stop(): void }> {
  const port = await freePort()
  const child = spawn(bestProgram(models), ['serve', '--host', '127.0.0.1', '--port', String(port), '--no-ui', '--asr-model', path.join(models, BEST.model.name), '--device', 'cuda', '--asr.endpointing.enable=false', '--asr.streaming.rnnt_right_context', '1'], { cwd: models, stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env['PATH'] ?? '', HOME: models, ...(process.env['LD_LIBRARY_PATH'] && { LD_LIBRARY_PATH: process.env['LD_LIBRARY_PATH'] }) } })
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
      return { url: `ws://127.0.0.1:${port}/v1/audio/transcriptions/realtime`, stop }
    }
    if (Date.now() > until) {
      stop()
      throw new Error('it was not ready after 90 seconds')
    }
  }
  throw new Error(gone)
}
