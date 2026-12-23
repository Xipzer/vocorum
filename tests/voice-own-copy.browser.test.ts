// The hub's copy of a take replaces its row, also where this window's view of the take is older
// than the device's, or the take was saved before takes recorded what they posted. A different
// take kept in the same slot (as after a handoff) stays beside the hub's copy. Real store, voice
// sender and IndexedDB in offline windows on one origin; only the transport is synthetic.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
let browser: Browser, script: string
const origin = 'http://127.0.0.1:8713'
type Seen = { local: { failed: string | null; waiting: boolean }[]; hub: number; disk: { attachment: string | null; posted: string[] | null }[] }

beforeAll(async () => {
  if (!executablePath) return
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'commands', setup(b) { b.onLoad({ filter: /\/vocorum-commands\.tsx$/ }, () => ({ contents: 'export const isVocorum = () => false' })) } }],
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { api } from './api.ts'
      import { bindInput, inputHub } from './input-owner.ts'
      import { listVoice, saveVoice, sentKey, voiceKey } from './voiceDraft.ts'
      import { sentPicture } from './sent-files.ts'
      import './outbox.ts'
      import './voice-outbox.ts'
      const channel = '71', me = { id: '31', username: 'Reader' }, nonce = '991', id = '1000000000000000001'
      let hold = null, release = null
      const pause = async p => { if (hold === p) { hold = null; await new Promise(r => { release = r }) } }
      for (const k of Object.keys(api)) if (typeof api[k] === 'function') api[k] = async () => ({})
      const copy = () => ({ id, channel_id: channel, author: me, nonce, flags: 8192, content: '', attachments: [{ id: '111', url: '/attachments/111/a.ogg', filename: 'a.ogg', size: 4, content_type: 'audio/ogg', duration_secs: 1, waveform: 'AA==' }], timestamp: new Date().toISOString(), type: 0, mentions: [], embeds: [], edited_timestamp: null })
      api.upload = async () => { await pause('upload'); return { id: '111' } }
      api.send = async () => copy()
      Object.assign(store, { queueBulk() {}, flushReads() {}, async loadServices() {}, async loadInboxList() {}, loadOverview() {}, notice() {} })
      const state = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54' }, users: [me], guilds: [{ id: '12' }], guild: { id: '12' }, channels: [{ id: channel, guild_id: '12', type: 0 }], threads: [], features: ['message-nonce'], roles: {}, read: {}, mentions: {}, hub_owner: false }
      bindInput(state); store.data.state = state
      store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const key = () => sentKey(voiceKey(inputHub(store.data.state), me.id, channel), nonce)
      window.scene = {
        // earlier: saved by a build before takes recorded what they posted.
        // other: a different take in the slot, which uploaded another file.
        async seed(kind) {
          const take = { key: key(), nonce, name: 'a.ogg', blob: new Blob(['aaaa'], { type: 'audio/ogg' }), meta: { durationSecs: 1, waveform: 'AA==' } }
          const fields = { earlier: { attachment: '111', wanted: false, failed: 'Recovered voice note. Check the chat before retrying.' },
            other: { attachment: '222', wanted: false, failed: 'Review' }, 'other posted': { attachment: '222', posted: ['222'], wanted: false, failed: 'Review' },
            offline: { wanted: true } }[kind]
          await saveVoice(take.key, { ...take, ...fields })
        },
        start(phase) { hold = phase ?? null; window.dispatchEvent(new Event('online')) },
        held: () => !!release,
        resume() { const r = release; release = null; r() },
        // The recording the hub's row plays from, when it is this window's own.
        async own() { const url = sentPicture('/attachments/111/a.ogg'); return url ? (await fetch(url)).text() : null },
        gateway() { store.apply('MESSAGE_CREATE', copy()) },
        async history() { api.messages = async () => ({ messages: [copy()], hasMore: false }); await store.loadMessages(channel, { refresh: true, inPlace: true }) },
        async seen() {
          const list = store.data.messages[channel]?.list ?? []
          return { local: list.filter(m => m.local && m.nonce === nonce).map(m => ({ failed: m.local_failed ?? null, waiting: !!m.local_waiting })),
            hub: list.filter(m => !m.local && m.id === id).length,
            disk: (await listVoice()).map(d => ({ attachment: d.attachment ?? null, posted: d.posted ?? null })) }
        },
      }
    ` } })
  script = bundle.outputFiles[0]!.text
  browser = await chromium.launch({ executablePath })
}, 60_000)
afterAll(async () => { await browser?.close() })

async function windows(n: number) {
  const context = await browser.newContext({ serviceWorkers: 'block' }), errors: string[] = []
  await context.route('**/*', r => r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : r.abort())
  const pages: Page[] = []
  for (let i = 0; i < n; i++) {
    const p = await context.newPage()
    p.on('pageerror', e => errors.push(e.message))
    await p.goto(origin)
    await p.addScriptTag({ content: script })
    pages.push(p)
  }
  return { context, pages, errors }
}
const seen = (p: Page) => p.evaluate<Seen>('scene.seen()')
const shown = async (p: Page) => (await seen(p)).local.length

for (const signal of ['history', 'gateway'] as const) test.skipIf(!executablePath)(`an earlier build's failed take gives way to its hub copy: ${signal}`, async () => {
  const { context, pages: [a], errors } = await windows(1)
  try {
    await a!.evaluate("scene.seed('earlier')")
    await a!.evaluate('scene.start()')
    await expect.poll(() => shown(a!)).toBe(1)
    await a!.evaluate(signal === 'history' ? 'scene.history()' : 'scene.gateway()')
    await expect.poll(() => seen(a!)).toEqual({ local: [], hub: 1, disk: [] })
    expect(await a!.evaluate('scene.own()')).toBe('aaaa')
    await a!.evaluate('scene.history()')
    expect(await seen(a!)).toEqual({ local: [], hub: 1, disk: [] })
    expect(errors).toEqual([])
  } finally { await context.close() }
})

