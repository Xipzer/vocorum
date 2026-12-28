import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { snowflake } from '../src/config.ts'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, engine, startFold, type Fold, watchSockets } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const settle = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const marker = 'local_sample_only'
const payload = `/invite ${marker}`
const keep = 'Keep my draft\nincluding this second line.'

// Only reads of the local fixture go through. Even the positive control sends
// are intercepted; no account, microphone, agent or real delivery is involved.
async function fixture(theme: string, phone = false) {
  const p = await f.page(phone ? 'phone' : 'desktop', { theme }, { ios: phone })
  const id = f.demo.thread.id, question = snowflake(), upload = snowflake()
  const writes: string[] = [], messages: { content: string; delivery?: string }[] = []
  let leaked = false
  p.on('request', r => { if (/\/invite\b/i.test(r.postData() ?? '') || r.postData()?.includes(marker) || r.url().includes(marker)) leaked = true })
  // The page reads the state once more when the hub has said HELLO, unless the first one counted that line's words (src/held-line.ts).
  // Before it is in, it undoes what a test says of the thread.
  let line: string | undefined, counted: Record<string, number> = {}
  const again = new Set<unknown>(), read = Promise.withResolvers<void>(), whole = () => { if (line !== undefined && line in counted) read.resolve() }
  p.on('request', r => { if (line !== undefined && new URL(r.url()).pathname === '/client/state') again.add(r) })
  p.on('requestfinished', async r => {
    if (again.has(r)) return read.resolve()
    if (new URL(r.url()).pathname !== '/client/state') return
    counted = (await r.response().then(a => a?.json()).catch(() => null))?.lines ?? {}
    whole()
  })
  watchSockets(p, { sent: payload => { if (payload.includes(marker)) leaked = true }, received: frame => {
    if (!frame.startsWith('{"t":"HELLO"')) return
    line = JSON.parse(frame).d.line ?? ''
    whole()
  } })
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== f.origin) return r.abort()
    if (req.method() === 'GET' || req.method() === 'HEAD') {
      if (path === `/client/channels/${id}/messages`) {
        const response = await r.fetch(), body = await response.json()
        body.messages.push({ id: question, channel_id: id, timestamp: new Date().toISOString(), author: { id: '301', username: 'Reader' }, type: 0, content: 'Synthetic question', attachments: [], embeds: [], edited_timestamp: null, reactions: [] })
        return r.fulfill({ response, json: body })
      }
      return r.fallback()
    }
    // The perf log is telemetry too: WebKit flushes it while these run.
    if (path === '/client/read' || path === '/client/telemetry' || path === '/client/perf') return r.fulfill({ json: {} })
    // An agent is told to get ready at the first key, with no word of what is typed.
    if (path === `/client/channels/${id}/soon` && req.postData() === null) return r.fulfill({ json: {} })
    // By its bytes; by its name where WebKit gives no body for a Blob upload.
    if (path === '/client/uploads' && (req.postDataBuffer()?.equals(Buffer.from('kept bytes')) ?? req.headers()['x-filename'] === 'kept.txt')) {
      writes.push('kept file')
      return r.fulfill({ json: { id: upload, filename: 'kept.txt', size: 10, content_type: 'text/plain', url: '/kept.txt' } })
    }
    // A picked command asks for the choices of its empty option in a moment: a busy computer gets there before the paste.
    if (path.endsWith('/autocomplete') && !req.postDataJSON().options.some((o: { value: string }) => o.value)) return r.fulfill({ json: { choices: [] } })
    writes.push(path.split('/').at(-1)!)
    if (path === `/client/channels/${id}/messages`) {
      const { content, delivery, nonce } = req.postDataJSON()
      messages.push({ content, delivery })
      return r.fulfill({ json: { id: snowflake(), channel_id: id, nonce, timestamp: new Date().toISOString(), author: { id: f.owner, username: 'Writer' }, type: 0, content: 'Control', attachments: [], embeds: [], edited_timestamp: null, reactions: [] } })
    }
    return r.fulfill({ status: 403, json: { error: 'Fixture blocked this write' } })
  })
  const commands = ['invite', 'inv', 'lookup'].map((name, i) => ({ id: `${500 + i}`, name, description: 'Fixture', options: [{ name: 'note', type: 3, required: true, autocomplete: true }] }))
  await rewriteState(p, s => ({ ...s, telemetry: false, features: ['delivery', 'message-nonce'], commands, guildCommands: { [f.demo.kimaki.guildId]: commands } }))
  await f.go(p, `#/c/${id}`)
  p.setDefaultTimeout(3500)
  const field = p.locator('.composer textarea').first(), card = p.locator('.vcard[aria-label="/invite"]')
  const option = p.locator('.slash-item.vocorum .slash-name', { hasText: /^\/invite$/ })
  await field.waitFor()
  const busy = async () => {
    await p.locator(`#m-${question}`).waitFor()
    await read.promise
    await settle(p)
    f.hub.events.send('SESSION_STATE', { id, name: 'Fixture', state: 'busy', sendChoice: true, server_time_ms: Date.now() })
    await p.locator('.inline-way[data-way="queue"]:not([aria-disabled="true"])').waitFor()
  }
  const safe = async (expected: string[] = []) => {
    await settle(p)
    expect(writes).toEqual(expected)
    expect(leaked).toBe(false)
    expect(await p.evaluate(mark => [localStorage, sessionStorage].some(store => Object.values(store).some(value => String(value).includes(mark))), marker)).toBe(false)
  }
  return { p, field, card, option, busy, safe, id, messages, row: p.locator(`#m-${question}`) }
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`a literal invitation example inside a code block survives editing and reload (${theme})`, async () => {
    const { p, field, card, safe } = await fixture(theme)
    const example = 'Documentation sample:\n```text\n/invite\n```\nKeep this explanation.'
    try {
      await field.fill(example)
      await settle(p)
      await p.reload()
      await field.waitFor()
      expect(await field.inputValue()).toBe(example)
      // A real local command following a literal example is still private.
      await field.fill(`${example}\n${payload}`)
      await field.press('Enter')
      await card.getByRole('button', { name: 'Close' }).click()
      expect(await field.inputValue()).toBe(example)
      await safe()
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: held Enter cannot post an attached file or cancel the reply (${theme})`, async () => {
    const { p, field, card, safe, row } = await fixture(theme)
    try {
      await row.press('r')
      const reply = p.getByRole('button', { name: 'Cancel reply' })
      await reply.waitFor()
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'kept.txt', buffer: Buffer.from('kept bytes'), mimeType: 'text/plain' })
      await p.locator('.upload-tiles').getByText('kept.txt').first().waitFor()
      await field.fill(payload)
      await p.keyboard.down('Enter')
      await card.waitFor()
      await p.keyboard.down('Enter')
      await p.keyboard.up('Enter')
      await field.press('Enter')
      await safe(['kept file'])
      await field.press('Escape')
      await card.waitFor({ state: 'detached' })
      expect(await reply.count()).toBe(1)
      expect(await p.locator('.upload-tiles').getByText('kept.txt').count()).toBeGreaterThan(0)
      await safe(['kept file'])
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: temporary command and recovered words stay separate (${theme})`, async () => {
    const { p, field, card, safe, id } = await fixture(theme)
    try {
      await field.fill(keep)
      await field.selectText()
      await field.pressSequentially(payload)
      await p.evaluate(thread => window.dispatchEvent(new CustomEvent('vocorum:send-again', { detail: { thread, text: 'Returned words' } })), id)
      await field.press('Enter')
      await card.getByRole('button', { name: 'Close' }).click()
      expect(await field.inputValue()).toBe(`${keep}\nReturned words`)
      await safe()
      await field.fill(payload)
      await settle(p)
      await p.reload()
      await field.waitFor()
      expect(await field.inputValue()).toBe(`${keep}\nReturned words`)
      await safe()
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: cancelling the text or the picker card preserves the existing reply and words (${theme})`, async () => {
    const { p, field, card, option, safe, row } = await fixture(theme)
    try {
      await row.press('r')
      const reply = p.getByRole('button', { name: 'Cancel reply' })
      await reply.waitFor()
      await field.fill(keep)
      await field.fill(payload)
      await field.press('Escape')
      expect(await field.inputValue()).toBe(keep)
      await field.fill(payload)
      await field.fill('')
      expect(await field.inputValue()).toBe(keep)
      await field.fill('/')
      await option.click()
      await card.waitFor()
      await field.press('Enter')
      await field.press('Escape')
      await card.waitFor({ state: 'detached' })
      expect(await field.inputValue()).toBe(keep)
      expect(await reply.count()).toBe(1)
      await safe()
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: an option paste and a saved bot form cannot issue autocomplete (${theme})`, async () => {
    const { p, field, card, safe, id } = await fixture(theme)
    try {
      await field.fill('/lookup')
      await field.press('Enter')
      expect(plainText(await field.inputValue())).toBe('/lookup note: ')
      await field.fill(`/lookup note: ${payload}`)
      await p.waitForTimeout(270)
      await safe()
      await field.press('Enter')
      await card.getByRole('button', { name: 'Close' }).click()
      await p.evaluate(id => {
        const key = `outbox:command:${localStorage.getItem('input:active')}:${id}:701`
        localStorage.setItem(key, JSON.stringify({ id: '500', name: 'invite', text: '/invite note: sample', files: {}, picked: {} }))
      }, id)
      await p.reload()
      await p.getByRole('button', { name: 'Review /invite' }).click()
      await p.waitForTimeout(270)
      expect(await field.inputValue()).toBe('')
      await safe()
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: restored mixed draft cannot become a file, schedule or queued message (${theme})`, async () => {
    const { p, field, busy, safe, id, messages } = await fixture(theme)
    try {
      await p.evaluate(({ id, value }) => localStorage.setItem(`draft:${localStorage.getItem('input:active')}:${id}`, value), { id, value: `${keep}\n${payload}` })
      await p.reload()
      await field.waitFor()
      await busy()
      const restored = await field.inputValue()
      await field.fill(`${keep}\n  @silent /INVITE ${marker}`)
      await p.getByRole('button', { name: 'Add to message' }).click()
      await p.getByRole('menuitem', { name: 'Upload a file' }).waitFor()
      const exports = await p.getByRole('menuitem', { name: /Schedule Message|Upload Your Message as a File/ }).count()
      await p.keyboard.press('Escape')
      await field.press('Alt+Enter')
      await safe()
      expect(messages.length).toBe(0)
      expect(exports).toBe(0)
      expect(restored).toBe(keep)
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  // It stores the recording as a Blob in IndexedDB, which WebKit refuses in a private (test) window: a WebKit run reports this as skipped.
  test.skipIf(!behaviour || engine !== 'chromium')(`/invite: native phone Back leaves an interrupted recording and unrelated draft (${theme})`, async () => {
    const { p, field, card, safe, id } = await fixture(theme, true)
    try {
      await p.evaluate(id => new Promise<void>((resolve, reject) => {
        const db = indexedDB.open('vocorum-voice-drafts')
        db.onerror = () => reject(db.error)
        db.onsuccess = () => {
          const tx = db.result.transaction('drafts', 'readwrite')
          const key = `${localStorage.getItem('input:active')}:${id}`
          tx.objectStore('drafts').put({ key, blob: new Blob(['unsent'], { type: 'audio/webm' }), name: 'voice-message.webm', reason: 'Interrupted' })
          tx.oncomplete = () => { db.result.close(); resolve() }
        }
      }), id)
      await p.reload()
      const audio = p.getByRole('group', { name: 'Voice recording' })
      await audio.getByRole('button', { name: 'Retry' }).waitFor()
      await p.evaluate(() => history.pushState(history.state, '', location.href))
      await field.fill(keep)
      await field.fill(payload)
      await p.getByRole('button', { name: 'Send', exact: true }).tap()
      await card.waitFor()
      await p.evaluate(() => history.back())
      await card.waitFor({ state: 'detached' })
      expect(await field.inputValue()).toBe(keep)
      expect(await audio.getByRole('button', { name: 'Retry' }).count()).toBe(1)
      await safe()
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: a bot with the same name or a shorter prefix cannot complete the local text (${theme})`, async () => {
    const { p, field, card, safe } = await fixture(theme)
    try {
      await field.fill('/inv')
      const names = p.locator('.slash-item:not(.vocorum) .slash-name')
      await names.filter({ hasText: /^\/inv$/ }).click()
      await field.fill(`/invite note: ${marker}`)
      // Wait past the bot autocomplete debounce, then try the local command.
      await p.waitForTimeout(270)
      await field.press('Enter')
      await safe()
      await card.getByRole('button', { name: 'Close' }).click()
      await field.fill('/')
      await names.filter({ hasText: /^\/lookup$/ }).waitFor()
      expect(await names.filter({ hasText: /^\/invite$/ }).count()).toBe(0)
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour)(`/invite: each delivery stays local, then Interrupt, Queue and Fork still work (${theme})`, async () => {
    const { p, field, card, busy, safe, messages } = await fixture(theme)
    try {
      await busy()
      for (const key of ['Enter', 'Alt+Enter', 'Control+Shift+Enter']) {
        await field.fill(payload)
        await field.press(key)
        await settle(p)
        expect({ key, local: await card.count(), busy: await p.locator('.inline-way[data-way="queue"]').count(), cleared: (await field.inputValue()) === '' }).toEqual({ key, local: 1, busy: 1, cleared: true })
        await card.getByRole('button', { name: 'Close' }).click()
      }
      await safe()
      for (const way of ['interrupt', 'queue', 'fork']) {
        await field.fill(`Ordinary ${way}`)
        const posted = p.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/messages'))
        await p.locator(`.inline-way[data-way="${way}"]`).click()
        await posted
      }
      expect(messages.map(m => [m.content, m.delivery])).toEqual([['Ordinary interrupt', undefined], ['Ordinary queue', 'queue'], ['Ordinary fork', 'fork']])
      await safe(['messages', 'messages', 'messages'])
    } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  }, 25_000)
}
