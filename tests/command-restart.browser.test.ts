// A command attempt across a browser restart, and across an owner change,
// between its POST and the answer. Real recovery controls and storage; only
// the transport is synthetic, and it counts across pages of one profile.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
let browser: Browser, script: string
const origin = 'http://127.0.0.1:8712'
type Call = { words?: string; file?: string; attempt?: string }
type State = { calls: Call[]; uploads: string[]; keys: string[]; forms: Record<string, unknown>[]; receipts: string[]; recovery: string[] }
beforeAll(async () => {
  if (!executablePath) return
  const bundle = await build({ bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'no-extension-catalogue', setup(b) {
      b.onLoad({ filter: /\/vocorum-commands\.tsx$/ }, () => ({ contents: 'export const isVocorum = () => false' }))
    } }],
    stdin: { loader: 'jsx', resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { useState, useRef } from 'react'
      import { createRoot } from 'react-dom/client'
      import { useSlashCommand } from './SlashCommand.tsx'
      import { store } from './store.ts'
      import { api } from './api.ts'
      import { bindInput } from './input-owner.ts'
      import { saveFiles } from './voiceDraft.ts'
      const me = { id: '31', username: 'Reader' }, channelId = '71', name = 'sample'
      const spec = { name, id: '41', description: 'Sample', options: [{ name: 'file', type: 11, required: true }, { name: 'words', type: 3 }] }
      const form = { id: spec.id, name, text: '/sample file: sample.txt words: first', picked: {}, files: { file: { name: 'sample.txt', id: '101', uploading: false } } }
      const bind = bot => {
        const state = { me, users: [me], guild: { id: '12' }, bot: { id: bot }, input_guild_id: '12', channels: [{ id: channelId, type: 0 }], threads: [], features: [] }
        bindInput(state); store.data.state = state
      }
      bind('20')
      store.commandsFor = () => [spec]
      // The profile's log: a POST made before a restart still counts.
      const log = (k, v) => localStorage.setItem('fixture:' + k, JSON.stringify([...JSON.parse(localStorage.getItem('fixture:' + k) ?? '[]'), v]))
      const read = k => JSON.parse(localStorage.getItem('fixture:' + k) ?? '[]')
      let hold, release, finish, run, setText, acknowledged = true, receipts = []
      const pause = async phase => { if (hold === phase) { hold = null; await new Promise(done => { release = done }) } }
      api.upload = async blob => { log('uploads', await blob.text()); await pause('upload'); return { id: String(300 + read('uploads').length) } }
      api.command = async (channel, n, options, attempt) => {
        const flat = options.flatMap(o => o.options ?? [o])
        log('calls', { words: flat.find(o => o.name === 'words')?.value, file: flat.find(o => o.name === 'file')?.value, ...(attempt && { attempt }) })
        await pause('reply')
        return { acknowledged, interactionId: '7' + read('calls').length, type: acknowledged ? 4 : null, data: null }
      }
      function Editor() {
        const [command, setCommand] = useState(null), [text, set] = useState(''), textarea = useRef(null)
        setText = set
        const actions = useSlashCommand({ command, setCommand, text, caret: text.length, textarea, channelId, channels: [], desktop: false,
          app: null, replaceRange: (a, b, insert) => set(text.slice(0, a) + insert + text.slice(b)), onResult: (r, n) => receipts.push(n + ':' + r.interactionId), onError: () => {} })
        run = command ? actions.run : null
        return <><textarea ref={textarea} onChange={e => set(e.target.value)} value={text} />{actions.header}{actions.send}</>
      }
      window.scene = {
        async seed() {
          const key = 'outbox:command:20.12:31:71:505'
          await saveFiles(key, [{ key: 'file', name: 'sample.txt', description: '', spoiler: false, blob: new Blob(['first']) }])
          localStorage.setItem(key, JSON.stringify(form))
        },
        render() { createRoot(document.getElementById('root')).render(<Editor />) },
        bind,
        ack(value) { acknowledged = value },
        start(phase) { hold = phase; finish = run() },
        held() { return !!release },
        async resume() { release(); await finish },
        async run() { await run?.() },
        edit() { setText(t => t.replace('first', 'edited')) },
        state() {
          const keys = Object.keys(localStorage).filter(k => k.startsWith('outbox:command:'))
          return { calls: read('calls'), uploads: read('uploads'), keys, forms: keys.map(k => JSON.parse(localStorage.getItem(k))), receipts,
            recovery: [...document.querySelectorAll('.command-unanswered, .command-working')].map(e => e.textContent) }
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

const measured: Record<string, unknown> = {}
afterAll(() => { if (process.env['MEASURE']) fs.writeFileSync(process.env['MEASURE'], JSON.stringify(measured, null, 2) + '\n', { flag: 'wx', mode: 0o600 }) })

async function profile() {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', r => r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : r.abort())
  const open = async (seed = false) => {
    const p = await context.newPage()
    await p.goto(origin); await p.addScriptTag({ content: script })
    if (seed) await p.evaluate('scene.seed()')
    await p.evaluate('scene.render()')
    return p
  }
  const review = async (p: Page) => {
    await p.getByRole('button', { name: 'Review /sample' }).click({ timeout: 1800 })
    await p.getByRole('alert').filter({ hasText: 'Check the thread before sending again.' }).waitFor({ timeout: 1800 })
  }
  const held = async (p: Page, phase: string) => {
    await p.evaluate(`scene.start('${phase}')`)
    await p.waitForFunction('scene.held()', undefined, { timeout: 1800 })
  }
  const state = (p: Page) => p.evaluate<State>('scene.state()')
  return { context, open, review, held, state }
}

// The restart is a closed page. Its POST went out; no answer reached it.
for (const then of ['unchanged', 'edited'] as const) test.skipIf(!executablePath)(`restart after POST, then ${then} run`, async () => {
  const { context, open, review, held, state } = await profile()
  try {
    const a = await open(true)
    await review(a)
    await held(a, 'reply')
    await a.close()
    const c = await open()
    await c.getByRole('button', { name: 'Review /sample' }).waitFor({ timeout: 1800 })
    const restarted = await state(c)
    await review(c)
    if (then === 'edited') await c.evaluate('scene.edit()')
    await c.evaluate('scene.run()')
    const after = await state(c)
    measured[`restart-${then}`] = { restarted, after }
    // An unanswered attempt is never lost, and says which attempt it was.
    expect(restarted.keys).toHaveLength(1)
    const attempt = (restarted.forms[0] as { attempt?: string }).attempt
    expect(attempt).toBeTypeOf('string')
    expect(after.calls[0]!.attempt).toBe(attempt)
    // Running it unchanged repeats that attempt for the hub to recognise. An
    // edit after the warning is a new attempt, explicitly chosen.
    if (then === 'unchanged') expect(after.calls[1]!.attempt).toBe(attempt)
    else expect(after.calls[1]).toMatchObject({ words: 'edited' })
    if (then === 'edited') expect(after.calls[1]!.attempt).not.toBe(attempt)
    expect(after.keys).toEqual([])
  } finally { await context.close() }
})

test.skipIf(!executablePath)('a reference from an unacknowledged answer survives a restart', async () => {
  const { context, open, review, state } = await profile()
  try {
    const a = await open(true)
    await review(a)
    await a.evaluate('scene.ack(false); scene.run()')
    await a.close()
    const c = await open()
    await c.getByRole('button', { name: 'Review /sample' }).waitFor({ timeout: 1800 })
    const s = await state(c)
    measured['no-ack-restart'] = s
    expect(s.calls).toHaveLength(1)
    // The reference is kept with the run and given by its Copy Run ID, never on the line (errors rule).
    expect(s.forms[0]).toMatchObject({ ref: '71' })
    expect(s.recovery.join(' ')).toContain('Copy run ID')
    expect(s.recovery.join(' ')).not.toMatch(/\bRef\b|71/)
  } finally { await context.close() }
})

// What stands in the way is the page's own timings (keep-text.ts): they go, as for a message.
test.skipIf(!executablePath)('no room because of the page\'s own timings: they go, and the command runs', async () => {
  const { context, open, review, state } = await profile()
  try {
    const p = await open(true)
    await review(p)
    await p.evaluate(() => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('outbox:') && this.getItem('perf') !== null) throw new DOMException('Full', 'QuotaExceededError')
        set.call(this, key, value)
      }
      localStorage.setItem('perf', '{}')
    })
    await p.evaluate('scene.run()')
    expect(await state(p)).toMatchObject({ calls: [{ words: 'first' }], keys: [] })
  } finally { await context.close() }
})

test.skipIf(!executablePath)('no room on the device: the command does not run, says why, and its form stays', async () => {
  const { context, open, review, state } = await profile()
  try {
    const p = await open(true)
    await review(p)
    const before = (await state(p)).keys
    await p.evaluate(() => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('outbox:')) throw new DOMException('Full', 'QuotaExceededError')
        set.call(this, key, value)
      }
    })
    await p.evaluate('scene.run()')
    await p.getByRole('alert').filter({ hasText: 'Could not save this command on this device. Free some space and try again.' }).waitFor({ timeout: 1800 })
    expect(await state(p)).toMatchObject({ calls: [], keys: before })
  } finally { await context.close() }
})

for (const phase of ['upload', 'reply'] as const) test.skipIf(!executablePath)(`owner changes during ${phase}, then returns`, async () => {
  const { context, open, review, held, state } = await profile()
  try {
    const a = await open(true)
    await review(a)
    await held(a, phase)
    await a.evaluate("scene.bind('21')")
    await a.evaluate('scene.resume()')
    const during = await state(a)
    await a.close()
    const c = await open()
    const back = await state(c)
    measured[`owner-${phase}`] = { during, back }
    // The old owner's answer is not shown to the new owner.
    expect(during.receipts).toEqual([])
    if (phase === 'reply') {
      // Acknowledged: the attempt is retired, so its owner is not asked to run it again.
      expect(during.calls).toHaveLength(1)
      expect(back.keys).toEqual([])
    } else {
      // Never posted. It stays for its owner to review, not as an unanswered command.
      expect(during.calls).toHaveLength(0)
      expect(back.keys).toHaveLength(1)
    }
  } finally { await context.close() }
})
