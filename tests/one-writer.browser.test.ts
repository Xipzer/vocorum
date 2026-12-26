// One part places a chat's list (R007): whatever happens in it, every write of its position comes from follow.ts. A
// second writer has its own idea of where he is, and when both act in one frame he is moved. Watched in the running
// page, as scrollIntoView, scrollTo and focus() do not show in a search of the sources.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { otherWriters, watchWriters } from './list-writers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: opening, older pages, a jump, an edit, keys, the message box and new messages are all placed by one part`, async () => {
  const room = await f.demo.kimaki.threads.create({ name: `One hand ${size}` })
  const ids: string[] = []
  for (let i = 0; i < 160; i++) ids.push((await room.send(`No ${i}.\nA second line of it.`)).id)
  const p = await f.page(size)
  try {
    await watchWriters(p)
    await p.goto('about:blank')
    await f.go(p, `#/c/${room.id}`)
    const list = p.locator('.app > .chat .chat-history'), box = p.locator('.composer textarea').first()
    const rest = (ms = 700) => p.waitForTimeout(ms)
    await rest()
    // New messages at the end; the box grows over them.
    await room.send('One more')
    await box.fill('one\ntwo\nthree\nfour\nfive')
    await rest()
    await box.fill('')
    // A jump far up, and rows that change above and below him there.
    await p.evaluate((h) => { location.hash = h }, `#/c/${room.id}/${ids[40]}`)
    await p.locator(`#m-${ids[40]}`).waitFor()
    await rest(1200)
    await (await room.messages.fetch(ids[38]!)).edit('Now\nit\nis\nmuch\nlonger')
    await rest()
    if (size === 'desktop') {
      await list.hover()
      for (let i = 0; i < 12; i++) { await p.mouse.wheel(0, -900); await rest(60) }
      await rest()
      await list.focus()
      for (const key of ['ArrowUp', 'ArrowUp', 'ArrowUp', 'PageDown', 'PageUp', 'F6', 'F6', 'End']) { await p.keyboard.press(key); await rest(250) }
    }
    await rest()
    const { others, all } = await otherWriters(p)
    expect(all, 'the watch sees writes').toBeGreaterThan(3)
    expect(others).toEqual([])
  } finally { await p.context().close() }
}, 90_000)
