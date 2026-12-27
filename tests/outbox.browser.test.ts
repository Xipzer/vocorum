// A message sent with no connection is not lost: it shows at once, sending, survives a reload,
// and goes when the hub can be reached, in order, once, even when an answer was lost on its way
// back. A send the hub refuses stays in the chat, failed, with Retry and Delete. Needs `pnpm build:web` and a Playwright
// Chromium (PLAYWRIGHT_CHROMIUM overrides).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, rewriteState, startTestHub, visit, type TestDevice } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const built = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(built, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const { Hub } = await import('../src/hub.ts')
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: built })
  await t.hub.start()
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

async function open(name: string) {
  const owner = await pairedDevice(t.hub, name)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  return { ctx, page, owner }
}

// The hub's own messages in the thread with these words, oldest first.
const onHub = async (owner: TestDevice, mark: string) =>
  ((await owner.json<{ messages: Array<{ content: string; nonce?: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)).messages)
    .map((m) => m.content).filter((c) => c.startsWith(mark))
const sending = (page: Page) => page.locator('.messages .message.sending .markdown').allInnerTexts()
const pending = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k === 'outbox' || k.startsWith('outbox:send:')))
// His own rows the hub has, not the demo bot's answers that quote them.
const shown = async (page: Page, mark: string) => (await page.locator('.messages .message:not(.sending) .markdown').allInnerTexts()).filter((t) => t.startsWith(mark))
const write = async (page: Page, text: string) => {
  const box = page.locator('.composer textarea')
  await box.fill(text)
  await box.press('Enter')
}
const sends = (page: Page, onPost: (route: import('playwright-core').Route) => Promise<void>) =>
  page.route('**/client/channels/*/messages', (route) => (route.request().method() === 'POST' ? onPost(route) : route.fallback()))
// What a case's wait had before it when it gave up, added to its failure: the rows with these words as
// the page draws them, the sends its storage keeps, what the hub has, the box, and what the case adds
// (`more`: what its stub did). A red that comes once in many runs then says what was wrong, where it
// said only "one row" or "not visible" (two such, and nothing to tell them apart by).
const held = async (page: Page, owner: TestDevice, mark: string, more: Record<string, unknown> = {}) => JSON.stringify({
  rows: await page.locator('.messages .message').evaluateAll((rows, mark) => rows.filter((row) => (row.textContent ?? '').includes(mark))
    .map((row) => `${row.className}: ${(row.textContent ?? '').slice(0, 100)}`), mark),
  stored: await page.evaluate(() => Object.keys(localStorage).filter((k) => k === 'outbox' || k.startsWith('outbox:send:')).map((k) => {
    try {
      const o = JSON.parse(localStorage.getItem(k)!)
      return Array.isArray(o) ? `${k}: a list of ${o.length}` : `${String(o.nonce).slice(-6)}: ${JSON.stringify(o.content)}${o.tried ? ', tried' : ''}${o.failed ? `, failed (${o.failed})` : ''}`
    } catch { return `${k}: unreadable` }
  })),
  hub: (await owner.json<{ messages: Array<{ id: string; content: string; nonce?: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)).messages
    .filter((m) => m.content.includes(mark)).map((m) => `${m.id.slice(-6)}${m.nonce ? ` nonce ${m.nonce.slice(-6)}` : ''}: ${JSON.stringify(m.content)}`),
  box: await page.locator('.composer textarea').inputValue(),
  ...more,
})
const told = <T>(wait: Promise<T>, state: () => Promise<string>) => wait.catch(async (error: unknown) => {
  if (error instanceof Error) error.message += `\nHeld: ${await state().catch((e: unknown) => `not read (${String(e).slice(0, 120)})`)}`
  throw error
})

test.skipIf(!ready)('the author sees the agent inbox separately from a successful send, even when the receipt beats the row', async () => {
  const { ctx, page, owner } = await open('inbox-receipts')
  try {
    const mark = 'zz-inbox-', channel_id = demo.thread.id
    const receipt = (state: string, revision: number, reason?: string) => ({ state, revision, at: Date.now(), machine: 'Laptop', reason })
    const committed = receipt('committed', 1)
    const accepted = receipt('accepted', 1)
    const refused = receipt('failed', 1, 'This thread has no session')
    const moved = { ...receipt('committed', 2), machine: 'Office', at: committed.at - 1000 }
    let emit: (t: string, d: unknown) => void
    // What the hub would say of each: a page of history names it as well, as the real one's does. The read that goes with
    // a new connection can end just after the first message, and without this it took the message's inbox away again.
    const inbox = new Map<string, typeof committed>()
    const stands = ({ id, inbox: now }: { id: string; inbox: typeof committed }) => {
      const old = inbox.get(id)
      if (!old || now.revision > old.revision || (now.revision === old.revision && old.state === 'committed')) inbox.set(id, now)
    }
    let sending: Promise<unknown> = Promise.resolve()
    await page.route(/\/client\/channels\/\d+\/messages(\?|$)/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch(), body = await response.json()
      // It can hold a message whose send this stub has not taken down yet.
      await sending
      await route.fulfill({ response, json: { ...body, messages: body.messages?.map((m: { id: string }) => ({ ...m, ...(inbox.has(m.id) && { inbox: inbox.get(m.id) }) })) } })
    })
    // For a failure's words (`held`): each socket the page opened, each page of messages it was
    // answered, and each event made up here, at its time.
    const t0 = performance.now(), went: string[] = []
    const note = (what: string) => went.push(`${Math.round(performance.now() - t0)} ms ${what}`)
    page.on('requestfinished', request => { if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith('/messages')) note('messages read') })
    await page.routeWebSocket('**/client/events', client => {
      const server = client.connectToServer()
      note('socket')
      emit = (t, d) => { note(t); if (t === 'MESSAGE_DELIVERY') stands(d as { id: string; inbox: typeof committed }); client.send(JSON.stringify({ t, d })) }
      server.onMessage(raw => {
        const frame = JSON.parse(String(raw))
        if (frame.t === 'MESSAGE_CREATE' && frame.d.content?.startsWith(mark)) return
        client.send(raw)
      })
    })
    await rewriteState(page, state => ({ ...state, features: [...state.features, 'delivery-state'] }))
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await expect.poll(() => typeof emit).toBe('function')
    const messages = new Map<string, { id: string; content: string }>()
    await sends(page, async route => {
      const taken = Promise.withResolvers<void>()
      sending = taken.promise
      const response = await route.fetch(), message = await response.json()
      messages.set(message.content, message)
      stands({ id: message.id, inbox: committed })
      taken.resolve()
      if (message.content === mark + 'early') {
        emit('MESSAGE_DELIVERY', { channel_id, id: message.id, inbox: accepted })
        emit('MESSAGE_CREATE', { ...message, inbox: committed })
      }
      await route.fulfill({ response, json: { ...message, inbox: committed } })
    })
    const send = async (suffix: string) => {
      const content = mark + suffix
      await write(page, content)
      await expect.poll(() => shown(page, content)).toEqual([content])
      const message = messages.get(content)!
      return { message, row: page.locator(`#m-${message.id}`) }
    }
    const a = await send('late')
    await a.row.getByText('Waiting for Laptop').waitFor()
    emit!('MESSAGE_DELIVERY', { channel_id, id: a.message.id, inbox: accepted })
    await a.row.getByText('Received by Laptop').waitFor()
    emit!('MESSAGE_DELIVERY', { channel_id, id: a.message.id, inbox: committed })
    emit!('MESSAGE_DELIVERY', { channel_id, id: a.message.id, inbox: refused })
    emit!('MESSAGE_UPDATE', { ...a.message, content: 'Newer words' })
    await told(a.row.getByText('Newer words').waitFor(), async () => held(page, owner, mark, { row: await a.row.allInnerTexts(), went: went.slice(-12) }))
    expect(await a.row.getByText('Received by Laptop').isVisible()).toBe(true)
    emit!('MESSAGE_DELIVERY', { channel_id, id: a.message.id, inbox: moved })
    await a.row.getByText('Waiting for Office').waitFor()
    emit!('MESSAGE_DELIVERY', { channel_id, id: a.message.id, inbox: accepted })
    emit!('MESSAGE_DELIVERY', { channel_id, id: a.message.id, inbox: { ...moved, state: 'accepted' } })
    await a.row.getByText('Received by Office').waitFor()
    const b = await send('early')
    await b.row.getByText('Received by Laptop').waitFor()
    const c = await send('refused')
    emit!('MESSAGE_DELIVERY', { channel_id, id: c.message.id, inbox: refused })
    await c.row.getByRole('alert').filter({ hasText: 'This thread has no session' }).waitFor()
    await expect.poll(() => pending(page)).toEqual([])
    expect(await onHub(owner, mark)).toHaveLength(3)
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a failed local commit leaves the draft intact and does not pretend the message is sending', async () => {
  const { ctx, page, owner } = await open('outbox-full')
  try {
    await page.evaluate(() => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (name, value) {
        if (name.startsWith('outbox')) throw new DOMException('storage full', 'QuotaExceededError')
        set.call(this, name, value)
      }
    })
    await write(page, 'zz-full keep this')
    await page.getByText('Could not save this message on this device.', { exact: false }).first().waitFor({ timeout: 2500 })
    expect(await page.locator('.composer textarea').inputValue()).toBe('zz-full keep this')
    expect(await sending(page)).toEqual([])
    expect(await onHub(owner, 'zz-full')).toEqual([])
    await page.reload()
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('zz-full keep this')
  } finally { await ctx.close() }
})

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`an unreadable send cannot strand another message (${theme})`, async () => {
  const { ctx, page, owner } = await open('outbox-isolation')
  try {
    await page.evaluate(value => {
      localStorage.setItem('theme', value)
      localStorage.setItem('outbox:send:broken', '{')
      localStorage.setItem('outbox:send:empty', 'null')
      localStorage.setItem('outbox', '[')
    }, theme)
    await page.reload()
    const text = `zz-isolated-${theme}`
    await write(page, text)
    await expect.poll(() => onHub(owner, text), { timeout: 4000 }).toEqual([text])
    await expect.poll(() => sending(page)).toEqual([])
    expect(await page.evaluate(() => ['outbox:send:broken', 'outbox:send:empty', 'outbox'].map(k => localStorage.getItem(k)))).toEqual(['{', 'null', '['])
  } finally { await ctx.close() }
})

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`only complete intents leave mixed storage (${theme})`, async () => {
  const { ctx, page, owner } = await open('mixed-storage')
  try {
    const mark = `zz-mixed-${theme}`
    const posts: string[] = []
    let blocked = true
    await sends(page, async route => {
      if (blocked) return route.abort('internetdisconnected')
      posts.push(route.request().postDataJSON().content)
      return route.fallback()
    })
    await write(page, mark + '-first')
    await write(page, mark + '-second')
    await expect.poll(() => pending(page)).toHaveLength(2)
    const kept = await page.evaluate(theme => {
      localStorage.setItem('theme', theme)
      const key = Object.keys(localStorage).filter(k => k.startsWith('outbox:send:')).sort()[0]!
      const first = localStorage.getItem(key)!
      const row = JSON.parse(first)
      localStorage.removeItem(key)
      const damaged = [null, [row], { ...row, content: {}, nonce: '101' }, { ...row, nonce: '102', reply: {} }]
      const prefix = damaged.map(x => JSON.stringify(x, null, 2)).join(',')
      localStorage.setItem('outbox', `[${prefix},${first}]`)
      const expected: Record<string, string> = { outbox: `[${prefix}]` }
      for (const [i, bad] of [{ delivery: 'invalid' }, { final: true }, { secretOk: 'false' }, { attachments: {} }, { fileKey: 'draft:other' }, { failed: false }, { channelId: [] }].entries()) {
        const nonce = String(200 + i)
        const raw = JSON.stringify({ ...row, content: row.content + '-bad', nonce, ...bad }, null, 2)
        const name = 'outbox:send:' + nonce
        localStorage.setItem(name, raw)
        expected[name] = raw
      }
      return expected
    }, theme)
    // Close the offline document before restoring transport. An outstanding
    // request from that page may otherwise race navigation to the new one.
    const resume = page.url()
    await page.goto('about:blank')
    blocked = false
    await page.goto(resume)
    const expected = [mark + '-first', mark + '-second']
    await expect.poll(() => onHub(owner, mark), { timeout: 5000 }).toEqual(expected)
    await expect.poll(async () => (await pending(page)).sort()).toEqual(Object.keys(kept).sort())
    await page.reload()
    await write(page, mark + '-third')
    await expect.poll(() => onHub(owner, mark)).toEqual([...expected, mark + '-third'])
    expect(posts).toEqual([...expected, mark + '-third'])
    expect(await page.evaluate(keys => Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)])), Object.keys(kept))).toEqual(kept)
  } finally { await ctx.close() }
})

