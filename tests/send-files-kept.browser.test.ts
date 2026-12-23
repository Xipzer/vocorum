// A message sent with files is a message from Send on, not when its last file is up: it is in the chat, its box
// is free, and it goes whatever becomes of the page. Before, it lived in the page's memory until then: a reload
// or a closed window left it a draft again, and that chat took no other message meanwhile. Synthetic files.
import type { Page, Request } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const row = (p: Page, words: string) => p.locator('.message').filter({ hasText: words })
const visit = async (p: Page, id: string) => { await f.go(p, `#/c/${id}`); await box(p).waitFor() }
const add = (p: Page, ...names: string[]) => p.locator('.composer > input[type=file]').first().setInputFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`the bytes of ${name}`) })))
const say = async (p: Page, words: string) => { await box(p).fill(words); await box(p).press('Enter'); await expect.poll(() => box(p).inputValue()).toBe('') }
const tiles = (p: Page) => p.locator('.composer-box .upload-tile').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')))
const rowsKept = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('outbox:send:')).length)
// Every file this device keeps, by the row that holds it, with its words.
const filesKept = (p: Page) => p.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
  const all = <T,>(store: string) => new Promise<T[]>((resolve, reject) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result as T[]); r.onerror = () => reject(r.error) })
  const files = (await all<{ key: string; files?: Array<{ name: string }> }>('files')).flatMap((r) => (r.files ?? []).map((x) => `${r.key.split(':')[0]} ${x.name}`))
  const bytes = (await all<unknown>('bytes')).length
  db.close()
  return { files, bytes }
})

// A thread of its own, and a gate at the hub's door for files: closed until `open`, for the files `holds` names.
async function scene(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Ready')
  const p = await f.page('desktop'), context = p.context()
  const gate = { open: false, holds: (_name: string) => true, refuse: (_name: string) => false, away: false }
  const posts: Array<{ content: string; files: number }> = [], uploads: string[] = [], errors: string[] = []
  await context.route('**/client/uploads', async (r) => {
    const file = decodeURIComponent(r.request().headers()['x-filename'] ?? '')
    uploads.push(file)
    if (gate.away) return r.abort().catch(() => {})
    while (!gate.open && gate.holds(file)) { await new Promise((done) => setTimeout(done, 50)); if (closed) return }
    if (gate.refuse(file)) return r.fulfill({ status: 500, body: '{}' }).catch(() => {})
    await r.continue().catch(() => {})
  })
  let closed = false
  context.on('request', (r: Request) => {
    if (r.method() !== 'POST' || !r.url().endsWith(`/channels/${thread.id}/messages`)) return
    const body = r.postDataJSON() as { content: string; attachmentIds?: string[] }
    posts.push({ content: body.content, files: body.attachmentIds?.length ?? 0 })
  })
  // WebKit reports a load that a reload ended as an error of the page: only the documents' own are asked for.
  await context.exposeFunction('reportError_', (message: string) => errors.push(message))
  await context.addInitScript(() => {
    const report = (window as unknown as { reportError_: (s: string) => void }).reportError_
    window.addEventListener('error', (e) => report(e.message))
    window.addEventListener('unhandledrejection', (e) => report(String(e.reason)))
  })
  await visit(p, thread.id)
  // What the hub has of it: words and files, in order, without the first.
  const hub = async () => (await context.pages().at(-1)!.evaluate((id) => fetch(`/client/channels/${id}/messages`).then((r) => r.json()), thread.id) as { messages: Array<{ content: string; attachments: Array<{ filename: string }> }> }).messages
    .filter((m) => m.content !== 'Ready').map((m) => [m.content, ...m.attachments.map((a) => a.filename)])
  return { p, context, id: thread.id, gate, posts, uploads, hub, end: async () => { closed = true; await context.close(); expect.soft(errors).toEqual([]) } }
}

