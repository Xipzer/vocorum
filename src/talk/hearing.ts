// The hearing is a program of its own. ONNX Runtime holds up the thread it is called on until it has its answer (for the
// words up to half a second on a slow computer, twice a second), and the sound of the reply is sent every 20 ms from the
// thread of the bot. And its memory goes back only with the program: a thread that ends leaves a gigabyte behind, and
// takes the bot with it when it is ended in the middle of a computation.

import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Ears, type EarsEvents } from './ears.ts'
import { endProgram, loadFrom, NO_TELEMETRY } from './libs.ts'
import { NemoWords } from './nemo.ts'
import { Recognizer, recognizerModels } from './recognizer.ts'
import { turnModels } from './turn.ts'

/** A computer that is busy with its own start takes long; one that hangs would never say so. */
const STARTS_MS = 120_000

type Files = Parameters<typeof recognizerModels>[0] & Parameters<typeof turnModels>[0]
/** The first word to the program that hears, also where Vocorum is built as one file (cli.ts). An update puts a new file
 *  there while the bot runs on: where the two say something else to each other than before, this is another word, so that
 *  the new program ends at once and the service starts the bot anew. */
export const HEARS = 'talk-hearing'
/** What it is told first: `best` holds a key, which is nothing for its command line. */
type Begin = { programs: string; files: Files; best: string | undefined }
type Order = { talk: number; open?: true; sound?: Float32Array; finish?: boolean; close?: true }
type Told = Exclude<keyof EarsEvents, 'hears'>
type News = { ready: true } | { talk: number; on: Told; what: never }
/** `behind`: he waits for the hearing itself, not for the end of his words. */
export type EarsLike = Pick<Ears, 'push' | 'finish' | 'goOn' | 'close'> & Partial<Pick<Ears, 'waits'>> & { behind?(): boolean }
export type Hearing = (on: EarsEvents) => EarsLike

/** `ended`: the hearing broke off, and nothing more is heard. `best`: where the program on the graphics card listens. */
export async function openHearing(programs: string, files: Files, ended: (error: Error) => void, { best, program = new URL(import.meta.url), stop }: { best?: string; program?: URL; stop?: AbortSignal } = {}): Promise<Hearing & { end(): Promise<void>; pid: number | undefined }> {
  // The bot's key is nothing for it.
  const child = fork(fileURLToPath(program), [HEARS], { serialization: 'advanced', windowsHide: true, env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...NO_TELEMETRY } })
  const tell = (order: Begin | Order) => void (child.connected && child.send(order, () => {}))
  let closing = false
  const end = () => ((closing = true), endProgram(child, () => child.connected && child.disconnect()))
  const talks = new Map<number, EarsEvents>()
  await new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => (reject(new Error(`it was not ready after ${STARTS_MS / 1000} s`)), void end()), STARTS_MS)
    stop?.addEventListener('abort', () => (clearTimeout(late), void end().then(() => reject(stop.reason as Error))), { once: true })
    const over = (error: Error) => (clearTimeout(late), reject(error), closing || ended(error))
    child.on('error', over)
    child.on('exit', (code, signal) => over(new Error(`it stopped with code ${signal ?? code}`)))
    child.on('message', (news: News) => ('ready' in news ? (clearTimeout(late), resolve()) : talks.get(news.talk)?.[news.on](news.what)))
    tell({ programs, files, best })
  })
  let last = 0
  const open: Hearing = (on) => {
    const talk = ++last
    const say = (order: Omit<Order, 'talk'>) => tell({ talk, ...order })
    talks.set(talk, on)
    say({ open: true })
    return {
      push: (sound) => say({ sound }),
      finish: () => say({ finish: true }),
      goOn: () => say({ finish: false }),
      close() {
        talks.delete(talk)
        say({ close: true })
      },
    }
  }
  return Object.assign(open, { end, pid: child.pid })
}

if (process.argv[2] === HEARS && process.send) {
  // Between two computations: the bot asks it to end, or is gone. A stop of the whole service is the bot's to hear.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {})
  process.on('disconnect', () => process.exit(0))
  const tell = (news: News) => void (process.connected && process.send!(news, () => {}))
  const open = new Map<number, Ears>()
  process.once('message', async ({ programs, files, best }: Begin) => {
    loadFrom(programs)
    const [models, turn] = await Promise.all([best ? null : recognizerModels(files), turnModels(files)])
    const words = () => (models ? new Recognizer(models) : new NemoWords(best!))
    process.on('message', ({ talk, ...order }: Order) => {
      if (order.open) {
        const on = (on: Told) => (what?: string | number) => tell({ talk, on, what: what as never })
        open.set(talk, new Ears({ words, turn }, { word: on('word'), finished: on('finished'), speaking: on('speaking'), over: on('over') }))
      }
      if (order.sound) open.get(talk)?.push(order.sound)
      if (order.finish !== undefined) open.get(talk)?.[order.finish ? 'finish' : 'goOn']()
      if (order.close) {
        open.get(talk)?.close()
        open.delete(talk)
      }
    })
    tell({ ready: true })
  })
}
