// The hearing works in a thread of its own. ONNX Runtime holds up the thread it is called on until it has
// its answer (for the words up to half a second on a slow computer, twice a second), and the sound of the
// reply is sent every 20 ms from the thread of the bot.

import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { Ears, type EarsEvents } from './ears.ts'
import { loadFrom } from './libs.ts'
import { NemoWords } from './nemo.ts'
import { Recognizer, recognizerModels } from './recognizer.ts'
import { turnModels } from './turn.ts'

type Files = Parameters<typeof recognizerModels>[0] & Parameters<typeof turnModels>[0]
type Order = { talk: number; open?: true; sound?: Float32Array; close?: true }
type News = { ready: true } | { talk: number; on: keyof EarsEvents; what: never }
export type EarsLike = Pick<Ears, 'push' | 'close'>
export type Hearing = (on: EarsEvents) => EarsLike

/** `ended`: the hearing broke off, and nothing more is heard. `best`: where the program on the graphics card listens. */
export async function openHearing(programs: string, files: Files, ended: (error: Error) => void, { best, program = new URL(import.meta.url) }: { best?: string; program?: URL } = {}): Promise<Hearing & { end(): void }> {
  const worker = new Worker(program, { workerData: { talkHearing: true, programs, files, best } })
  let closing = false
  const talks = new Map<number, EarsEvents>()
  await new Promise<void>((resolve, reject) => {
    const over = (error: Error) => (reject(error), closing || ended(error))
    worker.on('error', over)
    worker.on('exit', (code) => over(new Error(`it stopped with code ${code}`)))
    worker.on('message', (news: News) => ('ready' in news ? resolve() : talks.get(news.talk)?.[news.on](news.what)))
  })
  let last = 0
  const open: Hearing = (on) => {
    const talk = ++last
    const tell = (order: Omit<Order, 'talk'>) => worker.postMessage({ talk, ...order })
    talks.set(talk, on)
    tell({ open: true })
    return {
      push: (sound) => tell({ sound }),
      close() {
        talks.delete(talk)
        tell({ close: true })
      },
    }
  }
  return Object.assign(open, { end: () => void ((closing = true), worker.terminate()) })
}

/** One hearing for as long as the bot runs, whose maker can change in the middle of a talk. */
export function changeable(first: Hearing): { hearing: Hearing; change(to: Hearing): void } {
  let now = first
  const open = new Set<{ on: EarsEvents; ears: EarsLike }>()
  return {
    hearing(on) {
      const talk = { on, ears: now(on) }
      open.add(talk)
      return {
        push: (sound) => talk.ears.push(sound),
        close() {
          open.delete(talk)
          talk.ears.close()
        },
      }
    },
    change(to) {
      now = to
      for (const talk of open) {
        talk.ears.close()
        talk.ears = to(talk.on)
      }
    },
  }
}

if (!isMainThread && workerData?.talkHearing) {
  const { programs, files, best } = workerData as { programs: string; files: Files; best?: string }
  loadFrom(programs)
  const [models, turn] = await Promise.all([best ? null : recognizerModels(files), turnModels(files)])
  const words = () => (models ? new Recognizer(models) : new NemoWords(best!))
  const open = new Map<number, Ears>()
  parentPort!.on('message', ({ talk, ...order }: Order) => {
    if (order.open) {
      const tell = (on: keyof EarsEvents) => (what: string | number) => parentPort!.postMessage({ talk, on, what })
      open.set(talk, new Ears({ words, turn }, { word: tell('word'), finished: tell('finished'), speaking: tell('speaking') }))
    }
    if (order.sound) open.get(talk)?.push(order.sound)
    if (order.close) {
      open.get(talk)?.close()
      open.delete(talk)
    }
  })
  parentPort!.postMessage({ ready: true })
}
