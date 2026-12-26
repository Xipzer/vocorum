// Offline. The invitation card is local; even the positive Send control ends
// in this fixture. Exercise a real key repeat and a press spanning dismissal.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876'
const permissions = '1099511627775'
const me = { id: '910001', username: 'Reader', bot: false }, guild = { id: '910003', name: 'Example', permissions }, device = { id: 'local', name: 'Fixture' }
const room = { id: '910010', guild_id: guild.id, name: 'notes', type: 0, permissions, position: 0 }
const thread = { ...room, id: '910020', name: 'Test', type: 11, parent_id: room.id, thread_metadata: { archived: false } }
const marker = 'fixture_private_argument', payload = `/invite ${marker}`
const preedit = '入力候補'
const lookup = { id: '910005', name: 'fixture-lookup', description: 'Synthetic', options: [{ name: 'note', type: 3, required: true, autocomplete: true, description: 'Caption' }] }
const report = { ...lookup, id: '910006', name: 'fixture-report', options: [...lookup.options, { name: 'where', type: 7, description: 'Destination' }] }
const archive = { id: '910007', name: 'fixture-archive', description: 'Synthetic', options: [{ name: 'file', type: 11, required: true, description: 'Source' }] }
const original = 'First line\nReplace me\nLast line'
const bytes = Buffer.from([0, 255, 10, 13, 78, 0])
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

const frames = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const range = (field: Locator) => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])
const select = (field: Locator, start = 11, end = 21) => field.evaluate((el: HTMLTextAreaElement, [a, b]) => el.setSelectionRange(a!, b!, 'backward'), [start, end])

