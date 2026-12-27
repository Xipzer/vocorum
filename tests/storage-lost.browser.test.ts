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
      import { api, ApiError } from './api.ts'
      import { bindInput, draftOf, inputHub } from './input-owner.ts'
      import { deliverVoice, keepVoice } from './voice-outbox.ts'
      import { draftFiles } from './uploads.ts'
      import { waitsTurn } from './turns.ts'
      import { nonceNow } from './outbox.ts'
      import { unsentActions } from './unsent.ts'
      import { openDb } from './device-db.ts'
      import { voiceKey, sentKey, listVoice, loadVoice, saveVoice, saveFiles, loadFiles, forgetVoice, recordVoice, recoverVoice, heldKey } from './voiceDraft.ts'
      import { Recorder } from './recorder.ts'
      import { openMessages, keepPage, flushKept, keptRead, keptPage, forgetMessages } from './message-cache.ts'
      import { forgetJustSent } from './just-sent.ts'
      const me = { id: '31', username: 'Reader' }, state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: '71', type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state
      const box = voiceKey(inputHub(state), me.id, '71'), text = (b) => b.text()
      store.data.messages = { '71': { list: [], loading: false, hasMore: false } }
      // The hub: away, or it takes what comes and says how much that was.
      let away = true, took = [], posts = [], slow, unreadable = 0
      const upload = api.upload
      api.upload = async (file, name, ...more) => {
        if (away) return upload(file, name, ...more) // The real one: nothing answers here.
        took.push(name + ' ' + (await file.arrayBuffer()).byteLength)
        await slow // The hub has it, and its answer comes later.
        if (unreadable > 0) { unreadable--; throw new DOMException('The I/O read operation failed.', 'NotReadableError') }
        return { id: String(1000000000000000000n + BigInt(took.length)), filename: name, size: file.size, url: '/x' }
      }
      api.send = async (id, body) => (posts.push(body.nonce), { id: '91', author: me, channel_id: '71', nonce: body.nonce, content: '', flags: 8192, attachments: [{ id: body.attachmentIds[0] }], embeds: [], mentions: [] })
      const row = () => store.data.messages['71'].list.find((m) => m.local_voice), box71 = draftOf('71')
      const said = [], fail = store.fail.bind(store)
      store.fail = (words, more) => (said.push(String(words)), fail(words, more))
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
        // With the hub away: a picture in the box, a note sent.
        async wait() {
          draftFiles.add(box71, [new File([new Uint8Array(50_000)], 'photo.png', { type: 'image/png' })])
          await deliverVoice({ key: box, nonce: '900', name: 'voice-message.m4a', blob: new Blob([new Uint8Array(70_000)], { type: 'audio/mp4' }), meta: { durationSecs: 4, waveform: '' } })
          await draftFiles.flushed()
          return this.held()
        },
        // For a while nothing can be read of any Blob, and the hub seems to come back: on iOS the storage gives back
        // its rows before their bytes, just as the page hears that it is online again.
        async blind(ms = 2_500) {
          const read = Blob.prototype.arrayBuffer
          Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('The I/O read operation failed.', 'NotReadableError'))
          window.dispatchEvent(new Event('online'))
          setTimeout(() => { Blob.prototype.arrayBuffer = read }, ms)
        },
        // Nothing can be written over a kept note for as long as this holds; 'late': only not once it is up.
        full(on) {
          const kept = window.put_ ??= IDBObjectStore.prototype.put
          IDBObjectStore.prototype.put = on ? function (v, k) { if (this.name === 'drafts' && (on !== 'late' || v.attachment)) throw new DOMException('Full', 'QuotaExceededError'); return kept.call(this, v, k) } : kept
        },
        // What of them can be read: the note as its row plays it, the picture as its tile draws it.
        async held() {
          const size = (url) => fetch(url).then((r) => r.arrayBuffer()).then((b) => b.byteLength, () => 'gone')
          return { note: await size(row()?.local_voice.url), failed: row()?.local_failed ?? null, picture: await size(draftFiles.list(box71)[0]?.preview), error: draftFiles.list(box71)[0]?.error ?? null }
        },
        async back() {
          away = false
          window.dispatchEvent(new Event('online'))
          draftFiles.resume()
          for (let n = 0; n < 100 && took.length < 2; n++) await new Promise((go) => setTimeout(go, 50))
          return took.sort()
        },
        // The hub in reach: what he types now, does the note hold it?
        holds: () => { store.data.online = true; return waitsTurn('typed', '71', nonceNow()) },
        // A note whose upload is on its way when the storage goes.
        begin() {
          away = false
          let go; slow = new Promise((done) => { go = done })
          const sent = deliverVoice({ key: box, nonce: '901', name: 'voice-message.m4a', blob: new Blob([new Uint8Array(70_000)], { type: 'audio/mp4' }), meta: { durationSecs: 4, waveform: '' } })
          window.finish = () => { go(); return sent.then((end) => ({ end, failed: row()?.local_failed ?? null })) }
          return (async () => { while (!took.length) await new Promise((done) => setTimeout(done, 20)); return 'begun' })()
        },
        finish: () => window.finish(),
        // Its bytes cannot be read on the way up, this often.
        kept: async () => (await listVoice()).map((d) => Boolean(d.final)),
        unreadable: (times) => { unreadable = times },
        // A recording under way: a microphone that gives a piece at each call.
        async record() {
          away = false
          const track = Object.assign(new EventTarget(), { readyState: 'live', muted: false, stop() {}, getSettings: () => ({}) })
          Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } })
          window.MediaRecorder = class { static isTypeSupported = () => true; state = 'recording'; mimeType = 'audio/mp4'; start() { window.mic = this }; stop() { this.state = 'inactive'; setTimeout(() => this.onstop()) } }
          const note = (audio, nonce) => ({ key: heldKey(box, nonce), nonce, blob: audio, name: 'voice-message.m4a', meta: { durationSecs: 4, waveform: '' } })
          window.ends = []
          const recorder = window.recorder = new Recorder(() => ({ journal: () => recordVoice(box, '902', () => window.ends.push('warned')), going: () => ({}), bin: () => undefined, onDiscard() {}, onTap() {},
            onNote: async (audio, nonce) => { if (window.beforeNote) await window.beforeNote(); window.ends.push(await deliverVoice(note(audio, nonce))) }, onLost: async (audio, reason, nonce) => { if (window.beforeNote) await window.beforeNote(); await keepVoice({ ...note(audio, nonce), reason }); window.ends.push('kept') },
            onEmpty: () => window.ends.push('empty'), onError: (e) => window.ends.push(e) }))
          recorder.start()
          while (!window.mic) await new Promise((go) => setTimeout(go, 20))
          await this.speak(3)
          return recorder.read().phase
        },
        async speak(n) {
          while (n--) window.mic.ondataavailable({ data: window.lost?.pop() ?? new Blob([new Uint8Array(5_000)], { type: 'audio/mp4' }) })
          await new Promise((go) => setTimeout(go, 300))
        },
        // The next pieces he speaks are of now: ended before they come, they have their size and no bytes.
        lose: async (n) => { window.lost = Array.from({ length: n }, () => new Blob([new Uint8Array(5_000)], { type: 'audio/mp4' })); window.lost.map((b) => b.size) },
        box: async () => (await listVoice()).map((d) => ({ size: d.blob.size, reason: d.reason, ...(d.final && { final: true }) })),
        // A recording that was cut short, as the box shows it after a start.
        async hold() {
          const key = heldKey(box, '903')
          await saveVoice(key, { key, nonce: '903', name: 'voice-message.m4a', reason: 'The microphone stopped.', blob: new Blob([new Uint8Array(70_000)], { type: 'audio/mp4' }) })
        },
        // The app was started again.
        show: async () => { away = false; window.shown = await loadVoice(heldKey(box, '903')); return window.shown.nonce },
        // The page's own copy of it was made while the storage's process was away: empty, and it reads without an error.
        empty: async () => { window.shown = { ...window.shown, blob: new Blob([], { type: 'audio/mp4' }) } },
        recover: async () => (await recoverVoice(box)).map((d) => ({ size: d.blob.size, reason: d.reason, ...(d.final && { final: true }) })),
        // His Retry on what waits in the box.
        async again() {
          const { reason, ...d } = window.shown ?? (await listVoice())[0]
          window.ends = [await deliverVoice({ ...d, meta: { durationSecs: 4, waveform: '' } })]
          return this.told()
        },
        // held: what it recorded is not stored before told(true). 'lost': the microphone goes, he sends nothing.
        async send(held) {
          if (held) window.beforeNote = () => new Promise((go) => { window.go = go })
          if (held === 'lost') window.recorder.leave()
          else window.recorder.send()
          while (held ? !window.go : !window.ends.some((e) => e !== 'warned')) await new Promise((go) => setTimeout(go, 20))
          return this.told()
        },
        async told(go) {
          if (go) { window.go(); while (!window.ends.length) await new Promise((go) => setTimeout(go, 20)) }
          return { ends: window.ends, took }
        },
        posts: async () => posts,
        // The red notes he has seen.
        said: async () => said,
        // The app is in front again.
        resumed() { window.dispatchEvent(new Event('vocorum:resumed')); return this.read() },
        async hearing() {
          window.heard = false
          ;(await openDb('vocorum-voice-drafts', 4, () => {})).onclose = () => { window.heard = true }
        },
        // How many pieces the device has of what he records.
        stored: async () => {
          const db = await openDb('vocorum-voice-drafts', 4, () => {})
          return new Promise((done, fail) => { const all = db.transaction('audio').objectStore('audio').count(); all.onerror = () => { db.close(); fail(all.error) }; all.onsuccess = () => { db.close(); done(all.result) } })
        },
        uploads: async () => took.length,
        // He takes the waiting note out at once: what is kept then, and what he is told.
        // It goes again by itself a second after it could not be written: his press comes at once, before that, also
        // where a busy computer needs that second for the press.
        async discard() {
          let said = null
          const later = window.setTimeout
          window.setTimeout = (run, ms, ...more) => later(run, ms >= 1_000 ? ms * 10 : ms, ...more)
          store.fail = (words) => { said = words }
          const { end } = await window.finish()
          this.full(false)
          await unsentActions(row()).discard()
          await new Promise((done) => setTimeout(done, 300))
          return { end, kept: (await listVoice()).length, said }
        },
        out: () => Promise.all([forgetVoice(), forgetMessages(), forgetJustSent()]).then(() => 'gone'),
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
}, 60_000)
afterAll(() => { fs.rmSync(profile, { recursive: true, force: true }) })

