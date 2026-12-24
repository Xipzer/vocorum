import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

type Page = Awaited<ReturnType<Fold['page']>>
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (name: string) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  const p: Page = await f.page('desktop')
  await f.go(p, `#/c/${thread.id}`)
  const box = p.locator('.composer textarea').first()
  await box.click()
  return { p, box, thread }
}
const undo = (p: Page) => p.keyboard.press('Control+z')
// A step that is passed over is followed by the next one, a moment later.
const redo = async (p: Page) => { await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(60) }

test.skipIf(!behaviour)('Undo takes back a format, a picked emoji and a closed emoji name, and Redo brings each again', async () => {
  const { p, box } = await open('Steps back')
  const cases: Array<[string, () => Promise<void>, string, string]> = [
    ['a format', async () => { await p.keyboard.type('one two'); for (let i = 0; i < 3; i++) await p.keyboard.press('Shift+ArrowLeft'); await p.keyboard.press('Control+b') }, 'one **two**', 'one two'],
    ['a pick from the list', async () => { await p.keyboard.type('hey :smile'); await p.locator('.palette').waitFor(); await p.keyboard.press('Tab') }, 'hey 😄 ', 'hey :smile'],
    ['a name closed with a colon', () => p.keyboard.type('hey :tada:'), 'hey 🎉', 'hey :tada'],
    ['a pick from the picker', async () => {
      await p.keyboard.type('hey ')
      await p.locator('.composer .emoji-button').click()
      await p.getByRole('dialog').getByRole('searchbox').or(p.getByPlaceholder(/emoji/i)).first().waitFor()
      await p.locator('.emoji-cell').first().click()
      await p.keyboard.press('Escape')
    }, '', 'hey '],
  ]
  for (const [what, act, after, before] of cases) {
    await act()
    // The picker gives its emoji as it closes, a moment after the click.
    if (!after) await expect.poll(() => box.inputValue()).not.toBe(before)
    const done = after || await box.inputValue()
    expect(await box.inputValue(), what).toBe(done)
    expect(done, what).not.toBe(before)
    await undo(p)
    expect(await box.inputValue(), `${what}, taken back`).toBe(before)
    await redo(p)
    expect(await box.inputValue(), `${what}, again`).toBe(done)
    await p.keyboard.press('Control+a')
    await p.keyboard.press('Backspace')
    await p.keyboard.press('Escape')
    expect(await box.inputValue()).toBe('')
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Undo and Redo after a message is sent never bring words of an earlier one', async () => {
  const { p, box } = await open('Steps of before')
  await p.keyboard.type('old words')
  await p.keyboard.press('Control+a')
  await p.keyboard.type('new words')
  await p.keyboard.press('Enter')
  await expect.poll(() => box.inputValue()).toBe('')
  for (let i = 0; i < 4; i++) { await undo(p); expect(await box.inputValue()).toBe('') }
  for (let i = 0; i < 4; i++) { await redo(p); expect(await box.inputValue()).toBe('') }
  await p.keyboard.type('later')
  const seen = new Set<string>()
  for (let i = 0; i < 9; i++) { await undo(p); seen.add(await box.inputValue()) }
  expect(await box.inputValue()).toBe('')
  for (let i = 0; i < 9; i++) { await redo(p); seen.add(await box.inputValue()) }
  expect(await box.inputValue()).toBe('later')
  expect([...seen].filter((words) => !'later'.startsWith(words)), engine).toEqual([])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a draft emptied by mistake comes back with Undo, also after a letter typed since', async () => {
  const { p, box } = await open('Emptied by mistake')
  await p.keyboard.type('a long draft')
  await p.keyboard.press('Control+a')
  await p.keyboard.press('Backspace')
  await p.keyboard.type('x')
  await undo(p)
  if (await box.inputValue() === '') await undo(p)
  expect(await box.inputValue()).toBe('a long draft')
  await p.context().close()
}, 60_000)
