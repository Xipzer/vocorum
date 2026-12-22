// The first thing he attaches or records after the app starts is still itself when the app was ended and opened
// again. As the app starts it asks its storage a question with a Blob of one byte (voiceDraft.ts, keepsIdentity),
// and WebKit, the engine of the Mac, iPhone and iPad apps, gave that byte's file to the next Blob kept: nothing
// showed until the app was ended, and then the picture or the note was a "?".
// Real IndexedDB in a profile on disk, ended and opened again; Chromium as the control; synthetic bytes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chromiumPath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const webkitPath = path.join(cache, 'webkit-2248/pw_run.sh')
const engines = { chromium: !!chromiumPath, webkit: fs.existsSync(webkitPath) }
const origin = 'http://127.0.0.1:8716'
let script: string, profiles: string

beforeAll(async () => {
  profiles = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-bytes-'))
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { bindInput, draftOf, inputHub } from './input-owner.ts'
      import { listVoice, loadFiles, loadVoice, saveFiles, saveVoice, sentKey, targetDraft, voiceKey } from './voiceDraft.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: [] }
      bindInput(state)
      const box = voiceKey(inputHub(state), me.id, channel), draft = draftOf(channel), nonce = '505'
      const audio = (words) => new Blob([words], { type: 'audio/mp4' })
      const text = async (blob) => blob ? await blob.text() : null
      window.scene = {
        // As voice-outbox.ts does when the app opens and at each try to send.
        start: () => listVoice(() => false),
        // What builds up to this one asked, and left.
        oldStart: () => new Promise((resolve) => {
          const open = indexedDB.open('vocorum-voice-drafts', 4)
          open.onsuccess = () => {
            const tx = open.result.transaction('drafts', 'readwrite'), table = tx.objectStore('drafts'), blob = new Blob(['?'])
            table.put({ key: 'old', blob, revision: { blob } })
            table.delete('old')
            tx.oncomplete = () => { open.result.close(); resolve() }
          }
        }),
        keep: {
          file: () => saveFiles(draft, [{ key: 'f1', name: 'shot.txt', description: '', spoiler: false, file: { name: 'shot.txt', type: 'text/plain', lastModified: 1 }, blob: new File(['a file waiting'], 'shot.txt', { type: 'text/plain', lastModified: 1 }) }]),
          note: () => saveVoice(sentKey(box, nonce), { key: sentKey(box, nonce), nonce, name: 'voice-message.m4a', blob: audio('a note waiting'), wanted: true }),
          command: () => targetDraft(box, { keep: { id: 't1', text: '', body: '{}', files: [{ key: 'f1', name: 'plan.txt', bytes: new Blob(['a command\\'s file']), upload: '', description: '' }] } }),
        },
        read: {
          file: async () => text((await loadFiles(draft))?.[0].blob),
          note: async () => text((await loadVoice(sentKey(box, nonce)))?.blob),
          command: async () => text((await targetDraft(box))?.files[0].bytes),
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
})
afterAll(() => { fs.rmSync(profiles, { recursive: true, force: true }) })

type Engine = 'chromium' | 'webkit'
async function opened<T>(engine: Engine, profile: string, run: (p: Page) => Promise<T>): Promise<T> {
  const c = (engine === 'webkit'
    ? await webkit.launchPersistentContext(profile, { executablePath: webkitPath, serviceWorkers: 'block' })
    : await chromium.launchPersistentContext(profile, { executablePath: chromiumPath, serviceWorkers: 'block' })) as BrowserContext
  try {
    await c.route('**/*', (r) => (r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort()))
    const p = c.pages()[0] ?? await c.newPage()
    await p.goto(origin)
    await p.addScriptTag({ content: script })
    return await run(p)
  } finally { await c.close() }
}
const kinds = { file: 'a file waiting', note: 'a note waiting', command: "a command's file" }

for (const engine of ['chromium', 'webkit'] as const) {
  for (const [kind, words] of Object.entries(kinds)) test.skipIf(!engines[engine])(`the first ${kind} kept after a start is whole after the app was ended: ${engine}`, async () => {
    const profile = fs.mkdtempSync(path.join(profiles, `${engine}-`))
    await opened(engine, profile, async (p) => {
      await p.evaluate('scene.start()')
      await p.evaluate(`scene.keep.${kind}()`)
      expect(await p.evaluate(`scene.read.${kind}()`)).toBe(words)
    })
    expect(await opened(engine, profile, (p) => p.evaluate(`scene.read.${kind}()`))).toBe(words)
  }, 60_000)

  test.skipIf(!engines[engine])(`what an earlier build left takes no file with it, whichever comes first: ${engine}`, async () => {
    const profile = fs.mkdtempSync(path.join(profiles, `${engine}-`))
    await opened(engine, profile, async (p) => { await p.evaluate('scene.start()'); await p.evaluate('scene.oldStart()') })
    await opened(engine, profile, (p) => p.evaluate('scene.keep.file()'))
    expect(await opened(engine, profile, (p) => p.evaluate('scene.read.file()'))).toBe(kinds.file)
  }, 60_000)
}