type Held = { note: number | string; failed: string | null; picture: number | string; error: string | null }
type Phone = { heard?: boolean; phone: { hearing: () => Promise<void>; blind: (ms?: number) => Promise<void>; holds: () => Promise<boolean>; begin: () => Promise<string>; record: () => Promise<string>; speak: (n: number) => Promise<void>; stored: () => Promise<number>; lose: (n: number) => Promise<void>; box: () => Promise<{ size: number; reason?: string }[]>; again: () => Promise<{ ends: string[]; took: string[] }>; hold: () => Promise<void>; send: (held?: boolean | 'lost') => Promise<{ ends: string[]; took: string[] }>; told: (go?: boolean) => Promise<{ ends: string[]; took: string[] }>; posts: () => Promise<string[]>; said: () => Promise<string[]>; resumed: () => Promise<{ notes: string[]; files: string[] }>; uploads: () => Promise<number>; unreadable: (times: number) => void; kept: () => Promise<boolean[]>; discard: () => Promise<{ end: string; kept: number; said: string | null }>; finish: () => Promise<{ end: string; failed: string | null }>; wait: () => Promise<Held>; held: () => Promise<Held>; full: (on: boolean | 'late') => void; back: () => Promise<string[]>; keep: () => Promise<boolean>; read: () => Promise<{ notes: string[]; files: string[] }>; messages: () => Promise<string[] | undefined>; out: () => Promise<string> } }
// The processes this test's browser started, so no other browser on the machine is touched.
const below = (pid: number): number[] => {
  let kids: number[] = []
  try { kids = execFileSync('pgrep', ['-P', String(pid)]).toString().trim().split('\n').map(Number) } catch { /* none */ }
  return kids.flatMap((k) => [k, ...below(k)])
}
const storage = () => below(process.pid).filter((pid) => { try { return /NetworkProc/.test(fs.readFileSync(`/proc/${pid}/comm`, 'utf8')) } catch { return false } })

