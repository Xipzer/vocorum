// The first thing he attaches or records after the app starts is still itself when the app was ended and opened
// again. As the app starts it asks its storage a question with a Blob of one byte (voiceDraft.ts, keepsIdentity),
// and WebKit, the engine of the Mac, iPhone and iPad apps, gave that byte's file to the next Blob kept: nothing
// showed until the app was ended, and then the picture, the note or the recording's first piece was a "?".
// And what is read back stays readable while he works with it: WebKit's Blob from storage is only the way to its
// row's file, so a note sent, or a file saved again, after a restart could not be read or uploaded any more.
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
      import { store } from './store.ts'
      import { api, ApiError } from './api.ts'
      import * as outbox from './outbox.ts'
      import { deliverVoice } from './voice-outbox.ts'
      import { createDraftFiles } from './draft.ts'
      import { draftFiles, sendFiles } from './uploads.ts'
      import { bindInput, draftOf, inputHub } from './input-owner.ts'
      import { heldKey, listVoice, loadFiles, loadVoice, recordVoice, recoverVoice, saveFiles, saveVoice, sentKey, targetDraft, voiceKey } from './voiceDraft.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state; store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const box = voiceKey(inputHub(state), me.id, channel), draft = draftOf(channel), nonce = '505'
      const audio = (words) => new Blob([words], { type: 'audio/mp4' })
      const text = async (blob) => blob ? await blob.text() : null
      const pause = (ms) => new Promise((done) => setTimeout(done, ms))
      const held = heldKey(box, nonce), sent = (n) => sentKey(box, n)
      const note = (key, words, more) => ({ key, nonce: key.split(':').pop(), name: 'voice-message.m4a', blob: audio(words), meta: { durationSecs: 2, waveform: '' }, ...more })
      const listed = async (key) => (await listVoice()).find((d) => d.key === key)
      // What the hub is sent: each upload's sound, then its message.
      const hub = [], upload = api.upload; let id = 1000
      // Away until a case says otherwise: what is kept goes by itself as the page opens, before a case has its own hub.
      const answers = () => { if (window.away) throw new ApiError(503, 'away') }
      api.upload = async (blob) => { answers(); hub.push(await text(blob)); return { id: String(++id) } }
      api.send = async (_, b) => { answers(); hub.push(b.nonce); return { id: String(++id), channel_id: channel, nonce: b.nonce, content: '', author: me, attachments: [{ id: b.attachmentIds[0] }], timestamp: new Date().toISOString() } }
      window.scene = {
        async send() { const how = await deliverVoice(await loadVoice(held)); return [how, ...hub, (await listVoice()).length] },
        // What an earlier build left of these cannot be sent; this window's own upload is asked, and reaches no hub.
        lost: {
          keep: async () => {
            await saveVoice(sent('501'), note(sent('501'), 'older', { wanted: true }))
            await window.scene.oldStart(); await window.scene.keep.file()
            await saveVoice(sent('502'), note(sent('502'), 'newer', { wanted: true }))
          },
          use: async () => {
            api.upload = upload
            window.dispatchEvent(new Event('online')); await pause(1000)
            const files = async (attachment) => {
              const list = (await loadFiles(draft)).map((f) => ({ ...f, attachment }))
              const drafts = createDraftFiles({ unreached: () => false, upload: (file, name) => upload(file, name), fetchBack: async () => attachment && new Blob(['a file at the hub'], { type: 'text/plain' }), keep: { load: async () => list, save: async () => {} } })
              await drafts.restore(draft); await pause(300)
              const [f] = drafts.list(draft)
              return [f.error, f.final, await text(f.file)]
            }
            return [...(await listVoice()).map((d) => [d.nonce, d.wanted, d.failed, d.final]), await files(), await files({ id: '9', filename: 'shot.txt', size: 14, url: '' })]
          },
        },
        async online() { window.dispatchEvent(new Event('online')); while ((await listVoice()).length) await pause(50); return hub },
        // Notes and files met again after a restart, each step as the app takes it.
        again: {
          // Send on one the microphone cut short: its place in the chat, its upload, its receipt.
          held: {
            keep: () => saveVoice(held, note(held, 'cut short')),
            use: async () => {
              let d = { ...await loadVoice(held), key: sent(nonce), wanted: true }
              await saveVoice(d.key, d, held)
              const heard = [await text(d.blob)], before = await listed(d.key)
              d = { ...before, attachment: '9' }
              heard.push(await saveVoice(d.key, d, undefined, undefined, { draft: before }))
              const last = await listed(d.key)
              return [...heard, last.attachment, await text(last.blob)]
            },
          },
          // Two that waited for the hub go by themselves, the older one first.
          waiting: {
            keep: async () => { await saveVoice(sent('501'), note(sent('501'), 'older', { wanted: true })); await saveVoice(sent('502'), note(sent('502'), 'newer', { wanted: true })) },
            use: async () => {
              const heard = []
              for (const key of [sent('501'), sent('502')]) {
                const d = await listed(key)
                heard.push(await saveVoice(key, { ...d, posted: ['9'] }, undefined, undefined, { draft: d }), await text(d.blob))
              }
              return heard
            },
          },
          recovered: {
            keep: async () => { const r = recordVoice(box, nonce, () => {}); r.append(audio('first piece, ')); r.append(audio('second piece')); await pause(300) },
            use: async () => [await text((await recoverVoice(box))[0].blob), await text((await loadVoice(held)).blob)],
          },
          // A file that waits for the hub: its first try after the restart does not reach it, the second does.
          file: {
            keep: () => window.scene.keep.file(),
            use: async () => {
              const heard = []
              const files = createDraftFiles({
                unreached: (e) => e.message === 'away', fetchBack: async () => undefined,
                keep: { load: loadFiles, save: (key, list, mine) => saveFiles(key, list, undefined, mine) },
                upload: async (file, filename) => { heard.push(await text(file)); if (heard.length === 1) throw new Error('away'); return { id: '9', filename, size: file.size } },
              })
              await files.restore(draft)
              await pause(300); await files.flushed()
              files.resume()
              await pause(300); await files.flushed()
              return [...heard, files.list(draft)[0].attachment?.id, !!files.list(draft)[0].unsaved]
            },
          },
          // A message sent while its file was still going up: its first try after the restart does not reach the
          // hub, the second does, and the message goes.
          goingUp: {
            keep: async () => {
              api.upload = () => new Promise(() => {})
              draftFiles.add(draft, [new File(['a file waiting'], 'shot.txt', { type: 'text/plain' })])
              const { saved } = sendFiles({ channelId: channel, content: 'words' }, draftFiles.list(draft), draft)
              await pause(500)
              if (!saved || (await loadFiles(draft))?.length) throw new Error('Not taken from the box')
            },
            use: async () => {
              const heard = []
              api.upload = async (file, filename) => { heard.push(await text(file)); if (heard.length === 1) throw new ApiError(503, 'away'); return { id: '9', filename, size: file.size, url: '/attachments/9/shot.txt' } }
              api.send = async (_, b) => { heard.push(b.content, b.attachmentIds.join()); return { id: '1001', channel_id: channel, nonce: b.nonce, content: b.content, author: me, attachments: [{ id: '9' }], timestamp: new Date().toISOString() } }
              window.dispatchEvent(new Event('online')); while (!heard.length) await pause(50)
              await pause(300)
              window.dispatchEvent(new Event('online')); while (heard.length < 4) await pause(50)
              await pause(300)
              return [...heard, Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).length]
            },
          },
          // A message with a file that waited for the hub, which then holds it back as a likely key: words and
          // file come back into the box (Composer.tsx), the send's own copy goes, and he sends it once more.
          heldBack: {
            keep: async () => {
              api.send = async () => { throw new ApiError(503, 'away') }
              const attachment = { id: '9', filename: 'shot.txt', size: 14, url: '/attachments/9/shot.txt' }
              await outbox.sendWithFiles({ channelId: channel, content: 'words', attachments: [attachment] }, [{ key: 'f1', name: 'shot.txt', description: '', spoiler: false, attachment, file: new File(['a file waiting'], 'shot.txt', { type: 'text/plain' }) }])
              await pause(300)
            },
            use: async () => {
              const files = createDraftFiles({ unreached: () => false, fetchBack: async () => undefined, keep: { load: loadFiles, save: (key, list, mine) => saveFiles(key, list, undefined, mine) }, upload: async () => { throw new Error('up already') } })
              const back = new Promise((done) => outbox.onRefused(channel, (words, error, cause, was, list) => {
                files.putBack(draft, list)
                void files.flushed().then(() => outbox.returnedFiles(was.fileKey, draft, list)).then(done)
              }))
              api.send = async () => { throw new ApiError(409, 'Held back', 'looks_secret', { spans: [{ start: 0, end: 5, kind: 'jwt' }] }) }
              window.dispatchEvent(new Event('online'))
              await back; await pause(300)
              const list = files.list(draft), heard = [list[0].file.name, await text(list[0].file)]
              api.send = async () => { throw new ApiError(503, 'away') }
              return [...heard, (await outbox.sendWithFiles({ channelId: channel, content: 'words', attachments: [list[0].attachment] }, list)).saved]
            },
          },
          // A command that may have run, reviewed and run again: its file is used on after the kept run is let go.
          command: {
            keep: () => outbox.commandDrafts(channel).send({ id: '1', name: 'plan', text: '/plan', picked: {}, files: { doc: { name: 'plan.txt', id: '5', uploading: false, blob: new Blob(['a plan']) } } }, undefined, async () => {}, async () => ({ acknowledged: false })),
            use: async () => {
              const drafts = outbox.commandDrafts(channel), [{ saved, ...form }] = await drafts.read()
              const { bytes } = await drafts.send(form, saved, async () => {}, async ({ sources }) => ({ acknowledged: true, bytes: sources[0].blob }))
              const again = await drafts.send({ ...form, text: '/plan more', files: { doc: { name: 'plan.txt', id: '5', uploading: false, blob: bytes } } }, undefined, async () => {}, async ({ sources }) => ({ acknowledged: true, bytes: sources[0].blob }))
              return [await text(bytes), await text(again.bytes)]
            },
          },
        },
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
          recording: async () => { const r = recordVoice(box, nonce, () => {}); r.append(audio('first piece, ')); r.append(audio('second piece')); await new Promise((done) => setTimeout(done, 300)) },
          command: () => targetDraft(box, { keep: { id: 't1', text: '', body: '{}', files: [{ key: 'f1', name: 'plan.txt', bytes: new Blob(['a command\\'s file']), upload: '', description: '' }] } }),
        },
        read: {
          file: async () => text((await loadFiles(draft))?.[0].blob),
          note: async () => text((await loadVoice(sentKey(box, nonce)))?.blob),
          recording: async () => { await recoverVoice(box); return text((await loadVoice(heldKey(box, nonce)))?.blob) },
          command: async () => text((await targetDraft(box))?.files[0].bytes),
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
})
afterAll(() => { fs.rmSync(profiles, { recursive: true, force: true }) })

type Engine = 'chromium' | 'webkit'
async function opened<T>(engine: Engine, profile: string, run: (p: Page) => Promise<T>, away = false): Promise<T> {
  const c = (engine === 'webkit'
    ? await webkit.launchPersistentContext(profile, { executablePath: webkitPath, serviceWorkers: 'block' })
    : await chromium.launchPersistentContext(profile, { executablePath: chromiumPath, serviceWorkers: 'block' })) as BrowserContext
  try {
    await c.route('**/*', (r) => (r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort()))
    const p = c.pages()[0] ?? await c.newPage()
    await p.goto(origin)
    await p.addScriptTag({ content: `window.away = ${away};${script}` })
    return await run(p)
  } finally { await c.close() }
}
const kinds = { file: 'a file waiting', note: 'a note waiting', recording: 'first piece, second piece', command: "a command's file" }

for (const engine of ['chromium', 'webkit'] as const) {
  for (const [kind, words] of Object.entries(kinds)) test.skipIf(!engines[engine])(`the first ${kind} kept after a start is whole after the app was ended: ${engine}`, async () => {
    const profile = fs.mkdtempSync(path.join(profiles, `${engine}-`))
    await opened(engine, profile, async (p) => {
      await p.evaluate('scene.start()')
      await p.evaluate(`scene.keep.${kind}()`)
      expect(await p.evaluate(`scene.read.${kind}()`)).toBe(kind === 'recording' ? null : words)
    })
    expect(await opened(engine, profile, (p) => p.evaluate(`scene.read.${kind}()`))).toBe(words)
  }, 60_000)

  test.skipIf(!engines[engine])(`what an earlier build left takes no file with it, whichever comes first: ${engine}`, async () => {
    const profile = fs.mkdtempSync(path.join(profiles, `${engine}-`))
    await opened(engine, profile, async (p) => { await p.evaluate('scene.start()'); await p.evaluate('scene.oldStart()') })
    await opened(engine, profile, (p) => p.evaluate('scene.keep.file()'))
    expect(await opened(engine, profile, (p) => p.evaluate('scene.read.file()'))).toBe(kinds.file)
  }, 60_000)

  const whole = {
    held: ['cut short', true, '9', 'cut short'], waiting: [true, 'older', true, 'newer'],
    recovered: ['first piece, second piece', 'first piece, second piece'], file: ['a file waiting', 'a file waiting', '9', false],
    goingUp: ['a file waiting', 'a file waiting', 'words', '9', 0],
    heldBack: ['shot.txt', 'a file waiting', true], command: ['a plan', 'a plan'],
  }
  for (const [kind, heard] of Object.entries(whole)) test.skipIf(!engines[engine])(`${kind}: used after a restart, it can be read at every step: ${engine}`, async () => {
    const profile = fs.mkdtempSync(path.join(profiles, `${engine}-`))
    await opened(engine, profile, async (p) => { await p.evaluate('scene.start()'); await p.evaluate(`scene.again.${kind}.keep()`) })
    expect(await opened(engine, profile, async (p) => { await p.evaluate('scene.start()'); return await p.evaluate(`scene.again.${kind}.use()`) }, kind === 'goingUp' || kind === 'heldBack')).toEqual(heard)
  }, 60_000)

  // The same all the way: his press on the first, and the page's own try, as it finds the hub, for the two.
  for (const [kind, how, sent] of [['held', 'send', ['sent', 'cut short', '505', 0]], ['waiting', 'online', ['older', '501', 'newer', '502']]] as const) test.skipIf(!engines[engine])(`${kind}: sent after a restart, the hub gets its sound: ${engine}`, async () => {
    const profile = fs.mkdtempSync(path.join(profiles, `${engine}-`))
    await opened(engine, profile, async (p) => { await p.evaluate('scene.start()'); await p.evaluate(`scene.again.${kind}.keep()`) })
    expect(await opened(engine, profile, (p) => p.evaluate(`scene.${how}()`))).toEqual(sent)
  }, 20_000)
}

// Only WebKit lost them. An upload the hub has already is as good as the file.
test.skipIf(!engines.webkit)('of what an earlier build has already lost, he is told, and it is not sent', async () => {
  const profile = fs.mkdtempSync(path.join(profiles, 'webkit-'))
  await opened('webkit', profile, async (p) => { await p.evaluate('scene.start()'); await p.evaluate('scene.oldStart()'); await p.evaluate('scene.lost.keep()') })
  const damaged = (what: string) => `This ${what} was damaged on this device and can’t be sent.`
  expect(await opened('webkit', profile, (p) => p.evaluate('scene.lost.use()'))).toEqual([
    ['501', false, damaged('voice note'), true], ['502', true, undefined, undefined],
    [damaged('file'), true, '?'], [undefined, undefined, 'a file at the hub'],
  ])
}, 60_000)
