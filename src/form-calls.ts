// A form an agent leaves beside its thread (workspace-forms.ts, workspace-mail.ts) waits for its reader as a question in the
// chat does, so it calls him as one does: once, a minute after it was left, unless he knows of it by then.
import type { Hub } from './hub.ts'

const WAIT_MS = 60_000
// What was left before the hub was down for longer than this is no news any more.
const LATE_MS = 3600_000

export class FormCalls {
  private readonly timers = new Map<string, NodeJS.Timeout>()
  waitMs = WAIT_MS

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_form_calls (thread TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread, id))')
  }

  /** Those left just before a restart are still told. */
  async start() {
    for (const row of (await this.db.execute('SELECT thread, id, at FROM workspace_form_calls')).rows) this.arm(String(row['thread']), String(row['id']), Number(row['at']))
  }

  stop() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  /** A new one, not a newer version of one that was there. */
  async left(thread: string, id: string, at: number) {
    await this.db.execute({ sql: 'INSERT INTO workspace_form_calls (thread, id, at) VALUES (?, ?, ?) ON CONFLICT(thread, id) DO UPDATE SET at = excluded.at', args: [thread, id, at] })
    this.arm(thread, id, at)
  }

  private arm(thread: string, id: string, at: number) {
    const key = `${thread} ${id}`
    clearTimeout(this.timers.get(key))
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key)
      void this.call(thread, id, at).catch((error) => console.error('[form calls]', error))
    }, Math.max(0, at + this.waitMs - Date.now())).unref())
  }

  private async call(thread: string, id: string, at: number) {
    // Taken off first: a call that fails is not made again at each start.
    await this.db.execute({ sql: 'DELETE FROM workspace_form_calls WHERE thread = ? AND id = ? AND at = ?', args: [thread, id, at] })
    if (Date.now() - at < LATE_MS) this.hub.notifications.formLeft(thread, id, at)
  }
}
