// Every Blob the app keeps in IndexedDB, kept where WebKit storage takes no Blob (Safari's Private Browsing, a
// WebKit window with no profile on disk): a command target's staged files, a chat's attached files and the chat
// wallpaper come back whole in the next window, as voice drafts do (voice-private). One helper does it for all
// (idb-blobs.ts). Chromium as the control. Real IndexedDB; synthetic bytes and picture.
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
const origin = 'http://127.0.0.1:8714'
let script: string

beforeAll(async () => {
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { bindInput, inputHub } from './input-owner.ts'
      import { voiceKey, targetDraft, saveFiles, loadFiles } from './voiceDraft.ts'
      import { setWallpaper } from './chat-wallpaper.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: [] }
      bindInput(state); store.data.state = state
      const box = voiceKey(inputHub(state), me.id, 'x:commands')
      const bytes = (n, from = 0) => Uint8Array.from({ length: n }, (_, i) => (i + from) % 251)
      const same = async (blob, n, type, from = 0) => blob instanceof Blob && blob.type === type && blob.size === n && (await blob.arrayBuffer().then(b => new Uint8Array(b))).every((x, i) => x === (i + from) % 251)
      const errors = []
      const caught = (e) => { errors.push(String(e && (e.message || e))); return 'error' }
      window.scene = {
        async keep() {
          const target = await targetDraft(box, { keep: { id: 't1', text: 'deploy', body: '{}', files: [{ key: 'f1', name: 'plan.pdf', bytes: new Blob([bytes(9000)], { type: 'application/pdf' }), upload: '', description: '' }] } }).catch(caught)
          const files = await saveFiles('draft:' + channel, [{ name: 'shot.png', blob: new Blob([bytes(7000, 3)], { type: 'image/png' }) }]).catch(caught)
          // A real picture, as one picked from the device.
          const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48
          const ctx = canvas.getContext('2d'); ctx.fillStyle = '#3a6'; ctx.fillRect(0, 0, 64, 48)
          const picture = await new Promise(r => canvas.toBlob(r, 'image/png'))
          const wallpaper = await setWallpaper(picture).then(() => 'set', caught)
          return { target: target === 'error' ? 'error' : 'kept', files: files === 'error' ? 'error' : 'kept', wallpaper, errors }
        },
        async read() {
          const target = await targetDraft(box)
          const files = await loadFiles('draft:' + channel)
          // The wallpaper is read as this window starts: its picture shows once it is read.
          for (let i = 0; i < 50 && document.documentElement.dataset.wallpaper !== 'on'; i++) await new Promise(r => setTimeout(r, 20))
          return {
            target: !!target && target.id === 't1' && await same(target.files[0].bytes, 9000, 'application/pdf'),
            files: !!files && await same(files[0].blob, 7000, 'image/png', 3),
            wallpaper: document.documentElement.dataset.wallpaper === 'on',
          }
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
})

const browsers: Array<{ close(): Promise<void> }> = []
afterAll(async () => { for (const b of browsers) await b.close().catch(() => {}) })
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
  test.skipIf(!engines[engine])(`staged command files, attached files and the wallpaper come back where storage takes no Blob: ${engine}`, async () => {
    const c = await context(engine)
    const p = await page(c)
    expect(await p.evaluate('scene.keep()')).toEqual({ target: 'kept', files: 'kept', wallpaper: 'set', errors: [] })
    await p.close()
    const q = await page(c)
    expect(await q.evaluate('scene.read()')).toEqual({ target: true, files: true, wallpaper: true })
    await c.close()
  }, 60_000)
}