test.skipIf(!behaviour)('sent while its files go up: in the chat at once, kept through a reload, and at the hub once, before what was sent after it', async () => {
  const s = await scene('Kept through a reload')
  const { p } = s
  try {
    await add(p, 'one.txt', 'two.txt')
    await say(p, 'With two files')
    const sent = row(p, 'With two files')
    await sent.locator('.upload-state').filter({ hasText: /Uploading 0 of 2 files/ }).waitFor()
    expect(await sent.locator('.file-link').allInnerTexts()).toEqual(['one.txt', 'two.txt'])
    expect(await tiles(p)).toEqual([])
    await say(p, 'And one more thing')
    await row(p, 'And one more thing').getByText('Sends after the message above').waitFor()
    await box(p).fill('Typed since')
    expect(s.posts).toEqual([])
    await expect.poll(() => filesKept(p)).toEqual({ files: ['send one.txt', 'send two.txt'], bytes: 2 })

    await p.reload({ waitUntil: 'domcontentloaded' })
    await row(p, 'With two files').locator('.upload-state').filter({ hasText: /Uploading 0 of 2 files/ }).waitFor()
    await row(p, 'And one more thing').getByText('Sends after the message above').waitFor()
    expect(await box(p).inputValue()).toBe('Typed since')
    expect(await tiles(p)).toEqual([])
    s.gate.open = true
    await expect.poll(s.hub, { timeout: 15_000 }).toEqual([['With two files', 'one.txt', 'two.txt'], ['And one more thing']])
    await expect.poll(() => p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    expect(s.posts).toEqual([{ content: 'With two files', files: 2 }, { content: 'And one more thing', files: 0 }])
    // Nothing of it stays on the device.
    await expect.poll(() => filesKept(p)).toEqual({ files: [], bytes: 0 })
    expect(await rowsKept(p)).toBe(0)
    expect(await box(p).inputValue()).toBe('Typed since')
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('Cancel gives words and files back to the box, ahead of what is there, through a chat switch and a reload', async () => {
  const s = await scene('Cancel')
  const { p } = s
  try {
    await add(p, 'first.txt')
    await say(p, 'Original')
    await box(p).fill('Newer words')
    await add(p, 'second.txt')
    await expect.poll(() => tiles(p)).toEqual(['second.txt'])
    await visit(p, f.demo.thread.id)
    await visit(p, s.id)
    await expect.poll(() => box(p).inputValue()).toBe('Newer words')
    await row(p, 'Original').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(p).inputValue()).toBe('Original\nNewer words')
    await expect.poll(() => tiles(p)).toEqual(['first.txt', 'second.txt'])
    expect(await row(p, 'Original').count()).toBe(0)
    await expect.poll(() => filesKept(p)).toEqual({ files: ['draft first.txt', 'draft second.txt'], bytes: 2 })
    await expect.poll(() => rowsKept(p)).toBe(0)
    await p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => box(p).inputValue()).toBe('Original\nNewer words')
    await expect.poll(() => tiles(p)).toEqual(['first.txt', 'second.txt'])
    s.gate.open = true
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    expect(s.posts).toEqual([])
    await box(p).press('Enter')
    await expect.poll(s.hub).toEqual([['Original\nNewer words', 'first.txt', 'second.txt']])
    await expect.poll(() => filesKept(p)).toEqual({ files: [], bytes: 0 })
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a file the hub refuses holds only its own message: what was sent after it goes, and Retry sends that file alone', async () => {
  const s = await scene('One refused')
  const { p } = s
  try {
    s.gate.refuse = (name) => name === 'bad.txt'
    await add(p, 'good.txt', 'bad.txt')
    await say(p, 'Two files')
    await say(p, 'Follow-up')
    s.gate.open = true
    const note = row(p, 'Two files').getByRole('alert')
    await note.waitFor()
    expect(await note.locator('.error-note-text').innerText()).toBe('bad.txt was not uploaded.')
    expect((await note.getByRole('button').allInnerTexts()).map((t) => t.trim())).toEqual(['Retry', 'Cancel'])
    await expect.poll(s.hub).toEqual([['Follow-up']])
    s.gate.refuse = () => false
    await note.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(s.hub).toEqual([['Follow-up'], ['Two files', 'good.txt', 'bad.txt']])
    // The two go up side by side: either may come to the door first.
    expect(s.uploads.slice(0, 2).sort()).toEqual(['bad.txt', 'good.txt'])
    expect(s.uploads.slice(2)).toEqual(['bad.txt'])
    expect(s.posts).toHaveLength(2)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the window that sent it is closed: another one that is open sends its files up and the message goes once', async () => {
  const s = await scene('Two windows')
  const { p } = s
  try {
    const other = await s.context.newPage()
    await visit(other, s.id)
    await add(p, 'one.txt')
    await say(p, 'From the first window')
    // The other window says so too, and leaves the files to the one that has them.
    await row(other, 'From the first window').getByText('Uploading 1 file').waitFor()
    expect(await tiles(other)).toEqual([])
    await other.waitForTimeout(3000)
    expect(s.uploads).toEqual(['one.txt'])
    expect(await row(other, 'From the first window').getByRole('button', { name: 'Cancel' }).count()).toBe(0)
    await expect.poll(() => filesKept(other)).toEqual({ files: ['send one.txt'], bytes: 1 })
    await p.close()
    await row(other, 'From the first window').getByRole('button', { name: 'Cancel' }).waitFor()
    s.gate.open = true
    await expect.poll(s.hub).toEqual([['From the first window', 'one.txt']])
    expect(s.posts).toHaveLength(1)
    await expect.poll(() => filesKept(other)).toEqual({ files: [], bytes: 0 })
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('no room to keep the message: it stays in the box, whole, and the chat has no row of it', async () => {
  const s = await scene('No room')
  const { p } = s
  try {
    await add(p, 'one.txt')
    await p.evaluate(() => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (k.startsWith('outbox:send:')) throw new DOMException('Full', 'QuotaExceededError')
        return set.call(this, k, v)
      }
    })
    await box(p).fill('Not kept')
    await box(p).press('Enter')
    await p.getByText('Could not save this message on this device. Free some space and try again.').first().waitFor()
    expect(await box(p).inputValue()).toBe('Not kept')
    expect(await tiles(p)).toEqual(['one.txt'])
    expect(await row(p, 'Not kept').count()).toBe(0)
    s.gate.open = true
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    expect(s.posts).toEqual([])
  } finally { await s.end() }
}, 60_000)

// What the page may keep as text, filled to the last letter under `key`.
const fill = (p: Page, key: string) => p.evaluate((key) => {
  let kept = localStorage.getItem(key) ?? ''
  for (let n = 1 << 22; n >= 1; n >>= 1) for (;;) try { localStorage.setItem(key, kept + 'x'.repeat(n)); kept += 'x'.repeat(n) } catch { break }
}, key)

test.skipIf(!behaviour)('no room because of the page\'s own timings: they go, and the message is kept and sent', async () => {
  const s = await scene('Timings make room')
  const { p } = s
  try {
    s.gate.open = true
    await fill(p, 'perf')
    await say(p, 'In their place')
    await expect.poll(s.hub).toEqual([['In their place']])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('no room because of the page\'s own timings: an edit and a reaction are kept and sent too', async () => {
  const s = await scene('Timings make room for a change')
  const { p } = s
  try {
    await say(p, 'As first written')
    await expect.poll(s.hub).toEqual([['As first written']])
    await expect.poll(() => p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
    await box(p).press('ArrowUp')
    await p.locator('.edit-box textarea').fill('As written since')
    await fill(p, 'perf')
    await p.locator('.edit-box textarea').press('Enter')
    await expect.poll(s.hub).toEqual([['As written since']])
    await p.locator('.edit-box').waitFor({ state: 'detached' })
    await fill(p, 'perf')
    const sent = row(p, 'As written since')
    await sent.hover()
    await sent.locator('.message-actions button').first().click()
    await sent.locator('.reaction[aria-pressed=true]').waitFor()
    await expect.poll(() => p.evaluate((id) => fetch(`/client/channels/${id}/messages`).then((r) => r.json()).then((r) => (r.messages as Array<{ content: string; reactions_summary?: unknown[] }>).find((m) => m.content === 'As written since')?.reactions_summary?.length), s.id)).toBe(1)
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('no room because of the page\'s own timings: a message is forwarded too', async () => {
  const s = await scene('Timings make room for a forward')
  const { p } = s
  try {
    const target = await f.demo.kimaki.threads.create({ name: 'Where it is forwarded' })
    await target.send('Ready')
    await say(p, 'Pass this on')
    await expect.poll(s.hub).toEqual([['Pass this on']])
    await row(p, 'Pass this on').click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Forward' }).click()
    const dialog = p.getByRole('dialog', { name: 'Forward To' })
    await dialog.getByRole('textbox', { name: 'Search' }).fill('Where it is')
    await dialog.getByRole('option', { name: /Where it is forwarded/ }).click()
    await fill(p, 'perf')
    await dialog.getByRole('button', { name: 'Send' }).click()
    await p.getByText('Message forwarded.').waitFor()
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the device is full before its files are up: it goes all the same, once, and a refusal after that is said', async () => {
  const s = await scene('Full on the way')
  const { p } = s
  try {
    await add(p, 'one.txt', 'two.txt')
    await say(p, 'Through a full device')
    await row(p, 'Through a full device').locator('.upload-state').waitFor()
    await say(p, 'Refused behind it')
    await p.context().route('**/client/channels/*/messages', async (r) => {
      if (r.request().method() !== 'POST' || !r.request().postData()!.includes('Refused behind it')) return r.fallback()
      await r.fulfill({ status: 403, json: { error: 'You cannot send messages here' } })
    })
    await fill(p, 'zz-full')
    s.gate.open = true
    await expect.poll(s.hub, { timeout: 15_000 }).toEqual([['Through a full device', 'one.txt', 'two.txt']])
    await row(p, 'Refused behind it').getByText('You can’t post here').waitFor()
    expect(s.posts.filter((x) => x.content === 'Through a full device')).toEqual([{ content: 'Through a full device', files: 2 }])
    await expect.poll(() => rowsKept(p)).toBe(1)
  } finally { await s.end() }
}, 60_000)

// The file's way back into the box never ends in this page.
const stall = (p: Page) => p.evaluate(() => {
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (...args) {
    const again = () => { this.count().onsuccess = again }
    again()
    return put.apply(this, args)
  }
})

test.skipIf(!behaviour)('Cancel on a full device, and the page ended at once: it is not sent after all, its words and file are in the box', async () => {
  const s = await scene('Full at Cancel')
  const { p } = s
  try {
    await add(p, 'one.txt')
    await say(p, 'Not after all')
    await row(p, 'Not after all').locator('.upload-state').waitFor()
    await fill(p, 'zz-full')
    await stall(p)
    await row(p, 'Not after all').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(p).inputValue()).toBe('Not after all')
    s.gate.open = true
    for (const start of ['the next', 'one more']) {
      await p.reload({ waitUntil: 'domcontentloaded' })
      await expect.poll(() => tiles(p), { message: start }).toEqual(['one.txt'])
      await expect.poll(() => rowsKept(p), { message: start }).toBe(0)
      expect(await box(p).inputValue(), start).toBe('Not after all')
      expect(await p.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('draft:')).map(([, v]) => v)), start).toEqual(['Not after all'])
    }
    await p.waitForTimeout(1000)
    expect(s.posts).toEqual([])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('words he took back and then changed do not come a second time while the file is still on its way back', async () => {
  const s = await scene('Changed after Cancel')
  const { p } = s
  try {
    await add(p, 'one.txt')
    await say(p, 'As first written')
    await row(p, 'As first written').locator('.upload-state').waitFor()
    await stall(p)
    await row(p, 'As first written').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(p).inputValue()).toBe('As first written')
    await expect.poll(() => p.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.startsWith('outbox:send:') && v.includes('As first written')))).toBe(false)
    await box(p).fill('Now in other words')
    s.gate.open = true
    await p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => tiles(p)).toEqual(['one.txt'])
    await expect.poll(() => rowsKept(p)).toBe(0)
    expect(await box(p).inputValue()).toBe('Now in other words')
    expect(s.posts).toEqual([])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('Cancel on a full device takes back a file of a kind the browser does not know too', async () => {
  const s = await scene('Unknown kind at Cancel')
  const { p } = s
  try {
    await p.locator('.composer > input[type=file]').first().evaluate((input: HTMLInputElement) => {
      const all = new DataTransfer()
      all.items.add(new File(['x'], 'a.zz'))
      input.files = all.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await say(p, 'Of no known kind')
    await row(p, 'Of no known kind').locator('.upload-state').waitFor()
    await fill(p, 'zz-full')
    await stall(p)
    await row(p, 'Of no known kind').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => box(p).inputValue()).toBe('Of no known kind')
    s.gate.open = true
    await p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => tiles(p)).toEqual(['a.zz'])
    await expect.poll(() => rowsKept(p)).toBe(0)
    expect(await box(p).inputValue()).toBe('Of no known kind')
    await p.waitForTimeout(1000)
    expect(s.posts).toEqual([])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the hub cannot be reached: the message says so, and its files and it go when it can', async () => {
  const s = await scene('Hub away')
  const { p } = s
  try {
    s.gate.open = s.gate.away = true
    await add(p, 'one.txt')
    await say(p, 'While the hub is away')
    const sent = row(p, 'While the hub is away')
    await sent.getByText('Waiting for connection').waitFor()
    expect(await sent.locator('.upload-state').getByRole('button').allInnerTexts()).toEqual(['Retry', 'Cancel'])
    s.gate.away = false
    await sent.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(s.hub).toEqual([['While the hub is away', 'one.txt']])
    expect(s.posts).toHaveLength(1)
  } finally { await s.end() }
}, 60_000)

// The page ends between two steps of a move; what it left on the device is made here by hand.
const leave = (p: Page, how: 'before its files were moved' | 'before they were back in the box', words: string) => p.evaluate(async ({ how, words }) => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
  if (how === 'before they were back in the box') {
    const key = Object.keys(localStorage).find((k) => k.startsWith('outbox:send:'))!, row = JSON.parse(localStorage.getItem(key)!) as { owner: string; channelId: string }
    localStorage.setItem(key, JSON.stringify({ ...row, back: true }))
    localStorage.setItem(`draft:${row.owner}:${row.channelId}`, words)
  } else {
    const rows = await new Promise<Array<{ key: string; files?: Array<{ key: string; name: string; type?: string }> }>>((resolve, reject) => { const r = db.transaction('files').objectStore('files').getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    const kept = rows.find((r) => r.key.startsWith('draft:') && r.files?.length)!, [, hub, author, channelId] = kept.key.split(':') as [string, string, string, string], owner = `${hub}:${author}`
    const nonce = String((BigInt(Date.now() - 1420070400000) << 22n) + 7n)
    localStorage.removeItem(kept.key)
    localStorage.setItem(`outbox:send:${nonce}`, JSON.stringify({ channelId, content: words, fileKey: `send:${owner}:${nonce}`, files: kept.files!.map((x) => ({ key: x.key, filename: x.name, size: 20 })), nonce, author, owner }))
  }
  db.close()
}, { how, words })

test.skipIf(!behaviour)('the page ended as it was sent, before its files were moved: they are its own, not the box\'s, and it goes', async () => {
  const s = await scene('Ended at Send')
  const { p } = s
  try {
    s.gate.open = true
    await add(p, 'one.txt')
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    await expect.poll(() => filesKept(p)).toEqual({ files: ['draft one.txt'], bytes: 1 })
    await leave(p, 'before its files were moved', 'Sent as the page ended')
    await p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(s.hub).toEqual([['Sent as the page ended', 'one.txt']])
    expect(s.posts).toHaveLength(1)
    await box(p).waitFor()
    expect(await tiles(p)).toEqual([])
    await expect.poll(() => filesKept(p)).toEqual({ files: [], bytes: 0 })
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('its files were at the hub before they had left the box on the device: it goes once they have, so a page ended there does not find them again', async () => {
  const s = await scene('Sent from a slow disk')
  const { p, context } = s
  s.gate.open = true
  try {
    await add(p, 'quick.txt')
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    await expect.poll(async () => (await filesKept(p)).files).toEqual(['draft quick.txt'])
    // The device's storage is busy with something else.
    await p.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => resolve(r.result) })
      const store = db.transaction('files', 'readwrite').objectStore('files')
      const keep = () => { store.count().onsuccess = keep }
      keep()
    })
    await say(p, 'Sent at once')
    await p.waitForTimeout(1_000)
    expect(s.posts).toEqual([])
    await p.close()
    const next = await context.newPage()
    await visit(next, s.id)
    await expect.poll(s.hub, { timeout: 15_000 }).toEqual([['Sent at once', 'quick.txt']])
    expect(await tiles(next)).toEqual([])
    await expect.poll(() => filesKept(next)).toEqual({ files: [], bytes: 0 })
    expect(s.posts.length).toBe(1)
  } finally { await s.end() }
}, 60_000)

// Too big for what the device had room for: the row says what it is and where, and the hub alone has its bytes.
const withoutBytes = (p: Page) => p.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['files', 'bytes'], 'readwrite'), files = tx.objectStore('files'), r = files.getAll()
    r.onsuccess = () => { for (const row of r.result as Array<{ files: Array<{ ref?: string }> }>) files.put({ ...row, files: row.files.map(({ ref: _, ...x }) => x) }) }
    tx.objectStore('bytes').clear()
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
  })
  db.close()
})

test.skipIf(!behaviour)('files only the hub has, the app opened while it gives none: they stay in the box, show once it does, and go with the message', async () => {
  const s = await scene('Only the hub has them')
  const { p, context } = s
  s.gate.open = true
  let away = true
  const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#4a90d9' } }).png().toBuffer()
  // WebKit under test loses a file's bytes on their way up through a route: the picture is given back from here.
  await context.route('**/attachments/**', (r) => away ? r.abort() : r.request().url().endsWith('/sea.png') ? r.fulfill({ contentType: 'image/png', body: picture }) : r.fallback())
  try {
    await p.locator('.composer > input[type=file]').first().setInputFiles([{ name: 'sea.png', mimeType: 'image/png', buffer: picture }, { name: 'long.txt', mimeType: 'text/plain', buffer: Buffer.from('the bytes of long.txt') }])
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    await expect.poll(async () => (await filesKept(p)).files).toEqual(['draft sea.png', 'draft long.txt'])
    await box(p).fill('Both of them')
    await p.waitForTimeout(600)
    await withoutBytes(p)
    for (const seen of [false, true]) {
      if (seen) away = false
      else await p.reload({ waitUntil: 'domcontentloaded' })
      await expect.poll(() => tiles(p)).toEqual(['sea.png', 'long.txt'])
      if (seen) await p.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect.poll(() => p.locator('.composer-box .upload-tile img').count()).toBe(seen ? 1 : 0)
      if (seen) await expect.poll(() => p.locator('.composer-box .upload-tile img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(60)
      expect(await p.locator('.composer-box .upload-tile:is(.failed, .waiting, .busy)').count()).toBe(0)
      expect(await p.locator('.snackbar, .copy-notice').count()).toBe(0)
    }
    away = true
    await withoutBytes(p)
    await p.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => tiles(p)).toEqual(['sea.png', 'long.txt'])
    await box(p).press('Enter')
    await expect.poll(s.hub).toEqual([['Both of them', 'sea.png', 'long.txt']])
    expect(await tiles(p)).toEqual([])
    expect(s.uploads).toHaveLength(2)
    await expect.poll(() => filesKept(p)).toEqual({ files: [], bytes: 0 })
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('the page ended as it was taken back, before its files were in the box: they are there at the next start, and nothing is sent', async () => {
  const s = await scene('Ended at Cancel')
  const { p } = s
  try {
    await add(p, 'one.txt')
    await say(p, 'Taken back')
    await expect.poll(() => filesKept(p)).toEqual({ files: ['send one.txt'], bytes: 1 })
    await leave(p, 'before they were back in the box', 'Taken back')
    await p.reload({ waitUntil: 'domcontentloaded' })
    await box(p).waitFor()
    await expect.poll(() => tiles(p)).toEqual(['one.txt'])
    expect(await box(p).inputValue()).toBe('Taken back')
    expect(await row(p, 'Taken back').count()).toBe(0)
    await expect.poll(() => rowsKept(p)).toBe(0)
    await expect.poll(() => filesKept(p)).toEqual({ files: ['draft one.txt'], bytes: 1 })
    s.gate.open = true
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    expect(s.posts).toEqual([])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a file this device could not keep: the message says to keep the window open, and after a reload its words are in the box and he is told', async () => {
  const s = await scene('Not kept here')
  const { p } = s
  try {
    await p.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) { const r = put.apply(this, args), t = this.transaction; queueMicrotask(() => { try { t.abort() } catch { /* already */ } }); return r }
    })
    await add(p, 'one.txt')
    await say(p, 'Only in this window')
    await row(p, 'Only in this window').locator('.upload-state').filter({ hasText: 'Keep this window open' }).waitFor()
    await p.reload({ waitUntil: 'domcontentloaded' })
    await p.getByText('one.txt was not kept on this device. Your message is back in the box.').first().waitFor()
    await expect.poll(() => box(p).inputValue()).toBe('Only in this window')
    expect(await row(p, 'Only in this window').count()).toBe(0)
    await expect.poll(() => rowsKept(p)).toBe(0)
    expect(s.posts).toEqual([])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a reply taken back is a reply again', async () => {
  const s = await scene('Reply back')
  const { p } = s
  try {
    const ready = row(p, 'Ready').first()
    await ready.focus()
    await p.keyboard.press('r')
    await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
    await add(p, 'one.txt')
    await say(p, 'About that')
    expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(0)
    await row(p, 'About that').getByRole('button', { name: 'Cancel', exact: true }).click()
    await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
    expect(await box(p).inputValue()).toBe('About that')
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a file that was refused goes up again after a reload: what he sends then waits behind it', async () => {
  const s = await scene('Refused, then a reload')
  const { p, gate } = s
  try {
    gate.refuse = () => true
    await add(p, 'one.txt')
    await say(p, 'With a file')
    gate.open = true
    await row(p, 'With a file').getByRole('button', { name: 'Retry' }).first().waitFor()
    // From here the hub takes it, slowly.
    gate.refuse = () => false
    gate.open = false
    await p.reload()
    await expect.poll(() => s.uploads).toEqual(['one.txt', 'one.txt'])
    await say(p, 'And the rest')
    await p.waitForTimeout(1500)
    expect(s.posts).toEqual([])
    gate.open = true
    await expect.poll(s.hub).toEqual([['With a file', 'one.txt'], ['And the rest']])
  } finally { await s.end() }
}, 60_000)

test.skipIf(!behaviour)('a covered picture he sends stays covered on its way, once sent and after a reload, and its name is nowhere', async () => {
  const s = await scene('Covered and sent')
  const { p } = s, asked: string[] = []
  p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/attachments/')) asked.push(u.pathname) })
  const covered = () => row(p, 'Look here').evaluate((el) => ({ cover: el.querySelectorAll('.media-cell.spoiler').length, named: /zebra/.test(el.outerHTML) }))
  try {
    const png = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#c33' } }).png().toBuffer()
    await p.locator('.composer > input[type=file]').first().setInputFiles([{ name: 'SPOILER_zebra.png', mimeType: 'image/png', buffer: png }])
    await say(p, 'Look here')
    await expect.poll(covered).toEqual({ cover: 1, named: false })
    s.gate.open = true
    await expect.poll(async () => (await s.hub()).length, { timeout: 15_000 }).toBe(1)
    // The hub's own small copy, by its id alone.
    await expect.poll(() => asked.length).toBeGreaterThan(0)
    expect(await covered()).toEqual({ cover: 1, named: false })
    await p.reload()
    await expect.poll(covered).toEqual({ cover: 1, named: false })
    expect(asked.filter((path) => !/^\/attachments\/\d+$/.test(path))).toEqual([])
    await row(p, 'Look here').getByRole('button', { name: 'Show spoiler' }).click()
    // (WebKit behind the tests' gate sends a file without its bytes: there it opens as one that cannot be read.)
    await row(p, 'Look here').locator('.media-cell:not(.spoiler)').waitFor()
    expect(await row(p, 'Look here').innerHTML()).toContain('zebra')
  } finally { await s.end() }
}, 60_000)
