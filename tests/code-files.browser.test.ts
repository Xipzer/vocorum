// A text or code file opens in the app, in the Workspace of its chat, on a phone as on a computer: a tap on one used to hand it
// to the browser as a download, and one over 100 KB could not be read in the app at all.
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, chat: string
const ids: Record<string, string> = {}
const lines = (n: number) => Array.from({ length: n }, (_, i) => `\tleave(${i + 1}, 'the boat at pier ${i % 9} leaves at half past six')`).join('\n') + '\n'
const files: Record<string, Buffer> = {
  'timetable.ts': Buffer.from(lines(400)),
  'harbour.log': Buffer.from(lines(3000)),
  'report.md': Buffer.from('# Boats\n\nThey leave earlier.\n'),
  'windows.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Pier 4 is shut\r\n', 'utf16le')]),
  'not-text.txt': Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 200, 201]),
}

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Boats leave earlier' })
  chat = thread.id
  for (const [name, body] of Object.entries(files)) ids[name] = (await thread.send({ files: [new AttachmentBuilder(body, { name })] })).id
  await f.hub.sessions.recompute(chat)
}, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

const card = (p: Page, name: string) => p.locator(`#m-${ids[name]}`)
const pop = (p: Page) => p.locator('.workspace-pop')

/** The line at the top of what is read. */
const atTop = (p: Page) => pop(p).locator('.look-body').evaluate((el) => {
  const top = el.getBoundingClientRect().top + 60
  return Number([...el.querySelectorAll<HTMLElement>('.code-line')].find((one) => one.getBoundingClientRect().bottom > top)?.dataset['n'] ?? 0)
})
const middle = (p: Page, n: number) => pop(p).evaluate((el, n) => {
  const body = el.querySelector('.look-body')!.getBoundingClientRect(), line = el.querySelector(`.code-line[data-n="${n}"]`)?.getBoundingClientRect()
  return line ? Math.abs((line.top + line.bottom - body.top - body.bottom) / 2) : 9999
}, n)

