// The safe half of a hub update (updates.ts): the new version is built in a folder of its own and
// started once on a copy of the hub's data before the running hub is touched, and a rollback puts
// the databases back as they were before the update, in case the new version changed them.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { HubPaths } from './config.ts'

const DATABASES = ['hub.db', 'twin.db']

// Where a new version is built and tried: inside the hub's own folder (never in a backup).
export const stageRoot = (paths: HubPaths) => path.join(paths.root, 'updates')

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })

// Starts the built version in `tree` on a copy of the databases in `data` (a backup folder), on
// another loopback port, and waits until it answers. It reaches nothing outside: no private
// listener, no public address, no pushes, no schedules, no Kimaki folders. Throws with the end of
// its log when it does not start within `seconds`.
export async function rehearse(paths: HubPaths, tree: string, data: string, seconds = 60): Promise<void> {
  fs.mkdirSync(stageRoot(paths), { recursive: true, mode: 0o700 })
  const dir = fs.mkdtempSync(path.join(stageRoot(paths), 'rehearse-'))
  fs.chmodSync(dir, 0o700)
  let child: ReturnType<typeof spawn> | null = null
  try {
    for (const file of [...DATABASES, 'admin-token', 'signing-key']) fs.copyFileSync(path.join(data, file), path.join(dir, file))
    const port = await freePort()
    const config = JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8')) as Record<string, unknown>
    delete config['privateListener']
    config['publicUrl'] = null
    config['port'] = port
    config['updates'] = 'off'
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config), { mode: 0o600 })
    const { openSqlite } = await import('./sqlite.ts')
    const db = openSqlite(`file:${path.join(dir, 'hub.db')}`)
    try {
      for (const table of ['push_subscriptions', 'schedules']) {
        const exists = await db.execute(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='${table}'`)
        if (exists.rows.length) await db.execute(`DELETE FROM ${table}`)
      }
    } finally {
      db.close()
    }
    const log = fs.openSync(path.join(dir, 'log'), 'w')
    child = spawn(process.execPath, [path.join(tree, 'dist/hub.mjs'), 'start'], {
      cwd: tree,
      stdio: ['ignore', log, log],
      windowsHide: true,
      env: { ...process.env, VOCORUM_DIR: dir, VOCORUM_KIMAKI_DIRS: path.join(dir, 'none'), VOCORUM_SYSTEMCTL: process.platform === 'win32' ? 'false' : '/bin/false', VOCORUM_UI_BUNDLES: '' },
    })
    fs.closeSync(log)
    let exited = false
    child.once('exit', () => (exited = true))
    const token = fs.readFileSync(path.join(dir, 'admin-token'), 'utf8').trim()
    const until = Date.now() + seconds * 1000
    while (Date.now() < until && !exited) {
      await new Promise((r) => setTimeout(r, 500))
      const ok = await fetch(`http://127.0.0.1:${port}/admin/stats`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) }).then(
        (r) => r.ok,
        () => false,
      )
      if (ok) return
    }
    const tail = fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').slice(-5).join('\n')
    throw new Error(`The new version did not start on a copy of the hub's data${exited ? '' : ` within ${seconds} s`}.${tail ? `\n${tail}` : ''}`)
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise((r) => {
        const t = setTimeout(() => (child!.kill('SIGKILL'), r(null)), 6000)
        child!.once('exit', () => (clearTimeout(t), r(null)))
      })
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// A rollback cannot swap the databases under a running hub, so it leaves word for the next start
// (cli.ts `start`, before anything opens them): put the databases back from this backup folder.
const marker = (paths: HubPaths) => path.join(paths.root, 'restore-on-start.json')

export function restoreOnStart(paths: HubPaths, backup: string) {
  fs.writeFileSync(marker(paths), JSON.stringify({ from: backup, at: Date.now() }), { mode: 0o600 })
}

// Called by `start`. Returns the folder the databases came back from, or null. Only a backup of
// this hub (in its backups folder, with both databases) is taken; the files that were there are
// kept beside them as *.failed until the next one.
export function restorePending(paths: HubPaths): string | null {
  let from: string
  try {
    from = (JSON.parse(fs.readFileSync(marker(paths), 'utf8')) as { from: string }).from
  } catch {
    return null
  }
  fs.rmSync(marker(paths), { force: true })
  const backups = path.resolve(paths.root, 'backups') + path.sep
  if (typeof from !== 'string' || !path.resolve(from).startsWith(backups) || !DATABASES.every((f) => fs.existsSync(path.join(from, f)))) return null
  for (const name of DATABASES) {
    const live = path.join(paths.root, name)
    for (const side of ['', '-wal', '-shm']) {
      fs.rmSync(`${live}${side}.failed`, { force: true })
      if (fs.existsSync(`${live}${side}`)) fs.renameSync(`${live}${side}`, `${live}${side}.failed`)
    }
    fs.copyFileSync(path.join(from, name), `${live}.restoring`)
    fs.chmodSync(`${live}.restoring`, 0o600)
    fs.renameSync(`${live}.restoring`, live)
  }
  return from
}
