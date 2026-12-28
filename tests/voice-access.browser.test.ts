import { snowflake } from '../src/config.ts'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
const enabled = behaviour && engine === 'chromium'
const shots = process.env['VOICE_ACCESS_SHOTS']
beforeAll(async () => { if (enabled) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

// As in the interrupted-lock checks, keep the browser encoder and replace
// the input completely. Compare the encoded chunks, not just their length.
function synthesise() {
  const ctx = new AudioContext(), tone = ctx.createOscillator(), dest = ctx.createMediaStreamDestination()
  tone.connect(dest); tone.start(); void ctx.resume()
  const stream = dest.stream.clone(), chunks: Blob[] = []
  navigator.mediaDevices.getUserMedia = async () => stream
  window.MediaRecorder = class extends MediaRecorder {
    override start(ms?: number) {
      this.addEventListener('dataavailable', e => { if (e.data.size) chunks.push(e.data) })
      super.start(ms)
    }
  }
  return { stream, chunks }
}

type Entry = { key: string; nonce: string; blob: Blob; wanted?: boolean; failed?: string; delivery?: string; attachment?: string }
const saved = (p: Page) => p.evaluate(async () => {
  const list = await new Promise<Entry[]>((ok, fail) => {
    const request = indexedDB.open('vocorum-voice-drafts')
    request.onerror = () => fail(request.error)
    request.onsuccess = () => {
      const read = request.result.transaction('drafts').objectStore('drafts').getAll()
      read.onsuccess = () => ok(read.result)
      read.onerror = () => fail(read.error)
      request.result.close()
    }
  })
  return Promise.all(list.map(async ({ blob, ...rest }) => ({ ...rest, data: [...new Uint8Array(await blob.arrayBuffer())] })))
})
const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const cases = [
  ['locked', 'archive', undefined], ['locked', 'read-only', undefined],
  ['upload', 'read-only', 'queue'], ['upload', 'archive', 'fork'], ['upload', 'removed', undefined],
  ['upload', 'left', 'queue'], ['upload', 'regranted', 'fork'],
  ['upload', 'no-files', 'queue'], ['restore', 'read-only', 'fork'],
] as const

for (const theme of ['vocorum', 'dark']) for (const [stage, loss, delivery] of cases) {
  test.skipIf(!enabled)(`voice ${stage} ${loss} stays in the original thread until retry (${theme})`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    const id = f.demo.thread.id, other = f.demo.website.id, postedId = snowflake()
    const hold = Promise.withResolvers<void>()
    let blocked = false, retrying = false
    const uploads: Buffer[] = [], errors: string[] = []
    const posts: { destination: string; retrying: boolean; nonce: string; delivery?: string; enforce_nonce: boolean; attachmentIds: string[] }[] = []
    const recovery = p.locator('.voice-recovery'), box = p.locator('.composer textarea').first()
    const failed = p.locator('.message.unsent')
    const go = (channel: string) => p.evaluate(channel => { location.hash = `#/c/${channel}` }, channel)
    const refresh = async (denied: boolean) => {
      blocked = denied
      const answer = p.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === '/client/state')
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.thread.guildId })
      await f.hub.events.flush(); await (await answer).finished(); await settle(p)
    }
    const shot = async (step: string, data: object) => {
      if (!shots) return
      const file = path.join(shots, `${stage}-${loss}-${theme}-${step}`)
      await p.screenshot({ path: `${file}.png` })
      fs.writeFileSync(`${file}.json`, JSON.stringify({ ...data, uploads: uploads.map(digest), attempts: posts.length,
        originalOnly: posts.every(post => post.destination === id), ways: posts.map(post => post.delivery ?? 'interrupt') }))
    }
    try {
      p.on('pageerror', e => errors.push(e.message))
      await p.addInitScript(`window.WebSocket = class extends WebSocket {
        constructor(...a) { super(...a); if (this.url.endsWith('/client/events')) window.voiceSocket = this }
      }`)
      await p.route('**/client/state', async r => {
        const response = await wholeState(r), state = await response.json()
        if (!state.threads) return r.fulfill({ response })
        state.features = ['delivery', 'message-nonce']
        const thread = state.threads.find((c: { id: string }) => c.id === id)
        const read = 1024n | 65536n, files = 32768n, send = 1n << 38n
        thread.permissions = String(read | (blocked && loss === 'no-files' ? 0n : files) | (blocked && (loss === 'read-only' || loss === 'regranted') ? 0n : send))
        thread.thread_metadata = { ...thread.thread_metadata, archived: blocked && loss === 'archive' }
        state.left_threads = blocked && loss === 'left' ? [id] : []
        if (blocked && loss === 'removed') state.threads = state.threads.filter((c: { id: string }) => c.id !== id)
        await r.fulfill({ response, json: state })
      })
      await p.route('**/client/uploads', async r => {
        const bytes = r.request().postDataBuffer()!, type = r.request().headers()['content-type']!
        if (type.startsWith('multipart')) {
          const form = await new Response(new Uint8Array(bytes), { headers: { 'content-type': type } }).formData()
          for (const part of form.values()) if (typeof part !== 'string') uploads.push(Buffer.from(await part.arrayBuffer()))
        } else uploads.push(bytes)
        if (uploads.length === 1 && stage === 'upload') await hold.promise
        if (stage === 'restore' && !retrying) return r.fulfill({ status: blocked ? 403 : 503, json: { error: 'Unavailable' } })
        await r.fulfill({ json: { id: '8701' } })
      })
      await p.route('**/client/channels/*/messages', async r => {
        if (r.request().method() !== 'POST') return r.continue()
        const destination = new URL(r.request().url()).pathname.split('/').at(-2)!, body = r.request().postDataJSON()
        posts.push({ destination, retrying, ...body })
        if (!retrying || destination !== id) return r.fulfill({ status: 403, json: { error: 'Permission withdrawn' } })
        return r.fulfill({ json: { id: postedId, channel_id: id, author: { id: f.owner, username: 'Reader' },
          timestamp: new Date().toISOString(), content: '', embeds: [], nonce: body.nonce, flags: 1 << 13, type: 0,
          attachments: [{ id: '8701', filename: 'note.webm', content_type: 'audio/webm', size: uploads[0]!.length, url: '/attachments/8701/note.webm' }] } })
      })
      await p.route('**/attachments/8701/*', r => r.fulfill({ contentType: 'audio/webm', body: uploads[0] }))
      await f.go(p, `#/c/${id}`)
      await box.waitFor()
      const audio = await p.evaluateHandle(synthesise)
      await p.getByRole('button', { name: 'Add to message' }).tap()
      await p.getByRole('toolbar', { name: 'Add to message' }).getByText('Voice', { exact: true }).tap()
      await p.locator('.recording-label[aria-busy=false]').waitFor()
      await p.waitForFunction(s => s.chunks.length >= 2, audio)
      if (stage !== 'locked') {
        if (delivery) {
          await p.evaluate(id => (window as any).voiceSocket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
            t: 'SESSION_STATE', d: { id, name: 'Recording', state: 'busy', sendChoice: true, server_time_ms: Date.now() },
          }) })), id)
          await p.locator(`.spoken-way[data-way="${delivery}"]`).evaluate((el: HTMLElement) => el.click())
        } else await p.locator('.composer .send').tap()
        await expect.poll(() => uploads.length).toBe(1)
      }
      if (stage === 'restore') {
        await p.locator('.message.waiting .send-waiting').waitFor()
        blocked = true
      } else await refresh(true)
      // An archived thread is still written in: he records on, and his Send opens it.
      if (stage === 'locked' && loss === 'archive') {
        await p.locator('.locked-banner').first().waitFor()
        expect(await audio.evaluate(s => s.stream.getTracks().every(t => t.readyState === 'live'))).toBe(true)
        retrying = true
        await p.locator('.composer .send').tap()
        await p.locator(`#m-${postedId}`).waitFor()
        expect(posts.map(post => post.destination)).toEqual([id])
        expect(await saved(p)).toHaveLength(0)
        return
      }
      // Reload the waiting row before its retry timer. Waiting for the idle
      // track to cool first would exercise a retry under the old grant.
      if (stage !== 'restore') await p.waitForFunction(s => s.stream.getTracks().every(t => t.readyState === 'ended'), audio)
      const original = Buffer.from(await audio.evaluate(async s => [...new Uint8Array(await new Blob(s.chunks).arrayBuffer())]))
      expect(original.length).toBeGreaterThan(1024)
      if (stage === 'restore') {
        expect(uploads).toHaveLength(1)
        expect((await saved(p))[0]?.wanted).toBe(true)
        await p.reload()
      }
      if (loss === 'read-only' || loss === 'regranted') await p.locator('.archived-bar').first().waitFor()
      if (loss === 'archive') await p.locator('.locked-banner').first().waitFor()
      if (loss === 'regranted') { await refresh(false); await box.waitFor() }
      if (loss === 'removed') { await go(other); await box.waitFor() }
      hold.resolve()
      await expect.poll(async () => {
        const [entry] = await saved(p)
        return stage === 'locked' ? !!entry : !!entry?.failed && !entry.wanted
      }).toBe(true)
      const kept = await saved(p), note = kept[0]!
      expect(kept).toHaveLength(1)
      expect(Buffer.from(note.data).equals(original)).toBe(true)
      expect(note.key.split(':')[2]).toBe(id)
      expect(note.delivery).toBe(delivery)
      await shot('blocked', { original: digest(original), kept: digest(Buffer.from(note.data)), waiting: !!note.wanted })
      expect.soft(posts).toHaveLength(0)
      expect.soft(uploads.length).toBe(stage === 'locked' ? 0 : 1)
      await go(other); await box.waitFor()
      await box.fill('Different draft'); await box.blur()
      expect(await p.locator('.recording-label, .voice-recovery, .message.unsent, .sheet-layer').count()).toBe(0)
      await refresh(false)
      expect(await box.inputValue()).toBe('Different draft')
      await go(id); await box.waitFor()
      if (stage === 'locked') {
        await recovery.getByText('Save audio').waitFor()
        expect(await failed.count()).toBe(0)
      } else {
        await failed.locator('.error-row-text').waitFor()
        expect(await recovery.count()).toBe(0)
      }
      await shot('review', { original: digest(original) })
      expect.soft(posts).toHaveLength(0)
      retrying = true
      if (stage === 'locked') await recovery.getByText('Retry', { exact: true }).tap()
      else {
        await failed.locator('.error-row-text').tap()
        await p.locator('.sheet-layer').getByText('Retry', { exact: true }).tap()
      }
      await expect.poll(async () => (await saved(p)).length).toBe(0)
      await p.locator(`#m-${postedId}`).waitFor()
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      await shot('sent', { original: digest(original) })
      expect(posts.filter(post => post.retrying)).toEqual([expect.objectContaining({ destination: id, nonce: note.nonce, enforce_nonce: true, attachmentIds: ['8701'] })])
      expect(posts.at(-1)?.delivery).toBe(delivery)
      expect(uploads.every(upload => upload.equals(original))).toBe(true)
      expect(uploads.length).toBe(stage === 'restore' ? 2 : 1)
      expect(await p.locator('.voice-recovery, .recording-label, .message.unsent, .message.waiting').count()).toBe(0)
      expect(errors).toEqual([])
    } finally { hold.resolve(); await p.context().close() }
  }, 30_000)
}
