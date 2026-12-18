import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { expect, test } from 'vitest'

// All requests terminate in the fixture. No hub, push subscription or network.
const executablePath = process.env['PLAYWRIGHT_CHROMIUM']
const dist = path.resolve(import.meta.dirname, '../web/dist')
test.skipIf(!executablePath || !fs.existsSync(path.join(dist, 'index.html')))('offline notice entry, authorised retry and safe return with a draft and two unsent messages', async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const p = await browser.newPage({ serviceWorkers: 'block' })
    const origin = 'http://127.0.0.1:9876'
    const channel = '310010', gone = '310020'
    const me = { id: '310001', username: 'Reader', bot: false }
    const device = { id: 'local', name: 'Fixture' }
    const guild = { id: '310003', name: 'Synthetic' }
    const state = {
      features: ['message-nonce'], device, me, guild, guilds: [guild], bot: { id: '310005' }, users: [me],
      channels: [{ id: channel, guild_id: guild.id, name: 'original', type: 0, permissions: '1099511627775', position: 0 }],
      threads: [], read: {}, favourites: [], users_by_id: {}, machines: [], commands: [], roles: [], members: [],
    }
    let offline = false, send = false, attempts = 0, failedReads = 0
    const accepted: string[] = []
    const targets: string[] = []
    const messages: object[] = []
    await p.routeWebSocket('**/client/events', ws => ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} })))
    await p.route('**/*', r => {
      const req = r.request(), url = new URL(req.url()), key = url.pathname
      if (url.origin !== origin) return r.abort()
      if (!key.startsWith('/client/')) {
        const file = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
        return file.startsWith(dist + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
      }
      if (offline) { failedReads++; return r.abort('internetdisconnected') }
      if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
      if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
      if (key === '/client/state') return r.fulfill({ json: state })
      if (key.includes(gone)) return r.fulfill({ status: 404, json: { error: 'Channel unavailable' } })
      if (key.endsWith('/messages') && req.method() === 'POST') {
        attempts++
        targets.push(key)
        if (!send) return r.abort('internetdisconnected')
        const { content, nonce } = req.postDataJSON()
        accepted.push(content)
        const message = { id: String(310200n + BigInt(accepted.length)), author: me, channel_id: channel, content, nonce, timestamp: new Date().toISOString(), attachments: [], embeds: [], mentions: [], type: 0 }
        messages.push(message)
        return r.fulfill({ json: message })
      }
      return r.fulfill({ json: { messages, hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
    })
    const box = p.locator('.composer textarea')
    const queued = () => p.locator('.messages .message.sending .markdown').allInnerTexts()
    const rows = ['pending first', 'pending second']
    const draft = 'keep this separate draft'
    await p.goto(`${origin}/#/c/${channel}`)
    await box.waitFor({ timeout: 5000 })
    for (const text of rows) {
      await box.fill(text)
      await box.press('Enter')
      await expect.poll(() => box.inputValue()).toBe('')
    }
    await expect.poll(queued).toEqual(rows)
    await expect.poll(() => attempts).toBeGreaterThan(0)
    await box.fill(draft)
    await box.blur()
    offline = true
    await p.goto(`${origin}/?channel=${gone}&message=310099`)
    await expect.poll(() => failedReads).toBeGreaterThan(0)
    expect(await p.locator('.messages .message').count()).toBe(0)
    expect(accepted).toEqual([])
    offline = false
    await p.reload()
    await p.getByText('Channel unavailable', { exact: true }).first().waitFor({ timeout: 7500 })
    expect(await p.locator('.messages .message').count()).toBe(0)
    expect(accepted).toEqual([])
    await p.evaluate(id => { location.hash = `#/c/${id}` }, channel)
    await expect.poll(() => box.inputValue()).toBe(draft)
    await expect.poll(queued).toEqual(rows)
    send = true
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => accepted).toEqual(rows)
    await expect.poll(queued).toEqual([])
    expect(await box.inputValue()).toBe(draft)
    expect([...new Set(targets)]).toEqual([`/client/channels/${channel}/messages`])
  } finally { await browser.close() }
}, 40000)
