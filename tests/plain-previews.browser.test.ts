// Synthetic, offline: the browser receives its assets, state, socket events and
// every response here. The same source is re-rendered after each access change.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const dist = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(dist, 'index.html')))
const origin = 'http://127.0.0.1:9876'
const shots = process.env['HUB_SCREENSHOTS']
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath }) })
afterAll(async () => { await browser?.close() })

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`saved, permission and confirmation excerpts preserve literals through access changes ${theme}`, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  page.setDefaultTimeout(3500)
  const me = { id: '410001', username: 'Reader', bot: false }
  const guild = { id: '410003', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
  const channel = { id: '410010', guild_id: guild.id, name: 'general', type: 0, permissions: '1099511627775', position: 0 }
  const thread = { ...channel, id: '410020', name: 'Check access', type: 11, parent_id: channel.id, thread_metadata: { archived: false } }
  const content = '\\@here \\<@71> `<#72>` <@71> <#72>'
  const literal = '@here <@71> <#72>'
  const generic = `${literal} @someone #channel`
  const sample = { id: '410101', channel_id: channel.id, content, author: me, timestamp: new Date().toISOString(), type: 0, attachments: [], mentions: [], embeds: [] }
  const session = { id: thread.id, title: thread.name, state: 'waiting', since: Date.now(), ask: { text: `Permission: ${content}`, messageId: '410102', openOnly: true } }
  let access: string | null = 'First'
  let socket: WebSocketRoute
  let serial = 1
  const capture = async (part: string) => {
    if (shots) await page.screenshot({ path: path.join(shots, `${theme}-${access ?? 'revoked'}-${part}.png`) })
  }
  try {
    await page.addInitScript(t => localStorage.setItem('theme', t), theme)
    await page.routeWebSocket('**/*', ws => {
      socket = ws
      ws.send(JSON.stringify({ t: 'HELLO', s: serial, d: {} }))
    })
    await page.route('**/*', r => {
      const url = new URL(r.request().url()), key = url.pathname
      if (url.origin !== origin) return r.abort()
      if (!key.startsWith('/client/')) {
        const file = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
        return file.startsWith(dist + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
      }
      if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
      if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
      if (key === '/client/state') return r.fulfill({ json: {
        device, me, guild, guilds: [guild], bot: { id: '410005' }, features: [],
        users: access ? [me, { id: '71', username: `${access}User` }] : [me],
        channels: access ? [channel, { ...channel, id: '72', name: `${access}Room`, position: 1 }] : [channel],
        threads: [thread], read: {}, favourites: [], machines: [], commands: [], roles: [], members: [],
      } })
      if (key === '/client/overview') return r.fulfill({ json: { sessions: [session], machines: [] } })
      if (key === '/client/bookmarks') return r.fulfill({ json: { bookmarks: [{ message: sample, channel, saved_at: sample.timestamp }] } })
      if (key === '/client/schedules') return r.fulfill({ json: { schedules: [{ id: '410104', kind: 'reminder', channel_id: channel.id, message_id: sample.id, message: sample, content: '', status: 'pending', next_at: Date.now() + 60000 }] } })
      return r.fulfill({ json: { messages: [sample], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
    })
    await page.goto(`${origin}/#/c/${channel.id}`)
    const box = page.locator('.composer textarea').first()
    await box.fill('Unrelated draft')
    for (const next of ['First', null, 'New']) {
      if (next !== access) {
        access = next
        const loaded = page.waitForResponse('**/client/state')
        socket!.send(JSON.stringify({ t: 'ACCESS_CHANGED', s: ++serial, d: { guild_id: guild.id } }))
        await (await loaded).finished()
        await expect.poll(() => page.locator('.sidebar [data-nav="72"]').count()).toBe(access ? 1 : 0)
      }
      const named = access ? `${literal} @${access}User #${access}Room` : generic
      const row = page.locator(`#m-${sample.id}`)
      await row.press('Delete')
      const confirm = page.locator('.sheet-sub')
      await confirm.waitFor()
      await capture('confirm')
      expect.soft(await confirm.innerText()).toBe(named)
      await page.keyboard.press('Escape')
      await confirm.waitFor({ state: 'detached' })

      await page.keyboard.press('Control+i')
      const inbox = page.locator('.side-panel')
      // Reopened within minutes, the Inbox comes back on the tab it was left on (tab-memory.ts):
      // Reminders after the first round. The permission ask is under For you.
      await inbox.getByRole('tab', { name: /^For you/ }).click()
      const ask = inbox.locator('.need-card .ov-line')
      await ask.waitFor()
      await capture('permission')
      expect.soft(await ask.innerText()).toBe(`Permission: ${named}`)
      for (const tab of ['Bookmarks', 'Reminders']) {
        await inbox.getByText(tab, { exact: true }).first().click()
        const text = inbox.locator('.reminder-text').first()
        await text.waitFor()
        await capture(tab)
        expect.soft(await text.innerText()).toContain(named)
      }
      await page.keyboard.press('Escape')
      await inbox.waitFor({ state: 'detached' })
      expect(await box.inputValue()).toBe('Unrelated draft')
    }
  } finally { await page.context().close() }
}, 30_000)
