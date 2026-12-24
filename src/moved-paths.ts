// A backup put back on another computer, or for a person of another name there: what it says of
// folders is where they were. What lay in the hub's folder is in the new one, and a project keeps its
// place in the person's own folder, where it is to be copied to.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeWhole } from './whole-file.ts'

export type MadeIn = { root: string; home: string }

/** What of `file` lies in `folder`, in parts; null when it does not. Either computer may be a Windows one. */
function within(file: string, folder: string): string[] | null {
  const parts = (p: string) => p.split(/[\\/]/).filter((part, i) => part || i === 0)
  const a = parts(file), b = parts(folder)
  return b.every((part, i) => part === a[i]) ? a.slice(b.length) : null
}

export function movedPath(file: string, was: MadeIn, root: string, home = os.homedir()): string {
  const inHub = within(file, was.root)
  if (inHub) return path.join(root, ...inHub)
  const inHome = within(file, was.home)
  return inHome && !fs.existsSync(file) ? path.join(home, ...inHome) : file
}

/** The folders of Kimaki's channels and routines, and where new projects go. `was`: what the backup says; one from before it did is read from the folders themselves. */
export async function movePaths(root: string, was?: MadeIn): Promise<void> {
  const { openSqlite } = await import('./sqlite.ts')
  const file = path.join(root, 'kimaki-data', 'kimaki.db')
  const db = fs.existsSync(file) ? openSqlite(`file:${file}`) : null
  try {
    // A Kimaki that has not run yet has no such table.
    const dirs = async (table: string, column: string) => (await db?.execute(`SELECT DISTINCT ${column} AS dir FROM ${table} WHERE ${column} IS NOT NULL`).catch(() => null))?.rows.map((row) => String(row['dir'])) ?? []
    if (!was) {
      const old = (await dirs('channel_directories', 'directory')).map((dir) => /^(.*[\\/]\.vocorum)[\\/]kimaki-data(?:[\\/]|$)/.exec(dir)?.[1]).find(Boolean)
      if (!old) return
      was = { root: old, home: old.replace(/[\\/]\.vocorum$/, '') }
    }
    if (was.root === root && was.home === os.homedir()) return
    for (const [table, column] of [['channel_directories', 'directory'], ['scheduled_tasks', 'project_directory']] as const) {
      for (const dir of await dirs(table, column)) {
        const now = movedPath(dir, was, root)
        if (now !== dir) await db!.execute({ sql: `UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, args: [now, dir] })
      }
    }
  } finally {
    db?.close()
  }
  const at = path.join(root, 'config.json')
  const config = JSON.parse(fs.readFileSync(at, 'utf8')) as { projectsRoot?: string | null }
  if (!config.projectsRoot) return
  const now = movedPath(config.projectsRoot, was, root)
  if (now !== config.projectsRoot) writeWhole(at, `${JSON.stringify({ ...config, projectsRoot: now }, null, 2)}\n`)
}
