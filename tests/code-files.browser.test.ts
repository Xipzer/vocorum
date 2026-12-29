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
      expect(await pop(p).locator('pre.look-code').innerText()).toContain(last)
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

test.skipIf(!behaviour)('on a phone the words of a file and of a report can be selected, the buttons around them not', async () => {
  const p = await f.page({ width: 440, height: 956 }, { theme: 'onyx' }, { ios: true, touch: true })
  const may = (selector: string) => pop(p).locator(selector).first().evaluate((el) => { const of = getComputedStyle(el); return of.getPropertyValue('-webkit-user-select') || of.userSelect })
  try {
    for (const [name, words] of [['harbour.log', 'pre.look-code'], ['report.md', '.markdown']] as const) {
      await f.go(p, `#/c/${chat}`)
      await card(p, name).getByRole('button', { name, exact: true }).click()
      await pop(p).locator(words).first().waitFor()
      expect([await may(words), await may('.wsp-title')]).toEqual(['text', 'none'])
    }
  } finally { await p.context().close() }
}, 60_000)
