// The process that turns voice notes into text (`vocorum voice-notes write`, started by voice-notes.ts): it reads the
// recording and holds NVIDIA's program (NeMo-Speech.cpp), away from the hub's own thread. It comes with the first note
// and ends with the program after some quiet minutes, or with the hub. What it needs is in voice-note-setup.ts.

import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { runningPid, writePid } from './folder-owner.ts'
import { pidOnPort } from './platform.ts'
import { soundOf, wav, type Sound } from './voice-note-sound.ts'
import { writeOut, type Heard } from './voice-note-text.ts'

/** The longest note, in seconds. */
export const LONGEST_S = 20 * 60
const QUIET_MS = 5 * 60_000
/** Measured: 0.9 GB with the model in memory, and what 30 seconds of speech take on top. */
const NEEDS_BYTES = 1.8e9

export type ToWriter = { id: number; file: Buffer }
export type FromWriter = { id: number; text: string } | { id: number; error: string }

/** Memory a program can still get, or null where the system does not say it plainly (a Mac makes room as it goes). */
export function memoryLeft(platform = process.platform): number | null {
  if (platform === 'linux') {
    try { return Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))![1]) * 1024 } catch { return null }
  }
  return platform === 'win32' ? os.freemem() : null
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address() as net.AddressInfo
    server.close(() => resolve(port))
  })
})

/** When memory runs out Linux ends the one with the highest number, instead of the hub. */
function firstInLine(pid: number | 'self', score: number) {
  if (process.platform === 'linux') try { fs.writeFileSync(`/proc/${pid}/oom_score_adj`, String(score)) } catch { /* it goes without */ }
}

export type Recogniser = { ask(sound: Sound): Promise<Heard>; stop(): void; gone(): string | null }

/** Starts NVIDIA's program and waits until it can listen. `dir` holds what it writes. */
export async function startRecogniser({ program, model, dir }: { program: string; model: string; dir: string }): Promise<Recogniser> {
  const pidFile = path.join(dir, 'program.pid')
  // Left by a writer that was killed.
  const before = runningPid(pidFile)
  if (before) try { process.kill(before) } catch { /* gone */ }
  const left = memoryLeft()
  if (left !== null && left < NEEDS_BYTES) throw new Error(`Writing it out needs ${(NEEDS_BYTES / 1e9).toFixed(1)} GB of free memory on the hub's computer, and ${(left / 1e9).toFixed(1)} GB are free. Close something there, then try again.`)
  const port = await freePort()
  const key = crypto.randomBytes(24).toString('hex')
  const settings = path.join(dir, 'program.yaml')
  // Not on its command line, which others on this computer can read.
  fs.writeFileSync(settings, `http:\n  api-key: ${key}\n`, { mode: 0o600 })
  // Its threads sleep while they wait for each other: spinning, on a computer busy with other work, it was not ready in
  // two minutes instead of 18 seconds.
  const env: NodeJS.ProcessEnv = { HOME: dir, PATH: path.dirname(program), OMP_WAIT_POLICY: 'passive' }
  for (const name of ['SystemRoot', 'TEMP', 'TMP']) if (process.env[name]) env[name] = process.env[name]
  const child: ChildProcess = spawn(program, ['serve', '--config', settings, '--host', '127.0.0.1', '--port', String(port), '--no-ui', '--device', 'cpu', '--asr-model', model], { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let gone: string | null = null
  let last = ''
  child.stderr!.on('data', (chunk) => (last = (last + String(chunk)).slice(-2000)))
  child.once('error', (error) => (gone ??= error.message))
  child.once('exit', (code, signal) => (gone ??= signal ? `it was ended from outside (${signal}), most often because the memory ran out` : `it ended (${code}): ${last.trim().split('\n').at(-1) ?? ''}`))
  if (child.pid) {
    writePid(pidFile, child.pid)
    firstInLine(child.pid, 1000)
    try { os.setPriority(child.pid, 5) } catch { /* it goes without */ }
  }
  const stop = () => void child.kill('SIGKILL')
  const call = (at: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${at}`, { ...init, headers: { authorization: `Bearer ${key}` } })
  try {
    for (const until = Date.now() + 120_000; ; await new Promise((resolve) => setTimeout(resolve, 250))) {
      if (gone !== null) throw new Error(`The program that turns voice notes into text did not start: ${gone}`)
      const ready = await call('/ready', { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)
      if (ready && gone === null) break
      if (Date.now() > until) throw new Error('The program that turns voice notes into text was not ready after 2 minutes')
    }
    // Another program may have taken the port in the moment between.
    const holder = await pidOnPort(port)
    if (holder !== null && holder !== child.pid) throw new Error('The program that turns voice notes into text did not get its port')
  } catch (error) {
    stop()
    throw error
  } finally {
    fs.rmSync(settings, { force: true })
  }
  return {
    stop,
    gone: () => gone,
    async ask(sound) {
      const form = new FormData()
      form.append('file', new File([new Uint8Array(wav(sound))], 'part.wav', { type: 'audio/wav' }))
      form.append('response_format', 'verbose_json')
      const response = await call('/v1/audio/transcriptions', { method: 'POST', body: form, signal: AbortSignal.timeout(5 * 60_000) }).catch(async (error: Error) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        throw new Error(gone !== null ? `The program that turns voice notes into text stopped: ${gone}. Try again.` : `The program that turns voice notes into text did not answer: ${error.message}`)
      })
      if (!response.ok) throw new Error(`The program that turns voice notes into text answered ${response.status}`)
      const said = (await response.json()) as { text?: string; words?: Heard['words'] }
      return { text: (said.text ?? '').trim(), ...(Array.isArray(said.words) && { words: said.words }) }
    },
  }
}

/** The loop of this process: one note after the other, in the order they came. */
export async function runWriter(start: () => Promise<Recogniser>, { quietMs = QUIET_MS, ffmpeg = 'ffmpeg' } = {}): Promise<void> {
  firstInLine('self', 500)
  const waiting: Array<{ id: number; file: Buffer }> = []
  let program: Recogniser | null = null
  let working = false
  let quiet: NodeJS.Timeout | undefined
  const say = (what: FromWriter) => process.send?.(what)
  const end = () => {
    program?.stop()
    process.exit(0)
  }
  const go = async () => {
    if (working) return
    working = true
    clearTimeout(quiet)
    for (let note; (note = waiting[0]); waiting.shift()) {
      const { id, file } = note
      try {
        const sound = await soundOf(file, { ffmpeg, longest: LONGEST_S })
        if (program?.gone() !== null) program = null
        const heard = (program ??= await start())
        const text = await writeOut(sound, heard.ask)
        if (text instanceof Error) throw text
        say({ id, text })
      } catch (error) {
        say({ id, error: (error as Error).message })
      }
    }
    working = false
    quiet = setTimeout(end, quietMs)
  }
  process.on('message', (message: ToWriter) => {
    waiting.push({ ...message, file: Buffer.from(message.file) })
    void go()
  })
  process.once('disconnect', end)
  process.once('SIGTERM', end)
  quiet = setTimeout(end, quietMs)
  await new Promise(() => {})
}