for (const change of ['viewer', 'hub']) test.skipIf(!ready)(`input handoff: same thread, different ${change}`, async () => {
  const {ctx,page} = await open('handoff')
  try {
    const box = page.locator('.composer textarea')
    await box.fill('original words')
    await page.locator('.composer input[type=file]').setInputFiles({name:'original.txt',mimeType:'text/plain',buffer:Buffer.from('original bytes')})
    await page.locator('.upload-tile:not(.busy)').waitFor()
    let other = true
    await rewriteState(page, s => !other ? s : change === 'viewer' ? {...s,me:{...s.me,id:'1234567'}} : {...s,bot:{...s.bot,id:'1234567'}})
    await page.reload()
    await box.waitFor()
    expect.soft(await box.inputValue()).toBe('')
    await box.fill('second words')
    expect.soft(await page.locator('.upload-tile').count()).toBe(0)
    other = false
    await page.reload()
    await page.locator('.upload-tile:not(.busy)').waitFor()
    expect(await box.inputValue()).toBe('original words')
    other = true
    await page.reload()
    await expect.poll(() => box.inputValue()).toBe('second words')
  } finally { await ctx.close() }
})

test.skipIf(!ready)('input handoff: the hub refuses a superseded origin before accepting bytes or text', async () => {
  const {ctx,owner} = await open('stale-writer')
  try {
    const state = await owner.json('/client/state')
    const {bot, input_guild_id:guild, me} = state
    expect(guild).toBe(t.config.guildId)
    // (A hub that got another home is still that hub: moved-home.browser.test.ts.)
    for (const wrong of [`123.${guild}:${me.id}`, `${bot.id}.456:789`, `${bot.id}.${guild}:789`]) {
    const headers = { 'x-vocorum-input': wrong }
    const sent = await owner.fetch(`/client/channels/${demo.thread.id}/messages`, {method:'POST',headers,json:{content:'zz-wrong-viewer'}})
    const upload = await owner.fetch('/client/uploads',{method:'POST',headers:{...headers,'x-filename':'stale.txt'},body:'fixture bytes'})
    expect([sent.status,upload.status]).toEqual([409,409])
    }
    expect(await onHub(owner,'zz-wrong-viewer')).toEqual([])
  } finally { await ctx.close() }
})

