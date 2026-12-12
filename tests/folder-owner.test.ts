// One folder, one hub. A hub owns its folder from the first thing its start does to the end of a
// clean stop (owner.pid in it), so what asks whether a hub runs there does not depend on its port
// alone, which stays closed for a while during a start.
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, test } from 'vitest'
import { hubPaths, initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub, waitFor } from './helpers.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })

test('a hub owns its folder while it runs, and a clean stop gives it up', async () => {
  const t = await startTestHub()
  const owner = path.join(t.paths.root, 'owner.pid')
  expect(JSON.parse(fs.readFileSync(owner, 'utf8'))).toMatchObject({ pid: process.pid })
  await t.hub.stop()
  expect(fs.existsSync(owner)).toBe(false)
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test('a second hub on the same folder refuses at once and says why; the first keeps it until it stops', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-owner-'))
  roots.push(root)
  const paths = hubPaths(root)
  const port = await freePort()
  const config = initHub(paths, { port })
  const env = { ...process.env, VOCORUM_DIR: root }
  const first = spawn(process.execPath, ['bin/vocorum.js', 'start'], { env, stdio: 'ignore' })
  const exited = new Promise((resolve) => first.once('exit', resolve))
  try {
    await waitFor(() => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false), { timeout: 60_000 })
    const owner = path.join(root, 'owner.pid')
    const held = fs.readFileSync(owner, 'utf8')

    // `vocorum start` again: it ends at once, before it opens a database.
    const second = await promisify(execFile)(process.execPath, ['bin/vocorum.js', 'start'], { env, timeout: 30_000 }).then(() => 'started', (e: { stderr: string }) => e.stderr)
    expect(second).toMatch(/A hub is already running from .* \(pid \d+\)/)
    // A hub made in another process does the same.
    const other = new Hub({ paths, config, port: 0, webDir: path.join(root, 'web') })
    try {
      await expect(other.start()).rejects.toThrow(/A hub is already running from .* \(pid \d+\)/)
    } finally {
      other.store.close()
      await other.twin.prisma.$disconnect()
    }
    expect(fs.readFileSync(owner, 'utf8')).toBe(held)

    first.kill('SIGTERM')
    await exited
    expect(fs.existsSync(owner)).toBe(false)
  } finally {
    first.kill('SIGKILL')
  }
}, 90_000)
