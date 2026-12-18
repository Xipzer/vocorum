// A voice note kept on the device must post once its upload is done, on the iPhone's engine too:
// WebKit gives back two Blobs for one Blob stored twice in a record, which a revision check must
// not read as another window's take. And a note that cannot post (a hub that never answers) ends
// within a bounded wait with a Retry that sends and a Delete that deletes. Real IndexedDB and
// locks in Chromium and in WebKit (a persistent profile, as the app's); synthetic bytes.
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
const origin = 'http://127.0.0.1:8712'
let script: string, profiles: string

type State = { posts: { attachmentIds: string[]; nonce: string }[]; uploads: number; outcomes: string[]; notices: string[]; row: { failed: string | null; waiting: boolean } | null; kept: { attachment?: string; wanted?: boolean } | null }

beforeAll(async () => {
  profiles = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-take-'))
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { api } from './api.ts'
      import { bindInput, inputHub } from './input-owner.ts'
      import { voiceKey, sentKey, listVoice, saveVoice } from './voiceDraft.ts'
      import { deliverVoice, onVoiceOutcome } from './voice-outbox.ts'
      import { unsentActions } from './unsent.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71', nonce = '505'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state
      const box = voiceKey(inputHub(state), me.id, channel), key = sentKey(box, nonce)
      store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const posts = [], outcomes = [], notices = []
      let uploads = 0, hang = 0, refuse = 0
      store.notice = t => notices.push(t)
      onVoiceOutcome(channel, o => outcomes.push(o.kind))
      const row = () => store.data.messages[channel].list.find(m => m.local && m.nonce === nonce)
      // 271 seconds of a phone's recording, as bytes: only their size and type matter here.
      const take = () => ({ key: box, nonce, name: 'voice-message.m4a', blob: new Blob([new Uint8Array(300_000)], { type: 'audio/mp4' }), meta: { durationSecs: 271.45, waveform: '' } })
      api.upload = async () => { uploads++; if (hang) { hang--; return new Promise(() => {}) } return { id: '1000000000000000001' } }
      api.send = async (id, body) => {
        posts.push(body)
        if (refuse) { refuse--; throw new (await import('./api.ts')).ApiError(409, 'Refused') }
        return { id: '91', author: me, channel_id: channel, nonce, content: '', flags: 8192, attachments: [{ id: body.attachmentIds[0] }], embeds: [], mentions: [] }
      }
      const settle = async () => { await navigator.locks.request('vocorum-voice:' + key, () => {}); await listVoice() }
      window.scene = {
        // He sends a note: it is kept, uploaded, then posted.
        send() { return deliverVoice(take()) },
        // What an iPhone left: the take kept under its send key with its upload, waiting or refused.
        async left(how) {
          await saveVoice(key, { ...take(), key, attachment: '1000000000000000001', posted: ['1000000000000000001'], wanted: how === 'waiting', ...(how === 'refused' && { failed: 'Message failed to send' }) })
          window.dispatchEvent(new Event('online'))
          await new Promise(resolve => { const look = () => row() ? resolve() : setTimeout(look, 20); look() })
        },
        hang(n) { hang = n },
        // Without waiting for the send's lock: counted while it is held.
        count() { return { uploads, posts: posts.length } },
        refuse(n) { refuse = n },
        click(action) { const r = row(), actions = r && unsentActions(r); if (!actions) return false; actions[action](); return true },
        async read() {
          await settle()
          const d = (await listVoice()).find(d => d.key === key)
          const r = row()
          return { posts, uploads, outcomes, notices, row: r ? { failed: r.local_failed ?? null, waiting: !!r.local_waiting } : null, kept: d ? { attachment: d.attachment, wanted: d.wanted } : null }
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
})
afterAll(() => { fs.rmSync(profiles, { recursive: true, force: true }) })

async function open(engine: 'chromium' | 'webkit'): Promise<{ p: Page; context: BrowserContext; close: () => Promise<void> }> {
  // WebKit keeps Blobs in IndexedDB only in a persistent profile, as the app's web view does.
  const context = (engine === 'webkit'
    ? await webkit.launchPersistentContext(fs.mkdtempSync(path.join(profiles, 'wk-')), { executablePath: webkitPath, serviceWorkers: 'block' })
    : await (await chromium.launch({ executablePath: chromiumPath })).newContext({ serviceWorkers: 'block' })) as BrowserContext
  await context.route('**/*', r => r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort())
  const p = context.pages()[0] ?? await context.newPage()
  await p.clock.install()
  await p.goto(origin)
  await p.addScriptTag({ content: script })
  return { p, context, close: async () => { const b = context.browser(); await context.close(); await b?.close() } }
}
const read = (p: Page) => p.evaluate<State>('scene.read()')

for (const engine of ['chromium', 'webkit'] as const) {
  test.skipIf(!engines[engine])(`a sent note posts once its upload is done: ${engine}`, async () => {
    const { p, close } = await open(engine)
    try {
      const result = await p.evaluate('scene.send()')
      const s = await read(p)
      // One upload, then its message: never an upload with no post.
      expect({ result, uploads: s.uploads, posted: s.posts.map(b => b.attachmentIds), outcomes: s.outcomes, row: s.row, kept: s.kept })
        .toEqual({ result: 'sent', uploads: 1, posted: [['1000000000000000001']], outcomes: ['sent'], row: null, kept: null })
    } finally { await close() }
  }, 30_000)

  for (const how of ['waiting', 'refused'] as const) for (const action of ['retry', 'discard'] as const) {
    test.skipIf(!engines[engine])(`an uploaded note left ${how}: ${action} acts: ${engine}`, async () => {
      const { p, close } = await open(engine)
      try {
        // A waiting note goes again by itself first; hold that at the hub so the press is his.
        if (how === 'waiting') await p.evaluate('scene.refuse(1)')
        await p.evaluate(`scene.left('${how}')`)
        await expect.poll(async () => (await read(p)).row?.failed ?? null).not.toBeNull()
        const before = (await read(p)).posts.length
        expect(await p.evaluate(`scene.click('${action}')`)).toBe(true)
        await expect.poll(async () => (await read(p)).row).toBeNull()
        const s = await read(p)
        expect(s.kept).toBeNull()
        if (action === 'retry') {
          // The uploaded file is posted, not uploaded again.
          expect(s.posts.slice(before).map(b => b.attachmentIds)).toEqual([['1000000000000000001']])
          expect(s.uploads).toBe(0)
        } else expect(s.posts.length).toBe(before)
        expect(s.notices).toEqual([])
      } finally { await close() }
    }, 30_000)
  }

  test.skipIf(!engines[engine])(`an upload the hub never answers ends in a bounded wait, then sends: ${engine}`, async () => {
    const { p, close } = await open(engine)
    try {
      await p.evaluate('scene.hang(1)')
      const sent = p.evaluate('scene.send()')
      await expect.poll(async () => (await p.evaluate<{ uploads: number }>('scene.count()')).uploads).toBe(1)
      await p.clock.runFor(10 * 60_000)
      expect(await sent).toBe('waiting')
      await p.clock.runFor(5_000)
      await expect.poll(async () => (await p.evaluate<{ posts: number }>('scene.count()')).posts).toBe(1)
      const s = await read(p)
      expect({ uploads: s.uploads, row: s.row, kept: s.kept }).toEqual({ uploads: 2, row: null, kept: null })
    } finally { await close() }
  }, 30_000)
}