test.skipIf(!executablePath)('a window that loaded the take before another posted it keeps no waiting row', async () => {
  const { context, pages: [a, b], errors } = await windows(2)
  try {
    await a!.evaluate("scene.seed('offline')")
    await a!.evaluate("scene.start('upload')")
    await a!.waitForFunction('scene.held()')
    await b!.evaluate('scene.start()')
    await expect.poll(() => shown(b!)).toBe(1)
    await a!.evaluate('scene.resume()')
    await expect.poll(async () => (await seen(a!)).disk).toEqual([])
    await b!.evaluate('scene.gateway()')
    await expect.poll(() => seen(b!)).toEqual({ local: [], hub: 1, disk: [] })
    await b!.evaluate('scene.history()')
    expect(await seen(b!)).toEqual({ local: [], hub: 1, disk: [] })
    expect(errors).toEqual([])
  } finally { await context.close() }
})

for (const kind of ['other', 'other posted'] as const) for (const signal of ['history', 'gateway'] as const) test.skipIf(!executablePath)(`a different take in the slot stays beside the hub copy: ${kind}, ${signal}`, async () => {
  const { context, pages: [a], errors } = await windows(1)
  try {
    await a!.evaluate(`scene.seed(${JSON.stringify(kind)})`)
    await a!.evaluate('scene.start()')
    await expect.poll(() => shown(a!)).toBe(1)
    await a!.evaluate(signal === 'history' ? 'scene.history()' : 'scene.gateway()')
    await a!.waitForTimeout(300)
    await a!.evaluate('scene.history()')
    const after = await seen(a!)
    expect(after.local).toEqual([{ failed: 'Review', waiting: false }])
    expect(after.hub).toBe(1)
    expect(await a!.evaluate('scene.own()'), 'another take is never played for it').toBe(null)
    expect(after.disk).toEqual([{ attachment: '222', posted: kind === 'other' ? null : ['222'] }])
    expect(errors).toEqual([])
  } finally { await context.close() }
})
