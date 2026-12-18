// Two offline windows share the real IndexedDB, not the rendered actions
// or the in-memory draft. Synthetic bytes with metadata need no microphone.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
let browser: Browser, script: string
const origin = 'http://127.0.0.1:8711'
type State = { posts: unknown[]; outcomes: string[]; uploads: string[]; notices: string[]; row: { failed: string | null; plays: string | null } | null; caption: string | null; kept: unknown[] | null }
const read = (p: Page, inFlight = false) => p.evaluate<State>(`scene.read(${inFlight})`)
beforeAll(async () => {
  if (!executablePath) return
  const bundle = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { api, ApiError } from './api.ts'
      import { bindInput, draftOf, inputHub } from './input-owner.ts'
      import { voiceKey, sentKey, listVoice, saveVoice } from './voiceDraft.ts'
      import { deliverVoice, onVoiceOutcome, resumeVoice } from './voice-outbox.ts'
      import { unsentActions } from './unsent.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71', nonce = '505'
      function bind(bot) {
        const state = { me, users: [me], bot: { id: bot }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: ['message-nonce'] }
        bindInput(state); store.data.state = state
      }
      bind('20')
      const box = voiceKey(inputHub(store.data.state), me.id, channel), key = sentKey(box, nonce), caption = draftOf(channel)
      store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const posts = [], outcomes = [], uploads = [], notices = []
      store.notice = t => notices.push(t)
      const row = () => store.data.messages[channel].list.find(m => m.local && m.nonce === nonce)
      const receipt = { id: '91', author: me, channel_id: channel, nonce, content: '', flags: 8192, attachments: [{ id: '111' }], embeds: [], mentions: [] }
      let release, unlock, waiting = false, refuse = true
      api.upload = async blob => { uploads.push(await blob.text()); return { id: '222' } }
      api.send = async (id, body) => {
        posts.push(body)
        if (refuse) { refuse = false; throw new ApiError(409, 'Retry this recording') }
        if (waiting) {
          waiting = false
          const answer = await new Promise(done => { release = done })
          if (answer === 'refused') throw new ApiError(409, 'Refused again')
          if (answer === 'expired') throw new ApiError(400, 'Expired', 'file-gone')
        }
        return receipt
      }
      const put = d => new Promise((resolve, reject) => {
        const r = indexedDB.open('vocorum-voice-drafts')
        r.onsuccess = () => {
          const tx = r.result.transaction('drafts', 'readwrite')
          tx.objectStore('drafts').put(d)
          tx.oncomplete = () => { r.result.close(); resolve() }; tx.onabort = () => reject(tx.error)
        }
        r.onerror = () => reject(r.error)
      })
      const saved = async () => (await listVoice()).find(d => d.key === key)
      const settle = async () => { await navigator.locks.request('vocorum-voice:' + key, () => {}); await listVoice() }
      window.scene = {
        async render(installed, delivery) {
          localStorage.setItem(caption, 'Keep this caption')
          const take = { key: box, nonce, delivery, reply: '33', ping: false, attachment: '111', name: 'clip.ogg', blob: new Blob(['first']), meta: { durationSecs: 1, waveform: '' } }
          if (installed) {
            refuse = false
            await listVoice()
            await put({ ...take, key, wanted: false, failed: 'Retry this recording' })
            await new Promise(resolve => {
              const stop = store.subscribe(() => {
                if (store.data.messages[channel].list.some(m => m.local_failed)) { stop(); resolve() }
              })
              window.dispatchEvent(new Event('online'))
            })
          } else await deliverVoice(take)
          const row = store.data.messages[channel].list.find(m => m.local && m.nonce === nonce)
          if (!row?.local_failed) throw new Error('No failed voice row')
          const actions = unsentActions(row)
          for (const action of ['retry', 'discard']) {
            const button = document.createElement('button'); button.textContent = action
            button.onclick = actions[action]; document.body.appendChild(button)
          }
          onVoiceOutcome(channel, o => outcomes.push(o.kind))
        },
        async replace(change) {
          if (change === 'gone') return saveVoice(key)
          if (change === 'owner') return bind('21')
          if (change === 'round trip') { bind('21'); bind('20'); return }
          if (change === 'unchanged') return
          const before = await saved()
          if (change === 'no revision') return put({ ...before, revision: undefined })
          if (change === 'raw bytes') return put({ ...before, blob: new Blob(['other']) })
          if (change === 'raw choice') return put({ ...before, delivery: undefined })
          await saveVoice(key, { ...before, ...(change === 'bytes' ? { blob: new Blob(['other']) } : { delivery: 'fork' }) })
        },
        block() { return new Promise(resolve => { navigator.locks.request('vocorum-voice:' + key, () => new Promise(done => { unlock = done; resolve() })) }) },
        unblock() { unlock() },
        hold() { waiting = true },
        started() { return !!release },
        echo() { store['receiveMessage'](receipt) },
        async acknowledge(source) {
          const refresh = () => store.loadMessages(channel, { refresh: true, inPlace: true })
          if (source === 'echo') store['receiveMessage'](receipt)
          else {
            api.messages = async () => ({ messages: [receipt], hasMore: false })
            await refresh()
          }
          const confirmed = store.data.messages[channel].list.filter(m => m.id === receipt.id).length
          store.removeMessages(channel, [receipt.id])
          api.messages = async () => ({ messages: [], hasMore: false })
          await refresh()
          return { confirmed, local: store.data.messages[channel].list.filter(m => m.local).length }
        },
        // A press on the row as it is drawn now (Chat draws its actions from the row).
        click(action) { const actions = row() && unsentActions(row()); if (!actions) return false; actions[action === 'discard' ? 'discard' : 'retry']?.(); return true },
        async reopen() { refuse = false; await resumeVoice(); return posts.length },
        answer(end) { release(end) },
        async read(inFlight = false) {
          if (!inFlight) await settle()
          const d = await saved()
          const r = row()
          return { posts, outcomes, uploads, notices, row: r ? { failed: r.local_failed ?? null, plays: r.local_voice?.url ? await (await fetch(r.local_voice.url)).text() : null } : null, caption: localStorage.getItem(caption), kept: d ? [await d.blob.text(), d.delivery, d.reply, d.ping, d.failed, d.wanted, d.attachment] : null }
        },
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

async function windows(installed = false, delivery = 'queue') {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', r => r.request().url() === origin + '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : r.abort())
  const a = await context.newPage(), b = await context.newPage()
  for (const p of [a, b]) { await p.goto(origin); await p.addScriptTag({ content: script }) }
  await a.evaluate(`scene.render(${installed}, ${delivery === 'interrupt' ? 'undefined' : JSON.stringify(delivery)})`)
  return { a, b, context }
}

const changes = ['unchanged', 'bytes', 'choice', 'gone', 'owner', 'round trip']
for (const delivery of ['queue', 'interrupt', 'fork']) for (const source of ['history', 'echo']) {
  test.skipIf(!executablePath)(`held voice reply: ${source} retires ${delivery} before reopening`, async () => {
    const { a, b, context } = await windows(false, delivery)
    try {
      await a.evaluate('scene.hold()')
      await a.getByRole('button', { name: 'retry' }).click()
      await a.waitForFunction('scene.started()', undefined, { timeout: 2500 })
      const snapshot = await a.evaluate(`scene.acknowledge('${source}')`)
      expect.soft(snapshot).toEqual({ confirmed: 1, local: 0 })
      const state = await read(a, true)
      expect(state.posts).toHaveLength(2) // initial refusal and explicit Retry
      expect.soft(state.kept).toBeNull()
      await a.close() // The HTTP answer never arrived.
      expect.soft(await b.evaluate('scene.reopen()')).toBe(0)
      expect((await read(b)).caption).toBe('Keep this caption')
    } finally { await context.close() }
  })
}

for (const installed of [false, true]) for (const action of ['retry', 'discard']) for (const change of installed ? ['unchanged', 'raw bytes', 'raw choice'] : changes) {
  test.skipIf(!executablePath)(`${installed ? 'installed ' : ''}voice ${action}: ${change}`, async () => {
    const { a, b, context } = await windows(installed)
    try {
      await (change === 'round trip' ? a : b).evaluate(`scene.replace('${change}')`)
      const before = await read(b)
      await a.getByRole('button', { name: action }).click()
      const { posts, kept, caption } = await read(a)
      expect(caption).toBe('Keep this caption')
      expect.soft(kept).toEqual(change === 'unchanged' ? null : before.kept)
      if (change === 'unchanged' && action === 'retry') {
        expect(posts).toHaveLength(installed ? 1 : 2)
        if (!installed) expect(posts[1]).toEqual(posts[0])
        expect(posts.at(-1)).toMatchObject({ nonce: '505', delivery: 'queue', voice: true, attachmentIds: ['111'], message_reference: { message_id: '33' }, allowed_mentions: { replied_user: false } })
      } else expect(posts).toHaveLength(installed ? 0 : 1)
    } finally { await context.close() }
  })
}

// A row an older build left, or one whose revision did not survive, is drift and not another
// window's take. Refusing to write it ended the send with nothing posted and nothing shown.
test.skipIf(!executablePath)('a voice row left without its revision is written, not refused', async () => {
  const { a, b, context } = await windows(false)
  try {
    await b.evaluate(`scene.replace('no revision')`)
    await a.getByRole('button', { name: 'retry' }).click()
    const { posts, kept } = await read(a)
    expect(posts).toHaveLength(2)
    expect(kept).toBeNull()
  } finally { await context.close() }
})

for (const replace of [false, true]) test.skipIf(!executablePath)(`in-flight voice acceptance survives a stale discard, replacement: ${replace}`, async () => {
  const { a, b, context } = await windows()
  try {
    await a.evaluate('scene.hold()')
    await a.getByRole('button', { name: 'retry' }).click()
    await a.waitForFunction('scene.started()', undefined, { timeout: 2500 })
    if (replace) await b.evaluate("scene.replace('bytes')")
    const before = await read(b, true)
    await a.getByRole('button', { name: 'discard' }).click()
    await a.evaluate('scene.echo(); scene.answer()')
    const { posts, outcomes, kept } = await read(a)
    expect(posts).toHaveLength(2)
    expect(outcomes).toEqual(['sent'])
    expect(kept).toEqual(replace ? before.kept : null)
  } finally { await context.close() }
})

test.skipIf(!executablePath)('voice discard cannot take a row while another window holds its send lock', async () => {
  const { a, b, context } = await windows()
  try {
    const before = await read(b)
    await b.evaluate('scene.block()')
    await a.getByRole('button', { name: 'discard' }).click()
    await b.evaluate('scene.unblock()')
    expect((await read(a)).kept).toEqual(before.kept)
  } finally { await context.close() }
})

for (const change of ['bytes', 'round trip']) test.skipIf(!executablePath)(`voice retry waits for lock: ${change}`, async () => {
  const { a, b, context } = await windows()
  try {
    await b.evaluate('scene.block()')
    await a.getByRole('button', { name: 'retry' }).click()
    await (change === 'bytes' ? b : a).evaluate(`scene.replace('${change}')`)
    const before = await read(b, true)
    await b.evaluate('scene.unblock()')
    const after = await read(a)
    expect(after.posts).toHaveLength(1)
    expect(after.kept).toEqual(before.kept)
  } finally { await context.close() }
})

for (const end of ['accepted', 'refused', 'expired', 'gateway']) test.skipIf(!executablePath)(`voice replacement survives late ${end}`, async () => {
  const { a, b, context } = await windows()
  try {
    if (end !== 'gateway') {
      await a.evaluate('scene.hold()')
      await a.getByRole('button', { name: 'retry' }).click()
      await a.waitForFunction('scene.started()', undefined, { timeout: 2500 })
    }
    await b.evaluate("scene.replace('bytes')")
    const before = await read(b, true)
    await a.evaluate(end === 'gateway' ? 'scene.echo()' : `scene.answer('${end}')`)
    const after = await read(a)
    expect.soft(after.kept).toEqual(before.kept)
    expect(after.caption).toBe('Keep this caption')
    expect(after.posts).toHaveLength(end === 'gateway' ? 1 : 2)
    if (end === 'gateway' || end === 'accepted') expect(after.outcomes).toEqual(['sent'])
  } finally { await context.close() }
})

// A press another window made stale is refused, but never in silence and never for good: the
// person is told why, the row shows what the device keeps now, and the next press on it works.
for (const action of ['retry', 'discard'] as const) for (const change of ['bytes', 'choice', 'raw bytes', 'gone', 'round trip'] as const) test.skipIf(!executablePath)(`a refused voice ${action} says why and the row works again: ${change}`, async () => {
  const { a, b, context } = await windows()
  try {
    await (change === 'round trip' ? a : b).evaluate(`scene.replace('${change}')`)
    const before = await read(b)
    await a.getByRole('button', { name: action }).click()
    const refused = await read(a)
    expect(refused.kept).toEqual(before.kept)
    expect(refused.posts).toHaveLength(1)
    expect(refused.notices).toHaveLength(1)
    if (change === 'gone') {
      expect(refused.row).toBeNull()
      return
    }
    expect(refused.row?.plays).toBe(change.includes('bytes') ? 'other' : 'first')
    expect(await a.evaluate(`scene.click('${action}')`)).toBe(true)
    const after = await read(a)
    expect(after.notices).toHaveLength(1)
    expect(after.kept).toBeNull()
    expect(after.row).toBeNull()
    if (action === 'retry') {
      expect(after.posts).toHaveLength(2)
      expect(after.posts[1]).toMatchObject({ nonce: '505', voice: true, delivery: change === 'choice' ? 'fork' : 'queue' })
    } else expect(after.posts).toHaveLength(1)
  } finally { await context.close() }
})

test.skipIf(!executablePath)('a voice delete while another window sends it says so', async () => {
  const { a, b, context } = await windows()
  try {
    const before = await read(b)
    await b.evaluate('scene.block()')
    await a.getByRole('button', { name: 'discard' }).click()
    await expect.poll(async () => (await read(a, true)).notices).toHaveLength(1)
    await b.evaluate('scene.unblock()')
    expect((await read(a)).kept).toEqual(before.kept)
  } finally { await context.close() }
})