for (const [device, size, app] of [
  ['a phone', { width: 440, height: 956 }, { ios: true, touch: true }],
  ['a computer', { width: 1440, height: 900 }, {}],
] as const) test.skipIf(!behaviour)(`${device}: code and logs open in the Workspace to their last line`, async () => {
  const p = await f.page(size, { theme: 'onyx' }, app)
  try {
    for (const [name, last] of [['timetable.ts', 'leave(400,'], ['harbour.log', 'leave(3000,']] as const) {
      await f.go(p, `#/c/${chat}`)
      await card(p, name).getByRole('button', { name, exact: true }).click()
      await pop(p).locator('pre.look-code').waitFor()
      expect(await pop(p).locator('.look-name').innerText()).toBe(name)
      expect(await pop(p).locator('pre.look-code').textContent()).toContain(last)
    }
    await f.go(p, `#/c/${chat}`)
    await expect.poll(() => card(p, 'windows.txt').locator('pre').innerText()).toBe('Pier 4 is shut')
    // Called a text and none: its row, to save it, and no signs that mean nothing.
    await card(p, 'not-text.txt').locator('.file-row .file-download').waitFor()
    expect(await card(p, 'not-text.txt').locator('pre').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a tab is two letters wide on a phone and four on a computer', async () => {
  for (const [size, wide] of [[{ width: 440, height: 956 }, 2], [{ width: 1440, height: 900 }, 4]] as const) {
    const p = await f.page(size)
    await f.go(p, `#/c/${chat}`)
    await expect.poll(() => card(p, 'timetable.ts').locator('pre').evaluate((el) => getComputedStyle(el).tabSize)).toBe(`${wide}`)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a path that names a file of the chat opens it at its line; any other path stays words', async () => {
  const p = await f.page({ width: 440, height: 956 }, { theme: 'onyx' }, { ios: true, touch: true })
  try {
    const thread = await f.demo.kimaki.threads.fetch(chat)
    const said = await thread!.send('It is in `docs/harbour.log:2041`, and src/timetable.ts:12 calls it. Not `src/other.ts:7`.')
    await f.go(p, `#/c/${chat}`)
    const links = p.locator(`#m-${said.id} .file-path`)
    await expect.poll(() => links.allInnerTexts(), { timeout: 10_000 }).toEqual(['docs/harbour.log:2041', 'src/timetable.ts:12'])
    await links.first().click()
    await expect.poll(() => middle(p, 2041), { timeout: 10_000 }).toBeLessThan(12)
    expect(await pop(p).locator('.code-line[data-led]').getAttribute('data-n')).toBe('2041')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what is selected over the parts of a file is copied as it is written, without the numbers', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'onyx' })
  try {
    await f.go(p, `#/c/${chat}`)
    await card(p, 'harbour.log').getByRole('button', { name: 'harbour.log', exact: true }).click()
    await pop(p).locator('.code-line').first().waitFor()
    const copied = await pop(p).locator('pre.look-code code').evaluate((el) => {
      const range = new Range(), selection = getSelection()!
      range.selectNodeContents(el)
      selection.removeAllRanges()
      selection.addRange(range)
      return selection.toString()
    })
    expect(copied.trim() === lines(3000).trim()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('on a phone the words of a file and of a report can be selected, the buttons around them not', async () => {
  const p = await f.page({ width: 440, height: 956 }, { theme: 'onyx' }, { ios: true, touch: true })
  const may = (selector: string) => pop(p).locator(selector).first().evaluate((el) => { const of = getComputedStyle(el); return of.getPropertyValue('-webkit-user-select') || of.userSelect })
  try {
    for (const [name, words] of [['harbour.log', '.code-line'], ['report.md', '.markdown']] as const) {
      await f.go(p, `#/c/${chat}`)
      await card(p, name).getByRole('button', { name, exact: true }).click()
      await pop(p).locator(words).first().waitFor()
      expect([await may(words), await may('.wsp-title')]).toEqual(['text', 'none'])
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a file is found in, a line is asked about, and he comes back to where he was', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'onyx' })
  try {
    await f.go(p, `#/c/${chat}`)
    const open = () => card(p, 'harbour.log').getByRole('button', { name: 'harbour.log', exact: true }).click()
    await open()
    await pop(p).getByRole('button', { name: 'Find in this file' }).click()
    const field = p.getByRole('searchbox', { name: 'Find in this file' })
    await field.fill('LEAVE(29')
    await expect.poll(() => p.locator('.code-find [role=status]').innerText()).toBe('1 of 111')
    await expect.poll(() => middle(p, 29), { timeout: 5000 }).toBeLessThan(400)
    await field.press('Shift+Enter')
    await expect.poll(() => p.locator('.code-find [role=status]').innerText()).toBe('111 of 111')
    await expect.poll(() => middle(p, 2999), { timeout: 5000 }).toBeLessThan(450)
    await field.fill('leave(1500,')
    await expect.poll(() => middle(p, 1500), { timeout: 5000 }).toBeLessThan(12)
    // Its number: what can be done with this one line.
    await pop(p).locator('.code-line[data-n="1500"]').click({ position: { x: 12, y: 8 } })
    await p.getByText('Ask About This Line').click()
    await expect.poll(() => p.locator('.composer textarea').inputValue()).toMatch(/^`harbour\.log:1500` `leave\(1500, /)
    const was = await atTop(p)
    await pop(p).getByRole('button', { name: 'Close' }).click()
    await pop(p).waitFor({ state: 'detached' })
    await open()
    await expect.poll(async () => Math.abs((await atTop(p)) - was), { timeout: 5000 }).toBeLessThan(4)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a change is copied as git wrote it, from the chat and from the file: head lines whole, nothing of what is drawn over them', async () => {
  const change = ['diff --git a/src/pier.ts b/src/pier.ts', 'index 1f2e3d4..5a6b7c8 100644', '--- a/src/pier.ts', '+++ b/src/pier.ts', '@@ -1,3 +1,4 @@', ' const pier = 4', '-early()', '+late()', '+', ' done()',
    'diff --git a/old.ts b/old.ts', 'deleted file mode 100644', 'index 1f2e3d4..0000000', '--- a/old.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone'].join('\n')
  const thread = await f.demo.kimaki.threads.create({ name: 'The change' })
  const said = await thread.send(`\`\`\`diff\n${change}\n\`\`\``), sent = await thread.send({ files: [new AttachmentBuilder(Buffer.from(`${change}\n`), { name: 'pier.diff' })] })
  await f.hub.sessions.recompute(thread.id)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'onyx' })
  // What a copy puts on the clipboard: the app's own words where it writes them, else the browser's.
  const copied = (selector: string) => p.locator(selector).evaluate((el) => {
    const range = new Range(), selection = getSelection()!, data = new DataTransfer()
    range.selectNodeContents(el)
    selection.removeAllRanges()
    selection.addRange(range)
    document.body.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
    return data.getData('text/plain') || selection.toString()
  })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`#m-${said.id} .diff-named`).first().waitFor()
    expect((await p.locator(`#m-${said.id} .diff-named`).allInnerTexts()).map((words) => words.trim().split(/\s+/).join(' '))).toEqual(['src/pier.ts +2 −1', 'old.ts −1'])
    expect((await copied(`#m-${said.id} .codeblock code`)).trimEnd()).toBe(change)
    await p.locator(`#m-${sent.id}`).getByRole('button', { name: 'pier.diff', exact: true }).click()
    await pop(p).locator('.code-line').first().waitFor()
    expect((await copied('.workspace-pop pre.look-code code')).trimEnd()).toBe(change)
    // And no line of it takes room for what is not seen.
    expect(await pop(p).locator('.diff-raw').evaluateAll((all) => Math.max(...all.map((el) => el.getBoundingClientRect().height)))).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('of two files of one name a path means the one that was there when it was written', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Two reports' })
  const file = (words: string) => ({ files: [new AttachmentBuilder(Buffer.from(words), { name: 'plan.txt' })] })
  const before = await thread.send('First `plan.txt` comes.')
  await thread.send(file('The first plan'))
  const between = await thread.send('See `plan.txt`.')
  await thread.send(file('The second plan'))
  const last = await thread.send('Now see `plan.txt`.')
  await f.hub.sessions.recompute(thread.id)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'onyx' })
  try {
    // Nothing of that name was there yet: the one its writer sends right after.
    for (const [message, words] of [[before, 'The first plan'], [between, 'The first plan'], [last, 'The second plan']] as const) {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator(`#m-${message.id} .file-path`).click()
      await expect.poll(() => pop(p).locator('pre.look-code code').textContent(), { timeout: 5000 }).toBe(`${words}\n`)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('on a phone lying down an open file leaves half of the screen to the chat, and a long block says how long it is', async () => {
  const thread = await f.demo.kimaki.threads.fetch(chat), said = await thread!.send(`\`\`\`ts\n${Array.from({ length: 40 }, (_, i) => `leave(${i}, 'pier')`).join('\n')}\n\`\`\``)
  const p = await f.page({ width: 956, height: 440 }, { theme: 'onyx' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.locator(`#m-${said.id} .codeblock-fold`).getByText('Show all 40 lines').waitFor()
    await card(p, 'timetable.ts').getByRole('button', { name: 'Expand' }).click()
    await expect.poll(() => card(p, 'timetable.ts').locator('.text-file-body').evaluate((el) => el.clientHeight), { timeout: 5000 }).toBe(220)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a log that grows while he reads stays at his line, and at its end where he read its end; read through, little of it stays drawn', async () => {
  const room = f.demo.thread.id
  const put = async (n: number) => {
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${room}/items/sea`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/plain', 'x-ws-kind': 'doc', 'x-ws-title': 'Sea', 'x-ws-filename': 'sea.txt' }, body: lines(n) })
    expect(r.status).toBe(200)
  }
  const p = await f.page({ width: 440, height: 956 }, { theme: 'onyx' }, { ios: true, touch: true })
  const body = pop(p).locator('.look-body')
  const version = (n: number) => pop(p).locator('.look-versions').getByText(`v${n}/${n}`).waitFor({ timeout: 10_000 })
  try {
    await put(3000)
    await f.go(p, `#/c/${room}?w=sea`)
    await pop(p).locator('.code-line').first().waitFor()
    await body.evaluate(async (el) => {
      for (let top = 0; top < el.scrollHeight; top += 1500) { el.scrollTop = top; await new Promise(requestAnimationFrame) }
      el.scrollTop = el.scrollHeight / 2
    })
    await expect.poll(() => atTop(p), { timeout: 5000 }).toBeGreaterThan(1000)
    expect(await pop(p).locator('.code-line').count()).toBeLessThan(2000)
    const was = await atTop(p)
    await put(3100)
    await version(2)
    await expect.poll(async () => Math.abs((await atTop(p)) - was), { timeout: 5000 }).toBeLessThan(4)
    // Put there over some frames, as what is around him is drawn: only then to the end.
    await p.waitForTimeout(700)
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await expect.poll(() => pop(p).locator('.code-line[data-n="3100"]').count(), { timeout: 5000 }).toBe(1)
    await put(3200)
    await version(3)
    await expect.poll(() => body.evaluate((el) => (el.querySelector('.code-line[data-n="3200"]') ? Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) : 9999)), { timeout: 5000 }).toBeLessThan(4)
  } finally { await p.context().close() }
}, 60_000)
