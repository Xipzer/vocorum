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

// The face fills its drawing (22 of 24), so the box's button draws it smaller: Discord's is 16 across on a computer
// (14a), 18.7 on an iPhone and 18 on an iPad. It had grown to 20 on all three with the solid face.
for (const [name, size, how, across] of [['computer', 'desktop', {}, 16], ['phone', { width: 440, height: 956 }, { touch: true }, 18.3], ['iPad', { width: 1032, height: 1376 }, { touch: true }, 18.3]] as const) test.skipIf(!behaviour)(`the message box's smiley is Discord's size on a ${name}`, async () => {
  const p = await f.page(size, {}, how)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const got = await p.locator('.composer .emoji-button > svg').evaluate((el) => { const path = el.querySelector('path')! as SVGPathElement; return el.getBoundingClientRect().width * path.getBBox().width / 24 })
    expect(Math.abs(got - across)).toBeLessThan(0.3)
  } finally { await p.context().close() }
}, 60_000)

// One set for every device (Xipz, 23 Dec): a menu's row wears the same drawing on a computer, an iPad and a phone, solid
// but for what has nothing to fill, and the bookmark is a line until something is saved.
test.skipIf(!behaviour)('a computer, an iPad and a phone draw a message and a channel menu with the same icons', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'One set' })
  const message = await thread.send('An example.')
  const seen: Record<string, Record<string, string>> = {}
  for (const [name, size, how] of [['computer', 'desktop', {}], ['phone', { width: 440, height: 956 }, { touch: true }], ['iPad', { width: 1032, height: 1376 }, { touch: true }]] as const) {
    const p = await f.page(size, {}, how)
    const rows = (seen[name] = {} as Record<string, string>)
    const read = async () => Object.assign(rows, Object.fromEntries(await p.getByRole('menuitem').evaluateAll((all) => all.flatMap((el) => { const svg = el.querySelector('svg'), d = svg?.querySelector('path')?.getAttribute('d'); return d ? [[(el as HTMLElement).innerText.split('\n')[0]!, `${svg!.getAttribute('fill') === 'none' ? 'line' : 'solid'} ${d}`]] : [] }))))
    const hold = async (selector: string) => { const at = p.locator(selector).filter({ visible: true }).first(), b = (await at.boundingBox())!; await at.dispatchEvent('contextmenu', { clientX: b.x + 20, clientY: b.y + b.height / 2, button: 2 }); await p.getByRole('menuitem').first().waitFor() }
    try {
      await f.go(p, `#/c/${thread.id}`)
      await hold(`#m-${message.id} .markdown`)
      await read()
      await p.keyboard.press('Escape')
      await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
      if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.waitForTimeout(500)
      await hold(`.sidebar [data-nav="${f.demo.kimaki.id}"]`)
      await read()
    } finally { await p.context().close() }
  }
  const { computer, phone, iPad } = seen as Record<'computer' | 'phone' | 'iPad', Record<string, string>>
  for (const other of [phone, iPad]) {
    const both = Object.keys(computer).filter((label) => other[label])
    expect(both).toEqual(expect.arrayContaining(['Bookmark Message', 'Mark Unread', 'Notification Settings', 'Edit Channel']))
    expect(Object.fromEntries(both.map((label) => [label, other[label]]))).toEqual(Object.fromEntries(both.map((label) => [label, computer[label]])))
  }
  expect(computer['Bookmark Message']).toMatch(/^line/)
  for (const label of ['Mark Unread', 'Notification Settings', 'Edit Channel', 'Copy Text']) expect(computer[label]).toMatch(/^solid/)
}, 90_000)

// The bolt is Interrupt's alone beside the message box (Xipz, 23 Dec): Machines wears a server, on its button and its panel.
for (const [name, size, how] of [['computer', 'desktop', {}], ['phone', { width: 440, height: 956 }, { touch: true }]] as const) test.skipIf(!behaviour)(`Machines wears the same server on its button and its panel, a ${name}`, async () => {
  const p = await f.page(size, {}, how)
  const drawn = (at: Locator) => at.locator('svg path').first().getAttribute('d')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    const button = p.getByRole('button', { name: /^Machines/ }).filter({ visible: true }).first()
    const server = await drawn(button), agents = await drawn(p.getByRole('button', { name: /^Agents/ }).filter({ visible: true }).first())
    // Two bars and four lights.
    expect(server!.match(/z/g)).toHaveLength(6)
    expect(server).not.toBe(agents)
    await button.click()
    const head = p.locator('.side-panel .panel-icon').first()
    await head.waitFor({ state: 'attached' })
    expect(await head.locator('path').getAttribute('d')).toBe(server)
  } finally { await p.context().close() }
}, 60_000)
