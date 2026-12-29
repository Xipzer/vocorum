// He writes in a chat without a connection, and the chat is deleted meanwhile. Its row and its message box went with it: what he
// wrote was nowhere to be seen, with a file not even said to be unsent. It goes into the box of the chat he is taken to from there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, shots, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (ready && behaviour) f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = (p: Page) => p.evaluate(() => /^#\/c\/(\d+)/.exec(location.hash)?.[1])
const box = (p: Page) => p.locator('.composer textarea').first()
const write = async (p: Page, words: string) => {
  await box(p).fill(words)
  if ((p.viewportSize()?.width ?? 0) > 1000) await box(p).press('Enter')
  else await p.getByRole('button', { name: 'Send', exact: true }).first().click()
  await p.locator('.message', { hasText: words }).last().waitFor()
}
/** A chat of his own to be deleted, a page in it without the hub, and that page. */
async function cut(size: 'phone' | 'desktop', chat: { id: string }) {
  const p = await f.page(size, {}, size === 'phone' ? { touch: true } : undefined), gap = await hubGap(f, p), posts: string[] = []
  await f.go(p, `#/c/${chat.id}`)
  await box(p).waitFor()
  await gap.away()
  p.on('response', (r) => { if (r.request().method() === 'POST' && /\/messages(\/when-uploaded)?$/.test(r.url()) && r.ok()) posts.push(r.url()) })
  return { p, gap, posts }
}

for (const [size, stays] of [['phone', true], ['phone', false], ['desktop', false]] as const) test.skipIf(!behaviour)(`${size}, ${stays ? 'he stays in the thread' : 'he has gone on to another chat'}: his messages are in the box of its channel, in their order, and it says so`, async () => {
  const { website, kimaki } = f.demo, thread = await website.threads.create({ name: `Old plans ${size} ${stays}` })
  await thread.send('Ready to look at.')
  const { p, gap, posts } = await cut(size, thread)
  try {
    await write(p, 'First what I wrote')
    await write(p, 'Then what I added')
    if (!stays) await p.evaluate((h) => { location.hash = h }, `#/c/${kimaki.id}`)
    await thread.delete()
    await gap.back()
    const said = p.locator('.snackbar', { hasText: `The thread was deleted. Your messages are in the message box of #${website.name}.` })
    await said.waitFor()
    if (shots) await p.screenshot({ path: `${shots}/${engine}-gone-words-${size}-${stays}.png` })
    if (!stays) await said.getByRole('button', { name: 'Open' }).click()
    await expect.poll(() => open(p)).toBe(website.id)
    await expect.poll(() => box(p).inputValue()).toBe('First what I wrote\n\nThen what I added')
    // It is there after a start, once, and nothing was sent.
    await p.waitForTimeout(400)
    await p.reload()
    await expect.poll(() => box(p).inputValue()).toBe('First what I wrote\n\nThen what I added')
    await p.waitForTimeout(1500)
    expect([posts, await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).length)]).toEqual([[], 0])
    await box(p).fill('')
    await p.waitForTimeout(300)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('with a file, and ahead of what stands in that box: words and file are both there, and go from there', async () => {
  const { website } = f.demo, thread = await website.threads.create({ name: 'Old plans with a file' })
  await thread.send('Ready to look at.')
  const { p, gap } = await cut('phone', thread)
  try {
    await p.evaluate((h) => { location.hash = h }, `#/c/${website.id}`)
    await expect.poll(() => box(p).getAttribute('placeholder')).toContain(website.name)
    await box(p).fill('Typed there before')
    await p.waitForTimeout(400)
    await p.evaluate((h) => { location.hash = h }, `#/c/${thread.id}`)
    await expect.poll(() => box(p).inputValue()).toBe('')
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('the plan') })
    await write(p, 'Look at this plan')
    await thread.delete()
    await gap.back()
    await expect.poll(() => open(p)).toBe(website.id)
    await expect.poll(() => box(p).inputValue()).toBe('Look at this plan\nTyped there before')
    await expect.poll(() => p.locator('.upload-row, .uploads').first().innerText()).toContain('plan.txt')
    await p.getByRole('button', { name: 'Send', exact: true }).first().click()
    await expect.poll(async () => (await website.messages.fetch({ limit: 1 })).first()?.attachments.first()?.name).toBe('plan.txt')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the channel itself was deleted: the first channel of its server has it', async () => {
  const { website } = f.demo, channel = await website.guild.channels.create({ name: 'old-room' })
  const { p, gap } = await cut('phone', channel)
  try {
    await write(p, 'For the old room')
    await channel.delete()
    await gap.back()
    await p.locator('.snackbar', { hasText: 'The channel was deleted. Your message is in the message box of #' }).waitFor()
    await expect.poll(() => open(p)).not.toBe(channel.id)
    await expect.poll(() => box(p).inputValue()).toBe('For the old room')
  } finally { await p.context().close() }
}, 90_000)