test.skipIf(!ready)('input handoff: an unfinished edit waits for its own viewer', async () => {
  const {ctx,page,owner} = await open('unfinished-edit')
  try {
    const {id} = await owner.json(`/client/channels/${demo.thread.id}/messages`, {method:'POST', json:{content:'original post'}})
    const row = page.locator(`#m-${id}`), box = row.locator('.edit-box textarea')
    await row.waitFor()
    await page.locator('.composer textarea').press('ArrowUp')
    await box.fill('unfinished private edit')
    let other = true
    await rewriteState(page, s => other ? {...s,bot:{...s.bot,id:'1234567'}} : s)
    await page.reload()
    await row.waitFor()
    expect(await row.getByText('Review edit').count()).toBe(0)
    other = false
    await page.reload()
    await row.waitFor()
    await row.getByText('Review edit').click({timeout:3000})
    expect(await box.inputValue()).toBe('unfinished private edit')
    await box.press('Escape')
    expect(await onHub(owner,'original post')).toEqual(['original post'])
  } finally { await ctx.close() }
})

test.skipIf(!ready)('input handoff: a superseded tab cannot drain while a matching thread is open elsewhere', async () => {
  const {ctx,page,owner} = await open('input-owner')
  try {
    let down = true
    const sent: string[] = []
    await ctx.route('**/client/channels/*/messages', route => {
      if (route.request().method() !== 'POST') return route.fallback()
      if (down) return route.abort('internetdisconnected')
      sent.push(route.request().postDataJSON().content)
      return route.fallback()
    })
    await write(page,'zz-handoff original')
    await expect.poll(() => pending(page)).toHaveLength(1)
    const other = await ctx.newPage()
    await rewriteState(other,s => ({...s,bot:{...s.bot,id:'1234567'}}))
    await visit(other,page.url())
    await other.locator('.composer textarea').fill('keep the second draft')
    down = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await other.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.evaluate(() => navigator.locks.request('vocorum-outbox', () => undefined))
    expect(await sending(other)).toEqual([])
    expect(sent).toEqual([])
    await page.reload()
    await expect.poll(() => onHub(owner,'zz-handoff')).toEqual(['zz-handoff original'])
    await expect.poll(() => pending(page)).toEqual([])
    expect(sent).toEqual(['zz-handoff original'])
    expect(await other.locator('.composer textarea').inputValue()).toBe('keep the second draft')
  } finally { await ctx.close() }
})

test.skipIf(!ready)('visible guild changes do not move the input owner', async () => {
  const {ctx,page,owner} = await open('guild-change')
  try {
    const box = page.locator('.composer textarea')
    await box.fill('zz-guild-stable')
    const key = await page.evaluate(() => localStorage.getItem('input:active'))
    await rewriteState(page, s => ({...s,guild:{...s.guild,id:'12345'}}))
    await page.reload()
    await box.waitFor()
    expect(await page.evaluate(() => localStorage.getItem('input:active'))).toBe(key)
    expect(await box.inputValue()).toBe('zz-guild-stable')
    await box.press('Enter')
    await expect.poll(() => onHub(owner,'zz-guild-stable')).toEqual(['zz-guild-stable'])
  } finally { await ctx.close() }
})

test.skipIf(!ready)('installed staging: only an attributable file and recording are offered for retry', async () => {
  const {ctx,page,owner} = await open('old-input')
  try {
    const state = await owner.json('/client/state')
    const scope = `${state.input_guild_id}:${state.me.id}`
    const attempts: string[] = []
    await sends(page,route => { attempts.push(route.request().postDataJSON().content); return route.fallback() })
    const form = new FormData()
    form.append('file',new Blob(['original install']),'install.txt')
    const file = await (await owner.fetch('/client/uploads',{method:'POST',body:form})).json()
    await page.evaluate(({scope,channel,author,file}) => new Promise<void>((resolve,reject) => {
      const key = `send:${scope}:78121`
      localStorage.setItem('outbox:send:78121', JSON.stringify({author,channelId:channel,nonce:'78121',content:'zz-installed',attachments:[file],fileKey:key}))
      localStorage.setItem('outbox:send:78122', JSON.stringify({author,channelId:channel,nonce:'78122',content:'zz-ambiguous'}))
      const open = indexedDB.open('vocorum-voice-drafts')
      open.onsuccess = () => {
        const tx = open.result.transaction(['files','drafts'],'readwrite')
        tx.objectStore('files').put({key,files:[{key:'one',name:'install.txt',description:'',spoiler:false,blob:new Blob(['original install'])}]})
        for (const origin of [scope, '321:987']) tx.objectStore('drafts').put({key:`${origin}:${channel}:78123`,nonce:'78123',wanted:true,blob:new Blob(['audio bytes'],{type:'audio/webm'}),name:'test.webm'})
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      }
    }),{scope,channel:demo.thread.id,author:state.me.id,file})
    await page.reload()
    await expect.poll(() => page.locator('.message.unsent').count(),{timeout:5000}).toBe(2)
    expect(attempts).toEqual([])
    await page.locator('.message.unsent',{hasText:'zz-installed'}).getByRole('button',{name:'Retry',exact:true}).click()
    await expect.poll(() => onHub(owner,'zz-installed')).toEqual(['zz-installed'])
    await expect.poll(() => pending(page)).toEqual(['outbox:send:78122'])
    await page.reload()
    await page.locator('.message.unsent').first().waitFor()
    expect(attempts).toEqual(['zz-installed'])
    expect(await page.evaluate(() => localStorage.getItem('outbox:send:78122') !== null)).toBe(true)
  } finally { await ctx.close() }
})

