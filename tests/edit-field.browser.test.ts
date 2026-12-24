import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LONG = Array.from({ length: 8 }, (_, i) => `line ${i + 1} of a longer message`).join('\n')
const post = (p: Page, channel: string, contents: string[]) => p.evaluate(async ([id, all]) => {
  for (const content of all) await fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
}, [channel, contents] as const)
const row = (p: Page, text: string) => p.locator('.messages .message').filter({ hasText: text }).last()
const edit = async (p: Page, text: string) => {
  await row(p, text).dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 400 })
  await p.getByRole('menuitem', { name: /^Edit/ }).or(p.getByRole('button', { name: /^Edit/ })).last().click()
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  return p.locator('.edit-box textarea')
}

for (const [name, size, how] of [['a computer', 'desktop', {}], ['a phone', 'phone', { touch: true, ios: true }], ['an iPad', { width: 1366, height: 1024 }, { touch: true, ios: true }]] as const)
  test.skipIf(!behaviour)(`${name}: a message is edited in a field as tall as its words, in the chat's own text, from its end`, async () => {
    const p = await f.page(size, {}, how)
    try {
      const { id } = await f.demo.kimaki.threads.create({ name: 'Long words' })
      await f.go(p, `#/c/${id}`)
      await post(p, id, [LONG])
      const words = row(p, 'line 8').locator('.markdown').first()
      await words.waitFor()
      const said = await words.evaluate((e) => ({ size: getComputedStyle(e).fontSize, line: getComputedStyle(e).lineHeight, height: e.getBoundingClientRect().height }))
      const field = await edit(p, 'line 8')
      const at = () => field.evaluate((e: HTMLTextAreaElement) => ({ caret: e.selectionStart, hidden: e.scrollHeight - e.clientHeight, size: getComputedStyle(e).fontSize, line: getComputedStyle(e).lineHeight, height: e.getBoundingClientRect().height }))
      const now = await at()
      expect(now.caret, 'the caret').toBe(LONG.length)
      expect(now.hidden, 'words out of view').toBeLessThanOrEqual(0)
      expect([now.size, now.line]).toEqual([said.size, said.line])
      expect(now.height).toBeGreaterThanOrEqual(said.height)
      await p.keyboard.press('Shift+Enter')
      await p.keyboard.type('and one more')
      expect(await field.inputValue()).toBe(`${LONG}\nand one more`)
      expect((await at()).hidden, 'words out of view after a line more').toBeLessThanOrEqual(0)
    } finally { await p.context().close() }
  }, 60_000)
