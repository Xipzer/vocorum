// On an iPhone the page moves to a new build as he leaves the app (web/src/fresh.ts), and iOS stops the page's storage soon
// after: what he left there comes along, and what the hub has anyway does not hold the move up.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFresh, type Fresh } from './fresh-kit.ts'

let fresh: Fresh
beforeAll(async () => { if (ready) fresh = await startFresh() }, 90_000)
afterAll(async () => { await fresh?.stop() })

/** From `stand()` on, a write to one of the databases that `only` names is never said to have ended, until `goOn()`. */
const storageStands = (page: Page, only: string) => page.addInitScript((only) => {
  const begin = IDBDatabase.prototype.transaction, named = new RegExp(only), late: Array<() => void> = []
  let stands = false
  Object.assign(window, { stand: () => { stands = true }, goOn: () => { stands = false; for (const tell of late.splice(0)) tell() }, written: 0 })
  IDBDatabase.prototype.transaction = function (...args) {
    const tx = begin.apply(this, args)
    if (!stands || tx.mode === 'readonly' || !named.test(this.name)) return tx
    ;(window as unknown as { written: number }).written++
    const ended = new Promise<void>((done) => EventTarget.prototype.addEventListener.call(tx, 'complete', () => { late.push(done); if (!stands) late.splice(0).forEach((tell) => tell()) }))
    tx.addEventListener = (type: string, heard: unknown) => void ended.then(() => { if (type === 'complete') (heard as (e: Event) => void)(new Event(type)) })
    Object.defineProperty(tx, 'oncomplete', { set: (heard: (e: Event) => void) => void ended.then(() => heard?.(new Event('complete'))) })
    return tx
  }
}, only)
const on = (page: Page, what: 'stand' | 'goOn') => page.evaluate((what) => (window as unknown as Record<string, () => void>)[what]!(), what)
const box = '.composer textarea'
const IPHONE = ['resumed', 'trial-in-front']

