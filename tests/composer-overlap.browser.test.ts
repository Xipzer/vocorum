// The range that belongs to the draft must survive losing the field, including
// when another layer takes focus or a pending microphone removes the field.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, rowId: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  rowId = (await f.demo.thread.send('Quoted line')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const draft = 'Left exact right'
const range = (box: Locator) => box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])
const select = async (box: Locator) => {
  await box.focus()
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 10, 'backward'))
  await expect.poll(() => range(box)).toEqual([5, 10, 'backward'])
}
const frame = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const marked = (box: Locator, type: 'compositionstart' | 'compositionend') => box.evaluate((el, type) =>
  el.dispatchEvent(new CompositionEvent(type, { bubbles: true })), type)

for (const theme of ['vocorum', 'dark']) {
  const open = async (split = false) => {
    const p = await f.page('desktop', { theme })
    const sent: string[] = []
    p.on('request', r => {
      if (r.method() === 'POST' && /\/channels\/\d+\/messages$/.test(new URL(r.url()).pathname)) sent.push(r.postDataJSON().content)
    })
    await f.go(p, `#/c/${split ? f.demo.kimaki.id : f.demo.thread.id}`)
    const main = p.locator('.chat:not(.split) .composer textarea').first()
    if (split) {
      await main.fill('Main draft')
      await p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first().click()
    }
    const pane = p.locator(split ? '.split-panel .chat' : '.chat:not(.split)').first()
    const row = pane.locator(`#m-${rowId}`)
    const box = pane.locator('.composer textarea').first()
    await row.focus()
    await p.keyboard.press('r')
    const ping = pane.locator('.reply-ping')
    await ping.click()
    expect(await ping.getAttribute('aria-pressed')).toBe('false')
    await box.fill(draft)
    await select(box)
    const shot = async (name: string) => {
      await frame(p)
      const dir = process.env['HUB_SCREENSHOTS']
      if (dir) await p.screenshot({ path: `${dir}/${name}-${theme}.png` })
    }
    return { p, box, main, pane, row, ping, sent, shot }
  }

  test.skipIf(!behaviour)(`a switcher inside composition leaves the pending reply unsent ${theme}`, async () => {
    const { p, box, ping, sent, shot } = await open()
    try {
      await marked(box, 'compositionstart')
      await p.keyboard.press('Control+k')
      const search = p.locator('.switcher input')
      await search.fill('Search words')
      await shot('switcher-open')
      await p.keyboard.press('Escape')
      await search.waitFor({ state: 'detached' })
      expect(await range(box)).toEqual([5, 10, 'backward'])
      // A key without its IME flag before the field's compositionend must not
      // become an ordinary send or cancel the existing reply.
      for (const key of ['Escape', 'Enter']) await box.evaluate((el, key) =>
        el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })), key)
      await marked(box, 'compositionend')
      await shot('switcher-closed')
      expect.soft(sent).toEqual([])
      expect.soft(await ping.count()).toBe(1)
      expect(await box.inputValue()).toBe(draft)
      await p.keyboard.insertText('確定')
      expect(await box.inputValue()).toBe('Left 確定 right')
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`attachment dialog during composition returns formatting to just the reply selection ${theme}`, async () => {
    const { p, box, pane, ping, sent, shot } = await open()
    try {
      await pane.locator('.composer input[type=file]').first().setInputFiles({ name: 'keep.txt', mimeType: 'text/plain', buffer: Buffer.from('Unrelated file') })
      await select(box)
      await marked(box, 'compositionstart')
      await p.getByRole('button', { name: 'Modify Attachment' }).click()
      const dialog = p.getByRole('dialog', { name: 'Modify Attachment' })
      await dialog.waitFor()
      await marked(box, 'compositionend')
      expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await shot('attachment')
      await p.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      await box.focus()
      await frame(p)
      expect.soft(await p.getByRole('toolbar', { name: 'Formatting' }).count()).toBe(1)
      const folded = () => p.evaluate(() => document.documentElement.dataset.sideCollapsed)
      const before = await folded()
      await p.keyboard.press('Control+b')
      await shot('format-return')
      expect.soft(await folded()).toBe(before)
      expect(await box.inputValue()).toBe('Left **exact** right')
      expect.soft(await range(box)).toEqual([7, 12, 'backward'])
      expect(await ping.getAttribute('aria-pressed')).toBe('false')
      expect(await pane.locator('.upload-tile[aria-label="keep.txt"]').count()).toBe(1)
      expect(sent).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`Tab after cold microphone interruption restores the split selection before Q ${theme}`, async () => {
    const { p, main, row, pane, box, ping, sent, shot } = await open(true)
    try {
      await p.evaluate(() => {
        navigator.mediaDevices.getUserMedia = () => new Promise((_, reject) => {
          window.addEventListener('release-test-mic', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true })
        })
      })
      await pane.getByRole('button', { name: 'Add to message' }).press('Enter')
      await p.getByRole('menuitem', { name: 'Record voice message' }).click()
      await pane.locator('.recording-label[aria-busy=true]').waitFor()
      await shot('pending-split')
      await p.evaluate(() => {
        window.dispatchEvent(new Event('vocorum:resumed'))
        window.dispatchEvent(new Event('release-test-mic'))
      })
      await box.waitFor()
      await p.evaluate(() => (document.activeElement as HTMLElement).blur())
      await p.keyboard.press('Tab')
      await shot('split-tab')
      expect(await box.evaluate(el => el === document.activeElement)).toBe(true)
      expect.soft(await range(box)).toEqual([5, 10, 'backward'])
      await p.keyboard.press('Control+i')
      await row.focus()
      await p.keyboard.press('q')
      await shot('split-quote')
      expect.soft(await box.inputValue()).toBe('> Quoted line\nLeft *exact* right')
      expect(await main.inputValue()).toBe('Main draft')
      expect(await ping.getAttribute('aria-pressed')).toBe('false')
      expect(sent).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`browser composition replaces the selected range once before a dialog and a real send ${theme}`, async () => {
    const { p, box, pane, ping, sent, shot } = await open()
    try {
      await pane.locator('.composer input[type=file]').first().setInputFiles({ name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('One') })
      const modify = p.getByRole('button', { name: 'Modify Attachment' })
      await modify.waitFor()
      await select(box)
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.imeSetComposition', { text: '手紙', selectionStart: 2, selectionEnd: 2 })
      expect(await box.inputValue()).toBe('Left 手紙 right')
      await p.keyboard.press('Control+/')
      // Chromium flags that chord as composing. Only an explicit pointer
      // action opens the attachment dialog and commits the browser's preedit.
      expect(await p.getByRole('dialog').count()).toBe(0)
      await modify.click()
      const dialog = p.getByRole('dialog', { name: 'Modify Attachment' })
      await dialog.waitFor()
      await shot('native-mark')
      await p.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      expect(await ping.getAttribute('aria-pressed')).toBe('false')
      expect(sent).toEqual([])
      expect(await box.inputValue()).toBe('Left 手紙 right')
      const posted = p.waitForRequest(r => r.method() === 'POST' && r.url().endsWith(`/channels/${f.demo.thread.id}/messages`))
      await box.press('Enter')
      await expect.poll(() => sent, { timeout: 2500 }).toEqual(['Left 手紙 right'])
      expect((await posted).postDataJSON()).toMatchObject({ message_reference: { message_id: rowId }, allowed_mentions: { replied_user: false }, attachmentIds: [expect.any(String)] })
      await expect.poll(() => box.inputValue()).toBe('')
      await box.fill('Next message')
      await box.press('Enter')
      await expect.poll(() => sent).toEqual(['Left 手紙 right', 'Next message'])
    } finally { await p.context().close() }
  })
}
