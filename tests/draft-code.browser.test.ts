import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const phone of [false, true]) {
  test.skipIf(!ready)(`${phone ? 'phone app' : 'desktop'}: fenced drafts keep native editing and send exactly once`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Review a code sample' })
    const p = await f.page(phone ? 'phone' : 'desktop', {}, { touch: phone, ios: phone })
    try {
      await f.go(p, `#/c/${thread.id}`)
      const box = p.locator('.composer textarea').first(), ink = p.locator('.composer .slash-backdrop')
      const body = 'Visit https://example.org\n```ts\nconst title = "日本語"\nhttps://example.org/code\n'
      await box.fill(body)
      expect(await ink.locator('.draft-url').allTextContents()).toEqual(['https://example.org'])
      const draft = body + '```\nRead https://example.org/end'
      await box.fill(draft)
      expect(await ink.locator('.draft-url').allTextContents()).toEqual(['https://example.org', 'https://example.org/end'])
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 20))
      await ink.waitFor({ state: 'hidden' })
      expect(await box.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(draft.slice(8, 20))
      await box.press('End')
      await ink.waitFor()
      await box.dispatchEvent('compositionstart')
      await ink.waitFor({ state: 'hidden' })
      await box.dispatchEvent('compositionend')
      await ink.waitFor()
      const long = body.repeat(20)
      await box.fill(long)
      await box.evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
      await expect.poll(() => box.evaluate(el => {
        const paint = el.parentElement!.querySelector('.slash-backdrop > div')!
        return Math.abs(paint.getBoundingClientRect().top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop) + el.scrollTop)
      })).toBeLessThan(1)
      expect(await box.inputValue()).toBe(long)
      await box.fill('ordinary prose')
      expect(await ink.count()).toBe(0)
      await box.fill(draft)
      if (phone) await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).tap()
      else await box.press('Enter')
      await expect.poll(async () => (await thread.messages.fetch()).filter(m => m.content === draft).size).toBe(1)
      expect(await box.inputValue()).toBe('')
    } finally { await p.context().close() }
  }, 30_000)
}

// His report of 15 Dec: a backtick made all of the draft's text larger, and closing the block left it so.
for (const phone of [false, true]) {
  test.skipIf(!ready)(`${phone ? 'phone app' : 'desktop'}: code marks never change the size of the draft's text, open or closed`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Write about code' })
    const p = await f.page(phone ? 'phone' : 'desktop', {}, { touch: phone, ios: phone })
    try {
      await f.go(p, `#/c/${thread.id}`)
      const box = p.locator('.composer textarea').first()
      const type = () => box.evaluate((el: HTMLTextAreaElement) => {
        const said = (e: Element) => { const s = getComputedStyle(e); return `${s.fontSize} ${s.lineHeight} ${s.fontFamily} ${s.fontWeight} ${s.letterSpacing}` }
        return [...new Set([el, ...el.parentElement!.querySelectorAll('.slash-backdrop, .slash-backdrop *')].map(said))]
      })
      await box.fill('Read the notes')
      const plain = await type()
      expect(plain).toHaveLength(1)
      for (const draft of ['Read the `notes', 'Read the `notes`', 'Read the `notes` again', '```', '```\nnotes', '```\nnotes\n```', '```\nnotes\n```\nRead them'])  {
        await box.fill('')
        await box.pressSequentially(draft.split('\n')[0]!)
        await box.fill(draft)
        expect(await type(), draft).toEqual(plain)
      }
    } finally { await p.context().close() }
  }, 30_000)
}
