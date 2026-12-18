import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const phone of [false, true]) {
  test.skipIf(!behaviour)(`Floating Workspace follows available room and keyboard focus, ${theme} ${phone ? 'app' : 'desktop'}`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', { theme }, { ios: phone, windows: !phone })
    if (engine === 'webkit') await pairedEvents(f, p)
    const t = await f.demo.kimaki.threads.create({ name: 'Coastal charts' })
    const file = new AttachmentBuilder(Buffer.from('# Coast\n\n' + 'Survey point\n\n'.repeat(80)), { name: 'coast.md' })
    const post = await t.send({ files: [file] })
    try {
      await f.go(p, `#/c/${t.id}`)
      const inline = p.locator(`#m-${post.id}`).getByRole('button', { name: 'Open in Workspace' })
      const header = p.locator('.chat-header [aria-label^="Workspace"]').first()
      const pop = p.locator('.workspace-pop')
      const draft = p.locator('.app > .chat .composer textarea').first()
      const text = 'First line\nSecond line\nKeep this draft'
      await draft.fill(text)
      await (phone ? inline : header).press('Enter')
      await pop.locator('.look-doc h1').waitFor()
      expect.soft(await pop.evaluate(el => el.contains(document.activeElement))).toBe(true)
      if (phone) {
        const toggle = pop.getByRole('button', { name: 'Full screen' })
        await toggle.press('Enter')
        await p.setViewportSize({ width: 680, height: 330 })
        await expect.poll(() => pop.evaluate(el => el.getBoundingClientRect().top)).toBe(0)
        expect(await pop.getByLabel('Smaller').evaluate(el => {
          const r = el.getBoundingClientRect()
          return el === document.activeElement && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })).toBe(true)
        await p.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
        expect(await inline.evaluate(el => el === document.activeElement)).toBe(true)
      } else {
        const edge = pop.getByRole('separator', { name: 'Resize the Workspace' })
        const initial = (await pop.boundingBox())!.width
        await edge.press('ArrowLeft')
        expect.soft((await pop.boundingBox())!.width).toBeGreaterThan(initial)
        await pop.locator('.look-body').evaluate(el => { el.scrollTop = 180 })
        await p.locator('.col-handle.col-side').dblclick()
        await expect.poll(() => pop.evaluate(el => document.querySelector('.app > .chat')!.getBoundingClientRect().right - el.getBoundingClientRect().right)).toBeCloseTo(8, 0)
        expect(await pop.locator('.look-body').evaluate(el => el.scrollTop)).toBe(180)
        await p.locator('.col-handle.col-side').dblclick()
        await p.setViewportSize({ width: 1024, height: 300 })
        await expect.poll(() => pop.evaluate(el => document.querySelector('.app > .chat .footer')!.getBoundingClientRect().top - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(7.5)
        await pop.getByLabel('Cover the chat').focus()
        await p.setViewportSize({ width: 460, height: 534 })
        await p.locator('.wsp-sheet').waitFor()
        expect(await pop.evaluate(el => el.contains(document.activeElement))).toBe(true)
        await p.setViewportSize({ width: 1440, height: 900 })
        await edge.waitFor()
        await p.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
        expect(await header.evaluate(el => el === document.activeElement)).toBe(true)

        await header.press('Enter')
        await pop.waitFor()
        await draft.focus()
        await draft.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 8))
        await p.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
        expect(await draft.evaluate((el: HTMLTextAreaElement) => [el === document.activeElement, el.selectionStart, el.selectionEnd])).toEqual([true, 2, 8])

        // The original message and the focused file toolbar disappear together.
        await inline.press('Enter')
        await pop.locator('.look-doc h1').waitFor()
        await pop.getByLabel('Close', { exact: true }).focus()
        await post.delete()
        await inline.waitFor({ state: 'detached' })
        await pop.locator('.wsp-empty').waitFor()
        expect(await pop.evaluate(el => el.contains(document.activeElement))).toBe(true)
        await p.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
        expect(await p.locator('.app > .chat .chat-history').evaluate(el => el === document.activeElement)).toBe(true)
      }
      expect(await draft.inputValue()).toBe(text)
    } finally { await p.context().close() }
  }, 30_000)
}
