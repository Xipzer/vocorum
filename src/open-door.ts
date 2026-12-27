// A restart closes the hub's ports for a second or two, and whoever asks meanwhile is refused: a device tries again and says
// that the hub is away, what an agent was sending fails. Where the service manager can hold a listening port for the hub in
// between (systemd: its file descriptor store), the ports stay open instead: who comes waits at the door, in the system's own
// queue, and the hub that starts next answers. Asked for by what restarts the hub, right before it does (Hub.lastCall), and
// only for a version that knows it: another would find its own ports taken. A hub that is stopped for good, or that dies, has
// kept nothing, and refuses at once as ever. So does one that fails to start: it takes the ports out of the store first of all.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

/** Whether the version in this folder, about to be started, takes over ports that were held: its build reads their names. */
export function knowsDoor(folder: string) {
  try {
    return fs.readFileSync(path.join(folder, 'dist/hub.mjs')).includes('LISTEN_FDNAMES')
  } catch {
    return false
  }
}
/** A last call that no stop follows: from then on a stop closes the ports again. */
const FORGET_MS = 90_000
// systemd passes them from this number on.
const FIRST = 3

const nameOf = (host: string, port: number) => encodeURIComponent(`${host} ${port}`)
/** What listens, and by which name another start of the same settings asks for it. */
const open = new Map<net.Server, string>()
let held: string[] = [], forget: NodeJS.Timeout | undefined

// Where systemd listens to this hub; set for a unit that may say something, which one written before this may not. Taken out
// of the environment: what the hub starts has nothing to say for it.
let socket: string | undefined
/** Says `words` to systemd for each of these names, with its port where one is given; those that were taken. One shell for all
 *  of them: each program started from here holds the hub up for some milliseconds. */
const tell = (words: string, names: string[], fds: number[] = []) => new Promise<string[]>((resolve) => {
  if (!socket || !names.length) return resolve([])
  const each = `i=${FIRST}; for name; do systemd-notify ${words} && echo "$name"; i=$((i + 1)); done`
  const said = spawn('sh', ['-c', each, 'sh', ...names], { env: { ...process.env, NOTIFY_SOCKET: socket }, stdio: ['ignore', 'pipe', 'ignore', ...fds], timeout: 5000 })
  let taken = ''
  said.stdout!.setEncoding('utf8').on('data', (text) => (taken += text))
  said.once('error', () => resolve([])).once('close', () => resolve(taken.split('\n').filter(Boolean)))
})
const letGo = (names: string[]) => tell('FDSTOREREMOVE=1 "FDNAME=$name"', names)

/** The ports this process was started with, by address and port. Read once, and not passed on to what it starts. */
function given(env: NodeJS.ProcessEnv = process.env) {
  const doors = new Map<string, number>()
  const names = env['LISTEN_PID'] === String(process.pid) ? (env['LISTEN_FDNAMES'] ?? '').split(':') : []
  names.slice(0, Number(env['LISTEN_FDS']) || 0).forEach((name, i) => {
    if (doors.has(name)) fs.closeSync(FIRST + i)
    else doors.set(name, FIRST + i)
  })
  for (const name of ['LISTEN_PID', 'LISTEN_FDS', 'LISTEN_FDNAMES']) delete env[name]
  if (doors.size) void letGo([...doors.keys()])
  return doors
}
let doors: Map<string, number> | undefined

/** Called first of all in a start. */
export function takeDoors() {
  socket = process.env['NOTIFY_SOCKET'] ?? socket
  delete process.env['NOTIFY_SOCKET']
  doors ??= given()
}

/** `server` listens on this address and port, or goes on where the hub before it stopped. */
export function listenAt(server: net.Server, port: number, host: string): Promise<void> {
  const name = nameOf(host, port), fd = doors?.get(name)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    const ready = () => {
      server.off('error', reject)
      // Port 0 (tests): the next start gets another one.
      if (port) open.set(server, name)
      server.once('close', () => open.delete(server))
      resolve()
    }
    if (fd === undefined) return void server.listen(port, host, ready)
    doors!.delete(name)
    server.listen({ fd }, ready)
  })
}

/** Every port has its server by now: what is left of the ones given belongs to none (its setting changed). */
export function closeOthers() {
  for (const fd of doors?.values() ?? []) fs.closeSync(fd)
  doors?.clear()
}

/** The hub is about to be restarted: its ports are held by the service manager until the next one takes them. */
export async function holdDoors(): Promise<number> {
  const ports = [...open].map(([server, name]) => ({ name, fd: (server as unknown as { _handle?: { fd?: number } })._handle?.fd ?? -1 })).filter(({ fd }) => fd >= 0)
  held = await tell('--fd=$i "--fdname=$name" FDSTORE=1', ports.map(({ name }) => name), ports.map(({ fd }) => fd))
  clearTimeout(forget)
  forget = setTimeout(() => void letGo(held.splice(0)), FORGET_MS)
  forget.unref()
  return held.length
}
