// A download the person asked for in the app (the first agent, Talk, voice notes) that broke off goes on by itself: at once
// where the computer was turned off under it, after a while where there is no internet or no room. What failed for
// another reason stays there with its button.

import { diskFull } from './disk-room.ts'

export type Waits = 'net' | 'room'
export const WAITS: Record<Waits, string> = { net: 'Waits for the internet, then goes on', room: 'Waits for room on the disk, then goes on' }

const NO_NET = /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ETIMEDOUT|EPIPE|ERR_SOCKET_TIMEOUT|UND_ERR_[A-Z_]+)\b|fetch failed|terminated|no answer for a minute|answered (429|5\d\d)/

/** Why such a failure is worth another try later. Null: it is not. */
export function whyWaits(error: unknown): Waits | null {
  if (diskFull(error)) return 'room'
  for (let e = error, i = 0; e instanceof Error && i < 6; e = e.cause, i++) {
    const { code, stderr } = e as { code?: unknown; stderr?: unknown }
    if (NO_NET.test(`${e.message} ${String(code ?? '')} ${typeof stderr === 'string' ? stderr : ''}`)) return 'net'
  }
  return null
}

/** What the download's own file keeps from one try to the next. */
export type Kept = { /** When the person asked for it. */ first?: string; /** How often it was cut off without getting further, and how far it was. */ cuts?: number; had?: number }
type Last = Kept & { at: string; failed?: unknown }
const WEEK = 7 * 24 * 60 * 60_000
/** Not one given up long ago, nor one that brings the computer down each time. */
export const worthIt = (last: Last) => Date.now() - Date.parse(last.first ?? last.at) < WEEK && (last.cuts ?? 0) < 5
export const keptOn = (last: Last, got: number): Kept => ({
  first: last.first ?? last.at,
  cuts: last.failed ? (last.cuts ?? 0) : got > (last.had ?? -1) ? 1 : (last.cuts ?? 0) + 1,
  had: Math.max(got, last.had ?? 0),
})
export const carried = ({ first, cuts, had }: Kept): Kept => ({ ...(first && { first }), ...(cuts && { cuts }), ...(had !== undefined && { had }) })

/** What is said of one that waited. Given up, it no longer says that it goes on, but what was in its way. */
export function waited(last: Last & { waits?: Waits }): { waits: Waits } | { why: string } | null {
  if (!last.waits) return null
  return worthIt(last) ? { waits: last.waits } : { why: last.waits === 'net' ? 'The internet was gone.' : 'The disk is full.' }
}

/** `look`: whether it stands still now, and why. False: it goes on, is done, or was never asked for. */
export type Unfinished = { name: string; look: () => Promise<Waits | 'cut' | false> | Waits | 'cut' | false; go: () => Promise<unknown> }

const MINUTE = 60_000
const AFTER = [1, 2, 5, 10].map((minutes) => minutes * MINUTE)

export class GoesOn {
  private readonly all: Unfinished[]
  private timer: NodeJS.Timeout | null = null
  private readonly tried = new Map<string, { times: number; at: number }>()

  constructor(all: Unfinished[]) {
    this.all = all
  }

  start(firstMs = 5_000) {
    this.timer = setTimeout(() => {
      void this.tick()
      this.timer = setInterval(() => void this.tick(), 20_000).unref()
    }, firstMs).unref()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
  }

  async tick(now = Date.now()) {
    for (const { name, look, go } of this.all) {
      try {
        const why = await look()
        if (!why) continue
        const last = this.tried.get(name)
        // A job that ends at once every time is one that fails, whatever it says.
        if (last && now - last.at < AFTER[Math.min(last.times, AFTER.length) - 1]!) continue
        this.tried.set(name, { times: last && now - last.at < 60 * MINUTE ? last.times + 1 : 1, at: now })
        await go()
      } catch (error) {
        console.error(`[goes on] ${name}:`, (error as Error).message)
      }
    }
  }
}