async function start() {
  const context = await webkit.launchPersistentContext(fs.mkdtempSync(path.join(profile, 'wk-')), { executablePath, serviceWorkers: 'block' })
  const open = async () => {
    const p = await context.newPage()
    await p.route(/^http/, (r) => (r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort()))
    await p.goto(origin)
    await p.addScriptTag({ content: script })
    return p
  }
  const p = await open()
  const end = async (page = p, heard = true) => {
    const pids = storage()
    expect(pids.length).toBeGreaterThan(0)
    // The page hears of it half a second to a second later, by its connections being closed.
    await page.evaluate(() => (window as unknown as Phone).phone.hearing())
    for (const pid of pids) process.kill(pid, 'SIGKILL')
    if (heard) await page.waitForFunction(() => (window as unknown as Phone).heard)
  }
  const run = <K extends Exclude<keyof Phone['phone'], 'full' | 'hearing'>>(what: K, how?: unknown) => p.evaluate(([what, how]) => ((window as unknown as Phone).phone[what as K] as (how?: unknown) => Promise<unknown>)(how), [what, how]) as ReturnType<Phone['phone'][K]>
  return { context, p, open, end, run }
}

test.skipIf(!ready)('the storage process is ended under the page, twice: notes, files and messages are kept and read as before, and a sign-out takes them', async () => {
  const { context, open, end, run } = await start()
  try {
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

// Ended while the app was away, its connections are closed only up to a second after he is back.
test.skipIf(!ready)('he is back before the page has heard that it was ended: all of it is read, at once and again, and nothing is said', async () => {
  const { context, p, end, run } = await start()
  try {
    for (const n of ['1', '2']) {
      expect(await run('keep')).toBe(true)
      await end(p, false)
      expect(await run('resumed')).toEqual({ notes: Array.from({ length: Number(n) }, (_, i) => `note ${i + 1}`), files: [`file ${n}`] })
      expect((await run('read')).files).toEqual([`file ${n}`])
    }
    await p.waitForTimeout(1_500)
    expect(await run('said')).toEqual([])
    expect(await run('messages')).toEqual(['message 2'])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a note and a picture that wait for the hub when it is ended can still be heard and seen, and go whole', async () => {
  const { context, end, run } = await start()
  try {
    const whole = { note: 70_000, failed: null, picture: 50_000, error: null }
    expect(await run('wait')).toEqual(whole)
    await end()
    await expect.poll(() => run('held')).toEqual(whole)
    expect(await run('back')).toEqual(['photo.png 50000', 'voice-message.m4a 70000'])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('the storage gives back a waiting note and picture before their bytes: they wait on, and go whole', async () => {
  const { context, p, end, run } = await start()
  try {
    await run('wait')
    await end()
    await run('blind')
    for (let n = 0; n < 10; n++) {
      expect(await run('posts')).toEqual([])
      await p.waitForTimeout(500)
    }
    // Read anew from the storage: a busy computer needs a moment for that.
    await expect.poll(() => run('held')).toEqual({ note: 70_000, failed: null, picture: 50_000, error: null })
    expect(await run('back')).toEqual(['photo.png 50000', 'voice-message.m4a 70000'])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('storage that needs longer than that: they go within seconds of it, not at the last try', async () => {
  const { context, p, end, run } = await start()
  try {
    await run('wait')
    await end()
    await run('blind', 4_500)
    await p.waitForTimeout(5_000)
    expect(await run('back')).toEqual(['photo.png 50000', 'voice-message.m4a 70000'])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a waiting note whose next step could not be written keeps its row, and goes when it can be', async () => {
  const { context, p, run } = await start()
  try {
    await run('wait')
    const full = (on: boolean) => p.evaluate((on) => (window as unknown as Phone).phone.full(on), on)
    await full(true)
    // Its first tries of its own are 1 and 3 seconds after.
    for (let n = 0; n < 10; n++) {
      expect(await run('held')).toMatchObject({ note: 70_000, failed: null })
      await p.waitForTimeout(500)
    }
    await full(false)
    expect(await run('back')).toEqual(['photo.png 50000', 'voice-message.m4a 70000'])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a waiting note whose next step cannot be written holds no words back', async () => {
  const { context, p, run } = await start()
  try {
    await run('wait')
    await run('holds')
    await p.evaluate(() => (window as unknown as Phone).phone.full(true))
    await p.waitForTimeout(6_000)
    expect(await run('holds')).toBe(false)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a note that is going up when the storage process is ended goes all the same', async () => {
  const { context, end, run } = await start()
  try {
    expect(await run('begin')).toBe('begun')
    await end()
    expect(await run('finish')).toEqual({ end: 'sent', failed: null })
    expect((await run('read')).notes).toEqual([])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a note whose bytes could not be read once on their way up goes on from the device’s own', async () => {
  const { context, run } = await start()
  try {
    expect(await run('begin')).toBe('begun')
    await run('unreadable', 1)
    expect(await run('finish')).toEqual({ end: 'sent', failed: null })
    expect((await run('read')).notes).toEqual([])
    expect([await run('uploads'), await run('posts')]).toEqual([2, ['901']])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('one that cannot be read at all is kept, and is his to send again', async () => {
  const { context, run } = await start()
  try {
    expect(await run('begin')).toBe('begun')
    await run('unreadable', 2)
    expect(await run('finish')).toEqual({ end: 'unsent', failed: 'This device could not read it just now.' })
    expect((await run('read')).notes.map((words) => words.length)).toEqual([70_000])
    expect(await run('kept')).toEqual([false])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a note whose step could not be written on its way waits and goes again: the hub refused nothing', async () => {
  const { context, p, run } = await start()
  try {
    expect(await run('begin')).toBe('begun')
    await p.evaluate(() => (window as unknown as Phone).phone.full(true))
    expect(await run('finish')).toEqual({ end: 'waiting', failed: null })
    await p.evaluate(() => (window as unknown as Phone).phone.full(false))
    await expect.poll(async () => (await run('read')).notes, { timeout: 10_000 }).toEqual([])
    expect(await run('posts')).toEqual(['901'])
    expect(await run('uploads')).toBe(1)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a note whose step could not be written is taken out by one press on Delete', async () => {
  const { context, p, run } = await start()
  try {
    expect(await run('begin')).toBe('begun')
    await p.evaluate(() => (window as unknown as Phone).phone.full(true))
    expect(await run('discard')).toEqual({ end: 'waiting', kept: 0, said: null })
    expect(await run('posts')).toEqual([])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a device that stays full does not send the recording again and again', async () => {
  const { context, p, run } = await start()
  try {
    expect(await run('begin')).toBe('begun')
    await p.evaluate(() => (window as unknown as Phone).phone.full('late'))
    expect((await run('finish')).end).toBe('waiting')
    await p.waitForTimeout(5_500) // Two more tries: after one second, and three later.
    expect(await run('uploads')).toBe(1)
    expect(await run('posts')).toEqual([])
    await p.evaluate(() => (window as unknown as Phone).phone.full(false))
    await expect.poll(async () => (await run('read')).notes, { timeout: 20_000 }).toEqual([])
    expect([await run('uploads'), await run('posts')]).toEqual([1, ['901']])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('the storage process is ended while he records: the note goes whole, with what he said before', async () => {
  const { context, end, run } = await start()
  try {
    await run('read') // Not his first recording ever: the database is there.
    expect(await run('record')).toBe('locked')
    await end()
    await run('speak', 2)
    expect(await run('send')).toEqual({ ends: ['sent'], took: ['voice-message.m4a 25000'] })
    expect((await run('read')).notes).toEqual([])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('it is ended after his last word, before the note is stored: the note goes from its pieces', async () => {
  const { context, end, run } = await start()
  try {
    await run('read') // Not his first recording ever: the database is there.
    expect(await run('record')).toBe('locked')
    await run('send', true)
    await end()
    expect(await run('told', true)).toEqual({ ends: ['sent'], took: ['voice-message.m4a 15000'] })
    expect((await run('read')).notes).toEqual([])
  } finally { await context.close() }
}, 60_000)

// The page could not read those pieces before the process ended; the device has them.
for (const [more, what] of [[0, 'nothing'], [2, 'only its end']] as const) test.skipIf(!ready)(`it is ended and the page has ${what} of the recording: the note goes whole from its pieces`, async () => {
  const { context, p, end, run } = await start()
  try {
    await run('read')
    await run('blind', 1_500)
    expect(await run('record')).toBe('locked')
    await p.waitForTimeout(1_500)
    await expect.poll(() => run('stored')).toBe(3)
    await end()
    if (more) await run('speak', more)
    expect(await run('send')).toEqual({ ends: ['sent'], took: [`voice-message.m4a ${15_000 + more * 5_000}`] })
    expect((await run('read')).notes).toEqual([])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a piece of the recording is lost for good: the note is not sent with the gap, it waits in the box and says so', async () => {
  const { context, end, run } = await start()
  try {
    await run('read')
    expect(await run('record')).toBe('locked')
    await run('lose', 2)
    await end()
    await run('speak', 4)
    const pressed = Date.now()
    expect(await run('send')).toEqual({ ends: ['warned', 'unsent'], took: [] })
    // Said as soon as it is known: what the device answered it does not have does not come by waiting.
    expect(Date.now() - pressed).toBeLessThan(10_000)
    // The three before, and the two after it.
    expect(await run('box')).toEqual([{ size: 25_000, reason: 'This voice note was damaged on this device.' }])
    expect(await run('again')).toEqual({ ends: ['sent'], took: ['voice-message.m4a 25000'] })
    expect(await run('box')).toEqual([])
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('just after it was ended storage gives the rows of the pieces without their bytes: nothing is taken for lost, the note goes whole', async () => {
  const { context, p, end, run } = await start()
  try {
    await run('read')
    await run('blind', 1_500)
    expect(await run('record')).toBe('locked')
    await p.waitForTimeout(1_500)
    await expect.poll(() => run('stored')).toBe(3)
    await end()
    await run('speak', 2)
    await p.evaluate(() => {
      const until = Date.now() + 2_500
      // Its new connection is of a frame's own classes (device-db.ts): both kinds.
      for (const w of [window, ...Array.from(document.querySelectorAll('iframe'), (f) => f.contentWindow as unknown as typeof window)]) {
        const all = w.IDBObjectStore.prototype.getAll
        w.IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...a) {
          const r = all.apply(this, a)
          if (this.name === 'audio' && Date.now() < until) Object.defineProperty(r, 'result', { get: () => [] })
          return r
        }
      }
    })
    expect(await run('send')).toEqual({ ends: ['sent'], took: ['voice-message.m4a 25000'] })
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('it is ended under a recording that waits in the box: his Retry sends it whole', async () => {
  const { context, p, open, end, run } = await start()
  try {
    await run('hold')
    await p.close()
    const next = await open()
    const phone = <T,>(what: 'show' | 'again') => next.evaluate((what) => (window as unknown as { phone: Record<string, () => Promise<unknown>> }).phone[what]!(), what) as Promise<T>
    expect(await phone('show')).toBe('903')
    await end(next)
    expect(await phone('again')).toEqual({ ends: ['sent'], took: ['voice-message.m4a 70000'] })
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('the page has only an empty copy of a recording that waits in the box: his Retry sends what the device has', async () => {
  const { context, p } = await start()
  try {
    const phone = (what: string) => p.evaluate((what) => (window as unknown as { phone: Record<string, () => Promise<unknown>> }).phone[what]!(), what)
    await phone('hold')
    await phone('show')
    await phone('empty')
    expect(await phone('again')).toEqual({ ends: ['sent'], took: ['voice-message.m4a 70000'] })
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a piece is lost and the app is ended as he speaks: what comes back says that it was damaged', async () => {
  const { context, p, open, end, run } = await start()
  try {
    await run('read')
    expect(await run('record')).toBe('locked')
    await run('lose', 2)
    await end()
    await run('speak', 4)
    // Written one after another; the one that storage's end refused is tried again first.
    await expect.poll(() => run('stored')).toBe(5)
    await p.close()
    const next = await open()
    expect(await next.evaluate(() => (window as unknown as { phone: { recover: () => Promise<unknown> } }).phone.recover())).toEqual([{ size: 25_000, reason: 'This voice note was damaged on this device.' }])
  } finally { await context.close() }
}, 60_000)

// The first piece says what the ones after it are: without it nothing plays.
test.skipIf(!ready).each(['sent', 'ended'] as const)('the beginning of a recording is lost for good: what is left is not offered to be sent (%s)', async (how) => {
  const { context, p, open, end, run } = await start()
  try {
    await run('read')
    await run('lose', 1)
    await end()
    expect(await run('record')).toBe('locked')
    const left = [{ size: 10_000, reason: 'This voice note was damaged on this device.', final: true }]
    if (how === 'sent') {
      expect(await run('send')).toEqual({ ends: ['warned', 'unsent'], took: [] })
      return expect(await run('box')).toEqual(left)
    }
    await expect.poll(() => run('stored')).toBe(2)
    await p.close()
    const next = await open()
    expect(await next.evaluate(() => (window as unknown as { phone: { recover: () => Promise<unknown> } }).phone.recover())).toEqual(left)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('it is ended as a recording is cut short, before that is stored: the box keeps all of it', async () => {
  const { context, end, run } = await start()
  try {
    await run('read')
    expect(await run('record')).toBe('locked')
    await run('send', 'lost')
    await end()
    expect(await run('told', true)).toEqual({ ends: ['kept'], took: [] })
    expect((await run('read')).notes.map((words) => words.length)).toEqual([15_000])
  } finally { await context.close() }
}, 60_000)