/** What the page still has of messages to be sent: their words, and the files kept for them. */
const waits = (p: Page) => p.evaluate(async () => {
  const rows = Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).map((k) => JSON.parse(localStorage.getItem(k)!) as { content: string })
  const keys = await new Promise<IDBValidKey[]>((go) => { const o = indexedDB.open('vocorum-voice-drafts'); o.onsuccess = () => { const r = o.result.transaction('files').objectStore('files').getAllKeys(); r.onsuccess = () => { o.result.close(); go(r.result) } } })
  return { words: rows.map((r) => r.content), files: keys.filter((k) => String(k).startsWith('send:')).length }
})
const typedIn = async (p: Page, chat: { id: string; name: string | null }, words: string, back: string) => {
  await p.evaluate((h) => { location.hash = h }, `#/c/${chat.id}`)
  await expect.poll(() => box(p).getAttribute('placeholder')).toContain(chat.name!)
  await box(p).fill(words)
  await p.waitForTimeout(400)
  await p.evaluate((h) => { location.hash = h }, `#/c/${back}`)
  await expect.poll(() => box(p).inputValue()).toBe('')
}

test.skipIf(!behaviour)('a short word that is part of what stands in that box is not taken for being there', async () => {
  const { website } = f.demo, thread = await website.threads.create({ name: 'Old plans, a short word' })
  await thread.send('Ready to look at.')
  const { p, gap } = await cut('phone', thread)
  try {
    await typedIn(p, website, 'Looking at it', thread.id)
    await write(p, 'ok')
    await thread.delete()
    await gap.back()
    await expect.poll(() => open(p)).toBe(website.id)
    await expect.poll(() => box(p).inputValue()).toBe('ok\nLooking at it')
    await expect.poll(() => waits(p)).toEqual({ words: [], files: 0 })
  } finally { await p.context().close() }
}, 90_000)

// A device that is full, or cannot read its files just now: nothing of the message is let go, and nothing says that it was moved.
for (const why of ['has no room for the file there', 'cannot read the file now'] as const) test.skipIf(!behaviour)(`the device ${why}: the message stays whole on it`, async () => {
  const { website } = f.demo, thread = await website.threads.create({ name: `Old plans, ${why}` })
  await thread.send('Ready to look at.')
  const { p, gap } = await cut('phone', thread)
  try {
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('the plan') })
    await write(p, 'Look at this plan')
    await expect.poll(() => waits(p)).toEqual({ words: ['Look at this plan'], files: 1 })
    await p.evaluate((full) => {
      if (full) {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (value, key) {
          if (this.name === 'files' && String(value?.key).startsWith('draft:')) throw new DOMException('', 'QuotaExceededError')
          return key === undefined ? put.call(this, value) : put.call(this, value, key)
        }
      } else for (const k of Object.keys(localStorage)) if (k.startsWith('outbox:send:')) {
        const row = JSON.parse(localStorage.getItem(k)!) as { fileKey: string }
        localStorage.setItem(k, JSON.stringify({ ...row, fileKey: `${row.fileKey}0` }))
      }
    }, why === 'has no room for the file there')
    await thread.delete()
    await gap.back()
    await expect.poll(() => open(p)).toBe(website.id)
    await p.waitForTimeout(2500)
    expect(await waits(p)).toEqual({ words: ['Look at this plan'], files: 1 })
    expect([await box(p).inputValue(), await p.locator('.upload-row li, .uploads li').count(), await p.locator('.snackbar', { hasText: 'message box of' }).count()]).toEqual(['', 0, 0])
  } finally { await p.context().close() }
}, 90_000)

