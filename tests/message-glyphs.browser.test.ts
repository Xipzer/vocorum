import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Check the painted shape: the face has open eyes and a smile, the pin a solid head.
const shape = (button: Locator) => button.locator('svg path').first().evaluate(el => {
  const path = el as SVGPathElement
  const inside = (x: number, y: number) => path.isPointInFill(new DOMPoint(x, y))
  return {
    d: path.getAttribute('d'),
    filled: getComputedStyle(path).fill !== 'none' && getComputedStyle(path).stroke === 'none',
    ink: [inside(12, 10), inside(8, 10), inside(16, 10), inside(12, 16)],
  }
})

test.skipIf(!behaviour)('Add reaction and Pin use the same solid icons in the chat and its menu', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Message actions' })
  const message = await thread.send('An example.')
  await message.react('👍')
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`#m-${message.id}`)
    await row.hover()
    const face = await shape(row.locator('.message-actions [aria-label="Add reaction"]'))
    const pin = await shape(p.locator('.chat-header [aria-label="Pinned messages"]'))
    expect.soft(face).toMatchObject({ filled: true, ink: [true, false, false, false] })
    expect.soft(pin.filled && pin.ink[0]).toBe(true)
    expect(await shape(row.locator('.reactions .add'))).toEqual(face)
    await p.keyboard.down('Shift')
    const bar = row.locator('.message-actions.shift')
    expect(await shape(bar.getByRole('button', { name: 'Pin Message' }))).toEqual(pin)
    expect(await shape(bar.getByRole('button', { name: 'Add reaction' }))).toEqual(face)
    await p.keyboard.up('Shift')
    await row.locator('.markdown').first().click({ button: 'right' })
    expect(await shape(p.getByRole('menuitem', { name: 'Pin Message', exact: true }))).toEqual(pin)
    expect(await shape(p.getByRole('menuitem', { name: 'Add Reaction', exact: true }))).toEqual(face)
  } finally { await p.context().close() }
}, 60_000)