test.skipIf(!ready)('what the hub has too does not hold the move up, though its storage stands still', async () => {
  const app = await fresh.inApp('leaves-copies', IPHONE, { seq: 0 })
  const { page } = app
  try {
    await storageStands(page, 'messages|start|screens|faces|pages|previews')
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await on(page, 'stand')
    await app.fetched(8)
    const loads = app.loads()
    // The chat he just opened and the lists are kept as he leaves.
    expect(await page.evaluate(() => {
      const w = window as unknown as { hideApp: (on: boolean) => void; written: number }
      w.hideApp(true)
      return new Promise((done) => setTimeout(() => done(w.written > 0), 10))
    })).toBe(true)
    await expect.poll(() => app.loads(), { timeout: 5_000 }).toBe(loads + 1)
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('what is only on this device is there before the page moves, however long that takes', async () => {
  const app = await fresh.inApp('leaves-own', IPHONE, { seq: 0 })
  const { page } = app
  try {
    await storageStands(page, 'just-sent|voice')
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await app.fetched(8)
    await page.locator(box).fill('Sent as he leaves')
    await on(page, 'stand')
    const loads = app.loads()
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('.composer .send')!.click()
      ;(window as unknown as { hideApp: (on: boolean) => void }).hideApp(true)
    })
    await page.waitForTimeout(1_500)
    expect([await page.evaluate(() => (window as unknown as { written: number }).written > 0), app.loads()]).toEqual([true, loads])
    await on(page, 'goOn')
    await expect.poll(() => app.loads(), { timeout: 5_000 }).toBe(loads + 1)
    await app.hidden(false)
    await page.locator('.messages .message.you', { hasText: 'Sent as he leaves' }).waitFor()
    // Once, on the page and on the hub.
    await page.waitForTimeout(1_000)
    expect(await page.locator('.messages .message.you', { hasText: 'Sent as he leaves' }).count()).toBe(1)
    const there = await fresh.demo.thread.messages.fetch({ limit: 30 })
    expect(there.filter((m) => m.content === 'Sent as he leaves').size).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)

/** From `stand()` on, what is begun there gets nowhere, and is undone at `goOn()`: iOS stops the storage as he leaves. */
const storageUndone = (page: Page, only: string) => page.addInitScript((only) => {
  const begin = IDBDatabase.prototype.transaction, named = new RegExp(only), undo: Array<() => void> = []
  let stopped = false
  const w = Object.assign(window as unknown as { undone: number }, { undone: 0, stand: () => { stopped = true }, goOn: () => { stopped = false; for (const one of undo.splice(0)) one() } })
  IDBDatabase.prototype.transaction = function (...args) {
    const tx = begin.apply(this, args)
    if (!stopped || tx.mode === 'readonly' || !named.test(this.name)) return tx
    w.undone++
    const told = new Promise<void>((done) => undo.push(done)), error = new DOMException('The storage was stopped', 'UnknownError')
    tx.addEventListener = (type: string, heard: unknown) => void told.then(() => { if (type === 'abort') (heard as (e: Event) => void)(new Event(type)) })
    Object.defineProperties(tx, { error: { value: error }, oncomplete: { set: () => {} }, onabort: { set: (heard: (e: Event) => void) => void told.then(() => heard?.(new Event('abort'))) } })
    setTimeout(() => { try { tx.abort() } catch { /* it had nothing to do */ } }, 0)
    return tx
  }
}, only)

// In any app, also one whose page moves only at the return. The test's WebKit records no sound.
for (const what of ['file', 'voice note'] as const) test.skipIf(!ready || (what === 'voice note' && process.env['FOLD_ENGINE'] === 'webkit'))(`a ${what} whose saving was stopped as he left is saved at his return, before the page moves`, async () => {
  const app = await fresh.inApp(`leaves-undone-${what[0]}`, ['resumed'], { seq: 0 })
  const { page } = app
  try {
    await storageUndone(page, 'voice')
    await page.addInitScript(() => {
      MediaDevices.prototype.getUserMedia = async () => {
        const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination()
        o.connect(d)
        o.start()
        await a.resume()
        return d.stream
      }
    })
    await page.reload()
    await page.locator('.messages .message').first().waitFor()
    await page.waitForTimeout(500)
    if (what === 'file') {
      await on(page, 'stand')
      await page.locator('.composer input[type="file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
      await app.hidden(true)
    } else {
      await page.getByRole('button', { name: 'Record a voice message' }).click()
      await page.locator('.recording-label').waitFor()
      await page.waitForTimeout(2_000)
      // The hub cannot be had: it is on this device alone.
      for (const to of ['uploads/**', 'channels/*/messages/when-uploaded', 'channels/*/messages']) await page.route(`**/client/${to}`, (r) => (r.request().method() === 'GET' ? r.fallback() : r.abort()))
      await page.evaluate(() => {
        const w = window as unknown as { stand: () => void; hideApp: (on: boolean) => void }
        w.stand()
        document.querySelector<HTMLButtonElement>('.composer .send')!.click()
        setTimeout(() => w.hideApp(true), 60)
      })
    }
    await app.fetched(8)
    await page.waitForTimeout(1_500)
    expect(await page.evaluate(() => (window as unknown as { undone: number }).undone)).toBeGreaterThan(0)
    const loads = app.loads()
    await app.hidden(false)
    await page.evaluate(() => { window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 60_000 } })) })
    await page.waitForTimeout(400)
    if (app.loads() === loads) await on(page, 'goOn')
    await expect.poll(() => app.loads(), { timeout: 5_000 }).toBe(loads + 1)
    await (what === 'file' ? page.getByText('notes.txt') : page.locator('.message.waiting, .message.unsent, .voice-recovery')).first().waitFor({ timeout: 10_000 })
  } finally { await app.ctx.close() }
}, 60_000)

for (const { said, writes } of [{ said: 'written on in the box', writes: true }, { said: 'with the keyboard put away', writes: false }]) {
  test.skipIf(!ready)(`the last letters he typed are there after he left, ${said}, while an agent writes all the time`, async () => {
    const app = await fresh.inApp(`leaves-draft-${writes}`, IPHONE)
    const { page } = app
    let talks = true
    const agent = (async () => { for (let n = 0; talks; n++) { await fresh.demo.thread.send(`Line ${n} of its work`); await new Promise((done) => setTimeout(done, 60)) } })()
    try {
      await page.locator(box).pressSequentially('half a thou')
      await page.evaluate((writes) => {
        const el = document.querySelector<HTMLTextAreaElement>('.composer textarea')!
        document.execCommand('insertText', false, 'ght')
        if (!writes) el.blur()
        ;(window as unknown as { hideApp: (on: boolean) => void }).hideApp(true)
      }, writes)
      // What he writes at the moment stays under his fingers; otherwise the next page is there before he is back.
      if (writes) await page.waitForTimeout(1_500)
      else await expect.poll(() => app.loads(), { timeout: 5_000 }).toBe(1)
      expect(app.loads()).toBe(writes ? 0 : 1)
      await app.hidden(false)
      await page.locator(box).waitFor()
      await expect.poll(() => page.locator(box).inputValue()).toBe('half a thought')
    } finally { talks = false; await agent.catch(() => {}); await app.ctx.close() }
  }, 60_000)
}
