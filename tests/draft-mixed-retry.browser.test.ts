// Desktop text conversion and a rejected, memory-only neighbour. No hub:
// HTTP, WebSocket, upload attempts and the final receipt all terminate here.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { FILE_KEPT_MAX } from '../web/src/draft.ts'

const dist = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(dist, 'index.html')))
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath }) })
afterAll(async () => { await browser?.close() })

const origin = 'http://127.0.0.1:9876'
const me = { id: '710001', username: 'Reader', bot: false }, guild = { id: '710002', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const room = { id: '710010', guild_id: guild.id, name: 'notes', type: 0, permissions: '1099511627775', position: 0 }
const other = { ...room, id: '710011', name: 'other', position: 1 }
const words = '  Exact words: 山\n\nA second line.  ', caption = 'Caption added while uploading'
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const gate = () => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`a rejected neighbour of message.txt retries alone after leaving with a newer caption ${theme}`, async () => {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  p.setDefaultTimeout(5000)
  const converted = gate(), retry = gate(), receipt = gate()
  const uploads: Array<{ name: string; bytes: number; hash: string }> = [], posts: Array<{ path: string; body: Record<string, unknown> }> = []
  const ordinary = Buffer.alloc(FILE_KEPT_MAX + 1, 0xa5)
  ordinary[0] = 0
  ordinary[ordinary.length - 1] = 0xff
  const files = [Buffer.from(words), ordinary].map((data, i) => ({ name: i ? 'extra.bin' : 'message.txt', bytes: data.length, hash: digest(data) }))
  const accepted = files.map(({ name, bytes }, i) => ({ id: `71003${i}`, filename: name, size: bytes, url: `/attachments/71003${i}/${name}` }))
  const shot = async (stage: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${stage}.png`) })
  }
  try {
    await p.addInitScript(t => localStorage.setItem('theme', t), theme)
    // A browser that does not say how much room it has: a file past the fixed cap is not kept.
    await p.addInitScript(() => Object.defineProperty(navigator.storage, 'estimate', { value: async () => ({}) }))
    await p.routeWebSocket('**/*', ws => ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} })))
    await p.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url()), key = url.pathname
      if (url.origin !== origin) return r.abort()
      if (!key.startsWith('/client/')) {
        const asset = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
        return asset.startsWith(dist + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
      }
      if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
      if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
      if (key === '/client/state') return r.fulfill({ json: {
        me, device, guild, guilds: [guild], bot: { id: '710003' }, users: [me], channels: [room, other], threads: [], read: {},
        features: ['message-nonce'], favourites: [], machines: [], commands: [], roles: [], members: [],
      } })
      if (key === '/client/uploads' && req.method() === 'POST') {
        const name = decodeURIComponent(req.headers()['x-filename']!), data = req.postDataBuffer() ?? Buffer.alloc(0)
        uploads.push({ name, bytes: data.length, hash: digest(data) })
        if (name === 'message.txt') {
          await converted.wait
          return r.fulfill({ json: accepted[0] })
        }
        if (uploads.filter(u => u.name === name).length === 1) return r.fulfill({ status: 422, json: { message: 'Fixture refused this attachment' } })
        await retry.wait
        return r.fulfill({ json: accepted[1] })
      }
      if (req.method() === 'POST' && key.endsWith('/messages')) {
        const body = req.postDataJSON()
        posts.push({ path: key, body })
        await receipt.wait
        return r.fulfill({ json: { id: '710041', channel_id: room.id, author: me, timestamp: new Date().toISOString(), type: 0, ...body, mentions: [], attachments: accepted, embeds: [] } })
      }
      return r.fulfill({ json: { messages: [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
    })
    await p.goto(`${origin}/#/c/${room.id}`)
    const box = p.locator('.composer textarea').first()
    const tiles = p.locator('.upload-tile')
    const failed = p.locator('.upload-tile.failed[aria-label="extra.bin"]')
    const warning = p.getByRole('status', { name: 'Unsaved attachments' })
    const nav = (id: string) => p.locator(`.sidebar [data-nav="${id}"]`).first()
    await box.fill(words)
    await p.locator('.composer .attach').click()
    await p.getByRole('menuitem', { name: 'Upload your message as a file' }).click()
    await expect.poll(() => uploads.length).toBe(1)
    expect(await box.inputValue()).toBe('')
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'extra.bin', mimeType: 'application/octet-stream', buffer: ordinary })
    await box.fill(caption)
    await failed.waitFor()
    await warning.waitFor()
    expect(await warning.innerText()).toContain('extra.bin: Not yet saved. Keep this window open.')
    expect(await warning.locator('strong').allTextContents()).toEqual(['extra.bin'])
    expect(await failed.getByLabel('Upload failed: Fixture refused this attachment').isVisible()).toBe(true)
    await shot('refused')
    await box.press('Enter')
    await nav(other.id).click()
    await expect.poll(() => box.inputValue()).toBe('')
    expect(await tiles.count()).toBe(0)
    await box.fill('Different draft')
    converted.release()
    await nav(room.id).click()
    await expect.poll(() => box.inputValue()).toBe(caption)
    await p.locator('.upload-tile[aria-label="message.txt"]:not(.busy)').waitFor()
    await failed.waitFor()
    await shot('returned')
    expect(await warning.isVisible()).toBe(true)
    expect(uploads).toEqual(files)
    expect(posts).toEqual([])
    await failed.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => uploads.length).toBe(3)
    expect(await warning.isVisible()).toBe(true)
    expect(await box.inputValue()).toBe(caption)
    await shot('retrying')
    retry.release()
    await warning.waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.upload-tile:not(.busy):not(.failed)').count()).toBe(2)
    expect(posts).toEqual([])
    expect(await box.inputValue()).toBe(caption)
    await shot('ready')
    await box.press('Enter')
    await expect.poll(() => posts.length).toBe(1)
    await expect.poll(() => box.inputValue()).toBe('')
    await box.fill('Replacement after Send')
    receipt.release()
    await p.locator('#m-710041').waitFor()
    expect(await box.inputValue()).toBe('Replacement after Send')
    expect(await tiles.count()).toBe(0)
    await shot('receipt')
    await nav(other.id).click()
    await expect.poll(() => box.inputValue()).toBe('Different draft')
    expect(uploads).toEqual([...files, files[1]])
    expect(posts).toEqual([{ path: `/client/channels/${room.id}/messages`, body: {
      content: caption, attachmentIds: accepted.map(a => a.id), nonce: expect.any(String), enforce_nonce: true,
    } }])
  } finally {
    converted.release(); retry.release(); receipt.release()
    await p.context().close()
  }
}, 25_000)
