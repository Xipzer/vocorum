// A message need not begin with a key: the agent gets ready (src/agent-soon.ts) as well while its files are chosen or a voice
// note is spoken. Two photos without a word, sent after a day and a half of rest, waited four seconds for that.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 60_000)
afterAll(() => f?.stop())

const paste = (p: Page) => p.locator('.composer textarea').evaluate((box) => {
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File(['one line'], 'note.txt', { type: 'text/plain' }))
  box.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
})
const drop = (p: Page) => p.locator('.chat').first().evaluate((chat) => {
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(new File(['one line'], 'note.txt', { type: 'text/plain' }))
  for (const type of ['dragenter', 'dragover', 'drop']) chat.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
})
const mic = (p: Page) => p.getByRole('button', { name: 'Record a voice message' })
const HANDS: Array<[string, 'phone' | 'desktop', (p: Page) => Promise<unknown>]> = [
  ['the + on a phone', 'phone', (p) => p.getByRole('button', { name: 'Add to message' }).click()],
  ['the + on a computer', 'desktop', (p) => p.getByRole('button', { name: 'Add to message' }).click()],
  ['a file pasted', 'desktop', paste],
  ['a file dropped', 'desktop', drop],
  // WebKit here has no microphone.
  ...(engine === 'webkit' ? [] : [['the microphone pressed', 'desktop', (p) => mic(p).click()], ['the microphone by its key', 'phone', (p) => mic(p).press('Enter')]] as Array<[string, 'phone' | 'desktop', (p: Page) => Promise<unknown>]>),
]

test.skipIf(!ready).each(HANDS)('%s tells the agent that a message may come, once', async (_, size, hand) => {
  const p = await f.page(size)
  try {
    let asked = 0
    await p.route('**/client/channels/*/soon', (r) => { asked++; return r.fulfill({ json: {} }) })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.composer textarea').waitFor()
    await p.waitForTimeout(300)
    expect(asked).toBe(0)
    await hand(p)
    await expect.poll(() => asked).toBe(1)
    await p.waitForTimeout(300)
    expect(asked).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
