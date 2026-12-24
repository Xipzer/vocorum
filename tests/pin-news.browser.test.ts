// Live pins announce a change in their own chat. Reading a message, or just
// opening the panel while its request fails, has not shown the new pin.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('a pin preview hides a value even when the preview ends inside it', async () => {
  const room = f.demo.kimaki
  const p = await f.page('desktop')
  const line = ['FIXTURE', 'PASSWORD'].join('_') + '=' + 'sample'.repeat(4)
  const note = await room.send('Before'.padEnd(581, '.') + '\n' + line)
  try {
    await note.pin()
    await f.go(p, `#/c/${room.id}`)
    await p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
    const pin = p.locator('.pin-text', { hasText: 'Before' })
    await pin.waitFor()
    expect((await pin.innerText()).includes('••••••')).toBe(true)
  } finally { await note.unpin(); await p.context().close() }
})

test.skipIf(!ready)('the open list follows its messages: an edit, one unpinned elsewhere and one deleted, also older than the chat has loaded', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Harbour' })
  const [edited, unpinned, deleted] = [await room.send('Ferry at six'), await room.send('Bus at seven'), await room.send('Train at eight')]
  for (const m of [edited, unpinned, deleted]) await m.pin()
  for (let i = 0; i < 70; i++) await room.send(`Filler ${i}`)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${room.id}`)
    await p.locator('.message', { hasText: 'Filler 69' }).waitFor()
    expect(await p.locator(`#m-${edited.id}`).count()).toBe(0)
    await p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
    const words = p.locator('.pins-panel .pin-text')
    await expect.poll(() => words.count()).toBe(3)
    const shown = async () => (await words.allInnerTexts()).map((t) => t.trim())
    await unpinned.unpin()
    await deleted.delete()
    await expect.poll(shown).toEqual(['Ferry at six'])
    // An edit alone changes nothing of which messages are pinned.
    await p.waitForTimeout(1500)
    await edited.edit('Ferry at half past six')
    await expect.poll(shown).toEqual(['Ferry at half past six'])
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`a pin stays new until the list loads, ${theme}`, async () => {
  const p = await f.page({ width: 1600, height: 1000 }, { theme }, { windows: true })
  const room = f.demo.kimaki
  const note = await room.send('Sailing times for the morning crossing')
  try {
    await f.go(p, `#/c/${room.id}`)
    const pins = p.getByRole('button', { name: 'Pinned Messages', exact: true })
    const marked = () => pins.evaluate(el => getComputedStyle(el, '::after').content !== 'none')
    await p.locator(`#m-${note.id}`).waitFor()
    expect(await marked()).toBe(false)
    await note.pin()
    await p.locator('.message.system', { hasText: 'pinned a message' }).last().waitFor()
    if (stage) await p.screenshot({ path: `${shots}/${stage}-pins-${theme}.png` })
    if (stage === 'before') return
    await expect.poll(marked).toBe(true)
    await p.route(`**/channels/${room.id}/pins`, route => route.fulfill({ status: 500, body: 'Pins unavailable' }), { times: 1 })
    await pins.click()
    await p.locator('.pins-panel .not-loaded').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.pins-panel').waitFor({ state: 'detached' })
    expect(await marked()).toBe(true)
    await pins.click()
    await p.locator('.pin', { hasText: 'morning crossing' }).waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.pins-panel').waitFor({ state: 'detached' })
    expect(await marked()).toBe(false)
    await note.unpin()
    await note.pin()
    await expect.poll(marked).toBe(true)
    await note.unpin()
    await expect.poll(marked).toBe(false)
  } finally { await p.context().close() }
}, 90_000)
