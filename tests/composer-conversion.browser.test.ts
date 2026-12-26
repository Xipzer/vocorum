// Intercepted desktop split. Chromium drives the editor's own composition.
// Playwright WebKit exposes text insertion but not an IME, so the marked
// interval there is controlled and the edits are real editor operations.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, engine, webDir } from './fold-kit.ts'

const origin = 'http://127.0.0.1:9876'
const me = { id: '620001', username: 'Reader', bot: false }, guild = { id: '620002', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const room = { id: '620010', guild_id: guild.id, name: 'notes', type: 0, permissions: '1099511627775', position: 0 }
const thread = { ...room, id: '620020', name: 'Test pane', parent_id: room.id, type: 11, thread_metadata: { archived: false } }
const lookup = { id: '620040', name: 'fixture-detail', description: 'Test', options: [{ name: 'note', type: 3, required: true, autocomplete: true, description: 'Caption' }] }
const original = 'Left exact right', returned = 'Earlier words'
let browser: Browser
beforeAll(async () => {
  if (!behaviour) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = (engine === 'webkit' ? await webkit.launch({ executablePath: path.join(cache, 'webkit-2248/pw_run.sh') }) : await chromium.launch({ executablePath })) as Browser
})
afterAll(async () => { await browser?.close() })

const frames = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const saved = (p: Page) => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`), thread.id)
const select = async (field: Locator, word: string) => {
  await field.focus()
  await field.evaluate((el: HTMLTextAreaElement, word) => {
    const i = el.value.indexOf(word)
    if (i < 0) throw new Error('Selection missing')
    el.setSelectionRange(i, i + word.length, 'backward')
  }, word)
}
async function conversion(p: Page, field: Locator) {
  const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : null
  const event = (type: string, data: string) => field.evaluate((el, { type, data }) => {
    el.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }))
  }, { type, data })
  const start = await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)
  // A real IME says of each change it makes that a composition is going on (InputEvent.isComposing), from
  // compositionstart to compositionend; the app reads that. Playwright's WebKit types the marked text as a
  // plain insertion, so the field's changes inside the composition are marked as an IME marks them.
  if (!cdp) await field.evaluate((el) => {
    const w = window as unknown as { __ime?: WeakSet<Element> }
    if ((w.__ime ??= new WeakSet()).has(el)) return
    w.__ime.add(el)
    let on = false
    el.addEventListener('compositionstart', () => { on = true }, true)
    el.addEventListener('compositionend', () => { on = false }, true)
    el.addEventListener('input', (e) => { if (on) Object.defineProperty(e, 'isComposing', { value: true }) }, true)
  })
  let last = ''
  const update = async (text: string, commit = false) => {
    if (cdp) {
      if (commit) await cdp.send('Input.insertText', { text })
      else await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    } else {
      if (!last) await event('compositionstart', '')
      else await field.evaluate((el: HTMLTextAreaElement, range) => el.setSelectionRange(range.start, range.end), { start, end: start + last.length })
      await event('compositionupdate', text)
      await p.keyboard.insertText(text)
      if (commit) await event('compositionend', text)
    }
    last = text
  }
  await update('こう')
  await update('候補')
  expect(await field.inputValue()).toContain('候補')
  return (word: string) => update(word, true)
}

async function open(p: Page, theme: string) {
  const queries: string[] = [], posts: string[] = [], writes: string[] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const starter = { id: thread.id, channel_id: room.id, author: me, timestamp: new Date().toISOString(), type: 0, content: 'Open', mentions: [], attachments: [], embeds: [] }
  await p.addInitScript(t => localStorage.setItem('theme', t), theme)
  await p.routeWebSocket('**/*', ws => ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} })))
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) return r.abort()
    if (!key.startsWith('/client/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '620003' }, users: [me], channels: [room], threads: [thread], read: {},
      favourites: [], features: ['message-nonce'], machines: [], commands: [lookup], roles: [], members: [],
    } })
    if (key === '/client/autocomplete') {
      queries.push(req.postDataJSON().options[0].value)
      return r.fulfill({ json: { choices: [] } })
    }
    if (req.method() === 'POST' && key.endsWith('/messages')) {
      posts.push(`${key}:${req.postDataJSON().content}`)
      await held
      return r.fulfill({ status: 409, json: { reason: 'looks_secret', message: 'Held by fixture', spans: [{ kind: 'sample', start: 0, end: 7 }] } })
    }
    if (!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key)) writes.push(key)
    return r.fulfill({ json: { messages: key === `/client/channels/${room.id}/messages` ? [starter] : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await p.goto(`${origin}/#/c/${room.id}`)
  const main = p.locator('.chat:not(.split) .composer textarea').first()
  await main.fill('Main draft')
  await p.locator('.thread-card').first().click()
  const field = p.locator('.split-panel .composer textarea')
  await field.waitFor()
  const check = async (name: string, refused = false) => {
    await frames(p)
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${engine}-${theme}-${name}.png`) })
    expect(posts).toEqual(refused ? [`/client/channels/${thread.id}/messages:${returned}`] : [])
    expect(writes).toEqual([])
    expect(queries.some(q => /こう|候補/.test(q))).toBe(false)
  }
  return { field, main, posts, queries, release, check }
}

for (const theme of ['vocorum', 'dark']) {
  const page = async () => {
    const p = await browser.newPage({ viewport: { width: 1376, height: 1032 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
    p.setDefaultTimeout(3500)
    return p
  }
  for (const recovery of ['refused', 'returned', 'both', 'none']) test.skipIf(!behaviour)(`two conversions retain a selected caption and ${recovery} words ${engine} ${theme}`, async () => {
    const p = await page()
    try {
      const { main, field, posts, release, check } = await open(p, theme)
      const refused = recovery === 'refused' || recovery === 'both', appended = recovery === 'returned' || recovery === 'both'
      if (refused) {
        await field.fill(returned)
        await field.press('Enter')
        await expect.poll(() => posts.length).toBe(1)
        await expect.poll(() => field.inputValue()).toBe('')
      }
      const before = refused ? `${returned}\n` : '', after = appended ? `\n${returned}` : ''
      await field.fill(original)
      await select(field, 'exact')
      const commit = await conversion(p, field)
      release()
      if (refused) await expect.poll(() => saved(p)).toBe(before + original)
      if (appended) await p.evaluate(({ thread, text }) => window.dispatchEvent(new CustomEvent('vocorum:send-again', { detail: { thread, text } })), { thread: thread.id, text: returned })
      await expect.poll(() => saved(p)).toBe(before + original + after)
      await frames(p)
      expect.soft(await field.inputValue()).toBe('Left 候補 right')
      await commit('完成')
      await frames(p)
      expect.soft(await field.inputValue()).toBe(`${before}Left 完成 right${after}`)
      await p.keyboard.insertText('!')
      const expected = `${before}Left 完成! right${after}`
      await check(recovery, refused)
      expect.soft(await field.inputValue()).toBe(expected)
      expect.soft(await saved(p)).toBe(expected)
      expect(await main.inputValue()).toBe('Main draft')
    } finally { await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`leaving the marked split retains its conversion in its own pane ${engine} ${theme}`, async () => {
    const p = await page()
    try {
      const { main, field, check } = await open(p, theme)
      await field.fill(original)
      await select(field, 'exact')
      await conversion(p, field)
      expect(await saved(p)).toBe(original)
      await main.focus()
      if (engine === 'webkit') await field.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '候補' })))
      await p.keyboard.insertText('!')
      await check('pane')
      expect(await main.inputValue()).toBe('Main draft!')
      expect(await field.inputValue()).toBe('Left 候補 right')
      expect(await saved(p)).toBe('Left 候補 right')
    } finally { await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`consecutive conversions in a bot option commit to the split only ${engine} ${theme}`, async () => {
    const p = await page()
    try {
      const { main, field, queries, check } = await open(p, theme)
      await field.fill(`/${lookup.name}`)
      await field.press('Enter')
      await p.locator('.slash-head').waitFor()
      await p.keyboard.insertText(original)
      await expect.poll(() => queries.at(-1)).toBe(original)
      await select(field, 'exact')
      await (await conversion(p, field))('完成')
      await select(field, 'right')
      await (await conversion(p, field))('末尾')
      await p.keyboard.insertText('!')
      await expect.poll(() => queries.at(-1)).toBe('Left 完成 末尾!')
      await check('option')
      expect(plainText(await field.inputValue())).toBe(`/${lookup.name} note: Left 完成 末尾!`)
      expect(plainText((await saved(p))!)).toBe(`/${lookup.name} note: Left 完成 末尾!`)
      await main.focus()
      await p.keyboard.insertText('!')
      expect(await main.inputValue()).toBe('Main draft!')
      expect(plainText(await field.inputValue())).toBe(`/${lookup.name} note: Left 完成 末尾!`)
    } finally { await p.context().close() }
  }, 20_000)
}
