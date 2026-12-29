// iOS stops the storage as he leaves the app: a recording that was being saved is undone at his return and saved once more
// (web/src/device-db.ts, `sure`). Not over what he has done with it since: thrown away or sent within that second, it stays so.
// The app's own module on a real IndexedDB; only the stop is played.
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, executablePath, webkitEnv, webkitRun } from './fold-kit.ts'

let browser: Browser, script: string
beforeAll(async () => {
  if (!behaviour) return
  browser = engine === 'webkit' ? (await webkit.launch({ executablePath: webkitRun, env: webkitEnv })) as unknown as Browser : await chromium.launch({ executablePath })
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
    import { store } from './store.ts'
    import { bindInput, inputHub } from './input-owner.ts'
    import { heldKey, saveVoice, sentKey, voiceKey } from './voiceDraft.ts'
    const me = { id: '31', username: 'Reader' }
    const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: '71', type: 0 }], threads: [], features: [] }
    bindInput(state); store.data.state = state
    const box = voiceKey(inputHub(state), me.id, '71'), held = heldKey(box, '900'), sent = sentKey(box, '900')
    const note = (key) => ({ key, nonce: '900', blob: new Blob([new Uint8Array(4000)], { type: 'audio/webm' }), name: 'note.webm' })
    const begin = IDBDatabase.prototype.transaction
    let stopped = false, tell
    const told = new Promise((done) => { tell = done })
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = begin.apply(this, args)
      if (!stopped || tx.mode === 'readonly') return tx
      tx.addEventListener = (type, heard) => void told.then(() => { if (type === 'abort') heard(new Event(type)) })
      Object.defineProperties(tx, { error: { value: new DOMException('The storage was stopped', 'UnknownError') }, oncomplete: { set() {} }, onabort: { set: (heard) => void told.then(() => heard(new Event('abort'))) } })
      setTimeout(() => { try { tx.abort() } catch {} }, 0)
      return tx
    }
    const wait = (ms) => new Promise((done) => setTimeout(done, ms))
    window.scene = async (then) => {
      // The databases are open, as in a page he has used.
      await saveVoice(sent)
      stopped = true
      const kept = saveVoice(held, note(held))
      await wait(100)
      stopped = false
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
      if (then === 'thrown away') await saveVoice(held)
      if (then === 'sent') await saveVoice(sent, note(sent), held)
      // Asked of a note that is not there: the later write changes nothing.
      if (then === 'not thrown away after all') await saveVoice(held, undefined, undefined, undefined, { draft: { ...note(held), revision: { id: 'another' } } })
      tell()
      const says = await kept.catch((e) => String(e))
      const db = await new Promise((done) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => done(r.result) })
      const keys = await new Promise((done) => { const r = db.transaction('drafts').objectStore('drafts').getAllKeys(); r.onsuccess = () => done(r.result) })
      return { says, there: keys.map((key) => key === held ? 'held' : key === sent ? 'sent' : key) }
    }
  ` } })
  script = bundle.outputFiles[0]!.text
}, 60_000)
afterAll(async () => { await browser?.close() })

const scene = async (then: string) => {
  const page = await browser.newPage()
  try {
    await page.route('**/*', (r) => (r.request().url() === 'http://127.0.0.1:8715/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort()))
    await page.goto('http://127.0.0.1:8715/')
    await page.addScriptTag({ content: script })
    return await page.evaluate((then) => (window as unknown as { scene: (then: string) => Promise<unknown> }).scene(then), then)
  } finally { await page.close() }
}

for (const [then, there] of [['left as it was', ['held']], ['not thrown away after all', ['held']], ['thrown away', []], ['sent', ['sent']]] as const) {
  test.skipIf(!behaviour)(`a recording whose saving was stopped as he left, and that he has ${then} since, is so on the device`, async () => {
    expect(await scene(then)).toEqual({ says: true, there })
  }, 30_000)
}
