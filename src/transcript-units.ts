// Which systemd units each Kimaki transcript names. The Services page says from these too which threads ran a unit's
// commands, and asks every few minutes; there can be gigabytes of transcripts, and nearly all of them never change again. So
// what a transcript names is kept, over starts too, and only one written since the last look is read.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Hub } from './hub.ts'

const exec = promisify(execFile)
const TABLE = 'transcript_units'
const COMMANDS = 'systemctl --user (start|restart|enable|stop|disable|reload-or-restart)( --now)?( [A-Za-z0-9@._:-]+)+|systemd/user/[A-Za-z0-9@._:-]+\\.(service|timer)|systemd-run --user[^"]{0,160}--unit[= ]?[A-Za-z0-9@._:-]+'
// A file is written while a look goes on, and its time may be a little coarser than the clock.
const SLACK_MS = 5000
// Files for one grep: a command line has a limit.
const AT_ONCE = 500

type Kept = { to: number; named: Map<string, string[]> }

export class TranscriptUnits {
  private kept = new Map<string, Kept>()

  constructor(private readonly hub: Hub, private readonly unitNames: (text: string) => Set<string>) {}

  /** By session, the one written last first: the units its transcript in `dir` names. */
  async read(dir: string): Promise<Array<[session: string, units: string[]]>> {
    const kept = this.kept.get(dir) ?? await this.load(dir)
    const to = Date.now() - SLACK_MS
    // A look dated ahead of the clock now (it was set back) says nothing of what was written since.
    const changed = kept.to && kept.to <= to + SLACK_MS ? await written(dir, kept.to).catch(() => null) : null
    const named = new Map(changed ? kept.named : [])
    for (const file of changed ?? []) named.delete(session(file))
    const found = new Map<string, Set<string>>()
    let whole = true
    const add = (read: { out: string; whole: boolean }) => {
      whole &&= read.whole
      for (const line of read.out.split('\n')) {
        const colon = line.indexOf(':')
        if (colon < 0) continue
        const id = session(line.slice(0, colon)), units = found.get(id) ?? new Set()
        for (const name of this.unitNames(line.slice(colon + 1))) units.add(name)
        if (units.size) found.set(id, units)
      }
    }
    if (!changed) add(await grep(['-r', '--include=*.md', COMMANDS, dir]))
    else for (let i = 0; i < changed.length; i += AT_ONCE) add(await grep([COMMANDS, ...changed.slice(i, i + AT_ONCE)]))
    for (const [id, units] of found) named.set(id, [...units])
    for (const id of [...named.keys()]) if (!found.has(id) && !fs.existsSync(path.join(dir, `${id}.md`))) named.delete(id)
    // A read that broke off is no word on what the rest names: the next look reads the same ones again.
    if (!whole) return [...named].reverse()
    this.kept.set(dir, { to, named })
    if (!changed || changed.length) await this.hub.store.db.execute({
      sql: `INSERT INTO ${TABLE} (dir, rule, read_to, named) VALUES (?, ?, ?, ?) ON CONFLICT(dir) DO UPDATE SET rule = excluded.rule, read_to = excluded.read_to, named = excluded.named`,
      args: [dir, COMMANDS, to, JSON.stringify([...named])],
    }).catch(() => {}) // A full disk: it is known here, and read once more at the next start.
    return [...named].reverse()
  }

  // What another rule found is not this one's: then all of it is read once more.
  private async load(dir: string): Promise<Kept> {
    await this.hub.store.db.execute(`CREATE TABLE IF NOT EXISTS ${TABLE} (dir TEXT PRIMARY KEY, rule TEXT NOT NULL, read_to INTEGER NOT NULL, named TEXT NOT NULL)`)
    const row = (await this.hub.store.db.execute({ sql: `SELECT read_to, named FROM ${TABLE} WHERE dir = ? AND rule = ?`, args: [dir, COMMANDS] })).rows[0]
    return row ? { to: Number(row['read_to']), named: new Map(JSON.parse(String(row['named'])) as Array<[string, string[]]>) } : { to: 0, named: new Map() }
  }
}

const session = (file: string) => path.basename(file, '.md')
// Nothing found is an exit of 1, a file that has just gone one of 2: what was found stands.
const grep = (args: string[]) => exec('grep', ['-o', '-H', '-E', ...args], { maxBuffer: 64 << 20 }).then((r) => ({ out: r.stdout, whole: true }),
  (e: { stdout?: string; code?: unknown }) => ({ out: e.stdout ?? '', whole: e.code === 1 || e.code === 2 }))

// The transcripts written, or put there, since `ms`: by the time the file system itself keeps, which a copy cannot carry over.
async function written(dir: string, ms: number): Promise<string[]> {
  const { stdout } = await exec('find', [dir, '-name', '*.md', '-newerct', `@${(ms / 1000).toFixed(3)}`, '-print0'], { maxBuffer: 64 << 20 })
  return stdout.split('\0').filter(Boolean)
}
