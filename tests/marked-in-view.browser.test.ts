// On touch the bar of what is new is the way to its line, and goes once that is in view. Marked unread with its line in view it
// stood over the chat for a frame or two; with the line out of view it is there as ever.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

test('a message in view marked unread gets its line, and no bar blinks over the chat', async () => {
  const chat = await f.demo.kimaki.threads.create({ name: 'Marked' }), ids: string[] = []
  for (let i = 0; i < 40; i++) ids.push((await chat.send(`Line ${i}\nand more`)).id)
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${chat.id}`)
    await p.locator(`#m-${ids.at(-1)}`).waitFor()
    await p.waitForTimeout(800)
    await p.evaluate(() => {
      const w = window as unknown as { bars: number }
      w.bars = 0
      const look = () => { if (document.querySelector('.new-bar')) w.bars++; requestAnimationFrame(look) }
      look()
    })
    await p.locator(`#m-${ids[36]}`).dispatchEvent('contextmenu')
    await p.getByRole('menuitem', { name: 'Mark Unread' }).tap()
    await p.locator('.new-divider').waitFor()
    await p.waitForTimeout(600)
    expect(await p.evaluate(() => (window as unknown as { bars: number }).bars), 'frames with the bar').toBe(0)
  } finally { await p.context().close() }
}, 60_000)
