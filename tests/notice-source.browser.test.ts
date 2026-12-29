// A real Notice and store in an isolated page. No hub, native bridge, push or network.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const apple = process.env['FOLD_ENGINE'] === 'webkit'
const executablePath = apple ? webkit.executablePath() : process.env['PLAYWRIGHT_CHROMIUM'] ??
  (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const check = test.runIf(Boolean(executablePath && fs.existsSync(executablePath)))
const origin = 'http://127.0.0.1:9876/'
const css = fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/56-notifications.css'), 'utf8')
let browser: Browser, script: string, p: Page
const errors: string[] = []
beforeAll(async () => {
  if (!executablePath || !fs.existsSync(executablePath)) return
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', minify: true, format: 'iife', loader: { '.css': 'empty' },
    plugins: [{ name: 'isolated-notice', setup(b) {
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
    } }],
    stdin: { loader: 'tsx', resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import { Notice, usePreviewedMessage } from './Notice.tsx'
      import { store, useStore } from './store.ts'
      const guild = { id: '11', name: 'Garden' }
      const channel = { id: '101', guild_id: guild.id, name: 'seeds', type: 0 }
      const home = { ...channel, id: '202', name: 'home' }
      const thread = { ...channel, id: '303', type: 11, parent_id: channel.id, name: 'fruit' }
      const me = { id: '1', username: 'Reader' }, author = { id: '3', username: 'Writer' }
      const state = { me, guild, guilds: [guild], bot: { id: '7' }, device: { id: '8' }, users: [me, author],
        channels: [channel, home], threads: [thread], features: [], machines: [], read: {}, commands: [], roles: [], members: [],
        notifications: { default_level: 'all', settings: {} } }
      store.data.state = state
      store.loadState = () => new Promise(() => {})
      const first = String((BigInt(Date.now()) - 1420070400000n) << 22n)
      const a = { id: first, channel_id: channel.id, author, content: 'Original text', flags: 0,
        type: 0, timestamp: new Date().toISOString(), mentions: [me], attachments: [], embeds: [] }
      const b = { ...a, channel_id: thread.id, id: String(BigInt(first) + 1n), content: 'Sibling text' }
      const dm = { id: '404', type: 1, guild_id: '@me', recipients: [author] }
      const edited = { ...a, content: 'Edited text', edited_timestamp: new Date().toISOString() }
      const opened = [], open = (c, m) => opened.push([c, m])
      const root = createRoot(document.getElementById('root'))
      let current = home.id, preview, release
      function Preview({ id }) { usePreviewedMessage(id); return null }
      function App() {
        const s = useStore(d => d.state)
        return <><Notice key={s.me.id} state={s} current={current} onOpen={open} />{preview && <Preview id={preview} />}</>
      }
      const draw = () => root.render(<App />)
      const fire = (type, data) => store.apply(type, data)
      const page = list => ({ list, loading: false, hasMore: false })
      const messages = list => store.set({ messages: { [channel.id]: page(list) } })
      const snapshot = channels => {
        store.set({ state: { ...state, channels } })
        for (const tell of store.snapshotListeners) tell()
      }
      const actions = {
        first: () => fire('MESSAGE_CREATE', a), second: () => fire('MESSAGE_CREATE', b),
        update: () => fire('MESSAGE_UPDATE', edited),
        partial: () => fire('MESSAGE_UPDATE', { id: a.id, channel_id: channel.id }),
        carrier: () => fire('MESSAGE_UPDATE', { ...edited, board_carrier: true }),
        evict: () => store.set({ messages: {} }),
        foreign: () => messages([{ ...edited, channel_id: home.id }]),
        changedAuthor: () => messages([{ ...edited, author: me }]),
        sibling: () => fire('MESSAGE_CREATE', { ...b, channel_id: channel.id }),
        dmOnly: () => store.set({ state: { ...state, channels: [dm], threads: [], guild: null, guilds: [] } }),
        dm: () => fire('MESSAGE_CREATE', { ...a, channel_id: dm.id }),
        wildcard: () => fire('ACCESS_CHANGED', {}),
        file: () => fire('MESSAGE_UPDATE', { ...edited, content: '', attachments: [{ id: '444', filename: 'sample.txt' }] }),
        delete: () => fire('MESSAGE_DELETE', a), bulk: () => fire('MESSAGE_DELETE_BULK', { channel_id: channel.id, ids: ['8', a.id] }),
        other: () => { fire('MESSAGE_UPDATE', { ...b, content: 'Unrelated' }); fire('MESSAGE_DELETE', b) },
        withdraw: () => fire('CHANNEL_DELETE', channel), restore: () => fire('CHANNEL_CREATE', channel),
        thread: () => fire('THREAD_DELETE', thread),
        resync: () => store.emit('RESYNC', {}),
        batched: () => { fire('MESSAGE_CREATE', a); fire('MESSAGE_DELETE', a) },
        swapped: () => { fire('MESSAGE_CREATE', b); document.querySelector('.notice').click() },
        during: () => { fire('MESSAGE_DELETE', a); document.querySelector('.notice').click() },
        pending: () => fire('ACCESS_CHANGED', { guild_id: guild.id }),
        elsewhere: () => fire('ACCESS_CHANGED', { guild_id: '22' }),
        denied: () => fire('CHANNEL_UPDATE', { ...channel, permissions: '0' }),
        snapshot: () => snapshot([home]), regain: () => snapshot([channel, home]),
        viewer: () => store.set({ state: { ...state, me: { ...me, id: '4' } } }),
        hold: () => { release = store.hold() }, release: () => release(),
        load: () => messages([]), replace: () => messages([edited]), gone: () => messages([]),
        reading: () => store.set({ messages: { [channel.id]: { list: [], loading: true, hasMore: true, initialPending: true } } }),
        empty: () => store.set({ messages: { [channel.id]: { ...page([]), staleFrom: '0', kept: true } } }),
        waiting: () => store.set({ messages: { [channel.id]: { ...page([]), waiting: [edited] } } }),
        preview: () => { preview = a.id; draw() },
        selected: () => { current = channel.id; draw() },
        silent: () => fire('MESSAGE_CREATE', { ...a, flags: 4096 }),
        // No render between withdrawal and a retained activation.
        late: () => { store.data.state = { ...state, channels: [home] } },
        lateDelete: () => { store.data.messages = { [channel.id]: page([]) } },
        newState: () => { store.data.state = { ...state, channels: [home] }; draw() }
      }
      window.fixture = { run: name => flushSync(actions[name]), first, second: b.id, opened }
      flushSync(draw)
    ` },
  })
  script = bundle.outputFiles[0]!.text
  browser = apple ? await webkit.launch({ executablePath }) as unknown as Browser : await chromium.launch({ executablePath })
})
afterEach(async () => {
  await p?.context().close()
  expect(errors.splice(0)).toEqual([])
})
afterAll(async () => { await browser?.close() })
type Fixture = { run: (name: string) => void; first: string; second: string; opened: string[][] }
const run = (...steps: string[]) => p.evaluate(names => {
  const f = (window as unknown as { fixture: Fixture }).fixture
  for (const step of names) f.run(step)
  return f.opened
}, steps)
async function scene(phone = false) {
  const context = await browser.newContext({ serviceWorkers: 'block', hasTouch: phone, viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 } })
  await context.routeWebSocket('**/*', socket => { errors.push('unexpected socket'); return socket.close() })
  await context.route('**/*', r => {
    const req = r.request(), url = new URL(req.url())
    if (req.url() === origin && req.method() === 'GET') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url.origin + '/' === origin && req.method() === 'GET' && url.pathname === '/client/avatars/3') return r.fulfill({ status: 404 })
    // A message that mentions him went or changed: its chat's count is asked for again.
    if (req.method() === 'GET' && url.pathname === '/client/inbox') return r.fulfill({ json: { mentions: [] } })
    errors.push(req.method() + ' ' + url.pathname)
    return r.abort()
  })
  p = await context.newPage()
  p.setDefaultTimeout(2500)
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', msg => { if (msg.text().startsWith('[events]')) errors.push(msg.text()) })
  await p.addInitScript(() => {
    Object.defineProperty(window, 'Notification', { value: class {
      static permission = 'denied'
      static requestPermission() { throw new Error('Unexpected permission prompt') }
      constructor() { throw new Error('Unexpected system notification') }
    } })
  })
  await p.goto(origin)
  await p.addStyleTag({ content: ':root { --page-inset: 16px } * { box-sizing: border-box }' + css })
  await p.addScriptTag({ content: script })
  const [first, second] = await p.evaluate(() => {
    const f = (window as unknown as { fixture: Fixture }).fixture
    return [f.first, f.second]
  })
  const card = p.locator('.notice'), text = card.locator('.notice-text')
  const show = async (...steps: string[]) => {
    await run(...steps, 'first')
    expect(await text.innerText()).toBe('Original text')
    return card.elementHandle()
  }
  return { card, text, show, first, second }
}

for (const change of ['withdraw', 'snapshot', 'pending', 'denied', 'delete', 'bulk', 'gone', 'partial', 'viewer', 'preview', 'resync', 'newState'] as const) {
  check(`banner: ${change} retires before another render or click`, async () => {
    const s = await scene()
    const old = await s.show()
    await run(change)
    expect.soft(await s.card.count()).toBe(0)
    await old.evaluate(el => (el as HTMLElement).click())
    expect(await run()).toEqual([])
    expect(await p.locator('.sheet-layer').count()).toBe(0)
  })
}
for (const change of ['update', 'replace', 'waiting', 'file'] as const) {
  check(`banner: ${change} uses current contents and the original target`, async () => {
    const s = await scene()
    const old = await s.show()
    await run(change)
    expect(await s.text.innerText()).toBe(change === 'file' ? 'Sent a file' : 'Edited text')
    expect(await old.evaluate(el => el.isConnected)).toBe(true)
    await s.card.click()
    expect(await run()).toEqual([['101', s.first]])
  })
}
// A chat is read ahead as soon as it is unread, so its page begins while the card stands.
for (const change of ['reading', 'empty'] as const) {
  check(`banner: a page on its way (${change}) says nothing of the message until it is in`, async () => {
    const s = await scene()
    const old = await s.show()
    await run(change)
    expect(await s.text.innerText()).toBe('Original text')
    await run('replace')
    expect(await s.text.innerText()).toBe('Edited text')
    expect(await old!.evaluate(el => el.isConnected)).toBe(true)
    await s.card.click()
    expect(await run()).toEqual([['101', s.first]])
  })
  check(`banner: a page on its way (${change}) that comes in without the message takes the card away`, async () => {
    const s = await scene()
    await s.show()
    await run(change, 'gone')
    expect(await s.card.count()).toBe(0)
  })
  check(`banner: a message that comes while its page is on its way (${change}) is shown`, async () => {
    const s = await scene()
    await s.show(change)
    await run('replace')
    expect(await s.text.innerText()).toBe('Edited text')
  })
}
for (const change of ['late', 'lateDelete'] as const) {
  for (const event of ['click', 'contextmenu']) {
    check(`banner: ${event} rechecks ${change} before activation`, async () => {
      const s = await scene()
      await s.show()
      await run(change)
      await s.card.dispatchEvent(event)
      expect(await run()).toEqual([])
      expect(await p.locator('.sheet-layer').count()).toBe(0)
      expect(await s.card.count()).toBe(0)
    })
  }
}
for (const change of ['withdraw', 'snapshot', 'delete', 'pending'] as const) {
  check(`banner: a held slide cannot restore ${change}`, async () => {
    const s = await scene(true)
    const old = await s.show('load')
    await run('hold', change)
    expect.soft(await s.card.count()).toBe(0)
    if (change === 'withdraw') await run('restore')
    if (change === 'snapshot') await run('regain')
    await old.evaluate(el => (el as HTMLElement).click())
    expect(await run('release')).toEqual([])
    expect(await s.card.count()).toBe(0)
  })
}
check('banner: old edits and deletes leave the replacement and its tap alone', async () => {
  const s = await scene(true)
  const old = await s.show()
  await run('second', 'update', 'bulk')
  await old.evaluate(el => (el as HTMLElement).click())
  expect(await s.text.innerText()).toBe('Sibling text')
  await s.card.tap()
  expect(await run()).toEqual([['303', s.second]])
})
for (const change of ['thread', 'withdraw', 'denied']) check(`banner: a thread loses access via ${change}`, async () => {
  const s = await scene()
  await run('second')
  expect(await s.text.innerText()).toBe('Sibling text')
  await run(change)
  expect(await s.card.count()).toBe(0)
  expect(await run()).toEqual([])
})
for (const change of ['pending', 'batched', 'during']) check(`banner: ${change} prevents stale admission or activation`, async () => {
  const s = await scene()
  if (change === 'during') await s.show()
  if (change === 'pending') await run(change, 'first')
  else await run(change)
  expect(await s.card.count()).toBe(0)
  expect(await run()).toEqual([])
})
check('banner: a retained click cannot dismiss a newer pending render', async () => {
  const s = await scene()
  await s.show()
  expect(await run('swapped')).toEqual([])
  expect(await s.text.innerText()).toBe('Sibling text')
  await s.card.click()
  expect(await run()).toEqual([['303', s.second]])
})
check('banner: a valid context menu opens notification settings without jumping', async () => {
  const s = await scene()
  await s.show()
  await s.card.dispatchEvent('contextmenu')
  await p.locator('.sheet-layer').first().waitFor({ state: 'attached' })
  expect(await s.card.count()).toBe(0)
  expect(await run()).toEqual([])
})
check('banner: another guild and unrelated message events preserve a normal click', async () => {
  const s = await scene()
  await s.show('load')
  await run('other', 'elsewhere')
  expect(await s.text.innerText()).toBe('Original text')
  await s.card.click()
  expect(await run()).toEqual([['101', s.first]])
})
for (const rule of ['silent', 'selected', 'preview']) {
  check(`banner: ${rule} suppression still admits a sibling`, async () => {
    const s = await scene()
    if (rule === 'silent') await run(rule)
    else await run(rule, 'first')
    expect(await s.card.count()).toBe(0)
    await run('second')
    expect(await s.text.innerText()).toBe('Sibling text')
    await s.card.getByRole('button', { name: 'Dismiss' }).click()
    expect(await run()).toEqual([])
  })
}
check('banner: a live edit while hovered preserves the remaining five-second budget', async () => {
  const s = await scene()
  // Keep virtual time fixed while the browser delivers each pointer transition
  // and React commits it. No extra countdown time passes during the assertions.
  const now = Date.now()
  await p.clock.install({ time: now })
  await p.clock.pauseAt(now + 2000)
  await s.show()
  await p.clock.fastForward(3100)
  await s.card.hover()
  await p.locator('.notice.paused').waitFor()
  await run('update')
  await p.clock.fastForward(6000)
  expect(await s.text.innerText()).toBe('Edited text')
  await p.mouse.move(10, 700)
  await p.locator('.notice:not(.paused)').waitFor()
  await p.clock.fastForward(400)
  expect(await s.card.count()).toBe(1)
  await p.clock.fastForward(1800)
  await s.card.waitFor({ state: 'detached' })
  expect(await s.card.count()).toBe(0)
  expect(await run()).toEqual([])
})

for (const change of ['foreign', 'changedAuthor', 'evict', 'carrier', 'wildcard']) {
  check(`banner: conceal uncertain source after ${change}`, async () => {
    const s = await scene()
    await s.show()
    await run('replace', change, 'update')
    expect(await s.card.count()).toBe(0)
    expect(await run()).toEqual([])
  })
}
check('banner: same-channel replacement survives the previous message changing and disappearing', async () => {
  const s = await scene()
  await s.show('load')
  await run('sibling', 'update', 'delete', 'preview')
  expect(await s.text.innerText()).toBe('Sibling text')
  await s.card.click()
  expect(await run()).toEqual([['101', s.second]])
})
check('banner: a direct message without a primary server is still actionable', async () => {
  const s = await scene(true)
  await run('dmOnly', 'dm', 'elsewhere')
  expect(await s.card.count()).toBe(1)
  expect(await s.text.innerText()).toBe('Original text')
  await s.card.tap()
  expect(await run()).toEqual([['404', s.first]])
})
check('banner: a loaded edit survives a slide and keeps its exact target', async () => {
  const s = await scene(true)
  await s.show('load')
  await run('hold', 'update')
  expect(await s.text.innerText()).toBe('Edited text')
  await run('release')
  await s.card.tap()
  expect(await run()).toEqual([['101', s.first]])
})