async function fixture(theme: string, phone = false) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(phone && { isMobile: true, hasTouch: true, userAgent: IOS_USER_AGENT.phone }), reducedMotion: 'reduce', serviceWorkers: 'block' })
  const p = await ctx.newPage()
  p.setDefaultTimeout(3500)
  const uploads: Buffer[] = [], posts: unknown[] = [], unexpected: string[] = [], queries: string[] = [], runs: unknown[] = []
  let leaked = false, release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await ctx.addInitScript(({ theme, marker, preedit }) => {
    localStorage.setItem('theme', theme)
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (String(value).includes(marker)) document.documentElement.dataset.localLeak = ''
      if (String(value).includes(preedit)) document.documentElement.dataset.preeditSaved = ''
      write.call(this, key, value)
    }
  }, { theme, marker, preedit })
  await ctx.routeWebSocket('**/*', ws => {
    ws.onMessage(data => { if (data.includes(marker)) leaked = true })
    ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} }))
  })
  await ctx.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (req.url().includes(marker) || req.postDataBuffer()?.includes(marker)) leaked = true
    if (url.origin !== origin) return r.abort()
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '910004' }, users: [me], channels: [room], threads: [thread], read: {},
      features: ['delivery', 'message-nonce'], favourites: [], machines: [], commands: [lookup, report, archive], roles: [], members: [],
    } })
    if (key === '/client/autocomplete') {
      queries.push(req.postDataJSON().options[0].value)
      return r.fulfill({ json: { choices: [] } })
    }
    if (key === '/client/overview') return r.fulfill({ json: { sessions: [{ id: thread.id, title: thread.name, state: 'busy', since: Date.now(), sendChoice: true }], machines: [] } })
    if (key === '/client/uploads' && req.method() === 'POST') {
      uploads.push(req.postDataBuffer()!)
      await held
      const id = String(910029 + uploads.length)
      return r.fulfill({ json: { id, filename: 'original.bin', size: bytes.length, url: `/attachments/${id}/original.bin` } })
    }
    if (key === '/client/commands' && req.method() === 'POST') {
      const body = req.postDataJSON()
      runs.push(body)
      if (body.name === archive.name && runs.length === 1) return r.fulfill({ status: 403, json: { message: 'Fixture refusal' } })
      return r.fulfill({ json: { acknowledged: true, interactionId: '910056', type: 5, data: {} } })
    }
    if (req.method() === 'POST' && key.endsWith('/messages')) {
      const body = req.postDataJSON()
      posts.push({ key, body })
      return r.fulfill({ json: { id: '910040', channel_id: thread.id, author: me, timestamp: new Date().toISOString(), type: 0, ...body, mentions: [], attachments: [], embeds: [] } })
    }
    if (!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key)) unexpected.push(key)
    return r.fulfill({ json: { messages: [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  if (phone) await iosApp(ctx, origin, 'phone')
  await p.goto(`${origin}/#/c/${thread.id}`)
  if (phone) await overlayOn(p)
  const field = p.locator('.composer textarea').first(), card = p.locator('.vcard[aria-label="/invite"]')
  await field.waitFor()
  const check = async (stage: string, expectedRuns = 0) => {
    await frames(p)
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${stage}.png`) })
    expect.soft(posts).toEqual([])
    expect.soft(runs).toHaveLength(expectedRuns)
    expect.soft(unexpected).toEqual([])
    expect.soft(leaked).toBe(false)
    expect.soft(await p.evaluate(m => 'localLeak' in document.documentElement.dataset || [localStorage, sessionStorage].some(s => Object.values(s).some(v => String(v).includes(m))), marker)).toBe(false)
  }
  return { p, field, card, check, queries, posts, uploads, runs, release, close: async () => { release(); await ctx.close() } }
}

const saved = (p: Page, id = thread.id) => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`), id)

for (const theme of ['vocorum', 'dark']) {
  for (const phone of [true, false]) test.skipIf(!ready)(`deleting a slash query reaches an empty draft: ${theme} ${phone ? 'phone' : 'desktop'}`, async () => {
    const { p, field, check, close } = await fixture(theme, phone)
    try {
      await field.focus()
      for (const query of ['/test', '/ignore', '/invx']) {
        await p.keyboard.type(query)
        expect(await field.inputValue()).toBe(query)
        for (let left = query.length - 1; left >= 0; left--) {
          await field.press('Backspace')
          expect(await field.inputValue()).toBe(query.slice(0, left))
        }
        await frames(p)
        expect(await saved(p) ?? '').toBe('')
      }
      await check(`cleared-${phone ? 'phone' : 'desktop'}`)
      await p.reload()
      await field.waitFor()
      expect(await field.inputValue()).toBe('')
    } finally { await close() }
  })

  for (const kind of ['generated', 'generated-typed', 'generated-again', 'options', 'picker', 'staged', 'uploading'] as const) test.skipIf(!ready)(`select all then cancel an invitation: ${kind} form ${theme}`, async () => {
    const { p, field, card, check, queries, runs, uploads, release, close } = await fixture(theme)
    try {
      const file = kind === 'staged' || kind === 'uploading' || kind === 'generated-again'
      const empty = kind.startsWith('generated')
      const command = file ? archive : empty ? lookup : report
      await field.fill(`/${command.name}`)
      await field.press('Enter')
      const header = p.locator('.slash-head')
      await header.waitFor()
      if (kind === 'generated-typed') await expect.poll(() => queries.includes('')).toBe(true)
      if (command === report) {
        await p.keyboard.insertText('Review 山')
        await expect.poll(() => queries.includes('Review 山')).toBe(true)
        await p.locator('.slash-pill', { hasText: 'where' }).click()
        await p.getByRole('option', { name: '#notes', exact: true }).click()
      } else if (file) {
        if (kind !== 'uploading') release()
        await p.locator('.slash-command input[data-option="file"]').setInputFiles({ name: 'original.bin', mimeType: 'application/octet-stream', buffer: bytes })
        await expect.poll(() => uploads.length).toBe(1)
        if (kind !== 'uploading') await expect.poll(() => p.locator('.slash-head-line').innerText()).not.toMatch(/^Uploading/)
        expect(plainText(await field.inputValue())).toContain('file: original.bin')
        if (kind === 'generated-again') {
          // Choosing the same bot again is a new form, not a return from /invite.
          await field.press('Control+a')
          await p.keyboard.insertText('/')
          await p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: /fixture-archive/ }).first().click()
        }
      }
      const before = await field.inputValue()
      if (empty) expect(plainText(before)).toBe(`/${command.name} ${file ? 'file' : 'note'}: `)
      if (command === report) expect(plainText(before)).toContain('note: Review 山 where: #notes')
      await field.focus()
      await p.keyboard.press('Control+a')
      const selection = await range(field)
      expect(selection.slice(0, 2)).toEqual([0, before.length])
      if (kind === 'picker') {
        await p.keyboard.insertText('/')
        await p.locator('.slash-item.vocorum .slash-name', { hasText: /^\/invite$/ }).first().click()
      } else {
        if (kind === 'options' || kind === 'generated-typed') {
          const prior = [...queries]
          await p.clock.install()
          await field.pressSequentially(payload)
          await p.clock.runFor(250)
          expect(queries).toEqual(prior)
        } else await p.keyboard.insertText(payload)
        await p.keyboard.press('Enter')
      }
      await card.waitFor()
      if (kind === 'uploading') release()
      await check(`${kind}-local`)
      expect(await header.count()).toBe(0)
      expect(uploads).toEqual(file ? [bytes] : [])
      await card.getByRole('button', { name: 'Close' }).click()
      await card.waitFor({ state: 'detached' })
      await check(`${kind}-cancel`)
      // The command's own words are kept, and nothing of the invitation.
      expect(await saved(p) ?? '').toBe(empty ? '' : before)
      expect(queries.every(q => !q.includes(marker) && !q.includes('/invite'))).toBe(true)
      if (empty) {
        expect(await field.inputValue()).toBe('')
        expect(await header.count()).toBe(0)
        await field.fill('/')
        await p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: /fixture-lookup/ }).first().waitFor()
        return
      }
      expect(await field.inputValue()).toBe(before)
      expect(await range(field)).toEqual(selection)
      expect(await header.isVisible()).toBe(true)
      const attempt = (id: string) => ({ channelId: thread.id, name: command.name, options: file
        ? [{ name: 'file', type: 11, value: id }]
        : [{ name: 'note', type: 3, value: 'Review 山' }, { name: 'where', type: 7, value: room.id }], attempt: expect.any(String) })
      if (file) await expect.poll(() => p.locator('.slash-head-line').innerText()).not.toMatch(/^Uploading/)
      await field.press('Enter')
      await expect.poll(() => runs.length).toBe(1)
      expect(runs[0]).toEqual(attempt('910030'))
      if (file) {
        // A new upload ID on explicit retry proves the bytes survived, not
        // just the displayed filename and the first upload receipt.
        await p.locator('.slash-error').waitFor()
        await field.press('Enter')
        await expect.poll(() => runs.length).toBe(2)
        expect(runs[1]).toEqual(attempt('910031'))
        expect(uploads).toEqual([bytes, bytes])
      }
      await expect.poll(() => field.inputValue()).toBe('')
      await check(`${kind}-confirmed`, file ? 2 : 1)
    } finally { await close() }
  }, 20_000)
}

