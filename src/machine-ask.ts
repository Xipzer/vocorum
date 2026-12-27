// One question to a machine's bot and its one answer: a gateway event {request, now, ...} goes to the
// machine (`now`: the hub's clock as it leaves), and its bot PUTs what it found under that request. Nothing is kept
// once it is answered.

import crypto from 'node:crypto'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'

// Waiting answers are held in memory: more than this at once is no person's doing.
const MOST = 64

export class MachineAsk<T> {
  private readonly waiting = new Map<string, { machine: string; done: (answer: T) => void }>()

  // `away`: what is said when the machine is offline or its Kimaki does not know this question yet.
  constructor(private readonly hub: Hub, private readonly on: { event: string; feature: string; waitMs: number; away: { status: number; message: string } }) {}

  async ask(machine: string, d: Record<string, unknown>, waitMs = this.on.waitMs): Promise<T> {
    if (this.waiting.size >= MOST) throw new HttpError(429, 'Too many questions to machines at once')
    const request = crypto.randomBytes(9).toString('base64url')
    let timer: NodeJS.Timeout | undefined
    try {
      const answer = new Promise<T>((resolve) => this.waiting.set(request, { machine: machine.toLowerCase(), done: resolve }))
      await this.hub.queues.back(machine)
      if (this.hub.queues.dispatch(machine, this.on.event, { request, now: Date.now(), ...d }, this.on.feature) === 0) throw new HttpError(this.on.away.status, this.on.away.message)
      return await Promise.race([answer, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HttpError(504, 'The machine did not answer in time')), waitMs)
      })])
    } finally {
      clearTimeout(timer)
      this.waiting.delete(request)
    }
  }

  // The question this machine may answer under that request; the answer is read only once it is known to be one.
  asked(request: string, machine: string) {
    const waiting = this.waiting.get(request)
    if (!waiting || waiting.machine !== machine.toLowerCase()) throw new HttpError(404, 'Nothing was asked for under that id')
    return waiting.done
  }
}
