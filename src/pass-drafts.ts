// What a thread's agent writes for a friend's question is a draft: its owner looks at it before it leaves. It stands in the thread
// like all else there, so no pass reads the thread from the moment the question is laid until its agent is at rest again and
// nothing of it waits any more. That stays so for good, and for every pass: a draft may have been changed, or never sent.
import type { Hub } from './hub.ts'

export type Span = { since: number; until: number | null }

export class PassDrafts {
  /** Those that go on, by thread: when, and since when its agent rests. */
  private open = new Map<string, { since: number; rest: number | null }>()
  /** So long its agent is quiet: a bot may still be at the last words of a run, or start again after it was away. */
  private quiet = 30_000

  constructor(private readonly hub: Hub) {}
  private get db() { return this.hub.store.db }

  // With the messages, not with the passes: a restored hub still knows it.
  async start() {
    await this.make()
    this.open.clear()
    for (const r of (await this.db.execute('SELECT thread, MIN(since) AS since FROM pass_drafts WHERE until IS NULL GROUP BY thread')).rows) this.open.set(String(r['thread']), { since: Number(r['since']), rest: null })
  }

  private make() { return this.db.execute('CREATE TABLE IF NOT EXISTS pass_drafts (thread TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER, PRIMARY KEY (thread, since))') }

  /** Before the question stands in the thread. */
  async begin(thread: string) {
    const was = this.open.get(thread)
    if (was) { was.rest = null; return }
    const since = Date.now()
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO pass_drafts (thread, since) VALUES (?, ?)', args: [thread, since] })
    this.open.set(thread, { since, rest: null })
  }

  async of(thread: string): Promise<Span[]> {
    // Also asked where no pass was ever made.
    await this.make()
    const spans = (await this.db.execute({ sql: 'SELECT since, until FROM pass_drafts WHERE thread = ?', args: [thread] })).rows
    return spans.map((r) => ({ since: Number(r['since']), until: r['until'] === null ? null : Number(r['until']) }))
  }

  /** `waits`: an answer of this thread is being written, or lies before its owner. */
  async sweep(waits: (thread: string) => boolean) {
    for (const [thread, o] of this.open) {
      const now = Date.now()
      if (waits(thread) || !this.hub.sessions.atRest(thread)) { o.rest = null; continue }
      o.rest ??= now
      if (now - o.rest < this.quiet) continue
      // Out of the list first: a question laid meanwhile begins a stretch of its own. Up to now, not to where the rest began:
      // what came in between are the last words it was waited for.
      this.open.delete(thread)
      await this.db.execute({ sql: 'UPDATE pass_drafts SET until = ? WHERE thread = ? AND since < ? AND until IS NULL', args: [now, thread, now] })
    }
  }

  async forget(thread: string) {
    this.open.delete(thread)
    await this.db.execute({ sql: 'DELETE FROM pass_drafts WHERE thread = ?', args: [thread] })
  }
}
