// Nothing lost, nothing twice, in order: two hubs in processes of their own write a thousand messages to each other, and are killed
// in the middle of it, one after the other and both at once, while the relay goes away as well.
import { fork, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const EACH = Number(process.env['EACH'] ?? 500)
const folders = roadFolders(), roots: string[] = [], hubs: { kill(): unknown }[] = []
let relay = await fakeRelay()
afterAll(async () => {
  for (const h of hubs) h.kill()
  await relay.stop()
  folders.clean()
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true, maxRetries: 5 })
})

async function own(url: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-friend-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'web'))
  fs.writeFileSync(path.join(root, 'web', 'index.html'), '<!doctype html>')
  let child: ChildProcess, n = 0, waits = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  const h = {
    async start() {
      child = fork(path.join(import.meta.dirname, 'connect-child.mts'), [root, url, folders.dir], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, VOCORUM_DIR: root, HOME: root } })
      let errors = ''
      child.stderr!.on('data', (c) => { errors = (errors + c).slice(-2_000); if (process.env['LOUD']) process.stdout.write(c) })
      const mine = (waits = new Map())
      await new Promise<void>((ok, no) => {
        mine.set(0, { ok, no })
        child.on('message', (m: { n: number; value?: unknown; error?: string }) => { const w = mine.get(m.n); mine.delete(m.n); m.error ? w?.no(new Error(m.error)) : w?.ok(m.value) })
        child.once('exit', () => { for (const w of mine.values()) w.no(new Error(`it ended: ${errors}`)) })
      })
    },
    ask: (op: string, more: object = {}) => new Promise<any>((ok, no) => { waits.set(++n, { ok, no }); child.send({ n, op, ...more }) }),
    root, kill: () => child.kill('SIGKILL'),
    async again(to = EACH, between = () => {}) { child.kill('SIGKILL'); await new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r(0) : child.once('exit', r))); between(); await h.start(); await h.ask('write', { to }) },
  }
  hubs.push(h)
  await h.start()
  return h
}

test(`${EACH} messages each way through kills and cuts`, { timeout: 600_000 }, async () => {
  const [sam, robin] = await Promise.all([own(relay.url), own(relay.url)]) as [Awaited<ReturnType<typeof own>>, Awaited<ReturnType<typeof own>>]
  await robin.ask('yes', { link: (await sam.ask('link')).link })
  await Promise.all([sam.ask('write', { to: EACH }), robin.ask('write', { to: EACH })])
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms)), port = relay.port
  // Only what came over while it was so says that the kills hit something.
  const counts: number[] = []
  for (let i = 0; i < 6; i++) {
    await pause(700 + 333 * i)
    if (i === 3) { await relay.stop(); await pause(1_500); relay = await fakeRelay(port) }
    await Promise.all(i % 3 === 2 ? [sam.again(), robin.again()] : [(i % 3 ? sam : robin).again()])
    counts.push((await sam.ask('chat')).theirs.length)
  }
  const want = Array.from({ length: EACH }, (_, i) => `number ${i + 1}`)
  const done = await waitFor(async () => { const [a, b] = await Promise.all([sam.ask('chat'), robin.ask('chat')]); return a.mine.length >= EACH && b.mine.length >= EACH && a.theirs.length >= EACH && b.theirs.length >= EACH && a.waiting + b.waiting === 0 && [a, b] }, { timeout: 400_000 }) as any[]
  console.log('there after each kill:', counts.join(' '))
  for (const side of done) { expect(side.mine).toEqual(want); expect(side.theirs).toEqual(want) }
})

test('a backup put back on one side: what came after it comes again, and new words go on', { timeout: 200_000 }, async () => {
  const [sam, robin] = await Promise.all([own(relay.url), own(relay.url)]) as [Awaited<ReturnType<typeof own>>, Awaited<ReturnType<typeof own>>], saved = `${sam.root}-saved`
  roots.push(saved)
  await robin.ask('yes', { link: (await sam.ask('link')).link })
  const both = async (a: number, b: number) => waitFor(async () => (await sam.ask('chat')).theirs.length === a && (await robin.ask('chat')).theirs.length === b, { timeout: 60_000 })
  await Promise.all([sam.ask('write', { to: 20 }), robin.ask('write', { to: 20 })])
  await both(20, 20)
  await sam.again(20, () => fs.cpSync(sam.root, saved, { recursive: true }))
  await Promise.all([sam.ask('write', { to: 40 }), robin.ask('write', { to: 40 })])
  await both(40, 40)
  // Robin has nothing new to say, and Sam's hub is that of before.
  await sam.again(20, () => { fs.rmSync(sam.root, { recursive: true }); fs.cpSync(saved, sam.root, { recursive: true }) })
  expect((await sam.ask('chat')).mine).toHaveLength(20)
  await both(40, 40)
  await sam.ask('write', { to: 25 })
  await both(40, 45)
  expect((await sam.ask('chat')).theirs).toEqual(Array.from({ length: 40 }, (_, i) => `number ${i + 1}`))
  await robin.ask('write', { to: 41 })
  await both(41, 45)
})