test.skipIf(!ready)('live handoff keeps volatile inputs and never carries the route', async () => {
  const {ctx,page,owner} = await open('live-handoff')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    let alternate = false
    await rewriteState(page, s => alternate ? {...s,me:{...s.me,id:'1234567'}} : s)
    await page.addInitScript(() => {
      const Socket = window.WebSocket
      window.WebSocket = class extends Socket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          if (String(url).includes('/client/events')) Object.assign(window,{disconnect:()=>this.close()})
        }
      }
    })
    await page.reload()
    const thread = page.url(), box = page.locator('.composer textarea')
    await box.waitFor()
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put, set = Storage.prototype.setItem
      IDBObjectStore.prototype.put = function(value,key) {
        const request = put.call(this,value,key)
        if (this.name === 'files') this.transaction.abort()
        return request
      }
      Storage.prototype.setItem = function(key,value) {
        if (key.startsWith('draft:') || key.startsWith('outbox:edit:')) throw new DOMException('full','QuotaExceededError')
        set.call(this,key,value)
      }
      Object.assign(window,{originalDocument:true})
    })
    const {id} = await owner.json(`/client/channels/${demo.thread.id}/messages`, {method:'POST',json:{content:'before handoff'}})
    const row = page.locator(`#m-${id}`)
    await row.waitFor()
    await box.press('ArrowUp')
    await row.locator('.edit-box textarea').fill('memory edit')
    await box.fill('memory only')
    const posts: Array<{ content: string; attachmentIds?: string[] }> = []
    await sends(page, route => { posts.push(route.request().postDataJSON()); return route.abort() })
    await page.route('**/client/uploads', async route => {
      const response = await route.fetch()
      await held
      await route.fulfill({response})
    })
    await page.locator('.composer input[type=file]').setInputFiles({name:'keep.txt',mimeType:'text/plain',buffer:Buffer.from('keep bytes')})
    await page.getByText(/Not yet saved/).first().waitFor()
    await box.press('Enter')
    const change = async () => {
      alternate = !alternate
      const response = page.waitForResponse('**/client/state')
      await page.evaluate(() => (window as unknown as {disconnect():void}).disconnect())
      await response
      await expect.poll(() => page.evaluate(() => location.hash),{timeout:3000}).toBe('#/channels')
      expect(await page.evaluate(() => 'originalDocument' in window)).toBe(true)
      await page.evaluate(url => { location.hash = new URL(url).hash },thread)
      await box.waitFor()
    }
    await change()
    const uploaded = page.waitForResponse('**/client/uploads')
    release()
    await uploaded
    expect(await box.inputValue()).toBe('')
    expect(await row.getByText('Review edit').count()).toBe(0)
    expect(await page.locator('.upload-tile').count()).toBe(0)
    await box.fill('other memory')
    // The message he sent is his: the other account neither sees nor sends it, and it goes when he is back.
    expect(await page.locator('.message', {hasText:'memory only'}).count()).toBe(0)
    expect(posts).toEqual([])
    await change()
    expect(await box.inputValue()).toBe('')
    expect(await page.locator('.upload-tile').count()).toBe(0)
    const sent = page.locator('.message', {hasText:'memory only'})
    await sent.getByText('keep.txt', {exact:true}).waitFor()
    await expect.poll(() => posts[0]).toMatchObject({content:'memory only',attachmentIds:[expect.any(String)]})
    await row.getByText('Review edit').click({timeout:3000})
    expect(await row.locator('.edit-box textarea').inputValue()).toBe('memory edit')
  } finally { release(); await ctx.close() }
})

test.skipIf(!ready)('two offline windows cannot overwrite each other when they send', async () => {
  const { ctx, page, owner } = await open('outbox-tabs')
  try {
    const second = await ctx.newPage()
    await visit(second, page.url())
    await second.locator('.messages .message').first().waitFor()
    await ctx.setOffline(true)
    // One after the other: the two windows show one message box (draft-windows.browser.test.ts).
    await write(page, 'zz-tabs first')
    await expect.poll(() => second.locator('.composer textarea').inputValue()).toBe('')
    await write(second, 'zz-tabs second')
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).length)).toBe(2)
    await ctx.setOffline(false)
    await Promise.all([page, second].map((p) => p.evaluate(() => window.dispatchEvent(new Event('online')))))
    await expect.poll(async () => (await onHub(owner, 'zz-tabs')).sort()).toEqual(['zz-tabs first', 'zz-tabs second'])
    await expect.poll(() => sending(page)).toEqual([])
    await expect.poll(() => sending(second)).toEqual([])
  } finally { await ctx.close() }
})

test.skipIf(!ready)('sent with no connection: shown at once, kept through a reload, and sent in order once the hub is back', async () => {
  const { ctx, page, owner } = await open('outbox-offline')
  try {
    await ctx.setOffline(true)
    await write(page, 'zz-off first')
    await write(page, 'zz-off second')
    await expect.poll(() => sending(page)).toEqual(['zz-off first', 'zz-off second'])
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
    expect(await onHub(owner, 'zz-off')).toEqual([])

    // A reload while the hub still cannot take them: they are there, still sending, in order.
    let refused = 0
    await sends(page, async (route) => { refused++; await route.abort('internetdisconnected') })
    await ctx.setOffline(false)
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await expect.poll(() => sending(page)).toEqual(['zz-off first', 'zz-off second'])
    await expect.poll(() => refused).toBeGreaterThan(0)
    expect(await onHub(owner, 'zz-off')).toEqual([])

    // Back: they go, in the order written, once each, and take their rows' places.
    await page.unroute('**/client/channels/*/messages')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => onHub(owner, 'zz-off'), { timeout: 15_000 }).toEqual(['zz-off first', 'zz-off second'])
    await expect.poll(() => sending(page)).toEqual([])
    expect(await shown(page, 'zz-off')).toEqual(['zz-off first', 'zz-off second'])
    await expect.poll(() => pending(page)).toEqual([])
    await page.waitForTimeout(1_500)
    expect(await onHub(owner, 'zz-off')).toEqual(['zz-off first', 'zz-off second'])
  } finally { await ctx.close() }
}, 60_000)

