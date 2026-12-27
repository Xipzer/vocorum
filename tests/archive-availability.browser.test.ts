// Historical messages only. The browser, including a second tab opened on the
// original, gets its entire history, socket and file responses from this test.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Route, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, webDir } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876'
const guild = { id: '510001', name: 'Archive' }, me = { id: '510002', username: 'Reader', bot: false }
const channel = { id: '510003', guild_id: guild.id, name: 'notes', type: 0, permissions: '68608', position: 0 }
const device = { id: 'local', name: 'Fixture' }
const content = 'Keep the original caption', draft = 'Separate draft\n  with spaces'
const original = Buffer.from('Old 山\r\nSecond line\r\n')
const file = { id: '510005', filename: 'notes.txt', size: original.length, url: '/attachments/510005/notes.txt?ex=1&hm=ab' }
const message = { id: '510004', channel_id: channel.id, author: me, type: 0, content, timestamp: '2024-01-02T12:00:00Z', edited_timestamp: null, attachments: [file], embeds: [], mentions: [] }
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

async function scene(theme: string, initial: object, answer?: (r: Route, count: number) => Promise<void>) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const p = await ctx.newPage()
  p.setDefaultTimeout(3500)
  const reads: string[] = [], unexpected: string[] = [], saves: string[] = []
  let row = { ...message, ...initial }, seq = 0, socket: WebSocketRoute, revoked = false
  const send = (t: string, d: unknown) => socket.send(JSON.stringify({ t, d, s: ++seq }))
  p.on('download', download => saves.push(download.suggestedFilename()))
  await ctx.addInitScript(name => localStorage.setItem('theme', name), theme)
  await ctx.routeWebSocket('**/*', ws => { socket = ws; send('HELLO', {}) })
  await ctx.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) { unexpected.push(url.hostname); return r.abort() }
    if (!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key)) unexpected.push(key)
    if (key.startsWith('/attachments/')) {
      reads.push(key + url.search)
      return answer ? answer(r, reads.length) : r.fulfill({ status: 404 })
    }
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '510099' }, users: [me], channels: revoked ? [] : [channel],
      threads: [], read: {}, features: [], favourites: [], machines: [], commands: [], roles: [], members: [],
    } })
    return r.fulfill({ json: { messages: !revoked && key.endsWith('/messages') ? [row] : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await p.goto(`${origin}/#/c/${channel.id}`)
  const target = p.locator(`#m-${message.id}`), field = p.locator('.composer textarea').first()
  await target.waitFor()
  await field.fill(draft)
  const stamp = await target.locator('.message-time').getAttribute('title')
  const update = (patch: object) => { row = { ...row, ...patch }; send('MESSAGE_UPDATE', row) }
  const revoke = () => { revoked = true; send('ACCESS_CHANGED', { guild_id: guild.id }) }
  const check = async (stage: string) => {
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${stage}.png`) })
    expect.soft(unexpected).toEqual([])
    if (!revoked) {
      expect(await target.innerText()).toContain(content)
      expect(await target.locator('.message-time').getAttribute('title')).toBe(stamp)
      expect(await field.inputValue()).toBe(draft)
    }
  }
  return { ctx, p, target, check, reads, saves, update, revoke }
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`uncopied component originals remain local labels ${theme}`, async () => {
    const media = (id: number, name: string) => ({ url: `https://media.discordapp.net/attachments/21/${id}/${name}?ex=1&hm=ab` })
    const { ctx, target, check, reads } = await scene(theme, { attachments: [], components: [
      { type: 11, media: media(61, 'thumb.png'), description: 'Old thumbnail' },
      { type: 12, items: [{ media: media(62, 'photo.png'), description: 'Gallery caption' }] },
      { type: 13, file: media(63, 'old%20file.zip'), name: 'old file.zip' },
    ] })
    try {
      await check('components')
      expect(await target.locator('.missing-file').count()).toBe(3)
      expect(await target.innerText()).toContain('Gallery caption')
      expect(await target.innerText()).toContain('Old thumbnail')
      expect(await target.innerText()).toContain('old file.zip')
      expect(await target.locator('[download], .media-open, .thumbnail').count()).toBe(0)
      expect(reads).toEqual([])
    } finally { await ctx.close() }
  })

  test.skipIf(!ready)(`a copied gallery original opens by identity and saves by filename ${theme}`, async () => {
    const image = { id: '62', filename: 'photo.png', url: '/attachments/62/photo.png?ex=1&hm=ab', width: 320, height: 180 }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="blue"/></svg>'
    const { ctx, p, target, check, reads, revoke } = await scene(theme, {
      attachments: [{ ...image, size: svg.length, content_type: 'image/png' }],
      components: [{ type: 12, items: [{ media: { url: 'https://cdn.discordapp.com/attachments/21/62/photo.png?ex=1' }, description: 'Gallery caption' }] }],
    }, r => r.fulfill({ contentType: 'image/svg+xml', body: svg }))
    try {
      const open = target.locator('.media-open')
      expect(await open.getAttribute('aria-description')).toBe('Gallery caption')
      await open.press('Enter')
      const save = p.locator('.lightbox-bar [download]')
      expect(await save.getAttribute('href')).toBe(image.url)
      expect.soft(await save.getAttribute('download')).toBe(image.filename)
      await check('gallery')
      expect(reads.length).toBeGreaterThan(0)
      expect(reads.every(url => url.startsWith('/attachments/62/photo.png'))).toBe(true)
      const prior = [...reads]
      revoke()
      await target.waitFor({ state: 'detached' })
      await check('gallery-revoked')
      expect(await save.count()).toBe(0)
      expect(reads).toEqual(prior)
    } finally { await ctx.close() }
  })

  test.skipIf(!ready)(`old links and missing metadata are not proof of deletion ${theme}`, async () => {
    const expired = { ...file, url: `https://cdn.discordapp.com/attachments/21/${file.id}/notes.txt?ex=1&hm=ab` }
    const lost = { id: '510006', filename: 'map.png', url: '', size: 1024, description: 'The old map caption' }
    const { ctx, target, check, reads, saves, update } = await scene(theme, { attachments: [expired, lost, { ...file, id: '510007', missing: true }] })
    try {
      await target.locator('.missing-file').first().waitFor()
      await check('metadata')
      expect.soft(await target.locator('[title*="deleted" i], [download], .media-open, .file-link').count()).toBe(0)
      expect.soft(await target.locator('.missing-file').count()).toBe(3)
      expect.soft(await target.innerText()).toContain(lost.description)
      expect(reads).toEqual([])
      update({ attachments: [file] })
      await target.getByText('This file is unavailable.').waitFor()
      expect(reads).toEqual([file.url])
      expect(saves).toEqual([])
    } finally { await ctx.close() }
  })

  for (const code of [410, 403, 404, 200]) test.skipIf(!ready)(`archive ${code} needs a whole original before open and save ${theme}`, async () => {
    // A short 200 has a perfectly consistent HTTP length, but it is not the
    // complete attachment described by the message.
    const { ctx, p, target, check, reads, saves } = await scene(theme, {}, (r, n) => r.fulfill({
      status: n === 1 ? code : 200, contentType: 'text/plain', body: n === 1 ? 'part' : original,
    }))
    try {
      await target.locator('.file-row, .text-file-meta').filter({ hasText: file.filename }).first().waitFor()
      await check(`failure-${code}`)
      expect.soft(await target.innerText()).toMatch(code === 403 ? /do not have access/ : code === 200 ? /incomplete/ : /unavailable/)
      expect.soft(await target.locator('[download], .file-link, [title*="deleted" i], .text-file-body').count()).toBe(0)
      expect(reads).toEqual([file.url])
      expect(saves).toEqual([])
      const retry = target.getByRole('button', { name: 'Retry preview' })
      await retry.click()
      await target.locator('.text-file-body', { hasText: 'Second line' }).waitFor()
      expect(await retry.count()).toBe(0)
      expect(reads).toEqual([file.url, file.url])
      const opened = ctx.waitForEvent('page', { timeout: 3500 })
      await target.getByLabel('View whole file').click()
      const tab = await opened
      expect(await tab.locator('body').innerText()).toContain('Second line')
      const asked = new URL(file.url, origin)
      asked.searchParams.set('inline', '1')
      expect(tab.url()).toBe(asked.href)
      await tab.close()
      // Browser-managed downloads bypass Playwright routing. Intercept the
      // click at the handoff and read its exact target through the fixture.
      const save = target.getByLabel(`Download ${file.filename}`)
      const handed = await save.evaluate((a: HTMLAnchorElement) => {
        const result = new Promise<{ name: string; data: number[] }>(done => a.addEventListener('click', async e => {
          e.preventDefault()
          const response = await fetch(a.href)
          done({ name: a.download, data: Array.from(new Uint8Array(await response.arrayBuffer())) })
        }, { once: true }))
        a.click()
        return result
      })
      expect(handed).toEqual({ name: file.filename, data: [...original] })
      expect(saves).toEqual([])
      expect(reads).toEqual([file.url, file.url, `${file.url}&inline=1`, file.url])
      await check(`retry-${code}`)
    } finally { await ctx.close() }
  }, 15_000)

  for (const action of ['replace', 'revoke']) test.skipIf(!ready)(`delayed retry cannot outlive ${action} ${theme}`, async () => {
    let release!: () => void
    const held = new Promise<void>(done => { release = done })
    const next = { ...file, id: '510008', url: '/attachments/510008/notes.txt', size: 8 }
    const { ctx, p, target, check, reads, saves, update, revoke } = await scene(theme, {}, async (r, n) => {
      if (n === 1) return r.fulfill({ status: 404 })
      if (n === 2) await held
      return r.fulfill({ body: n === 2 ? original : 'New file', contentType: 'text/plain' })
    })
    try {
      await target.getByRole('button', { name: 'Retry preview' }).click()
      await expect.poll(() => reads.length).toBe(2)
      if (action === 'replace') {
        update({ attachments: [next] })
        await target.getByText('New file').waitFor()
      } else {
        revoke()
        await target.waitFor({ state: 'detached' })
      }
      release()
      await check(action)
      expect(await p.getByText(/Second line/).count()).toBe(0)
      expect(await p.locator(`[href="${file.url}"]`).count()).toBe(0)
      expect(reads).toEqual([file.url, file.url, ...(action === 'replace' ? [next.url] : [])])
      expect(saves).toEqual([])
    } finally { release(); await ctx.close() }
  })
}
