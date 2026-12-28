// Mount the actual recovery controls in two offline windows sharing the
// command form and its staged source. Only the transport is synthetic.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
let browser: Browser, script: string
const origin = 'http://127.0.0.1:8711'
type State = { commands: { options: {name: string; value: string}[] }[]; uploads: string[]; form: string | null; bytes: string | null; text: string; errors: string[]; receipts: string[]; keys: string[] }
beforeAll(async () => {
  if (!executablePath) return
  const bundle = await build({ bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'no-extension-catalogue', setup(b) {
      b.onLoad({ filter: /\/vocorum-commands\.tsx$/ }, () => ({ contents: 'export const isVocorum = () => false' }))
      // Delay the result, not the transaction. Another window is free to
      // commit a different staged file while the original caller is waiting.
      b.onResolve({ filter: /\/voiceDraft\.ts$/ }, args => args.importer.endsWith('/outbox.ts') ? { path: 'staging', namespace: 'delay' } : undefined)
      b.onLoad({ filter: /.*/, namespace: 'delay' }, () => ({ resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
        export * from './voiceDraft.ts'
        import { loadFiles as read, takeFiles as take, saveFiles as write } from './voiceDraft.ts'
        export async function loadFiles(...args) { const files = await read(...args); await window.pause?.('read'); return files }
        export async function takeFiles(...args) { const files = await take(...args); await window.pause?.('read'); return files }
        export async function saveFiles(key, files, guard) { const r = await write(key, files, guard); if (files.length) await window.pause?.('stage'); return r }
      ` }))
    } }],
    stdin: { loader: 'jsx', resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { useState, useRef } from 'react'
      import { createRoot } from 'react-dom/client'
      import { useSlashCommand } from './SlashCommand.tsx'
      import { store } from './store.ts'
      import { failureText } from './failure.ts'
      import { api } from './api.ts'
      import { bindInput } from './input-owner.ts'
      import { saveFiles, loadFiles } from './voiceDraft.ts'
      const me = { id: '31', username: 'Reader' }, channelId = '71', name = 'sample'
      const file = 'sample.txt', errors = [], commands = [], uploads = [], receipts = []
      const spec = { name, id: '41', description: 'Sample', options: [{ name: 'file', type: 11, required: true }, { name: 'words', type: 3 }] }
      const form = { id: spec.id, name, text: '/sample file: sample.txt words: first', picked: {}, files: { file: { name: file, id: '101', uploading: false } } }
      const bind = bot => {
        const state = { me, users: [me], guild: { id: '12' }, bot: { id: bot }, input_guild_id: '12', channels: [{ id: channelId, type: 0 }], threads: [], features: [] }
        bindInput(state); store.data.state = state
      }
      bind('20')
      store.commandsFor = () => [spec]
      let key, run, pick, hold, release, finish, root, acknowledged = true
      window.pause = async phase => { if (hold === phase) { hold = null; await new Promise(done => { release = done }) } }
      api.upload = async blob => { uploads.push(await blob.text()); await window.pause('upload'); return { id: '303' } }
      api.command = async (channel, name, options) => { commands.push({ channel, name, options }); await window.pause('reply'); return { acknowledged, interactionId: '777' } }
      const write = async (d, bytes) => {
        await saveFiles(key, [{ key: 'file', name: file, description: '', spoiler: false, blob: new Blob([bytes]) }])
        localStorage.setItem(key, JSON.stringify(d))
      }
      function Editor() {
        const [command, setCommand] = useState(null), [text, setText] = useState(''), textarea = useRef(null)
        const actions = useSlashCommand({ command, setCommand, text, caret: text.length, textarea, channelId, channels: [], desktop: false,
          app: null, replaceRange: (a,b,insert) => setText(text.slice(0,a) + insert + text.slice(b)), onResult: (r,n) => receipts.push(n), onError: e => errors.push(failureText(e)) })
        run = command ? actions.run : null
        pick = () => actions.pick(spec)
        return <><textarea ref={textarea} onChange={e => setText(e.target.value)} onKeyDown={actions.keyDown} value={text} />{actions.header}{actions.send}</>
      }
      window.scene = {
        errors,
        // What the chat's own notice says, and what it offers to press.
        notice: () => [store.data.notice?.text, store.data.notice?.action?.label],
        // Every key with staged command files, read straight from the store.
        staged() {
          return new Promise((done, fail) => {
            const r = indexedDB.open('vocorum-voice-drafts')
            r.onsuccess = () => { const q = r.result.transaction('files').objectStore('files').getAllKeys(); q.onsuccess = () => { r.result.close(); done(q.result.filter(k => String(k).startsWith('outbox:command:'))) } }
            r.onerror = () => fail(r.error)
          })
        },
        // A newer build in another tab: the file store now refuses this one.
        bump() { return new Promise((ok, no) => { const r = indexedDB.open('vocorum-voice-drafts', 99); r.onsuccess = () => { r.result.close(); ok() }; r.onerror = () => no(r.error) }) },
        // (The row is the shared error now: Retry first, its X named by its label.)
        rows() { return [...document.querySelectorAll(':is(.command-unanswered, .command-working) button')].map(b => b.textContent || b.getAttribute('aria-label')) },
        init(old) { key = 'outbox:command:' + (old ? '' : '20.') + '12:31:71:505' },
        async render(textOnly) {
          if (textOnly) {
            spec.options.shift()
            localStorage.setItem(key, JSON.stringify({ ...form, text: '/sample words: first', files: {} }))
          } else await write(form, 'first')
          root = createRoot(document.getElementById('root')); root.render(<Editor />)
        },
        unmount() { root.unmount() },
        mount() { root = createRoot(document.getElementById('root')); root.render(<Editor />) },
        pick() { pick() },
        start(phase) { hold = phase; finish = run() },
        held() { return !!release },
        async resume() { release(); await finish },
        ack(value) { acknowledged = value },
        latest() { key = Object.keys(localStorage).find(k => k.startsWith('outbox:command:')) },
        catalogue(unchanged) { store.commandsFor = () => [{ ...spec, id: unchanged ? spec.id : '42' }] },
        async replace(change) {
          if (change === 'owner') return bind('21')
          if (change === 'round trip') { bind('21'); bind('20') }
          if (change === 'gone') { localStorage.removeItem(key); await saveFiles(key, []) }
          if (change === 'file') await write({ ...form, files: { file: { ...form.files.file, id: '202' } } }, 'other')
          if (change === 'bytes') await saveFiles(key, [{ key: 'file', name: file, description: '', spoiler: false, blob: new Blob(['other']) }])
          if (change === 'pick') localStorage.setItem(key, JSON.stringify({ ...form, picked: { user: { label: 'Same label', value: '333' } } }))
          if (change === 'words') localStorage.setItem(key, JSON.stringify({ ...form, text: form.text.replace('first', 'other') }))
        },
        async run() { if (run) await run() },
        async read(locked = false) {
          if (!locked) await navigator.locks.request(key, () => {})
          const files = await loadFiles(key).catch(() => null)
          return { commands, uploads, form: localStorage.getItem(key), bytes: await files?.[0]?.blob?.text() ?? null, text: document.querySelector('textarea')?.value ?? '', errors, receipts, keys: Object.keys(localStorage).filter(k => k.startsWith('outbox:command:')) }
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

async function windows(installed = false, textOnly = false) {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', r => r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : r.abort())
  const a = await context.newPage(), b = await context.newPage()
  for (const p of [a, b]) {
    await p.goto(origin); await p.addScriptTag({ content: script }); await p.evaluate(`scene.init(${installed})`)
  }
  await a.bringToFront()
  await a.evaluate(`scene.render(${textOnly})`)
  const button = a.getByRole('button', { name: 'Review /sample' })
  await button.waitFor({ timeout: 1500 })
  const review = async () => {
    await button.click()
    // Files and picks are restored in the same effect as this warning.
    await a.getByRole('alert').filter({ hasText: 'Check the thread before sending again.' }).waitFor({ timeout: 1800 })
  }
  const pause = async (phase: string) => {
    await a.evaluate(`scene.start('${phase}')`)
    await a.waitForFunction('scene.held()', undefined, { timeout: 1800 })
  }
  return { a, b, context, review, button, pause }
}

for (const installed of [false, true]) for (const action of ['review', 'review then run', 'dismiss']) {
  for (const change of installed ? ['unchanged', 'file', 'bytes'] : ['unchanged', 'words', 'pick', 'file', 'bytes', 'owner', 'round trip', 'gone']) {
    test.skipIf(!executablePath)(`${installed ? 'installed' : 'current'} command ${action}: ${change}`, async () => {
      const { a, b, context, review, button } = await windows(installed)
      try {
        if (action === 'review then run') await review()
        await (change === 'round trip' ? a : b).evaluate(`scene.replace('${change}')`)
        const before = await b.evaluate<State>('scene.read()')
        if (action === 'review then run') await a.evaluate('scene.run()')
        else if (action === 'dismiss') await a.getByRole('button', { name: 'Dismiss' }).click()
        else {
          await button.click()
          await a.waitForFunction('document.querySelector("textarea").value || scene.errors?.length || document.querySelector("[role=alert]")', undefined, { timeout: 1500 })
        }
        const after = await a.evaluate<State>('scene.read()')
        const changed = change !== 'unchanged', ran = !changed && action === 'review then run'
        const cleared = !changed && action !== 'review'
        expect.soft(after.commands).toHaveLength(ran ? 1 : 0)
        expect.soft(after.uploads).toEqual(ran ? ['first'] : [])
        expect.soft(after.form).toBe(cleared ? null : before.form)
        expect.soft(after.bytes).toBe(cleared ? null : before.bytes)
        if (action === 'review') expect(after.text).toBe(changed ? '' : '/sample file: sample.txt words: first')
      } finally { await context.close() }
    })
  }
}

for (const change of ['Escape', 'Backspace', 'pick again', 'unmount', 'owner', 'round trip', 'words', 'file', 'bytes', 'gone']) {
  test.skipIf(!executablePath)(`delayed recovered source: ${change}`, async () => {
    const { a, b, context, review, pause } = await windows()
    try {
      await review()
      await pause('read')
      const editor = a.locator('textarea')
      if (change === 'Escape') await editor.press('Escape')
      else if (change === 'Backspace') {
        await editor.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(1, 1))
        await editor.press('Backspace')
      }
      else if (change === 'pick again') await a.evaluate('scene.pick()')
      else if (change === 'unmount') await a.evaluate('scene.unmount()')
      else await (change === 'round trip' ? a : b).evaluate(`scene.replace('${change}')`)
      if (change === 'Escape' || change === 'Backspace') expect(await editor.inputValue()).toBe('')
      const before = await b.evaluate<State>('scene.read(true)')
      await a.evaluate('scene.resume()')
      const after = await a.evaluate<State>('scene.read()')
      expect.soft(after.uploads).toEqual([])
      expect.soft(after.commands).toEqual([])
      expect.soft(after.keys).toEqual(before.keys)
      expect.soft(after.form).toBe(before.form)
      expect(after.bytes).toBe(before.bytes)
    } finally { await context.close() }
  })
}

for (const phase of ['upload', 'reply']) for (const change of ['words', 'bytes', 'file', 'round trip']) {
  test.skipIf(!executablePath)(`replacement during ${phase}: ${change}`, async () => {
    const { a, b, context, review, pause } = await windows()
    try {
      await review(); await pause(phase)
      await a.evaluate('scene.latest()'); await b.evaluate('scene.latest()')
      await (change === 'round trip' ? a : b).evaluate(`scene.replace('${change}')`)
      const before = await b.evaluate<State>('scene.read(true)')
      await a.evaluate('scene.resume()')
      // An answered command takes the notes of its earlier runs with it, a moment after its own.
      await a.waitForTimeout(200)
      const after = await a.evaluate<State>('scene.read()')
      expect.soft(after.commands).toHaveLength(phase === 'reply' ? 1 : 0)
      expect.soft(after.receipts).toEqual(phase === 'reply' ? ['sample'] : [])
      expect.soft(after.uploads).toEqual(['first'])
      // An owner round trip leaves the attempt's own copy untouched, so its
      // acknowledgement retires it. A replacement is never touched.
      const retired = phase === 'reply' && change === 'round trip'
      expect.soft(after.form).toBe(retired ? null : before.form)
      expect(after.bytes).toBe(retired ? null : before.bytes)
    } finally { await context.close() }
  })
}

for (const change of ['edited', 'edited then replaced', 'edited in flight', 'retry', 'retry replaced']) {
  test.skipIf(!executablePath)(`reviewed revision: ${change}`, async () => {
    const { a, b, context, review, pause } = await windows()
    try {
      await review()
      const editor = a.locator('textarea'), edited = '/sample file: sample.txt words: edited'
      if (change === 'edited in flight') await pause('reply')
      if (change.startsWith('retry')) {
        await a.evaluate('scene.ack(false); scene.run()')
        await a.evaluate('scene.ack(true); scene.latest()'); await b.evaluate('scene.latest()')
      }
      await editor.fill(edited)
      if (change === 'edited in flight') { await a.evaluate('scene.resume()'); expect(await editor.inputValue()).toBe(edited) }
      const replaced = change.endsWith('replaced')
      if (replaced) await b.evaluate("scene.replace('file')")
      await a.evaluate('scene.run()')
      const after = await a.evaluate<State>('scene.read()')
      const sends = Number(change.startsWith('retry') || change === 'edited in flight') + Number(!replaced)
      expect.soft(after.commands).toHaveLength(sends)
      expect.soft(after.uploads).toEqual(Array(sends).fill('first'))
      expect(after.bytes).toBe(replaced ? 'other' : null)
      // Behind a chip the box keeps a little room, which is not of the words.
      if (replaced) expect(plainText(after.text).trimEnd()).toBe(edited)
      else expect(after.commands.at(-1)?.options).toContainEqual({ name: 'words', type: 3, value: 'edited' })
    } finally { await context.close() }
  })
}

for (const unchanged of [true, false]) test.skipIf(!executablePath)(`same command name after catalogue refresh, stable ID: ${unchanged}`, async () => {
  const { a, context, review } = await windows()
  try {
    await review()
    await a.evaluate(`scene.catalogue(${unchanged}); scene.run()`)
    const after = await a.evaluate<State>('scene.read()')
    expect.soft(after.commands).toHaveLength(Number(unchanged))
    expect.soft(after.uploads).toEqual(unchanged ? ['first'] : [])
    expect(after.bytes).toBe(unchanged ? null : 'first')
  } finally { await context.close() }
})

test.skipIf(!executablePath)('an edited review uses its newly chosen file with the same name', async () => {
  const { a, context, review } = await windows()
  try {
    await review()
    await a.locator('input[type=file]').setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('other') })
    await a.waitForFunction('document.querySelector(".slash-send:enabled")', undefined, { timeout: 2500 })
    await a.evaluate('scene.run()')
    const after = await a.evaluate<State>('scene.read()')
    expect(after.uploads).toEqual(['other', 'other'])
    expect(after.commands).toHaveLength(1)
    expect(after.bytes).toBeNull()
  } finally { await context.close() }
})

for (const action of ['run', 'dismiss']) for (const changed of [false, true]) {
  test.skipIf(!executablePath)(`installed text-only ${action}, replaced: ${changed}`, async () => {
    const { a, b, context, review } = await windows(true, true)
    try {
      if (action === 'run') { await review(); await a.locator('textarea').fill('/sample words: edited') }
      if (changed) await b.evaluate("scene.replace('words')")
      const before = await b.evaluate<State>('scene.read()')
      if (action === 'run') await a.evaluate('scene.run()')
      else await a.getByRole('button', { name: 'Dismiss' }).click()
      const after = await a.evaluate<State>('scene.read()')
      expect(after.commands).toHaveLength(Number(!changed && action === 'run'))
      expect(after.form).toBe(changed ? before.form : null)
      expect(after.uploads).toEqual([])
    } finally { await context.close() }
  })
}

// A stop before the command goes leaves the reviewed record as it was: its
// words, its bytes, and no published or staged successor.
for (const stop of ['Escape', 'command gone'] as const) test.skipIf(!executablePath)(`edited review stopped during its upload keeps the reviewed record: ${stop}`, async () => {
  const { a, b, context, review, pause } = await windows()
  try {
    const before = await b.evaluate<State>('scene.read()')
    await review()
    await a.locator('textarea').fill('/sample file: sample.txt words: edited')
    await pause('upload')
    if (stop === 'Escape') await a.locator('textarea').press('Escape')
    else await a.evaluate("scene.catalogue(false)")
    await a.evaluate('scene.resume()')
    const after = await a.evaluate<State>('scene.read()')
    expect(after.commands).toEqual([])
    expect(after.keys).toEqual(before.keys)
    expect(after.form).toBe(before.form)
    expect(after.bytes).toBe('first')
    expect(await a.evaluate('scene.staged()')).toEqual(before.keys)
    // Escape ends the turn (said through onError); a vanished command stays in its form's alert.
    const said = [...after.errors, ...await a.locator('[role=alert]').allTextContents()]
    expect(said).toContain('Not sent. The command was cancelled or is no longer available here.')
    expect(said.join(' ')).not.toContain('another window')
  } finally { await context.close() }
})

test.skipIf(!executablePath)('a replacement while the run is held after staging is said as another window', async () => {
  const { a, b, context, review, pause } = await windows()
  try {
    await review()
    await pause('stage')
    await b.evaluate("scene.replace('words')")
    // The paused run holds the record's lock; read it without waiting.
    const before = await b.evaluate<State>('scene.read(true)')
    await a.evaluate('scene.resume()')
    const after = await a.evaluate<State>('scene.read()')
    expect(after.commands).toEqual([])
    expect(after.form).toBe(before.form)
    expect(await a.evaluate('scene.staged()')).toEqual(before.keys)
    const said = await a.locator('[role=alert]').allTextContents()
    expect(said.join(' ')).toContain('in another window')
    expect(said.join(' ')).not.toContain('Could not save attachment bytes')
  } finally { await context.close() }
})

for (const step of ['list', 'Review'] as const) test.skipIf(!executablePath)(`an unreadable file store keeps the warning: ${step}`, async () => {
  const { a, b, context } = await windows()
  try {
    await b.evaluate('scene.bump()')
    if (step === 'list') {
      await a.evaluate('scene.unmount()')
      await a.evaluate('scene.mount()')
    } else await a.getByRole('button', { name: 'Review /sample' }).click()
    await a.waitForTimeout(300)
    expect(await a.evaluate('scene.rows()')).toEqual(['Retry', 'Review /sample', 'Dismiss'])
    if (step === 'Review') expect(await a.evaluate('scene.notice()')).toEqual(['Couldn’t read this command’s files on this device.', 'Reload'])
    expect((await a.evaluate<State>('scene.read(true)')).commands).toEqual([])
  } finally { await context.close() }
})
