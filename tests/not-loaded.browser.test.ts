// What could not be loaded: in an empty panel the quiet middle of the empty states with one button, among other things
// one quiet line. Neither is red, and neither is drawn twice for one cause.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, still, type Fold, type Size } from './fold-kit.ts'

let f: Fold, thread: string, file: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour lights' })
  thread = t.id
  for (let i = 0; i < 70; i++) await t.send(`Line ${i} of the log`)
  file = (await t.send({ content: 'words', files: [{ name: 'notes.md', attachment: Buffer.from('# Notes') }] })).attachments.first()!.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const middle = (p: Page, room: string, says: string) => p.locator(`${room} .not-loaded.empty`, { hasText: says }).evaluate((el, room) => {
  const a = el.getBoundingClientRect(), b = el.closest(room)!.getBoundingClientRect(), mid = (r: DOMRect, x: 'x' | 'y') => (x === 'x' ? r.x + r.width / 2 : r.y + r.height / 2)
  return { across: Math.round(Math.abs(mid(a, 'x') - mid(b, 'x'))), down: Math.round(Math.abs(mid(a, 'y') - mid(b, 'y'))), buttons: [...el.querySelectorAll('button')].map((x) => x.textContent), red: el.matches('[data-edge]') || !!el.querySelector('[data-edge], .error-note') }
}, room)

for (const [name, size, mode] of [['computer', 'desktop', {}], ['iPad', { width: 1180, height: 820 }, { ios: true, touch: true }], ['phone', 'phone', { ios: true }]] as Array<[string, Size, { ios?: boolean; touch?: boolean }]>)
  test.skipIf(!behaviour)(`${name}: a chat and a document say it in the middle of their room, older messages in one line`, async () => {
    const p = await f.page(size, {}, mode)
    try {
      let down = /\/messages(\?|$)/ as RegExp | null
      await p.route(/\/client\/|\/attachments\//, (r) => (down?.test(r.request().url()) && r.request().method() === 'GET' ? r.fulfill({ status: r.request().url().includes('/attachments/') ? 403 : 500, json: { message: 'no' } }) : r.fallback()))
      await f.go(p, `#/c/${thread}`)
      await p.getByText("Couldn't load the messages.").waitFor()
      await p.waitForTimeout(500)
      const chat = await middle(p, '.chat-history', "Couldn't load the messages.")
      expect(chat).toMatchObject({ buttons: ['Retry'], red: false })
      expect(chat.across).toBeLessThanOrEqual(6)
      expect(chat.down).toBeLessThanOrEqual(60)
      await still(p, `not-loaded-chat-${name}`)
      down = null
      await p.getByRole('button', { name: 'Retry' }).click()
      await p.locator('.message', { hasText: 'words' }).first().waitFor()
      down = /before=/
      await expect.poll(async () => { await p.locator('.chat-history').evaluate((el) => { el.scrollTop = 0 }); return p.getByText("Couldn't load earlier messages.").count() }, { timeout: 15_000 }).toBe(1)
      const line = p.locator('.history-edge .not-loaded')
      // A scroll asks once more, and the line is away for that moment.
      await expect.poll(() => line.evaluateAll((all) => all.map((el) => [el.classList.contains('line'), el.querySelector('svg') === null, el.getBoundingClientRect().height <= 48, [...el.querySelectorAll('button')].map((b) => `${b.textContent} ${!matchMedia('(pointer: coarse)').matches || b.getBoundingClientRect().height >= 44}`).join()]))).toEqual([[true, true, true, 'Retry true']])
      // The hub says no: a line that only broke goes on by itself (tests/workspace-loading.browser.test.ts).
      down = /\/attachments\//
      await p.evaluate((id) => { window.dispatchEvent(new CustomEvent('vocorum:workspace-open', { detail: { attachment: id } })) }, file)
      await p.getByText("You do not have access to this file.").waitFor()
      await p.waitForTimeout(500)
      const doc = await middle(p, '.wsp-body', "You do not have access to this file.")
      expect(doc).toMatchObject({ buttons: ['Retry'], red: false })
      expect(doc.across).toBeLessThanOrEqual(2)
      expect(doc.down).toBeLessThanOrEqual(40)
      await still(p, `not-loaded-document-${name}`)
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!behaviour)('computer: an Inbox of which nothing could be read says so once, and one Retry reads it all', async () => {
  const p = await f.page('desktop')
  try {
    let down = true
    await p.route(/\/client\/(inbox|fleet|sessions|bookmarks|reminders|requests)/, (r) => (down && r.request().method() === 'GET' ? r.fulfill({ status: 500, json: { message: 'no' } }) : r.fallback()))
    await f.go(p, `#/c/${thread}`)
    await p.getByRole('button', { name: /^Inbox/ }).first().click()
    const panel = p.locator('.inbox-panel')
    await panel.locator('.not-loaded').first().waitFor()
    await p.waitForTimeout(500)
    await still(p, 'not-loaded-inbox')
    expect(await panel.locator('.not-loaded.empty').count()).toBeLessThanOrEqual(1)
    down = false
    await panel.getByRole('button', { name: 'Retry' }).first().click()
    await panel.locator('.not-loaded').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
