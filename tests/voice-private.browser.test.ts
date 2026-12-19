// A voice note kept on the device in a WebKit window that keeps no Blob in IndexedDB: Safari's Private
// Browsing, and any WebKit context with no profile on disk, refuses a Blob or File ("Error preparing Blob/File
// data to be stored in object store"), as it refuses an attachment's (voiceDraft.ts saveFiles). The note is then
// kept as its bytes and its type, and comes back whole: a take saved and read back, a take rewritten under its
// revision check, the encoder's fragments of a take cut short (recovered in the next window), and a note sent.
// Chromium as the control. Real IndexedDB and locks; synthetic bytes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chromiumPath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const webkitPath = path.join(cache, 'webkit-2248/pw_run.sh')
const engines = { chromium: !!chromiumPath, webkit: fs.existsSync(webkitPath) }
const origin = 'http://127.0.0.1:8713'
let script: string

beforeAll(async () => {
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { api } from './api.ts'
      import { bindInput, inputHub } from './input-owner.ts'
      import { voiceKey, heldKey, listVoice, saveVoice, recordVoice, recoverVoice } from './voiceDraft.ts'
      import { deliverVoice } from './voice-outbox.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state
      store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const box = voiceKey(inputHub(state), me.id, channel)
      const posts = []
      api.upload = async (blob) => ({ id: '1000000000000000001', size: blob.size })
      api.send = async (id, body) => { posts.push(body); return { id: '91', author: me, channel_id: channel, nonce: body.nonce, content: '', flags: 8192, attachments: [{ id: body.attachmentIds[0] }], embeds: [], mentions: [] } }
      // A take's bytes: a counting pattern, so a byte out of place shows.
      const bytes = (n, from = 0) => Uint8Array.from({ length: n }, (_, i) => (i + from) % 251)
      const take = (nonce, n) => ({ key: heldKey(box, nonce), nonce, name: 'voice-message.m4a', blob: new Blob([bytes(n)], { type: 'audio/mp4' }), meta: { durationSecs: 2, waveform: '' }, reason: 'Kept.' })
      const same = async (blob, n, type = 'audio/mp4', from = 0) => blob instanceof Blob && blob.type === type && blob.size === n && (await blob.arrayBuffer().then(b => new Uint8Array(b))).every((x, i) => x === (i + from) % 251)
      const errors = []
      window.scene = {
        // Saved, then read back from storage (not this window's copy): the same bytes and type.
        async keep() {
          const d = take('601', 40_000)
          try { await saveVoice(d.key, d) } catch (e) { errors.push(String(e && e.message)); return { saved: false, errors } }
          const kept = (await listVoice()).find(x => x.key === d.key)
          return { saved: true, back: !!kept && await same(kept.blob, 40_000), errors }
        },
        // Read for its controls (stamped), then rewritten only if it is still the take that was read.
        async rewrite() {
          const listed = (await listVoice(() => true)).find(x => x.key === heldKey(box, '601'))
          if (!listed) return { listed: false }
          const next = { ...listed, failed: 'Message failed to send' }
          const ok = await saveVoice(listed.key, next, undefined, undefined, { draft: listed }).catch(e => String(e && e.message))
          const kept = (await listVoice()).find(x => x.key === listed.key)
          return { listed: true, ok, failed: kept?.failed ?? null, back: !!kept && await same(kept.blob, 40_000) }
        },
        // The encoder's fragments, as a recording runs; the window is then closed mid-take.
        async record() {
          let warned = 0
          const r = recordVoice(box, '602', () => warned++)
          r.append(new Blob([bytes(3000)], { type: 'audio/mp4' }))
          r.append(new Blob([bytes(5000, 3000)], { type: 'audio/mp4' }))
          await new Promise(resolve => setTimeout(resolve, 600))
          return { warned }
        },
        async recover() {
          const back = await recoverVoice(box)
          const kept = (await listVoice()).find(x => x.key === heldKey(box, '602'))
          return { recovered: back.length, back: !!kept && await same(kept.blob, 8000) }
        },
        // A note he sends: kept first, then sent once.
        async send() {
          const result = await deliverVoice({ ...take('603', 20_000), key: box, reason: undefined })
          return { result, posts: posts.length }
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
})

let browsers: Array<{ close(): Promise<void> }> = []
afterAll(async () => { for (const b of browsers) await b.close().catch(() => {}) })
// WebKit with no profile on disk keeps no Blob in IndexedDB: as Safari's Private Browsing.
async function context(engine: 'chromium' | 'webkit'): Promise<BrowserContext> {
  const browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitPath }) : await chromium.launch({ executablePath: chromiumPath })
  browsers.push(browser)
  const c = await browser.newContext({ serviceWorkers: 'block' }) as BrowserContext
  await c.route('**/*', r => r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort())
  return c
}
async function page(c: BrowserContext): Promise<Page> {
  const p = await c.newPage()
  await p.goto(origin)
  await p.addScriptTag({ content: script })
  return p
}

for (const engine of ['chromium', 'webkit'] as const) {
  test.skipIf(!engines[engine])(`a voice note kept where storage takes no Blob comes back whole: ${engine}`, async () => {
    const c = await context(engine)
    const p = await page(c)
    expect(await p.evaluate('scene.keep()')).toEqual({ saved: true, back: true, errors: [] })
    expect(await p.evaluate('scene.rewrite()')).toEqual({ listed: true, ok: true, failed: 'Message failed to send', back: true })
    expect(await p.evaluate('scene.record()')).toEqual({ warned: 0 })
    await p.close()
    // The next window finds the take cut short, whole.
    const q = await page(c)
    expect(await q.evaluate('scene.recover()')).toEqual({ recovered: 1, back: true })
    expect(await q.evaluate('scene.send()')).toEqual({ result: 'sent', posts: 1 })
    await c.close()
  }, 60_000)
}
