// What this window tells the hub of keys pressed in its message box: that there were some, never which.
// The app sends its last focus again by itself (after a reconnect, on coming back into view), so the hub
// gives each chat this window opens a scope of its own (WRITING_READY), and only a new pulse in that
// scope is typing. The hub gives none where nobody else can read the chat: then nothing is sent.
type Ready = { channel_id: string; user_id: string; scope: string }
const AGAIN_MS = 8000

export class WritingOut {
  private ready?: Ready
  private waiting?: { channel: string; user: string; at: number }
  private pulse = 0
  private last = -Infinity

  constructor(private send: () => void) {}

  reset() {
    this.waiting = this.ready = undefined
    this.pulse = 0
    this.last = -Infinity
  }

  // The first key can come before the hub's answer to the focus (an app holds it back while a slide
  // plays). It is kept for a moment, until a stop, another chat or a lost connection.
  accept(ready: Ready) {
    if (ready.scope === this.ready?.scope) return
    const pending = this.waiting
    this.reset()
    this.ready = ready
    if (pending && performance.now() - pending.at < 1600) this.input(pending.channel, pending.user)
  }

  input(channel: string, user: string) {
    const now = performance.now()
    if (!this.ready) {
      this.waiting = { channel, user, at: now }
      return
    }
    if (channel !== this.ready.channel_id || user !== this.ready.user_id || now - this.last < AGAIN_MS) return
    this.last = now
    this.pulse = Math.abs(this.pulse) + 1
    this.send()
  }

  stop(channel: string) {
    if (this.waiting?.channel === channel) this.waiting = undefined
    if (this.ready?.channel_id !== channel || this.pulse <= 0) return
    this.pulse = -(this.pulse + 1)
    this.last = -Infinity
    this.send()
  }

  signal() {
    return this.ready && { scope: this.ready.scope, pulse: this.pulse }
  }
}
