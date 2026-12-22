// WebKit's databases live in a process of its own, which a phone may end while the app sleeps. The page is then
// refused any new connection until it is loaded again. What he records, picks and is sent must still be kept, what
// was kept must still be read, and a sign-out must still take it all. The real process is ended, in a profile on disk.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'

const executablePath = path.join(os.homedir(), '.cache/ms-playwright/webkit-2248/pw_run.sh')
const ready = fs.existsSync(executablePath)
const origin = 'http://127.0.0.1:8713'
let script: string, profile: string

beforeAll(async () => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-lost-'))
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { bindInput, inputHub } from './input-owner.ts'
      import { voiceKey, sentKey, listVoice, saveVoice, saveFiles, loadFiles, forgetVoice } from './voiceDraft.ts'
      import { openMessages, keepPage, flushKept, keptRead, keptPage, forgetMessages } from './message-cache.ts'
      const me = { id: '31', username: 'Reader' }, state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: '71', type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state
      const box = voiceKey(inputHub(state), me.id, '71'), text = (b) => b.text()
      let round = 0
      window.phone = {
        async keep() {
          const n = String(++round)
          const key = sentKey(box, '50' + n)
          const note = await saveVoice(key, { key, nonce: '50' + n, name: 'voice-message.m4a', blob: new Blob(['note ' + n], { type: 'audio/mp4' }), wanted: false })
          await saveFiles('draft:71', [{ key: 'f' + n, name: 'file ' + n, description: '', spoiler: false, file: { name: 'one.txt', type: 'text/plain', lastModified: 1 }, blob: new File(['file ' + n], 'one.txt', { type: 'text/plain' }) }])
          await openMessages('20:31')
          keepPage('71', [{ id: '9' + n, channel_id: '71', content: 'message ' + n, author: me, attachments: [], embeds: [], mentions: [], timestamp: '2026-12-22T14:00:00.000Z' }])
          await flushKept()
          return note
        },
        async read() {
          const [notes, files] = await Promise.all([listVoice(), loadFiles('draft:71'), keptRead()])
          return { notes: await Promise.all(notes.map((d) => d.blob instanceof Blob ? text(d.blob) : 'not a Blob')), files: await Promise.all((files ?? []).map((f) => f.blob instanceof Blob ? text(f.blob) : 'not a Blob')) }
        },
        messages: async () => { await openMessages('20:31'); await keptRead(); return keptPage('71')?.map((m) => m.content) },
        out: () => Promise.all([forgetVoice(), forgetMessages()]).then(() => 'gone'),
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
}, 60_000)
afterAll(() => { fs.rmSync(profile, { recursive: true, force: true }) })

type Phone = { phone: { keep: () => Promise<boolean>; read: () => Promise<{ notes: string[]; files: string[] }>; messages: () => Promise<string[] | undefined>; out: () => Promise<string> } }
// The processes this test's browser started, so no other browser on the machine is touched.
const below = (pid: number): number[] => {
  let kids: number[] = []
  try { kids = execFileSync('pgrep', ['-P', String(pid)]).toString().trim().split('\n').map(Number) } catch { /* none */ }
  return kids.flatMap((k) => [k, ...below(k)])
}
const storage = () => below(process.pid).filter((pid) => { try { return /NetworkProc/.test(fs.readFileSync(`/proc/${pid}/comm`, 'utf8')) } catch { return false } })

test.skipIf(!ready)('the storage process is ended under the page, twice: notes, files and messages are kept and read as before, and a sign-out takes them', async () => {
  const context = await webkit.launchPersistentContext(profile, { executablePath, serviceWorkers: 'block' })
  try {
    const open = async () => {
      const p = await context.newPage()
      await p.route('**/*', (r) => (r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort()))
      await p.goto(origin)
      await p.addScriptTag({ content: script })
      return p
    }
    const p = await open()
    const end = async () => {
      const pids = storage()
      expect(pids.length).toBeGreaterThan(0)
      for (const pid of pids) process.kill(pid, 'SIGKILL')
      await p.waitForTimeout(300)
    }
    const run = <K extends keyof Phone['phone']>(what: K) => p.evaluate((what) => (window as unknown as Phone).phone[what](), what) as ReturnType<Phone['phone'][K]>
    expect(await run('keep')).toBe(true)
    for (const n of ['1', '2']) {
      await end()
      expect(await run('read')).toEqual({ notes: Array.from({ length: Number(n) }, (_, i) => `note ${i + 1}`), files: [`file ${n}`] })
      expect(await run('keep')).toBe(true)
      expect((await run('read')).files).toEqual([`file ${Number(n) + 1}`])
    }
    // What was kept through the frame is there for the next start.
    const next = await open()
    const seen = () => next.evaluate(async () => { const { phone } = window as unknown as Phone; return { ...await phone.read(), messages: await phone.messages() } })
    expect(await seen()).toEqual({ notes: ['note 1', 'note 2', 'note 3'], files: ['file 3'], messages: ['message 3'] })
    await next.close()
    await end()
    expect(await run('out')).toBe('gone')
    const after = await open()
    expect(await after.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual([])
  } finally { await context.close() }
}, 60_000)
