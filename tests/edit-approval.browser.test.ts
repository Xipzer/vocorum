// Mount the actual message row, editor, draft and SecretGuard. Only synthetic words reach
// the in-memory sinks. Nothing is served, recorded or written to a real account.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import type { EditProposal } from '../web/src/outbox.ts'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const first = 'Pick marble', second = 'Pick cobalt', named = 'Pick [secret: SAMPLE]'
const stamp = '2026-11-01T10:01:00.000Z', later = '2026-11-01T10:02:00.000Z'
const plain = (content: string, edited_timestamp = stamp) => ({ content, edited_timestamp })
const approved = (content: string, revision = stamp) => ({ ...plain(content, revision), secret_ok: true })
let browser: Browser, context: BrowserContext, script: string, errors: string[]

beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  // Keep MessageItem private: add just the fixture host in memory, with no production exports.
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', outdir: 'fixture', minify: true,
    plugins: [{ name: 'no-pdf', setup(b) { b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' })) } }],
    stdin: { resolveDir, loader: 'tsx', contents: fs.readFileSync(path.join(resolveDir, 'Chat.tsx'), 'utf8') + `
      import { createRoot } from 'react-dom/client'
      import { bindInput } from './input-owner.ts'
      import { receiveQueue } from './queue.ts'
      const permissions = '1099511627775', guild = { id: '11', name: 'Example', permissions }
      const room = { id: '70', name: 'Notes', guild_id: guild.id, type: 0, permissions }
      const thread = { ...room, id: '71', type: 11, parent_id: room.id, thread_metadata: { archived: false } }
      const me = { id: '31', username: 'Writer' }
      const state = { guild, me, bot: { id: '12' }, device: { id: 'fixture' }, users: [me], guilds: [guild], roles: [],
        members: [], machines: ['Fixture'], channels: [room], threads: [thread], features: ['delivery'], commands: [], read: {} }
      bindInput(state)
      store.data.state = state
      let row = { id: '81', author: me, channel_id: thread.id, type: 0, content: 'Original', timestamp: '2026-11-01T10:00:00.000Z',
        edited_timestamp: '${stamp}', attachments: [], embeds: [], mentions: [] }
      const draft = editDraft(thread.id, row.id), patches = [], moves = [], notices = []
      const vault = Promise.withResolvers(), release = Promise.withResolvers(), answer = Promise.withResolvers()
      api.addSecret = body => { moves.push(body); return vault.promise }
      let queue, tick = 0, delayed = false
      const report = (queuedAt = 100) => {
        queue = { channel_id: thread.id, items: [{ id: 'slot', messageId: row.id, queuedAt }], total: 1,
          vouched: true, revision: String(++tick), reportedAt: 1000 + tick }
        receiveQueue(queue)
      }
      window.fetch = async (url, req) => {
        if (url === '/client/threads/71/queue') return Response.json(queue)
        if (url !== '/client/channels/71/messages/81' || req.method !== 'PATCH') throw Error('Unexpected request')
        const body = JSON.parse(req.body)
        patches.push(body)
        if (delayed) await answer.promise
        if (!body.secret_ok) return Response.json({ reason: 'looks_secret', spans: [{ start: 5, end: 11, kind: 'sample' }] }, { status: 409 })
        return Response.json({ ...row, content: body.content, edited_timestamp: '2026-11-01T10:03:00.000Z' })
      }
      const root = createRoot(document.querySelector('main'))
      function Host({ message }) {
        return <MessageItem message={message} channelId={thread.id} facts={useRowFacts(thread.id)} ctx={{}}
          compact current onError={e => notices.push(e)} />
      }
      const render = changes => {
        row = { ...row, ...changes }
        store.data.messages[thread.id] = { list: [row], hasMore: false, loading: false }
        root.render(<Host message={row} />)
      }
      window.fixture = { report, render, unmount: () => root.unmount(), finish: () => vault.resolve({}),
        delay: () => { delayed = true }, answer: answer.resolve, switchAccount: () => bindInput({ ...state, me: { id: '32' } }),
        lock: () => new Promise(ready => navigator.locks.request(Object.keys(localStorage).find(k => k.startsWith('outbox:edit:')),
          () => { ready(); return release.promise })), unlock: release.resolve,
        read: () => ({ patches, moves, notices, saved: draft.read(), typing: draft.unfinished(),
          words: document.querySelector('.edit-box textarea')?.value, warning: !!document.querySelector('.secret-bar') }) }
      render({})
    `,
  } })
  script = bundle.outputFiles.find(o => o.path.endsWith('.js'))!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })
