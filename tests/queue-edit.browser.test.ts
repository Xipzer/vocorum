// Real queue and message editors, synthetic snapshots. All reads, PATCHes,
// uploads and socket traffic terminate here. No agent or listener is needed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type BrowserContext, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, webDir } from './fold-kit.ts'
import { heardTexts } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876', permissions = '1099511627775'
const me = { id: '760001', username: 'Writer', bot: false }, guild = { id: '760003', name: 'Example', permissions }, device = { id: 'local', name: 'Fixture' }
const room = { id: '760010', guild_id: guild.id, name: 'notes', type: 0, permissions, position: 0 }
const thread = { ...room, id: '760020', name: 'Test', type: 11, parent_id: room.id, thread_metadata: { archived: false } }
const session = { id: thread.id, title: thread.name, name: thread.name, state: 'busy', since: Date.now(), sendChoice: true, queued: 2 }
const target = '760030', neighbour = '760031', patch = `/client/channels/${thread.id}/messages/${target}`
const correction = 'Keep these words\n  and 山', independent = 'Unrelated composer draft', other = 'Saved in the other window'
const bytes = Buffer.from([0, 255, 10, 13, 0, 61])
const original = { id: target, channel_id: thread.id, author: me, type: 0, content: 'Original note', timestamp: '2026-11-01T10:00:00.000Z', edited_timestamp: null as string | null,
  attachments: [{ id: '760050', filename: 'original.bin', size: 12, url: '/attachments/760050/original.bin' }], embeds: [], mentions: [], delivery: 'queue' }
const second = { ...original, id: neighbour, content: 'Different message', attachments: [], timestamp: '2026-11-01T10:01:00.000Z' }
const first = { id: 'slot-a', messageId: target, queuedAt: Date.parse(original.timestamp) }
const next = { id: 'slot-b', messageId: neighbour, queuedAt: Date.parse(second.timestamp) }
const merged = { id: 'joined', queuedAt: next.queuedAt, parts: [first, next], from: { kind: 'person', userId: me.id, name: me.username } }
const snapshot = (items: object[], tick = 0) => ({ channel_id: thread.id, items, total: items.length, reportedAt: first.queuedAt + 120000 + tick, revision: `version-${tick}`, vouched: true })
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

