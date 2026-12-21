// The same chat open in two windows of the app: neither may drop what is waiting in the other's message box.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea')
const tile = (p: Page, name: string) => p.locator(`li.upload-tile[aria-label="${name}"]`)
const attach = async (p: Page, name: string) => {
  await p.locator('.composer input[type=file]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })
  await tile(p, name).first().waitFor()
}
const kept = (p: Page) => p.evaluate(() => new Promise<string[]>((ok, no) => {
  const open = indexedDB.open('vocorum-voice-drafts')
  open.onerror = () => no(open.error)
  open.onsuccess = () => {
    const all = open.result.transaction('files').objectStore('files').getAll()
    all.onsuccess = () => { open.result.close(); ok((all.result as Array<{ key: string; files: Array<{ name: string; attachment?: unknown }> }>).filter(d => d.key.startsWith('draft:')).flatMap(d => d.files.filter(f => f.attachment).map(f => f.name)).sort()) }
  }
}))
const hub = (p: Page, channel: string, mark: string) => p.evaluate(async ([channel, mark]) =>
  ((await (await fetch(`/client/channels/${channel}/messages?limit=50`)).json()) as { messages: Array<{ content: string; attachments: Array<{ filename: string }> }> }).messages
    .filter(m => m.content.includes(mark!)).map(m => [m.content, ...m.attachments.map(a => a.filename)]), [channel!, mark!])
async function pair() {
  const a = await f.page('desktop'), site = f.demo.website.id
  await f.go(a, `#/c/${site}`)
  const b = await a.context().newPage()
  await b.goto(a.url())
  await box(b).waitFor()
  return { a, b, site }
}

test.skipIf(!behaviour)('words typed in one window show in the other, and nothing is typed over them or sent past them unseen', async () => {
  const { a, b, site } = await pair()
  try {
    await box(a).pressSequentially('zz-words begun here')
    await expect.poll(() => box(b).inputValue()).toBe('zz-words begun here')
    await box(b).press('End')
    await box(b).pressSequentially(', ended there')
    await expect.poll(() => box(a).inputValue()).toBe('zz-words begun here, ended there')
    await a.reload()
    await expect.poll(() => box(a).inputValue()).toBe('zz-words begun here, ended there')
    await box(b).press('Enter')
    await expect.poll(() => box(a).inputValue()).toBe('')
    await box(a).press('Enter')
    await expect.poll(() => hub(a, site, 'zz-words')).toEqual([['zz-words begun here, ended there']])
    await a.reload()
    await box(a).waitFor()
    expect(await box(a).inputValue()).toBe('')
  } finally { await a.context().close() }
}, 60_000)

test.skipIf(!behaviour)('fast typing in one window is never set back by the other', async () => {
  const { a, b } = await pair()
  try {
    const words = 'zz-fast ' + 'abcdefghij '.repeat(12)
    await box(b).fill('zz-')
    await expect.poll(() => box(a).inputValue()).toBe('zz-')
    await box(a).press('End')
    await box(a).pressSequentially(words.slice(3))
    expect(await box(a).inputValue()).toBe(words)
    await expect.poll(() => box(b).inputValue()).toBe(words)
    await a.waitForTimeout(300)
    expect(await box(a).inputValue()).toBe(words)
    await box(a).fill('')
    await expect.poll(() => box(b).inputValue()).toBe('')
  } finally { await a.context().close() }
}, 60_000)

test.skipIf(!behaviour)('words being composed are not replaced under the keyboard', async () => {
  const { a, b } = await pair()
  try {
    await box(a).evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    })
    await box(b).fill('zz-other window')
    await a.waitForTimeout(300)
    expect(await box(a).inputValue()).toBe('')
  } finally { await a.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a file waiting in one window outlives what the other adds and sends', async () => {
  const { a, b, site } = await pair()
  try {
    await attach(a, 'first.txt')
    await expect.poll(() => kept(a)).toEqual(['first.txt'])
    await attach(b, 'second.txt')
    await expect.poll(() => kept(a)).toEqual(['first.txt', 'second.txt'])
    await box(b).fill('zz-file two')
    await box(b).press('Enter')
    await expect.poll(() => hub(a, site, 'zz-file two')).toEqual([['zz-file two', 'second.txt']])
    await expect.poll(() => kept(a)).toEqual(['first.txt'])
    await a.reload()
    await tile(a, 'first.txt').first().waitFor()
    expect(await tile(a, 'second.txt').count()).toBe(0)
  } finally { await a.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a file both windows show goes from both when one sends it, and goes once', async () => {
  const { a, b, site } = await pair()
  try {
    await attach(a, 'both.txt')
    await expect.poll(() => kept(a)).toEqual(['both.txt'])
    await b.reload()
    await tile(b, 'both.txt').first().waitFor()
    await box(a).fill('zz-both')
    await box(a).press('Enter')
    await expect.poll(() => hub(a, site, 'zz-both')).toEqual([['zz-both', 'both.txt']])
    await expect.poll(() => tile(b, 'both.txt').count()).toBe(0)
    await attach(b, 'later.txt')
    await expect.poll(() => kept(b)).toEqual(['later.txt'])
  } finally { await a.context().close() }
}, 60_000)