// A chat this device kept (message-cache.ts) is drawn from its kept page as the app starts, before
// the hub has answered. What waits to go stands under it from then: it was drawn only when the hub's
// page of messages had come, so with the hub out of reach on that start his messages were not on the
// screen at all, and with a slow hub not until it answered.
test.skipIf(!ready)('a start from the kept page shows what waits to go at once: the hub out of reach, then slow, then back', async () => {
  const { ctx, page, owner } = await open('outbox-kept')
  try {
    // The page is kept a moment after the chat shows.
    await expect.poll(() => page.evaluate(() => new Promise<number>((resolve) => {
      const r = indexedDB.open('vocorum-messages')
      r.onsuccess = () => {
        const db = r.result
        if (!db.objectStoreNames.contains('pages')) { db.close(); return resolve(0) }
        const c = db.transaction('pages').objectStore('pages').count()
        c.onsuccess = () => { db.close(); resolve(c.result) }
        c.onerror = () => { db.close(); resolve(-1) }
      }
      r.onerror = () => resolve(-1)
    })), { timeout: 8000 }).toBeGreaterThan(0)
    await ctx.setOffline(true)
    await write(page, 'zz-kept first')
    await write(page, 'zz-kept second')
    await expect.poll(() => sending(page)).toEqual(['zz-kept first', 'zz-kept second'])

    // From here the hub takes no send, and its page of messages is the test's to give.
    await sends(page, (route) => route.abort('internetdisconnected'))
    let hub: 'away' | 'slow' | 'back' = 'away', asked = 0, release = () => {}
    const held = new Promise<void>((done) => { release = done })
    await page.route((url) => /\/client\/channels\/[^/]+\/messages$/.test(url.pathname), async (route) => {
      if (route.request().method() !== 'GET' || hub === 'back') return route.fallback()
      asked++
      if (hub === 'away') return route.abort('internetdisconnected')
      await held
      await route.fallback()
    })
    await ctx.setOffline(false)

    // The hub's page does not come at all: the kept page, and under it both, still sending, in order.
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await expect.poll(() => sending(page)).toEqual(['zz-kept first', 'zz-kept second'])
    expect(asked, 'the hub was asked for its page').toBeGreaterThan(0)

    // The hub's page is late: they are there before it.
    hub = 'slow'
    asked = 0
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await expect.poll(() => sending(page)).toEqual(['zz-kept first', 'zz-kept second'])
    await expect.poll(() => asked, { message: 'the hub was asked for its page, and has not answered' }).toBeGreaterThan(0)

    // It answers, and takes sends again: they go, in order, once each, and take their rows' places.
    hub = 'back'
    release()
    await page.unroute('**/client/channels/*/messages')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => onHub(owner, 'zz-kept'), { timeout: 15_000 }).toEqual(['zz-kept first', 'zz-kept second'])
    await expect.poll(() => sending(page)).toEqual([])
    expect(await shown(page, 'zz-kept')).toEqual(['zz-kept first', 'zz-kept second'])
    await expect.poll(() => pending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

// The same with no kept page to draw (this device kept none for the chat, or read it too late): the
// chat says its messages could not be loaded, and what waits to go stands under that all the same. It
// was drawn only by a read that succeeded.
test.skipIf(!ready)('a start with no kept page and the hub out of reach still shows what waits to go', async () => {
  const { ctx, page, owner } = await open('outbox-unkept')
  try {
    await ctx.setOffline(true)
    await write(page, 'zz-bare first')
    await write(page, 'zz-bare second')
    await expect.poll(() => sending(page)).toEqual(['zz-bare first', 'zz-bare second'])
    // The hub takes no send and gives no page of messages, and the next start finds nothing kept.
    await sends(page, (route) => route.abort('internetdisconnected'))
    let away = true
    await page.route((url) => /\/client\/channels\/[^/]+\/messages$/.test(url.pathname), (route) => (away && route.request().method() === 'GET' ? route.abort('internetdisconnected') : route.fallback()))
    await page.addInitScript(() => { indexedDB.deleteDatabase('vocorum-messages') })
    await ctx.setOffline(false)
    await page.reload()
    await page.getByRole('alert').filter({ hasText: "Couldn't load the messages." }).getByRole('button', { name: 'Retry' }).waitFor()
    await expect.poll(() => sending(page)).toEqual(['zz-bare first', 'zz-bare second'])

    // The hub is back: they go, in order, once each, and take their rows' places.
    away = false
    await page.unroute('**/client/channels/*/messages')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => onHub(owner, 'zz-bare'), { timeout: 15_000 }).toEqual(['zz-bare first', 'zz-bare second'])
    await expect.poll(() => sending(page)).toEqual([])
    expect(await shown(page, 'zz-bare')).toEqual(['zz-bare first', 'zz-bare second'])
    await expect.poll(() => pending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

// The send arrives but its answer and its live copy are lost, as when the connection drops
// right after it. A history read can still confirm the message before the first retry.
async function lose(page: Page, mark: string, via: 'retry' | 'history' | 'older' = 'retry') {
  const posts: Array<{ nonce?: string; enforce_nonce?: boolean }> = []
  await page.routeWebSocket('**/client/events', (client) => {
    const server = client.connectToServer()
    server.onMessage((raw) => { if (!String(raw).includes(mark)) client.send(raw) })
  })
  if (via === 'older') await rewriteState(page, state => ({ ...state, features: state.features.filter(f => f !== 'message-nonce') }))
  // For the transport retry and 410 cases the history replica must also lag.
  // Keep the real hub and all other messages visible, including to the second reader.
  if (via === 'retry') await page.route('**/client/channels/*/messages*', async route => {
    if (route.request().method() !== 'GET' || posts.length >= 2) return route.fallback()
    const response = await route.fetch()
    if (!response.ok()) return route.fulfill({ response })
    const data = await response.json()
    data.messages = data.messages.filter((m: { content: string }) => !m.content.includes(mark))
    await route.fulfill({ response, json: data })
  })
  await page.reload()
  await page.locator('.messages .message').first().waitFor()
  let hold = Promise.resolve()
  await sends(page, async (route) => {
    posts.push(route.request().postDataJSON())
    if (posts.length > 1) { await hold; return route.fallback() }
    await route.fetch()
    await route.abort('connectionreset')
  })
  return { posts, holdNext: (until: Promise<void>) => { hold = until } }
}

test.skipIf(!ready)('installed edits and command attempts require an exact origin and explicit review', async () => {
  const {ctx,page,owner} = await open('installed-review')
  try {
    const state = await owner.json('/client/state')
    const scope = `${state.input_guild_id}:${state.me.id}`
    const {id} = await owner.json(`/client/channels/${demo.thread.id}/messages`,{method:'POST',json:{content:'Before review'}})
    const row = page.locator(`#m-${id}`)
    const keys = await page.evaluate(({scope,id,channel}) => {
      const legacy = `outbox:edit:${scope}:${channel}:${id}`
      const pending = `outbox:command:${scope}:${channel}:9281`
      localStorage.setItem(legacy,'Recovered words')
      localStorage.setItem(pending,JSON.stringify({id:'9',name:'original',text:'/original',picked:{},files:{}}))
      localStorage.setItem(`outbox:command:1:2:${channel}:9281`,JSON.stringify({id:'9',name:'foreign',text:'/foreign',picked:{},files:{}}))
      localStorage.setItem(`outbox:command:${channel}:9281`,JSON.stringify({id:'9',name:'uncertain',text:'/uncertain',picked:{},files:{}}))
      return [legacy,pending]
    },{scope,id,channel:demo.thread.id})
    let writes = 0
    page.on('request',r => { if (r.method() === 'PATCH' || r.url().endsWith('/client/commands') && r.method() === 'POST') writes++ })
    await page.reload()
    await row.waitFor()
    await expect.poll(() => row.getByText('Review edit').count(),{timeout:3000}).toBe(1)
    expect(await page.getByRole('button',{name:/Review \//}).allTextContents()).toEqual(['Review /original'])
    await row.getByText('Review edit').click()
    const edit = row.locator('.edit-box textarea')
    expect(await edit.inputValue()).toBe('Recovered words')
    expect(writes).toBe(0)
    await edit.press('Enter')
    await row.getByText('Recovered words',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Dismiss',exact:true}).click()
    await expect.poll(() => page.evaluate(keys => keys.map(k=>localStorage.getItem(k)),keys)).toEqual([null,null])
    expect(writes).toBe(1)
  } finally { await ctx.close() }
})

test.skipIf(!ready)('late receipt during permission check cannot restore sent words or clear another recording', async () => {
  const {ctx,page,owner} = await open('receipt-overlap')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    const mark = 'zz-receipt-overlap'
    const state = await owner.json('/client/state')
    const nonce = '719102'
    const voice = `${state.bot.id}.${state.input_guild_id}:${state.me.id}:${demo.website.id}:${nonce}`
    await page.evaluate(({voice,nonce}) => new Promise<void>((resolve,reject) => {
      const open = indexedDB.open('vocorum-voice-drafts')
      open.onsuccess = () => {
        const tx = open.result.transaction('drafts','readwrite')
        tx.objectStore('drafts').put({key:voice,nonce,name:'keep.webm',blob:new Blob(['original audio']),failed:'Retry',wanted:false})
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      }
    }),{voice,nonce})
    await page.reload()
    const box = page.locator('.composer textarea')
    await box.waitFor()
    let attempts = 0, checking = false
    await sends(page,route => route.fulfill({status:++attempts === 1 ? 503 : 403,json:{error:'temporarily refused'}}))
    await page.route('**/client/state', async route => {
      if (attempts < 2) return route.fallback()
      checking = true
      await gate
      await route.fulfill({json:{...state,threads:state.threads.map((t:{id:string})=>t.id === demo.thread.id ? {...t,permissions:'0'} : t)}})
    })
    await page.evaluate(({nonce,mark,id,author}) => {
      localStorage.setItem('outbox:send:'+nonce,JSON.stringify({nonce,owner:localStorage.getItem('input:active'),author,channelId:id,content:mark}))
    },{nonce,mark,id:demo.thread.id,author:state.me.id})
    await page.reload()
    await box.fill('next draft')
    await expect.poll(()=>checking,{timeout:6000}).toBe(true)
    await owner.json(`/client/channels/${demo.thread.id}/messages`,{method:'POST',json:{content:mark,nonce,enforce_nonce:true}})
    await expect.poll(()=>pending(page)).toEqual([])
    release()
    await page.evaluate(()=>navigator.locks.request('vocorum-outbox',()=>undefined))
    expect.soft(await box.inputValue()).toBe('next draft')
    expect(await onHub(owner,mark)).toEqual([mark])
    expect(await page.evaluate(key => new Promise<string | undefined>(resolve => {
      const open = indexedDB.open('vocorum-voice-drafts')
      open.onsuccess = () => {
        const row = open.result.transaction('drafts').objectStore('drafts').get(key)
        row.onsuccess = () => resolve(row.result?.blob.text())
      }
    }),voice)).toBe('original audio')
  } finally { release(); await ctx.close() }
})

for (const allowed of [true, false]) test.skipIf(!ready)(`a reconnect refusal checks fresh permissions before ${allowed ? 'retrying once' : 'returning the words and file'}`, async () => {
  const { ctx, page, owner } = await open('reconnect-permission')
  try {
    const mark = allowed ? 'zz-still-allowed' : 'zz-access-changed'
    const box = page.locator('.composer textarea')
    const attempts: string[] = []
    let checked = false
    await rewriteState(page, state => {
      if (!allowed) for (const t of state.threads) if (t.id === demo.thread.id) t.permissions = '0'
      if (attempts.length >= 2) checked = true
      return state
    })
    await sends(page, async (route) => {
      attempts.push(route.request().postDataJSON().nonce)
      if (attempts.length === 1) return route.fulfill({ status: 503, json: { error: 'Restarting' } })
      if (attempts.length === 2 || !checked) return route.fulfill({ status: 403, json: { error: 'Permission denied' } })
      return route.fallback()
    })
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'permission.txt', mimeType: 'text/plain', buffer: Buffer.from('Only this file') })
    await write(page, mark)
    await expect.poll(() => checked, { timeout: 6500 }).toBe(true)
    if (allowed) await expect.poll(() => onHub(owner, mark)).toEqual([mark])
    else {
      await expect.poll(() => box.inputValue()).toBe(mark)
      await page.locator('.composer-box .upload-tile').waitFor()
      expect(await onHub(owner, mark)).toEqual([])
    }
    expect(attempts).toHaveLength(allowed ? 3 : 2)
    expect(new Set(attempts).size).toBe(1)
  } finally { await ctx.close() }
}, 45_000)

test.skipIf(!ready)('a refused file remains recoverable after Cancel on the guard or a permission refusal', async () => {
  const { ctx, page, owner } = await open('outbox-guard-file')
  try {
    const box = page.locator('.composer textarea'), tile = page.locator('.composer-box .upload-tile')
    let status = 409
    await sends(page, async (route) => {
      if (status === 409) return route.fulfill({ status, json: { error: 'Held', reason: 'looks_secret', spans: [{ kind: 'test', start: 0, end: 4 }] } })
      if (status === 403) return route.fulfill({ status, json: { error: 'Permission refused' } })
      return route.fallback()
    })
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'held.txt', mimeType: 'text/plain', buffer: Buffer.from('kept') })
    await write(page, 'zz-guard-file')
    await page.locator('.secret-bar').getByRole('button', { name: 'Cancel' }).click()
    expect(await tile.count()).toBe(1)
    expect(await box.inputValue()).toBe('zz-guard-file')
    status = 403
    await box.press('Enter')
    const failed = page.locator('.message.unsent', { hasText: 'zz-guard-file' })
    await failed.waitFor()
    status = 200
    await failed.getByRole('button', { name: 'Retry', exact: true }).click({ timeout: 4000 })
    await expect.poll(() => onHub(owner, 'zz-guard-file')).toEqual(['zz-guard-file'])
    expect(await tile.count()).toBe(0)
  } finally { await ctx.close() }
}, 45_000)

// "@silent " is not among the words that go: they came back without it, and sent from the box they rang after all.
for (const how of ['sent from the box again', 'sent all the same'] as const) test.skipIf(!ready)(`a send held back as a secret comes back as it was typed, and ${how} it is still silent`, async () => {
  const { ctx, page, owner } = await open(`outbox-silent-${how.length}`)
  try {
    const words = `zz-quiet-${how.length} words`
    const box = page.locator('.composer textarea'), sent: Array<{ content: string; flags?: number; secret_ok?: boolean }> = []
    let held = true
    await sends(page, async (route) => {
      sent.push(route.request().postDataJSON())
      if (held) return route.fulfill({ status: 409, json: { error: 'Held', reason: 'looks_secret', spans: [{ kind: 'test', start: 3, end: 8 }] } })
      return route.fallback()
    })
    await write(page, `@silent ${words}`)
    const bar = page.locator('.secret-bar')
    await bar.waitFor()
    expect(await box.inputValue()).toBe(`@silent ${words}`)
    if (how === 'sent all the same') {
      const all = bar.getByRole('button', { name: 'Send anyway' })
      await all.click()
      await expect.poll(() => sent.length).toBe(2)
      await bar.waitFor()
      expect(await box.inputValue(), 'held back once more').toBe(`@silent ${words}`)
      held = false
      await all.click()
    } else {
      held = false
      await bar.getByRole('button', { name: 'Cancel' }).click()
      await box.press('Enter')
    }
    await expect.poll(() => onHub(owner, words)).toEqual([words])
    expect(sent.map((x) => [x.content, x.flags])).toEqual(sent.map(() => [words, 4096]))
    await expect.poll(() => box.inputValue()).toBe('')
  } finally { await ctx.close() }
}, 45_000)

test.skipIf(!ready)('a file lost at the hub after upload is rebuilt from the pending send across reload', async () => {
  const { ctx, page, owner } = await open('outbox-file-recovery')
  try {
    const posts: Array<{ nonce: string; attachmentIds: string[]; descriptions: Record<string, string> }> = []
    let offline = true
    await sends(page, async (route) => {
      posts.push(route.request().postDataJSON())
      if (offline) return route.abort('internetdisconnected')
      return route.fallback()
    })
    const original = 'the original device bytes'
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'memo.txt', mimeType: 'text/plain', buffer: Buffer.from(original) })
    const tile = page.locator('.composer-box .upload-tile:not(.busy)')
    await tile.getByRole('button', { name: 'Modify Attachment' }).click()
    await page.getByPlaceholder('Add a description').fill('the original description')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await write(page, 'zz-file-recovered')
    await expect.poll(() => posts.length).toBeGreaterThan(0)
    const initial = posts[0]!
    const id = initial.attachmentIds[0]!
    expect(initial.descriptions[id]).toBe('the original description')
    fs.writeFileSync(path.join(t.paths.attachments, id, 'memo.txt'), '')
    // Interrupt the message after repair has already persisted the replacement upload.
    let held = true
    await sends(page, async route => {
      const body = route.request().postDataJSON()
      if (held && body.attachmentIds[0] !== id) {
        posts.push(body)
        return route.abort('internetdisconnected')
      }
      return route.fallback()
    })
    offline = false
    await page.reload()
    await expect.poll(() => posts.at(-1)?.attachmentIds[0]).not.toBe(id)
    expect(await onHub(owner, 'zz-file-recovered')).toEqual([])
    const repaired = posts.at(-1)!.attachmentIds[0]!
    await page.evaluate(() => localStorage.setItem('theme', 'dark'))
    held = false
    await page.reload()
    await expect.poll(() => onHub(owner, 'zz-file-recovered'), { timeout: 8000 }).toEqual(['zz-file-recovered'])
    const last = posts.at(-1)!, replaced = last.attachmentIds[0]!
    expect(new Set(posts.map((p) => p.nonce))).toEqual(new Set([initial.nonce]))
    expect(replaced).not.toBe(id)
    expect(replaced).toBe(repaired)
    expect(last.descriptions).toEqual({ [replaced]: 'the original description' })
    expect(fs.readFileSync(path.join(t.paths.attachments, replaced, 'memo.txt'), 'utf8')).toBe(original)
    await expect.poll(() => pending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('an answer lost on its way back: sent again with its nonce, the hub gives back the same message, one in the chat', async () => {
  const { ctx, page, owner } = await open('outbox-lost')
  try {
    const { posts } = await lose(page, 'zz-lost')
    await write(page, 'zz-lost once')
    await expect.poll(() => posts.length, { timeout: 15_000 }).toBe(2)
    await expect.poll(() => sending(page), { timeout: 15_000 }).toEqual([])
    expect(await shown(page, 'zz-lost')).toEqual(['zz-lost once'])
    // The same nonce both times, enforced: the hub made one message.
    expect(posts[0]!.nonce).toBeTruthy()
    expect(posts.map((p) => [p.nonce, p.enforce_nonce])).toEqual([[posts[0]!.nonce, true], [posts[0]!.nonce, true]])
    await page.waitForTimeout(1_500)
    expect([posts.length, await onHub(owner, 'zz-lost')]).toEqual([2, ['zz-lost once']])
    expect(await pending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a lost answer confirmed by history ends the retry even if the message is then deleted', async () => {
  const { ctx, page, owner } = await open('outbox-first-history')
  try {
    const { posts } = await lose(page, 'zz-seen', 'history')
    await write(page, 'zz-seen once')
    await expect.poll(() => onHub(owner, 'zz-seen')).toEqual(['zz-seen once'])
    await page.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await expect.poll(() => pending(page)).toEqual([])
    expect(await shown(page, 'zz-seen')).toEqual(['zz-seen once'])
    const rows = await owner.json<{ messages: Array<{ id: string; content: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)
    const id = rows.messages.find(m => m.content === 'zz-seen once')!.id
    await owner.json(`/client/channels/${demo.thread.id}/messages/${id}`, { method: 'DELETE' })
    await expect.poll(() => shown(page, 'zz-seen')).toEqual([])
    await page.waitForTimeout(1_500)
    expect([posts.length, await pending(page), await onHub(owner, 'zz-seen')]).toEqual([1, [], []])
  } finally { await ctx.close() }
}, 30_000)

test.skipIf(!ready)('a hub that keeps no nonces: after a lost answer the message is found on the hub, not sent again', async () => {
  const { ctx, page, owner } = await open('outbox-lost-older')
  try {
    const { posts } = await lose(page, 'zz-older', 'older')
    await write(page, 'zz-older once')
    await expect.poll(() => onHub(owner, 'zz-older')).toEqual(['zz-older once'])
    await expect.poll(() => sending(page), { timeout: 15_000 }).toEqual([])
    expect(await shown(page, 'zz-older')).toEqual(['zz-older once'])
    await page.waitForTimeout(1_500)
    expect([posts.length, await onHub(owner, 'zz-older')]).toEqual([1, ['zz-older once']])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('sent, its answer lost, and deleted before the retry: the hub says 410, the row goes, nothing is sent again', async () => {
  const { ctx, page, owner } = await open('outbox-gone')
  try {
    let release = () => {}
    const { posts, holdNext } = await lose(page, 'zz-gone')
    holdNext(new Promise<void>((r) => { release = r }))
    await write(page, 'zz-gone soon')
    await expect.poll(() => onHub(owner, 'zz-gone')).toEqual(['zz-gone soon'])
    const id = (await owner.json<{ messages: Array<{ id: string; content: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)).messages.find((m) => m.content === 'zz-gone soon')!.id
    await owner.json(`/client/channels/${demo.thread.id}/messages/${id}`, { method: 'DELETE' })
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    release()
    expect((await answered).status()).toBe(410)
    await expect.poll(() => sending(page)).toEqual([])
    expect(await pending(page)).toEqual([])
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
    await page.waitForTimeout(1_500)
    expect([posts.length, await onHub(owner, 'zz-gone')]).toEqual([2, []])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('retry sends only the selected unsent item after the rows reload', async () => {
  const { ctx, page, owner } = await open('retry-selection')
  try {
    let refuse = true
    await sends(page, async r => { if (refuse) await r.fulfill({ status: 500, json: { error: 'Try again' } }); else await r.fallback() })
    const failed = page.locator('.messages .message.unsent')
    for (const text of ['zz-pick-first','zz-pick-second']) {
      await write(page, text)
      await failed.filter({ hasText: text }).getByRole('button', { name: 'Retry' }).waitFor()
    }
    await page.reload()
    await expect.poll(() => failed.count()).toBe(2)
    refuse = false
    await failed.filter({ hasText: 'zz-pick-second' }).getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => onHub(owner, 'zz-pick')).toEqual(['zz-pick-second'])
    await expect.poll(() => failed.count()).toBe(1)
    expect(await failed.innerText()).toContain('zz-pick-first')
  } finally { await ctx.close() }
}, 30000)

test.skipIf(!ready)('a send the hub refuses stays, failed, with its reason: not tried again by itself, kept through a reload; Retry sends it once, Delete takes it away', async () => {
  const { ctx, page, owner } = await open('outbox-refused')
  try {
    let posts = 0, refuse = true
    // A fault on the hub: it may pass later, so Retry is offered.
    await sends(page, async (route) => { posts++; if (refuse) await route.fulfill({ status: 500, json: { error: 'The hub could not take it' } }); else await route.fallback() })
    const failed = page.locator('.messages .message.unsent')
    await write(page, 'zz-refused words')
    // (The shared error, ErrorNote: what failed; the hub's own sentence is not a cause we know (failure.ts reasonFor), so it is the note's title only.)
    await failed.locator('.send-failed .error-note-text', { hasText: 'Message not sent.' }).waitFor()
    expect(await failed.locator('.send-failed .error-note').getAttribute('title')).toBe('The hub could not take it')
    expect(await failed.locator('.markdown').innerText()).toBe('zz-refused words')
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
    await page.waitForTimeout(1_500)
    expect([posts, await onHub(owner, 'zz-refused')]).toEqual([1, []])
    // A reload finds it failed, and still does not send it.
    await page.reload()
    await failed.locator('.send-failed').waitFor()
    await page.waitForTimeout(1_000)
    expect(posts).toBe(1)
    // Retry: it goes, once.
    refuse = false
    await failed.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => onHub(owner, 'zz-refused')).toEqual(['zz-refused words'])
    await expect.poll(() => failed.count()).toBe(0)
    await expect.poll(() => pending(page)).toEqual([])
    // Delete: refused again, then taken away, from the chat and the list.
    refuse = true
    await write(page, 'zz-refused twice')
    await failed.waitFor()
    await failed.getByRole('button', { name: 'Delete' }).click()
    await expect.poll(() => failed.count()).toBe(0)
    expect(await pending(page)).toEqual([])
    expect(await onHub(owner, 'zz-refused twice')).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a refusal that stands (no permission) offers no Retry and says so, through a reload too; its line is one line at any width, the reason cut short before the actions', async () => {
  const { ctx, page } = await open('outbox-stands')
  try {
    const reason = 'You cannot send messages here because this channel is read-only for members without the Writer role, and that will not change by trying again'
    await sends(page, async (route) => route.fulfill({ status: 403, json: { error: reason } }))
    const failed = page.locator('.messages .message.unsent')
    await write(page, 'zz-never words')
    const line = failed.locator('.send-failed')
    for (const reloaded of [false, true]) {
      if (reloaded) await page.reload()
      // (No permission is a cause we know: said our way, failure.ts reasonFor.)
      await line.locator('.error-note-text', { hasText: 'Can’t be sent: You can’t post here.' }).waitFor()
      // (On a wide screen the error's own buttons; the mark is a phone's.)
      expect(await line.getByRole('button').allInnerTexts(), reloaded ? 'after a reload' : 'at once').toEqual(['Delete'])
    }
    for (const width of [1440, 900, 780]) {
      await page.setViewportSize({ width, height: 800 })
      // The error's line is one line, its buttons inside the note. (Its words are ours and short now, so there is
      // nothing to cut: the hub's long sentence is the note's title, not the line.)
      const box = await line.evaluate((el) => { const n = el.querySelector('.error-note')!.getBoundingClientRect(), a = el.querySelector('.error-note-act:last-child')!.getBoundingClientRect(), t = el.querySelector('.error-note-text') as HTMLElement; return { height: Math.round(t.getBoundingClientRect().height), actIn: a.right <= n.right + 1 && a.width > 20, cut: t.scrollWidth > t.clientWidth } })
      expect(box, `at ${width}`).toEqual({ height: 20, actIn: true, cut: false })
    }
    // The row's sheet (a right-click; the mark is a phone's) has no Retry either.
    await failed.locator('.markdown').click({ button: 'right' })
    const menu = page.locator('.sheet-layer .sheet')
    await menu.waitFor()
    expect(await menu.locator('.sheet-item').allInnerTexts()).toEqual(['Copy Text', 'Delete'])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a send held back as a likely secret is the exception: no failed row, its words go back into the box and the bar asks what to do', async () => {
  const { ctx, page } = await open('outbox-secret')
  try {
    await sends(page, async (route) => route.fulfill({ status: 409, json: { error: 'This looks like a secret', reason: 'looks_secret', spans: [{ start: 4, end: 14, kind: 'api_key' }] } }))
    await write(page, 'key zz-secret-1 here')
    await page.locator('.secret-bar').waitFor()
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('key zz-secret-1 here')
    expect(await page.locator('.messages .message.unsent').count()).toBe(0)
    expect(await pending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a phone, as Discord\'s: a failed send is the message with one red mark beside it and no line of words; a tap on the row or the mark opens the sheet, with the reason on one line', async () => {
  const owner = await pairedDevice(t.hub, 'outbox-phone')
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  try {
    const cookie = owner.cookie!, split = cookie.indexOf('=')
    await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const page = await ctx.newPage()
    await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
    await page.locator('.messages .message').first().waitFor()
    let status = 500
    await sends(page, async (route) => route.fulfill({ status, json: { error: status === 500 ? 'The hub could not take it' : 'You cannot send messages here' } }))
    await write(page, 'zz-phone refused')
    const failed = page.locator('.messages .message.unsent')
    await failed.waitFor()
    // The row: its words, dimmed (they ease there), and the mark alone at its end, inside the row and beside the words.
    await expect.poll(() => failed.locator('.markdown').evaluate((el) => getComputedStyle(el).opacity)).toBe('0.5')
    const row = await failed.evaluate((el) => {
      const r = el.getBoundingClientRect(), words = el.querySelector('.markdown')!, w = words.getBoundingClientRect(), m = el.querySelector('.send-failed-mark')!.getBoundingClientRect()
      const shown = (s: string) => [...el.querySelectorAll<HTMLElement>(s)].filter((x) => x.offsetParent !== null && x.getBoundingClientRect().width > 0).length
      return { text: shown('.send-failed-text'), acts: shown('.send-failed-act'), dim: getComputedStyle(words).opacity, tint: getComputedStyle(el).backgroundColor, markSize: [Math.round(m.width), Math.round(m.height)], markIn: m.top >= r.top && m.bottom <= r.bottom && m.right <= r.right, beside: m.left >= w.right, rowHeight: Math.round(r.height), wordsHeight: Math.round(w.height) }
    })
    expect(row).toMatchObject({ text: 0, acts: 0, dim: '0.5', tint: 'rgba(0, 0, 0, 0)', markSize: [16, 16], markIn: true, beside: true })
    // No line under the words: the row is as tall as its words need.
    expect(row.rowHeight - row.wordsHeight).toBeLessThan(40)
    // A tap on the words: Retry (this one may pass later), Copy Text, Delete; why on one line.
    await failed.locator('.markdown').tap()
    const sheet = page.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-title').innerText()).toBe('Message failed to send')
    // A hub that broke has no words for him: what failed is the title, and Retry is under it.
    expect(await sheet.locator('.sheet-sub').count()).toBe(0)
    expect(await sheet.locator('.sheet-item').allInnerTexts()).toEqual(['Retry', 'Copy Text', 'Delete'])
    await sheet.locator('.sheet-item', { hasText: 'Delete' }).tap()
    await expect.poll(() => failed.count()).toBe(0)
    // No permission: the mark opens the same sheet, which has no Retry and says it cannot be sent.
    status = 403
    await page.waitForTimeout(400)
    await write(page, 'zz-phone never')
    await failed.waitFor()
    await failed.locator('.send-failed-mark').tap()
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-title').innerText()).toBe('This message cannot be sent')
    expect(await sheet.locator('.sheet-sub').innerText()).toBe('You can’t post here.')
    expect(await sheet.locator('.sheet-sub').evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBeLessThanOrEqual(20)
    expect(await sheet.locator('.sheet-item').allInnerTexts()).toEqual(['Copy Text', 'Delete'])
    await sheet.locator('.sheet-item', { hasText: 'Delete' }).tap()
    await expect.poll(() => failed.count()).toBe(0)
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('each message has its own nonce, the same words sent twice too, and keeps it through a reload into its send', async () => {
  const { ctx, page, owner } = await open('outbox-nonces')
  try {
    await ctx.setOffline(true)
    await write(page, 'zz-twice same')
    await write(page, 'zz-twice same')
    await expect.poll(() => sending(page)).toEqual(['zz-twice same', 'zz-twice same'])
    const kept = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).sort().map((k) => JSON.parse(localStorage.getItem(k)!).nonce))
    expect(kept).toHaveLength(2)
    expect(kept[0]).not.toBe(kept[1])
    // After a reload each goes with the nonce it was given when written. Nothing leaves before
    // the reload: back online, the old page would start the first send, and the reload cut it,
    // so the new page sends it again with the same nonce (the hub keeps one message).
    const posted: string[] = []
    // For a failure's words (`held`): what the stub did with each send.
    const stub: string[] = []
    let open = false
    await sends(page, async (route) => {
      stub.push(`${String(route.request().postDataJSON().nonce).slice(-6)} ${open ? 'let through' : 'cut'}`)
      if (!open) return route.abort('internetdisconnected')
      posted.push(route.request().postDataJSON().nonce)
      await route.fallback()
    })
    await ctx.setOffline(false)
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await told(expect.poll(() => sending(page)).toEqual(['zz-twice same', 'zz-twice same']), () => held(page, owner, 'zz-twice', { kept: kept.map((nonce: string) => nonce.slice(-6)), stub }))
    open = true
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => onHub(owner, 'zz-twice'), { timeout: 15_000 }).toEqual(['zz-twice same', 'zz-twice same'])
    expect(posted).toEqual(kept)
    await expect.poll(() => sending(page)).toEqual([])
  } finally { await ctx.close() }
}, 60_000)