const context = (phone: boolean) => browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block', reducedMotion: 'reduce' })
async function client(ctx: BrowserContext, theme: string) {
  const p = await ctx.newPage()
  p.setDefaultTimeout(3100)
  let socket: WebSocketRoute, seq = 0, tick = 0, queue = snapshot([first, next]), row: typeof original | null = original
  const patches: unknown[] = [], unexpected: string[] = [], uploads: Buffer[] = []
  const send = (t: string, d: unknown) => socket.send(JSON.stringify({ t, d, s: ++seq }))
  p.on('pageerror', e => unexpected.push(e.message))
  await p.addInitScript(t => localStorage.setItem('theme', t), theme)
  await p.routeWebSocket('**/*', ws => { socket = ws; send('HELLO', {}) })
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) { unexpected.push(url.hostname); return r.abort() }
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '760004' }, users: [me], channels: [room], threads: [thread], read: {},
      features: ['delivery', 'message-nonce'], favourites: [], machines: [], commands: [], roles: [], members: [],
    } })
    if (key === '/client/overview') return r.fulfill({ json: { sessions: [{ ...session, queued: queue.total }], machines: [] } })
    if (key === `/client/threads/${thread.id}/queue` && req.method() === 'GET') return r.fulfill({ json: queue })
    if (key === patch && req.method() === 'PATCH') { patches.push(req.postDataJSON()); return r.abort('failed') }
    if (key === '/client/uploads' && req.method() === 'POST') {
      uploads.push(req.postDataBuffer()!)
      return r.fulfill({ json: { id: '760080', filename: 'independent.bin', size: bytes.length, url: '/attachments/760080/independent.bin' } })
    }
    if (!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key)) unexpected.push(`${req.method()} ${key}`)
    return r.fulfill({ json: { messages: key.endsWith('/messages') ? (row ? [row, second] : [second]) : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await p.goto(`${origin}/#/c/${thread.id}`)
  const count = p.locator('.strip-count'), msg = p.locator(`#m-${target}`), field = p.locator('.composer textarea').first()
  const edit = msg.locator('.edit-box textarea').or(p.locator('.composer[data-edit] textarea')), review = p.getByRole('button', { name: 'Review edit' })
  const frames = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const raw = () => p.evaluate(({ channel, id }) => localStorage.getItem(`outbox:edit:${localStorage.getItem('input:active')}:${channel}:${id}`), { channel: thread.id, id: target })
  const checkCount = async () => {
    await expect.poll(() => heardTexts(count)).toEqual(queue.total ? [`${queue.total} queued`] : [])
    await frames()
  }
  const change = async (items: object[], vouched = true) => {
    queue = { ...snapshot(items, ++tick), vouched }
    send('THREAD_QUEUE', queue)
    if (vouched) await checkCount()
    else await p.locator('.strip-asof').waitFor()
  }
  const update = async (content: string | null) => {
    row = content === null ? null : { ...original, content, edited_timestamp: '2026-11-01T10:10:00.000Z' }
    if (row) send('MESSAGE_UPDATE', row)
    else send('MESSAGE_DELETE', { id: target, channel_id: thread.id })
    await frames()
  }
  const shot = async (name: string) => {
    await frames()
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${p.viewportSize()!.width}-${name}.png`) })
    expect(unexpected).toEqual([])
  }
  const begin = async (value: string) => {
    if (p.viewportSize()!.width < 768) {
      await count.click()
      const item = p.locator('.wait-panel .queue-row').first()
      // A phone's Edit is in the menu a hold on the row opens.
      await holdRow(item.locator('.hold-row'))
      await p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Edit', exact: true }).click()
    } else await msg.press('e')
    expect(await edit.inputValue()).toBe(original.content)
    await edit.fill(value)
  }
  const lose = async () => {
    const answer = p.waitForEvent('requestfailed', r => r.method() === 'PATCH')
    await edit.press('Enter')
    await answer
    await expect.poll(() => edit.getAttribute('readonly')).toBeNull()
  }
  const reload = async () => { await p.reload(); await field.waitFor(); await checkCount() }
  await msg.waitFor()
  await checkCount()
  return { p, field, msg, edit, review, patches, uploads, raw, frames, begin, lose, update, change, reload, shot }
}

for (const theme of ['vocorum', 'dark']) {
  for (const kind of ['direct merge', 'empty then merge', 'reused slot', 'new item', 'lost response'] as const) test.skipIf(!ready)(`queued correction survives ${kind} ${theme}`, async () => {
    const ctx = await context(kind !== 'reused slot')
    try {
      const a = await client(ctx, theme)
      await a.field.fill(independent)
      await a.p.locator('.composer input[type=file]').first().setInputFiles({ name: 'independent.bin', mimeType: 'application/octet-stream', buffer: bytes })
      const tile = a.p.locator('.upload-thumb, .upload-tile:not(.busy)')
      await tile.waitFor()
      await expect.poll(() => a.uploads.length).toBe(1)
      await a.begin(correction)
      const lost = kind === 'lost response'
      if (lost) await a.lose()
      // A phone edits in the message box, and why it cannot be saved comes in over the words: those stay where they are.
      const geometry = () => a.p.evaluate(() => (document.querySelector('.composer[data-edit]') ? ['.composer[data-edit]'] : ['.footer', '.composer', '.strip-count']).map(selector => {
        const { right, top, height } = document.querySelector(selector)!.getBoundingClientRect()
        return [right, top, height]
      }))
      const before = await geometry()
      if (kind === 'empty then merge') await a.change([])
      await a.change(kind === 'reused slot' ? [{ ...first, messageId: neighbour }] : kind === 'new item' ? [{ ...first, id: 'new-id' }] : [merged])
      await a.shot(kind)
      expect(await geometry()).toEqual(before)
      const expected = lost ? [{ content: correction, edited_timestamp: null }] : []
      expect(await a.edit.inputValue()).toBe(correction)
      await a.edit.press('Enter')
      await a.frames()
      expect.soft(a.patches).toEqual(expected)
      expect(a.uploads).toEqual([bytes])
      await a.reload()
      await a.review.click()
      expect(await a.edit.inputValue()).toBe(correction)
      expect(await a.msg.innerText()).toContain('original.bin')
      expect(await a.field.inputValue()).toBe(independent)
      // On a phone it waits out of sight while the box is the edit's.
      await tile.waitFor({ state: 'attached' })
      expect(await tile.textContent()).toContain('independent.bin')
      // Draft files are staged afresh on reload, never included in an edit.
      await expect.poll(() => a.uploads.length).toBe(2)
      expect(a.uploads).toEqual([bytes, bytes])
      await a.edit.press('Enter')
      await a.shot(`${kind}-recovered`)
      expect(a.patches).toEqual(expected)
    } finally { await ctx.close() }
  }, 15_000)

  test.skipIf(!ready)(`unvouched while the edit waits on another window ${theme}`, async () => {
    const ctx = await context(false)
    try {
      const a = await client(ctx, theme)
      await a.begin(correction)
      const gate = await a.p.evaluateHandle(({ thread, target }) => new Promise<{ release: () => void }>(ready => {
        const key = `outbox:edit:${localStorage.getItem('input:active')}:${thread}:${target}`
        void navigator.locks.request(key, () => new Promise<void>(release => ready({ release })))
      }), { thread: thread.id, target })
      await a.edit.press('Enter')
      await expect.poll(() => a.edit.getAttribute('readonly')).not.toBeNull()
      await a.change([first, next], false)
      await gate.evaluate(lock => lock.release())
      await expect.poll(() => a.edit.getAttribute('readonly')).toBeNull()
      await a.shot('unvouched')
      expect(a.patches).toEqual([])
      expect(await a.edit.inputValue()).toBe(correction)
      await a.change([first, next])
      await a.frames()
      expect(a.patches).toEqual([])
      await a.lose()
      expect(a.patches).toEqual([{ content: correction, edited_timestamp: null }])
    } finally { await ctx.close() }
  }, 15_000)

  test.skipIf(!ready)(`earlier tab typing cannot replace a different saved proposal after reload ${theme}`, async () => {
    const ctx = await context(false)
    try {
      const a = await client(ctx, theme)
      await a.begin(correction)
      const b = await client(ctx, theme)
      await b.begin(other)
      await b.lose()
      const saved = await b.raw()
      expect(saved).toContain(other)
      await a.reload()
      await a.review.click()
      expect(await a.edit.inputValue()).toBe(correction)
      await a.edit.fill(`${correction}!`)
      await a.edit.press('Enter')
      await a.shot('concurrent')
      expect.soft(a.patches).toEqual([])
      expect.soft(await a.raw()).toBe(saved)
      const fresh = await client(ctx, theme)
      await fresh.review.click()
      expect(await fresh.edit.inputValue()).toBe(other)
      await a.edit.press('Escape')
      await a.review.click()
      expect(await a.edit.inputValue()).toBe(other)
      expect(b.patches).toEqual([{ content: other, edited_timestamp: null }])
    } finally { await ctx.close() }
  }, 15_000)

  for (const state of ['deleted', 'attachment only', 'accepted']) test.skipIf(!ready)(`original queued message becomes ${state} ${theme}`, async () => {
    const ctx = await context(state !== 'accepted')
    try {
      const a = await client(ctx, theme)
      await a.begin(correction)
      if (state === 'accepted') {
        // Unrelated turnover and a different revision must not invalidate
        // the same queued item. The matching echo is the only receipt.
        await a.change([next, first])
        await a.lose()
        expect(await a.raw()).toContain('Keep these words')
      }
      await a.change([merged])
      await a.update(state === 'deleted' ? null : state === 'accepted' ? correction : '')
      await a.reload()
      await a.shot(`${state}-before-review`)
      if (state === 'accepted') {
        await expect.poll(a.raw).toBeNull()
        expect(await a.review.count()).toBe(0)
        expect(a.patches).toEqual([{ content: correction, edited_timestamp: null }])
      } else {
        await a.review.click()
        const recovered = state === 'deleted' ? a.p.getByRole('textbox', { name: 'Saved correction' }) : a.edit
        expect(await recovered.inputValue()).toBe(correction)
        expect(await a.p.getByText('Original message was deleted', { exact: true }).count()).toBe(state === 'deleted' ? 1 : 0)
        expect(a.patches).toEqual([])
      }
      await a.shot(state)
    } finally { await ctx.close() }
  }, 15_000)
}
