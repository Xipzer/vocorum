// A restart of the hub refuses nobody where the service manager holds its ports meanwhile (src/open-door.ts). systemd's part
// is played here: a shell has the open port, as systemd's store does, and gives it to each hub it starts.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { hubPaths, initHub, readSecret } from '../src/config.ts'
import { folderOwner } from '../src/folder-owner.ts'
import { holdDoors, listenAt, takeDoors } from '../src/open-door.ts'
import { waitFor } from './helpers.ts'

const roots: string[] = [], servers: net.Server[] = []
const folder = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-door-'))
  roots.push(root)
  return root
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const server of servers.splice(0)) server.close()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
const fdOf = (server: net.Server) => (server as unknown as { _handle: { fd: number } })._handle.fd
const open = async (server: net.Server) => {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as net.AddressInfo).port
}

// What systemd-notify was asked, in place of it.
function played() {
  const dir = folder(), said = path.join(dir, 'said')
  fs.writeFileSync(path.join(dir, 'systemd-notify'), `#!/bin/sh\nprintf '%s|' "$@" >> ${said}\n[ -e /proc/self/fd/3 ] && readlink /proc/self/fd/3 >> ${said} || echo >> ${said}\n`, { mode: 0o755 })
  vi.stubEnv('PATH', `${dir}:${process.env['PATH']}`)
  return () => (fs.existsSync(said) ? fs.readFileSync(said, 'utf8').trim().split('\n').sort() : [])
}

test.runIf(process.platform === 'linux')('before a restart each open port is given to systemd by its name; without one that takes it, nothing is', async () => {
  const said = played(), port = await open(net.createServer())
  servers.pop()!.close()
  await vi.waitFor(async () => { const server = net.createServer(); servers.push(server); await listenAt(server, port, '127.0.0.1') })
  expect(await holdDoors()).toBe(0)
  expect(said()).toEqual([])
  vi.stubEnv('NOTIFY_SOCKET', '/run/none')
  takeDoors()
  expect(process.env['NOTIFY_SOCKET'], 'nothing it starts speaks for the hub').toBeUndefined()
  expect(await holdDoors()).toBe(1)
  expect(said()).toEqual([expect.stringMatching(new RegExp(`^--fd=3\\|--fdname=127\\.0\\.0\\.1%20${port}\\|FDSTORE=1\\|socket:`))])
})

test.runIf(process.platform === 'linux')('who comes while the hub is away waits, and the next one answers him', async () => {
  const root = folder(), paths = hubPaths(root), holder = net.createServer(), spare = net.createServer()
  const said = played(), port = await open(holder), other = await open(spare)
  initHub(paths, { port })
  // A line on its standard input: the hub it runs is to end, and the next begins.
  const manager = spawn('sh', ['-c', `while :; do sh -c 'export LISTEN_PID=$$; exec ${process.execPath} --import tsx src/cli.ts start' & hub=$!; read next || break; kill $hub; wait $hub; [ "$next" = away ] && read next; done; kill $hub; wait $hub`], {
    env: { ...process.env, VOCORUM_DIR: root, VOCORUM_KIMAKI_DIRS: root, NOTIFY_SOCKET: '/run/none', LISTEN_FDS: '2', LISTEN_FDNAMES: `127.0.0.1%20${port}:127.0.0.1%20${other}` }, stdio: ['pipe', 'ignore', 'ignore', fdOf(holder), fdOf(spare)],
  })
  const over = new Promise((resolve) => manager.once('exit', resolve))
  try {
    // From here on the shell alone has them.
    for (const server of servers.splice(0)) server.close()
    const ask = async () => (await (await fetch(`http://127.0.0.1:${port}/admin/stats`, { headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(60_000) })).json()) as { pid?: number }
    await ask()
    // A program the hub starts must not keep them open after it.
    const flags = (fd: number) => parseInt(/flags:\s*(\d+)/.exec(fs.readFileSync(`/proc/${folderOwner(paths)!.pid}/fdinfo/${fd}`, 'utf8'))![1]!, 8)
    expect(flags(3) & 0o2000000).toBe(0o2000000)
    const first = folderOwner(paths)!.pid
    manager.stdin!.write('away\n')
    await waitFor(() => !folderOwner(paths), { timeout: 20_000 })
    let answered = false
    const waits = ask().then(() => (answered = true))
    await new Promise((r) => setTimeout(r, 400))
    expect(answered).toBe(false)
    manager.stdin!.write('on\n')
    await waits
    expect(folderOwner(paths)!.pid).not.toBe(first)
    // Each hub took them out of the store as it began, the one no setting asks for too: a hub that dies closes its ports.
    const out = [port, other].map((one) => `FDSTOREREMOVE=1|FDNAME=127.0.0.1%20${one}|`).sort()
    await vi.waitFor(() => expect(said()).toEqual([...out, ...out].sort()))
  } finally {
    manager.stdin!.end()
    await over
  }
}, 120_000)
