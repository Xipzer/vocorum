import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const post = await f.demo.kimaki.send('Bring the harbour map')
  await post.pin()
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour)(`Escape returns from a desktop popout without stealing focus from the draft, ${theme}`, async () => {
  const p = await f.page('desktop', { theme }, { windows: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.app > .chat .composer textarea').first()
    const draft = 'Harbour map\nKeep both lines.'
    await box.fill(draft)
    const panel = p.locator('.side-panel.popout')
    for (const [button, control] of [
      ['.chat-header [aria-label="Pinned Messages"]', '[aria-label="Jump to message"]'],
      ['.chat-header [aria-label="Threads"]', '[aria-label="Search thread names"]'],
      ['.inbox-button', '[role="tab"]'],
      ['.agents-button', '[role="tab"]'],
      ['.machines-button', '[role="tab"]'],
    ] as const) {
      const opener = p.locator(button).first()
      await opener.press('Enter')
      const inside = panel.locator(control).first()
      await inside.waitFor()
      if (button === '.inbox-button') {
        const bar = (await p.locator('.titlebar').boundingBox())!
        expect((await panel.boundingBox())!.y).toBeGreaterThan(bar.y + bar.height)
      }
      if (button.startsWith('.chat-header') || button === '.inbox-button') {
        const edge = await panel.evaluate(el => {
          const style = getComputedStyle(el)
          const head = getComputedStyle(el.querySelector('.panel-head')!)
          const chat = getComputedStyle(document.querySelector('.chat-header')!)
          return { raised: style.backgroundColor !== chat.backgroundColor, continuous: head.backgroundColor === 'rgba(0, 0, 0, 0)' || head.backgroundColor === style.backgroundColor }
        })
        expect(edge, button).toEqual({ raised: true, continuous: true })
      }
      await inside.focus()
      expect(await inside.evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect.soft(await opener.evaluate(el => el === document.activeElement), button).toBe(true)
    }

    // These popouts are not modal. Escape while writing keeps his place.
    await p.locator('.inbox-button').press('Enter')
    await panel.waitFor()
    await box.focus()
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 12))
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    expect(await box.evaluate((el: HTMLTextAreaElement) => [el === document.activeElement, el.value, el.selectionStart, el.selectionEnd])).toEqual([true, draft, 3, 12])
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('a popout opened with the keyboard takes the next Tab; with the mouse, or from a field, the focus stays', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.app > .chat .composer textarea').first(), panel = p.locator('.side-panel.popout')
    const inside = () => panel.evaluate((el) => el.contains(document.activeElement))
    for (const button of ['.agents-button', '.machines-button', '.inbox-button', '.chat-header [aria-label="Pinned Messages"]']) {
      const opener = p.locator(button).first()
      await box.focus()
      await p.keyboard.press('Tab')
      await opener.focus()
      await p.keyboard.press('Enter')
      await panel.waitFor()
      await expect.poll(inside, { message: button }).toBe(true)
      expect(await panel.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')
      // The pins come from the hub: until they are here there is nothing in the panel for Tab to go to.
      await panel.locator('button:visible, [tabindex="0"]:visible').first().waitFor()
      await p.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab')
      expect(await inside(), button).toBe(true)
      expect(await panel.evaluate((el) => el !== document.activeElement && !el.hasAttribute('tabindex')), button).toBe(true)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect(await opener.evaluate((el) => el === document.activeElement), button).toBe(true)

      await box.focus()
      await opener.click()
      await panel.waitFor()
      await p.waitForTimeout(150)
      expect(await inside(), button).toBe(false)
      await opener.click()
      await panel.waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
}, 60_000)