const beginEdit = async (p: Page, field: Locator) => {
  await field.fill(original)
  await expect.poll(() => saved(p)).toBe(original)
  await p.reload()
  await field.focus()
  await select(field, 14, 19)
  expect(await range(field)).toEqual([14, 19, 'backward'])
}

for (const theme of ['vocorum', 'dark']) {
  for (const how of ['clear', 'Escape', 'undo'] as const) test.skipIf(!ready)(`private phrase replacement through ${how}, Undo and Redo ${theme}`, async () => {
    const { p, field, check, queries, close } = await fixture(theme)
    try {
      await beginEdit(p, field)
      await p.keyboard.insertText(payload)
      expect(await field.inputValue()).toContain(marker)
      if (how === 'clear') {
        await p.keyboard.press('Control+a')
        await p.keyboard.press('Backspace')
      } else if (how === 'Escape') await p.keyboard.press('Escape')
      await p.keyboard.press('Control+z')
      expect.soft(await field.inputValue()).toBe(original)
      await p.keyboard.press('Control+Shift+z')
      if (how === 'undo' && (await field.inputValue()).includes(marker)) await p.keyboard.press('Escape')
      await check(`history-${how}`)
      expect.soft(await field.inputValue()).toBe(original)
      expect.soft(await saved(p)).toBe(original)
      expect(queries).toEqual([])
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`cancelled paste and native Undo and Redo keep ordinary edits usable ${theme}`, async () => {
    const { p, field, check, close } = await fixture(theme)
    try {
      await beginEdit(p, field)
      const cancelled = await field.evaluate((el, value) => {
        const data = new DataTransfer()
        data.setData('text/plain', value)
        el.addEventListener('paste', e => e.preventDefault(), { once: true })
        return !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, payload)
      expect(cancelled).toBe(true)
      expect(await range(field)).toEqual([14, 19, 'backward'])
      await p.keyboard.insertText('new')
      const edited = original.slice(0, 14) + 'new' + original.slice(19)
      expect(await field.inputValue()).toBe(edited)
      await p.keyboard.press('Control+z')
      expect(await field.inputValue()).toBe(original)
      await p.keyboard.press('Control+Shift+z')
      expect(await field.inputValue()).toBe(edited)
      await expect.poll(() => saved(p)).toBe(edited)
      await check('ordinary-history')
    } finally { await close() }
  }, 20_000)

  for (const outcome of ['local', 'ordinary', 'cancel', 'switch'] as const) test.skipIf(!ready)(`browser composition over a phrase keeps the original owner: ${outcome} ${theme}`, async () => {
    const { p, field, card, check, queries, close } = await fixture(theme)
    try {
      await beginEdit(p, field)
      const cdp = await p.context().newCDPSession(p)
      const mark = (text: string) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await field.evaluate(el => el.addEventListener('compositionstart', e => el.setAttribute('data-test-start', String(e.isTrusted)), { once: true }))
      await mark(preedit)
      expect(await field.getAttribute('data-test-start')).toBe('true')
      expect(await field.inputValue()).toContain(preedit)
      await frames(p)
      expect.soft(await saved(p)).toBe(original)
      if (outcome === 'switch') {
        await mark(payload)
        expect(await field.inputValue()).toContain(marker)
        await p.locator(`.sidebar [data-nav="${room.id}"]`).first().click()
        await expect.poll(() => field.inputValue()).toBe('')
        await field.fill('Other pane')
        await expect.poll(() => saved(p, room.id)).toBe('Other pane')
        await p.evaluate(id => { location.hash = `#/c/${id}` }, thread.id)
        await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${thread.id}`)
        await frames(p)
        expect.soft(await saved(p, room.id)).toBe('Other pane')
      } else if (outcome === 'cancel') await mark('')
      else {
        await cdp.send('Input.insertText', { text: outcome === 'local' ? payload : '決定' })
        if (outcome === 'local') {
          expect(await field.inputValue()).toContain(marker)
          await p.keyboard.press('Escape')
        }
      }
      await check(`composition-${outcome}`)
      const expected = outcome === 'ordinary' ? original.slice(0, 14) + '決定' + original.slice(19) : original
      expect.soft(await field.inputValue()).toBe(expected)
      expect.soft(await saved(p)).toBe(expected)
      expect.soft(await p.locator('html[data-preedit-saved]').count()).toBe(0)
      if (outcome === 'local' || outcome === 'cancel') {
        expect.soft(await range(field)).toEqual([14, 19, 'backward'])
        await p.keyboard.press('Control+z')
        await p.keyboard.press('Control+Shift+z')
        await frames(p)
        expect.soft(await saved(p)).toBe(original)
        expect.soft(await field.inputValue()).toBe(original)
        expect.soft(await p.locator('html[data-local-leak], html[data-preedit-saved]').count()).toBe(0)
      }
      expect(await card.count()).toBe(0)
      expect(queries).toEqual([])
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`a local phrase inside a focused bot option never becomes an autocomplete request ${theme}`, async () => {
    const { p, field, check, queries, close } = await fixture(theme)
    try {
      await field.fill(`/${lookup.name}`)
      await field.press('Enter')
      await p.locator('.slash-head').waitFor()
      await p.keyboard.insertText('left ordinary right')
      await expect.poll(() => queries.includes('left ordinary right')).toBe(true)
      const text = await field.inputValue(), at = text.indexOf('ordinary')
      await select(field, at, at + 'ordinary'.length)
      const cdp = await p.context().newCDPSession(p)
      await p.clock.install()
      await cdp.send('Input.imeSetComposition', { text: preedit, selectionStart: preedit.length, selectionEnd: preedit.length })
      // Advance both debounces on the browser clock while the option is still marked.
      await p.clock.runFor(250)
      await cdp.send('Input.insertText', { text: payload })
      await p.clock.runFor(250)
      await p.keyboard.press('Escape')
      await check('bot-option')
      expect.soft(queries.filter(q => q.includes(marker) || q.includes(preedit))).toEqual([])
      expect.soft(await field.inputValue()).toBe(text)
      expect.soft(await range(field)).toEqual([at, at + 'ordinary'.length, 'backward'])
      if ((await field.inputValue()) === text) {
        await p.keyboard.insertText('revised')
        await p.clock.runFor(250)
        await expect.poll(() => queries.at(-1)).toBe('left revised right')
        expect(await saved(p)).toBe(await field.inputValue())
      }
    } finally { await close() }
  }, 20_000)
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`Enter repeating after the invite closes cannot post the draft or its late file ${theme}`, async () => {
    const { p, field, card, check, posts, uploads, release, close } = await fixture(theme)
    try {
      const queue = p.locator('.inline-way[data-way="queue"]:not([aria-disabled="true"])')
      await queue.click()
      await field.fill(original)
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'original.bin', mimeType: 'application/octet-stream', buffer: bytes })
      await expect.poll(() => uploads.length).toBe(1)
      await field.focus()
      await select(field, 0, original.length)
      await p.keyboard.insertText(payload)
      release()
      await p.locator('.upload-tile:not(.busy)').waitFor()
      await p.keyboard.down('Enter')
      await card.waitFor()
      await p.keyboard.press('Escape')
      await card.waitFor({ state: 'detached' })
      await p.keyboard.down('Enter')
      await p.keyboard.up('Enter')
      await check('repeat')
      expect.soft(await field.inputValue()).toBe(original)
      expect.soft(await range(field)).toEqual([0, original.length, 'backward'])
      expect.soft(await p.locator('.upload-tile').count()).toBe(1)
      expect(await queue.getAttribute('aria-pressed')).toBe('true')
      expect(uploads).toEqual([bytes])
      await field.press('Enter')
      await expect.poll(() => posts.length).toBe(1)
      expect(posts).toEqual([{ key: `/client/channels/${thread.id}/messages`, body: { content: original, delivery: 'queue', attachmentIds: ['910030'], nonce: expect.any(String), enforce_nonce: true } }])
      expect(uploads).toEqual([bytes])
    } finally { await close() }
  }, 20_000)

  for (const how of ['insert', 'type'] as const) test.skipIf(!ready)(`cancel a local replacement of the middle line without losing either side ${how} ${theme}`, async () => {
    const { p, field, card, check, close } = await fixture(theme)
    try {
      await field.fill(original)
      await select(field)
      if (how === 'insert') await p.keyboard.insertText(payload)
      else await field.pressSequentially(payload)
      expect(await field.inputValue()).toContain(payload)
      await p.evaluate(thread => window.dispatchEvent(new CustomEvent('vocorum:send-again', { detail: { thread, text: 'Recovered' } })), thread.id)
      await frames(p)
      if (how === 'type') {
        await field.press('Enter')
        await card.getByRole('button', { name: 'Close' }).click()
      } else await field.press('Escape')
      await check(how)
      expect.soft(await field.inputValue()).toBe(`${original}\nRecovered`)
      expect.soft(await range(field)).toEqual([11, 21, 'backward'])
      await p.reload()
      await field.waitFor()
      expect(await field.inputValue()).toBe(`${original}\nRecovered`)
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`a held Send activation ends with the local card ${theme}`, async () => {
    const { p, field, card, check, close } = await fixture(theme, true)
    try {
      await field.fill(original)
      await field.fill(payload)
      const send = p.getByRole('button', { name: 'Send', exact: true })
      await send.tap()
      await card.waitFor()
      await send.focus()
      await p.keyboard.down('Space')
      await p.keyboard.press('Escape')
      await card.waitFor({ state: 'detached' })
      await p.keyboard.up('Space')
      await check('send')
      expect(await field.inputValue()).toBe(original)
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`a finger already on Send cannot activate the restored message ${theme}`, async () => {
    const { p, field, card, check, close } = await fixture(theme, true)
    try {
      await field.fill(original)
      await field.fill(payload)
      const send = p.getByRole('button', { name: 'Send', exact: true })
      await send.tap()
      await card.waitFor()
      const cdp = await p.context().newCDPSession(p), b = (await send.boundingBox())!
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await p.keyboard.press('Escape')
      await card.waitFor({ state: 'detached' })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await check('finger')
      expect(await field.inputValue()).toBe(original)
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`removing the invitation name cannot turn private arguments into an ordinary draft ${theme}`, async () => {
    const { p, field, check, close } = await fixture(theme)
    try {
      await field.fill(original)
      await select(field, 0, original.length)
      await p.keyboard.insertText(payload)
      await select(field, 0, '/invite '.length)
      await p.keyboard.press('Backspace')
      await check('cancel-name')
      expect(await field.inputValue()).toBe(original)
      expect(await range(field)).toEqual([0, original.length, 'backward'])
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`a late interrupted recording and the selected draft survive local cancellation ${theme}`, async () => {
    const { p, field, check, uploads, close } = await fixture(theme, true)
    try {
      await p.evaluate(id => new Promise<void>((resolve, reject) => {
        const db = indexedDB.open('vocorum-voice-drafts')
        db.onerror = () => reject(db.error)
        db.onsuccess = () => {
          const tx = db.result.transaction('drafts', 'readwrite')
          const key = `${localStorage.getItem('input:active')}:${id}`
          tx.objectStore('drafts').put({ key, blob: new Blob(['unposted bytes'], { type: 'audio/webm' }), name: 'voice-message.webm', reason: 'Interrupted' })
          tx.oncomplete = () => { db.result.close(); resolve() }
        }
      }), thread.id)
      // Delay only the notification of the real local read, not its bytes.
      await p.addInitScript(id => {
        const get = IDBObjectStore.prototype.get, all = IDBObjectStore.prototype.getAll
        let released = false
        window.addEventListener('restore-audio', () => { released = true })
        // A slow device is late with the whole read: the request's result and its transaction's
        // completion, which a read that also writes (listVoice) waits for. Released in that order.
        const defer = (request: IDBRequest) => {
          request.addEventListener('success', e => {
            if (released) return
            e.stopImmediatePropagation()
            document.documentElement.dataset.heldAudio = ''
            window.addEventListener('restore-audio', () => request.dispatchEvent(new Event('success')), { once: true })
          }, { once: true })
          const tx = request.transaction
          tx?.addEventListener('complete', e => {
            if (released) return
            e.stopImmediatePropagation()
            window.addEventListener('restore-audio', () => tx.dispatchEvent(new Event('complete')), { once: true })
          }, { once: true })
        }
        IDBObjectStore.prototype.getAll = function (...args) {
          const request = all.apply(this, args)
          if (this.name === 'drafts') defer(request)
          return request
        }
        IDBObjectStore.prototype.get = function (key) {
          const request = get.call(this, key)
          if (this.name === 'drafts' && String(key).endsWith(`:${id}`)) defer(request)
          return request
        }
      }, thread.id)
      await p.reload()
      await p.locator('html[data-held-audio]').waitFor({ state: 'attached' })
      await field.fill(original)
      await select(field)
      await p.keyboard.insertText(payload)
      const audio = p.getByRole('group', { name: 'Voice recording' })
      expect(await audio.count()).toBe(0)
      await p.evaluate(() => window.dispatchEvent(new Event('restore-audio')))
      await audio.getByRole('button', { name: 'Retry' }).waitFor()
      expect(await field.inputValue()).toContain(payload)
      await field.press('Escape')
      await check('audio')
      expect.soft(await field.inputValue()).toBe(original)
      expect.soft((await range(field)).slice(0, 2)).toEqual([11, 21])
      expect(await audio.getByRole('link', { name: 'Save audio' }).evaluate(async (a: HTMLAnchorElement) => (await fetch(a.href)).text())).toBe('unposted bytes')
      expect(uploads).toEqual([])
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`an invitation replacing part of a line stays local but a fenced example edits normally ${theme}`, async () => {
    const { p, field, check, close } = await fixture(theme)
    try {
      const example = 'Docs\n```text\noriginal\n```\nAfter'
      await field.fill(example)
      const start = example.indexOf('original')
      await select(field, start, start + 8)
      await p.keyboard.insertText('/invite sample')
      expect(await field.inputValue()).toBe(example.replace('original', '/invite sample'))
      await field.fill(original)
      await select(field, 14, 19)
      await p.keyboard.insertText(payload)
      await field.press('Escape')
      await check('partial')
      expect.soft(await field.inputValue()).toBe(original)
      expect.soft(await range(field)).toEqual([14, 19, 'backward'])
    } finally { await close() }
  }, 20_000)

  test.skipIf(!ready)(`a complete fenced example stays editable and an actual invitation cancels ${theme}`, async () => {
    const { p, field, check, close } = await fixture(theme)
    try {
      const example = 'Docs\n```text\n/invite sample\n```\nAfter'
      await field.fill(example)
      await p.reload()
      await field.waitFor()
      expect(await field.inputValue()).toBe(example)
      await field.fill(`${example}\n${payload}`)
      await field.fill('')
      expect(await field.inputValue()).toBe(example)
      await check('fence')
    } finally { await close() }
  }, 20_000)
}
