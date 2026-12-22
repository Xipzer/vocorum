// What he sent while the hub could not be reached stands in the order he sent it, also after a restart.
// Voice notes and typed messages are kept by two lists (voice-outbox.ts, outbox.ts): put back
// one list after the other, a photo sent after a note stood above it. Synthetic files and the browser's own test tone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, startFold, behaviour, type Fold } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium' // The only one with a made microphone.
let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const note = async (p: Page) => {
  await p.getByRole('button', { name: 'Record a voice message' }).click()
  await p.locator('.recording-label').waitFor()
  await p.waitForTimeout(1200)
  await p.keyboard.press('Enter')
  await p.locator('.recording-label').waitFor({ state: 'detached' })
}
const type = async (p: Page, words: string, file?: string) => {
  if (file) await p.locator('.composer > input[type=file]').first().setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from('some bytes') })
  await box(p).fill(words)
  await box(p).press('Enter')
  await expect.poll(() => box(p).inputValue()).toBe('')
}

test.skipIf(!ready)('notes, files and words sent with the hub away keep their order through a restart', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sent with the hub away' })
  await thread.send('Ready')
  const p = await f.page('desktop')
  await p.context().route(/\/client\/(uploads|channels\/\d+\/messages)(\?|$)/, (r) => (r.request().method() === 'POST' ? r.abort() : r.fallback()))
  const shown = () => p.locator('.chat-history .message').evaluateAll((all) => all.filter((el) => !el.textContent!.includes('Ready')).map((el) => (el.querySelector('.voice-message') ? 'note' : /photo|words/.exec(el.textContent!)?.[0] ?? el.textContent)))
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await note(p)
    await type(p, 'the photo', 'photo.txt')
    await note(p)
    await type(p, 'the words')
    const order = ['note', 'photo', 'note', 'words']
    await expect.poll(shown).toEqual(order)
    await p.waitForTimeout(800) // Both lists have it on the device.
    await p.reload()
    await expect.poll(async () => (await shown()).length).toBe(4)
    expect(await shown()).toEqual(order)
  } finally { await p.context().close() }
}, 120_000)