beforeEach(async () => {
  errors = []
  context = await browser.newContext({ serviceWorkers: 'block' })
  await context.routeWebSocket('**/*', ws => ws.close())
  await context.route('**/*', r => r.request().url() === 'http://127.0.0.1:9876/'
    ? r.fulfill({ contentType: 'text/html', body: '<main></main>' }) : r.abort())
})
afterEach(async () => { await context?.close(); expect(errors).toEqual([]) })

const read = (page: Page) => page.evaluate<{ saved: EditProposal | null; typing: EditProposal | null; moves: unknown[]; patches: unknown[] }>('fixture.read()')
const box = (page: Page) => page.locator('.edit-box textarea')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function open(queued = false) {
  const page = await context.newPage()
  page.setDefaultTimeout(2500)
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('http://127.0.0.1:9876/')
  await page.addScriptTag({ content: script })
  if (queued) await page.evaluate('fixture.report()')
  await page.getByRole('article').press('e')
  await box(page).waitFor()
  return page
}
async function warn(page: Page, words = first) {
  const count = (await read(page)).patches.length
  await box(page).fill(words)
  await box(page).press('Enter')
  await page.waitForFunction(`fixture.read().patches.length > ${count}`)
  await button(page, 'Save anyway').waitFor()
}
async function move(page: Page) {
  await button(page, 'Move to vault').click()
  await button(page, 'Save to vault and edit').click()
  expect((await read(page)).moves).toEqual([{ name: 'SAMPLE', value: 'marble', machines: ['Fixture'] }])
}
async function settle(page: Page) {
  // Let the callback, browser draft lock and React commit finish even when no PATCH is expected.
  await page.evaluate(async () => {
    const key = Object.keys(localStorage).find(k => k.startsWith('outbox:edit:'))
    if (key) await navigator.locks.request(key, () => {})
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
}

check('Save anyway cannot approve different words', async () => {
  const p = await open()
  await warn(p)
  await box(p).fill(second)
  const stale = button(p, 'Save anyway')
  if (await stale.isVisible()) await stale.click()
  await settle(p)
  expect(await read(p)).toMatchObject({ patches: [plain(first)], words: second, warning: false, typing: { text: second } })
  await button(p, 'save').click()
  await button(p, 'Save anyway').click()
  await box(p).waitFor({ state: 'detached' })
  expect((await read(p)).patches).toEqual([plain(first), plain(second), approved(second)])
})

for (const how of ['anyway', 'vault'] as const) check(`unchanged approval: ${how}`, async () => {
  const p = await open()
  await warn(p)
  if (how === 'vault') { await move(p); await p.evaluate('fixture.finish()') }
  else await button(p, 'Save anyway').click()
  await box(p).waitFor({ state: 'detached' })
  expect(await read(p)).toMatchObject({ patches: [plain(first), approved(how === 'vault' ? named : first)], saved: null, typing: null })
})

check('IME input revokes approval; composing Enter and Escape still belong to the IME', async () => {
  const p = await open()
  await warn(p)
  await box(p).focus()
  const cdp = await context.newCDPSession(p)
  await cdp.send('Input.imeSetComposition', { text: '山', selectionStart: 1, selectionEnd: 1 })
  for (const key of ['Enter', 'Escape']) await box(p).dispatchEvent('keydown', { key, isComposing: true })
  await cdp.send('Input.insertText', { text: '山' })
  await settle(p)
  expect(await read(p)).toMatchObject({ words: first + '山', typing: { text: first + '山' }, patches: [plain(first)], warning: false })
})

check('Cancel on warning retains reviewable words without an approval', async () => {
  const p = await open()
  await warn(p)
  await p.locator('.secret-bar button', { hasText: 'Cancel' }).click()
  expect(await read(p)).toMatchObject({ saved: { text: first, stamp }, typing: null, words: first, warning: false })
  const review = await open()
  expect(await read(review)).toMatchObject({ words: first, patches: [], warning: false })
  await box(review).press('Escape')
  await box(review).waitFor({ state: 'detached' })
  expect(await read(review)).toMatchObject({ saved: null, typing: null, patches: [] })
})

for (const change of ['typing', 'away and back', 'composition start', 'unmount', 'queue replacement', 'revision', 'cancel and reopen'] as const) {
  check(`late vault completion after ${change}`, async () => {
    const p = await open(change === 'queue replacement')
    await warn(p)
    await move(p)
    const { saved } = await read(p)
    if (change === 'queue replacement') {
      expect(saved?.queueItem).toBe(JSON.stringify(['slot', 100]))
      await p.evaluate('fixture.report(101)')
      await p.getByText(/no longer available to edit/).waitFor()
    } else if (change === 'revision') {
      await p.evaluate(`fixture.render({ edited_timestamp: '${later}' })`)
      await button(p, 'Keep my correction').click()
    } else if (change === 'composition start') await box(p).dispatchEvent('compositionstart')
    else if (change === 'unmount') await p.evaluate('fixture.unmount()')
    else if (change === 'cancel and reopen') {
      await box(p).press('Escape')
      await box(p).waitFor({ state: 'detached' })
      await p.getByRole('article').press('e')
      await box(p).fill(second)
    } else {
      await box(p).fill(second)
      if (change === 'away and back') await box(p).fill(first)
    }
    const before = await read(p)
    await p.evaluate('fixture.finish()')
    await settle(p)
    expect(await read(p)).toEqual({ ...before, warning: false, patches: [plain(first)], notices: [] })
    if (change === 'revision') {
      await box(p).press('Enter')
      await button(p, 'Save anyway').click()
      await box(p).waitFor({ state: 'detached' })
      expect((await read(p)).patches).toEqual([plain(first), plain(first, later), approved(first, later)])
    }
  })
}

check('a newer warning owns its own approval while the previous vault reply is pending', async () => {
  const p = await open()
  await warn(p)
  await move(p)
  await warn(p, second)
  const saved = (await read(p)).saved
  await p.evaluate('fixture.finish()')
  await settle(p)
  expect(await read(p)).toMatchObject({ words: second, warning: true, patches: [plain(first), plain(second)], saved, notices: [] })
  await button(p, 'Save anyway').click()
  await box(p).waitFor({ state: 'detached' })
  expect((await read(p)).patches).toEqual([plain(first), plain(second), approved(second)])
})

check('the same queue item stays editable after another report', async () => {
  const p = await open(true)
  await warn(p)
  expect((await read(p)).saved?.queueItem).toBe(JSON.stringify(['slot', 100]))
  await move(p)
  await p.evaluate('fixture.report(); fixture.finish()')
  await box(p).waitFor({ state: 'detached' })
  expect(await read(p)).toMatchObject({ patches: [plain(first), approved(named)], saved: null, typing: null })
})

check('a different window owns its replacement proposal even at the same revision', async () => {
  const p = await open()
  await warn(p)
  await move(p)
  const other = await open()
  await warn(other, second)
  const { saved } = await read(other)
  expect(saved).toMatchObject({ text: second, stamp })
  await p.evaluate('fixture.finish()')
  await settle(p)
  expect(await read(p)).toMatchObject({ saved, words: first, patches: [plain(first)] })
  expect(await read(other)).toMatchObject({ saved, words: second, warning: true, patches: [plain(second)] })
})

check('cancelling under a draft lock cannot erase subsequent typing', async () => {
  const p = await open()
  await warn(p)
  await move(p)
  await p.evaluate('fixture.lock()')
  await box(p).press('Escape')
  await box(p).fill(second)
  await p.evaluate('fixture.finish(); fixture.unlock()')
  await settle(p)
  expect(await read(p)).toMatchObject({ saved: null, typing: { text: second }, words: second, warning: false, patches: [plain(first)], notices: [] })
})

check('a warning arriving after the reviewed revision changed grants no approval', async () => {
  const p = await open()
  await p.evaluate('fixture.delay()')
  await box(p).fill(first)
  await box(p).press('Enter')
  await p.waitForFunction('fixture.read().patches.length === 1')
  await p.evaluate(`fixture.render({ edited_timestamp: '${later}' })`)
  await button(p, 'Keep my correction').waitFor()
  await p.evaluate('fixture.answer()')
  await p.waitForFunction(`!document.querySelector('.edit-box textarea').readOnly`)
  expect(await read(p)).toMatchObject({ saved: { text: first, stamp }, words: first, warning: false, patches: [plain(first)] })
})

check('a window retired by another account cannot replace the correction on vault completion', async () => {
  const p = await open()
  await warn(p)
  await move(p)
  const { saved } = await read(p)
  const other = await open()
  await other.evaluate('fixture.switchAccount()')
  // Another window's storage write reaches this one asynchronously. Until it has, this window is
  // still the owner and may finish its own move; the case starts once it has seen the new account.
  await p.waitForFunction(() => localStorage.getItem('input:active')?.endsWith(':32'))
  await p.evaluate('fixture.finish()')
  await settle(p)
  expect(await read(p)).toMatchObject({ saved, words: first, patches: [plain(first)] })
})