// Others read the channel than read the chat that was taken from him: his words stand beside nothing he is about to send there.
test.skipIf(!behaviour)('the hub does not say that it was deleted: only a box with nothing in it takes the words', async () => {
  const { website, kimaki } = f.demo, thread = await website.threads.create({ name: 'Old plans, taken away' })
  await thread.send('Ready to look at.')
  const { p, gap } = await cut('phone', thread)
  try {
    const first = [website, kimaki].sort((a, b) => a.rawPosition - b.rawPosition)[0]!
    await typedIn(p, first, 'About to go to all', thread.id)
    await write(p, 'For few')
    await thread.delete()
    await gap.back()
    await p.route((url) => url.pathname === `/client/channels/${thread.id}`, (r) => r.fulfill({ status: 404, json: { error: 'Unknown channel' } }))
    const said = p.locator('.snackbar', { hasText: 'That chat is no longer there. Your message is in the message box of #' })
    await said.waitFor()
    await said.getByRole('button', { name: 'Open' }).click()
    await expect.poll(() => box(p).inputValue()).toBe('For few')
    expect(await open(p)).not.toBe(first.id)
    await p.evaluate((h) => { location.hash = h }, `#/c/${first.id}`)
    await expect.poll(() => box(p).inputValue()).toBe('About to go to all')
  } finally { await p.context().close() }
}, 90_000)

// The page's own microphone is Chromium's.
for (const full of [false, true]) test.skipIf(!behaviour || engine !== 'chromium')(full ? 'a voice note the device has no room for there: it stays where it is, as failed' : 'a voice note: it waits in the box of its channel, unsent, with its sound', async () => {
  const { website } = f.demo, thread = await website.threads.create({ name: `Old plans spoken ${full}` })
  await thread.send('Ready to look at.')
  const { p, gap, posts } = await cut('phone', thread)
  try {
    await p.context().grantPermissions(['microphone'])
    await p.getByRole('button', { name: 'Record a voice message' }).focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.recording-label .num').innerText()).toBe('0:01')
    await p.getByRole('button', { name: 'Send voice message' }).click()
    await p.locator('.message .voice-message').waitFor()
    if (full) await p.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'drafts' && /:held:/.test(String(value?.key))) throw new DOMException('', 'QuotaExceededError')
        return key === undefined ? put.call(this, value) : put.call(this, value, key)
      }
    })
    await thread.delete()
    await gap.back()
    if (full) {
      const kept = () => p.evaluate(() => new Promise((go) => { const o = indexedDB.open('vocorum-voice-drafts'); o.onsuccess = () => { const r = o.result.transaction('drafts').objectStore('drafts').getAll(); r.onsuccess = () => { o.result.close(); go(r.result.map((d: { failed?: string; key: string }) => [Boolean(d.failed), /:held:/.test(d.key)])) } } }))
      await expect.poll(() => open(p)).toBe(website.id)
      await expect.poll(kept, { timeout: 25_000 }).toEqual([[true, false]])
      return expect(await p.locator('.voice-recovery').count()).toBe(0)
    }
    await p.locator('.snackbar', { hasText: 'Your voice note is in the message box of' }).waitFor({ timeout: 25_000 })
    await expect.poll(() => open(p)).toBe(website.id)
    const note = p.locator('.voice-recovery', { hasText: 'Voice note not sent' })
    await note.waitFor()
    await p.waitForTimeout(500)
    await p.reload()
    await note.waitFor()
    expect(posts).toEqual([])
    await note.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(async () => (await website.messages.fetch({ limit: 1 })).first()?.attachments.first()?.name).toContain('voice-message')
  } finally { await p.context().close() }
}, 90_000)
