// A page asks for the state first and opens its line beside it, which is there a journey or two later. What happened in
// between was in neither, so every start asked for everything twice. A page now names its line with that first question
// (`x-vocorum-line`), and from the moment its state is read the hub keeps for that line what it would have written to it.
// The line takes it over as it opens, under that name (its WebSocket protocol). In the apps it is the
// shell's, which has no name and is mostly open before the page asks (APP_LINE).
import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'

// Nobody opens it: the page is gone.
const FOR_MS = 10_000
export const APP_LINE = 'app'
export const isHeld = (socket: WebSocket): socket is HeldLine & WebSocket => socket as unknown instanceof HeldLine
const MOST_FRAMES = 1000, MOST_CHARS = 4_000_000

export const lineName = (said: unknown) => (typeof said === 'string' && /^[\w-]{3,40}$/.test(said) ? said : null)

/** Stands among the hub's sockets until the page's own is there, which `to` then names for what is still being written. */
export class HeldLine extends EventEmitter {
  readyState: number = WebSocket.OPEN
  private readonly frames: string[] = []
  to?: WebSocket
  private chars = 0
  private readonly timer = setTimeout(() => this.terminate(), FOR_MS).unref()

  constructor(readonly name: string) { super() }

  send(frame: string) {
    this.frames.push(frame)
    this.chars += frame.length
    if (this.frames.length > MOST_FRAMES || this.chars > MOST_CHARS) this.terminate()
  }
  ping() {}
  close() { this.terminate() }
  terminate() {
    if (this.readyState === WebSocket.CLOSED) return
    clearTimeout(this.timer)
    this.readyState = WebSocket.CLOSED
    this.emit('close', 1000)
  }
  taken(by: WebSocket) {
    clearTimeout(this.timer)
    this.to = by
    return this.frames
  }
}
