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
      import { deliverVoice, onVoiceOutcome, resumeVoice } from './voice-outbox.ts'
      import { setHoldsUnsent, unsentActions } from './unsent.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71', nonce = '505'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state
      const box = voiceKey(inputHub(state), me.id, channel), key = sentKey(box, nonce)
      store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const posts = [], outcomes = [], notices = []
      let uploads = 0, hang = 0, refuse = 0, held, letPosts
      store.fail = t => notices.push(t)
      onVoiceOutcome(channel, o => outcomes.push(o.kind))
      const row = () => store.data.messages[channel].list.find(m => m.local && m.nonce === nonce)
      // 271 seconds of a phone's recording, as bytes: only their size and type matter here.
      let bytes = 300_000
      const take = () => ({ key: box, nonce, name: 'voice-message.m4a', blob: new Blob([new Uint8Array(bytes)], { type: 'audio/mp4' }), meta: { durationSecs: bytes / 15_103, waveform: '' } })
      // A phone's uplink: bytes per ms (kB/s), shared by the uploads on it, each told how far it has
      // gone as a request is. Stopped, an upload leaves the link; one left running keeps its share.
      const link = { rate: 0, live: [], most: 0, stalls: [] }
      setInterval(() => {
        const now = Date.now(), rate = link.stalls.some(([from, to]) => now >= from && now < to) ? 0 : link.rate
        if (!link.live.length || !rate) return
        const share = rate * 500 / link.live.length
        for (const u of [...link.live]) {
          u.sent = Math.min(u.size, u.sent + share)
          u.progress(u.sent)
          if (u.sent >= u.size) { link.live.splice(link.live.indexOf(u), 1); u.answer() }
        }
      }, 500)
      // The request an upload goes by: api.upload itself, with its waits, is the real one.
      const Request = window.XMLHttpRequest
      class Uplink {
        upload = {}
        open() {}
        setRequestHeader() {}
        send(body) {
          uploads++
          if (hang) { hang--; return }
          const answer = () => { this.status = 200; this.responseText = JSON.stringify({ id: '1000000000000000001' }); this.onload() }
          if (!link.rate) return void queueMicrotask(answer)
          this.going = { size: body.byteLength, sent: 0, progress: loaded => this.upload.onprogress({ lengthComputable: true, loaded, total: body.byteLength }), answer }
          link.live.push(this.going); link.most = Math.max(link.most, link.live.length)
        }
        abort() {
          const at = link.live.indexOf(this.going)
          if (at >= 0) link.live.splice(at, 1)
          this.onabort()
        }
      }
      window.XMLHttpRequest = Uplink
      api.send = async (id, body) => {
        posts.push(body)
        await held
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
        // A take of this many bytes on an uplink of this rate, which stops for each [from, to] ms after now.
        uplink(size, rate, stalls = []) { bytes = size; link.rate = rate; link.stalls = stalls.map(([a, b]) => [Date.now() + a, Date.now() + b]) },
        most() { return link.most },
        // The real request for a note, ended by its signal while the hub holds it.
        async realUpload() {
          window.XMLHttpRequest = Request
          const stop = new AbortController()
          const going = api.upload(new Blob([new Uint8Array(200_000)], { type: 'audio/mp4' }), 'voice-message.m4a', { durationSecs: 13, waveform: '' }, () => {}, stop)
          await new Promise(r => setTimeout(r, 300))
          stop.abort()
          return { ended: await going.then(() => 'answered', e => e.status === 0 ? 'unreached' : String(e)) }
        },
        // Without waiting for the send's lock: counted while it is held.
        count() { return { uploads, posts: posts.length } },
        refuse(n) { refuse = n },
        holdPosts() { held = new Promise(go => { letPosts = go }) },
        answerPosts() { letPosts() },
        told() { return notices },
        waits() { return Boolean(row()?.local_waiting) },
        // Waiting, and tried again in the middle of the write that takes it off this device. broken: that write fails.
        async leftAsHeld(broken) {
          setHoldsUnsent(true)
          await this.left('waiting')
          const real = IDBObjectStore.prototype.delete
          IDBObjectStore.prototype.delete = function (k) { IDBObjectStore.prototype.delete = real; if (broken) throw new DOMException('Full', 'QuotaExceededError'); void resumeVoice(true); return real.call(this, k) }
        },
        // Waiting, as the app is back and still reads the recording from this device: until letRead.
        async leftAsRead() {
          setHoldsUnsent(true)
          await this.left('waiting')
          const real = Blob.prototype.arrayBuffer
          await new Promise(reads => {
            const slow = new Promise(go => { this.letRead = () => { Blob.prototype.arrayBuffer = real; go() } })
            Blob.prototype.arrayBuffer = async function () { setTimeout(reads, 300); await slow; return real.call(this) }
            window.dispatchEvent(new Event('online'))
          })
        },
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

  // On a bad line a waiting note is on its way most of the time: its row says it waits, with Delete.
  for (const at of ['going up', 'posting', 'just as its next try begins'] as const) test.skipIf(!engines[engine])(`Delete on a waiting note, ${at}: ${engine}`, async () => {
    const { p, close } = await open(engine)
    const count = () => p.evaluate<{ uploads: number; posts: number }>('scene.count()')
    try {
      if (at === 'just as its next try begins') await p.evaluate('scene.leftAsHeld()')
      else {
        await p.evaluate(at === 'going up' ? 'scene.uplink(300_000, 10)' : 'scene.holdPosts()')
        await p.evaluate('scene.hang(1)')
        void p.evaluate('scene.send()')
        // The first try ends unanswered; the second is up in half a minute, or at once.
        const now = { uploads: 2, posts: at === 'posting' ? 1 : 0 }
        for (const until = Date.now() + 20_000; Date.now() < until && JSON.stringify(await count()) !== JSON.stringify(now);) {
          await p.clock.runFor(2_000)
          await new Promise((go) => setTimeout(go, 30)) // The storage's own time.
        }
        expect(await count()).toEqual(now)
        expect(await p.evaluate('scene.waits()')).toBe(true)
      }
      expect(await p.evaluate('scene.click("discard")')).toBe(true)
      if (at === 'posting') {
        // The hub may have it already: he hears so, and it stays.
        await expect.poll(() => p.evaluate('scene.told()')).toEqual(['This voice note is being sent now.'])
        await p.evaluate('scene.answerPosts()')
      }
      await expect.poll(async () => (await read(p)).row).toBeNull()
      await p.clock.runFor(120_000)
      const s = await read(p)
      expect({ posts: s.posts.length, kept: s.kept, notices: s.notices }).toEqual({ posts: at === 'posting' ? 1 : 0, kept: null, notices: at === 'posting' ? ['This voice note is being sent now.'] : [] })
    } finally { await close() }
  }, 30_000)

  test.skipIf(!engines[engine])(`Delete on a waiting note while the device still reads it: its row stays away: ${engine}`, async () => {
    const { p, close } = await open(engine)
    try {
      await p.evaluate('scene.leftAsRead()')
      expect(await p.evaluate('scene.click("discard")')).toBe(true)
      await expect.poll(() => p.evaluate('scene.waits()')).toBe(false)
      await p.evaluate('scene.letRead()')
      await read(p)
      const s = await read(p)
      expect({ row: s.row, kept: s.kept, posts: s.posts.length, notices: s.notices }).toEqual({ row: null, kept: null, posts: 0, notices: [] })
    } finally { await close() }
  }, 30_000)

  test.skipIf(!engines[engine])(`Delete the device could not write says so, and the next press deletes: ${engine}`, async () => {
    const { p, close } = await open(engine)
    try {
      await p.evaluate('scene.leftAsHeld(true)')
      expect(await p.evaluate('scene.click("discard")')).toBe(true)
      await expect.poll(() => p.evaluate('scene.told()')).toEqual(['Could not delete this voice note. Try again.'])
      expect((await read(p)).kept).not.toBeNull()
      expect(await p.evaluate('scene.click("discard")')).toBe(true)
      await expect.poll(async () => (await read(p)).row).toBeNull()
      expect((await read(p)).kept).toBeNull()
    } finally { await close() }
  }, 30_000)

  // Ten minutes at the recorder's own rate (15.1 kB/s, Chromium's default Opus) on an uplink slower
  // than the recording: it takes longer to send than to record, and still sends, once.
  for (const rate of [13, 10]) test.skipIf(!engines[engine])(`a 10 minute note on a ${rate} kB/s uplink sends, with one upload: ${engine}`, async () => {
    const { p, close } = await open(engine)
    try {
      await p.evaluate(`scene.uplink(${600 * 15_103}, ${rate})`)
      const sent = p.evaluate('scene.send()')
      await expect.poll(async () => (await p.evaluate<{ uploads: number }>('scene.count()')).uploads).toBe(1)
      for (let m = 0; m < 30 && !(await p.evaluate<{ posts: number }>('scene.count()')).posts; m++) await p.clock.runFor(60_000)
      expect(await sent).toBe('sent')
      const s = await read(p)
      expect({ uploads: s.uploads, most: await p.evaluate('scene.most()'), posted: s.posts.length, outcomes: s.outcomes, row: s.row, kept: s.kept })
        .toEqual({ uploads: 1, most: 1, posted: 1, outcomes: ['sent'], row: null, kept: null })
    } finally { await close() }
  }, 120_000)

  test.skipIf(!engines[engine])(`a note's upload goes as one request (a form, as before), and its signal ends it: ${engine}`, async () => {
    const { p, context, close } = await open(engine)
    try {
      const held: string[] = [], failed: string[] = []
      await context.route('**/client/uploads', async r => { held.push(r.request().headers()['content-type'] ?? ''); await new Promise(() => {}) })
      p.on('requestfailed', r => { if (r.url().endsWith('/client/uploads')) failed.push(r.url()) })
      await p.clock.resume()
      expect(await p.evaluate('scene.realUpload()')).toEqual({ ended: 'unreached' })
      await expect.poll(() => failed.length).toBe(1)
      expect(held).toHaveLength(1)
      expect(held[0]).toMatch(/^multipart\/form-data; boundary=/)
    } finally { await close() }
  }, 30_000)

  // An uplink that stops for five minutes part way: the upload is ended, not left running, and the
  // note goes again once; never two uploads of it at once.
  test.skipIf(!engines[engine])(`an upload that stops moving is ended, and the note goes again alone: ${engine}`, async () => {
    const { p, close } = await open(engine)
    try {
      await p.evaluate(`scene.uplink(${120 * 15_103}, 10, [[60_000, 360_000]])`)
      const sent = p.evaluate('scene.send()')
      await expect.poll(async () => (await p.evaluate<{ uploads: number }>('scene.count()')).uploads).toBe(1)
      for (let m = 0; m < 30 && !(await p.evaluate<{ posts: number }>('scene.count()')).posts; m++) await p.clock.runFor(60_000)
      expect(await sent).toBe('waiting')
      const s = await read(p)
      expect({ uploads: s.uploads, most: await p.evaluate('scene.most()'), posted: s.posts.length, row: s.row, kept: s.kept })
        .toEqual({ uploads: 2, most: 1, posted: 1, row: null, kept: null })
    } finally { await close() }
  }, 120_000)
}
