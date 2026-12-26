// Under a finger the chat's small controls answer 44pt, on a phone and on an iPad: Jump to present (drawn 40,
// as Discord's) and the message sheet's Edit, two words in the line under its reactions (it was 24 by 18).
// Edit takes nothing from the reactions above it or the row below.

import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  thread = await f.demo.kimaki.threads.create({ name: 'A long read' })
  for (let i = 0; i < 60; i++) await thread.send(`Line ${i}\nand the one under it.`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** How far a press answers, across and down through the middle of a control, in whole px. */
const reach = (p: Page, selector: string) => p.locator(selector).filter({ visible: true }).first().evaluate((el) => {
  const r = el.getBoundingClientRect(), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
  const run = (dx: number, dy: number) => { let n = 0; while (n < 60 && el.contains(document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)))) n++; return n }
  return { across: run(-1, 0) + run(1, 0) + 1, down: run(0, -1) + run(0, 1) + 1 }
})

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: Jump to present and the sheet's Edit answer 44pt`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${thread.id}`)
      const history = p.locator('.app > .chat .chat-history')
      await history.getByText('Line 59').waitFor()
      await expect.poll(async () => { await history.evaluate((el) => { el.scrollTop -= 900 }); return p.locator('.present-button').count() }).toBe(1)
      await p.waitForTimeout(400)
      expect((await p.locator('.present-button').boundingBox())!.width).toBe(40)
      const jump = await reach(p, '.present-button')
      expect(jump.across, 'Jump to present across').toBeGreaterThanOrEqual(44)
      expect(jump.down, 'Jump to present down').toBeGreaterThanOrEqual(44)

      const at = (await history.locator('.message .markdown').filter({ visible: true }).last().boundingBox())!
      await history.locator('.message .markdown').filter({ visible: true }).last().dispatchEvent('contextmenu', { clientX: at.x + 40, clientY: at.y + 8, button: 2 })
      const sheet = p.locator('.sheet-layer.phone .sheet')
      await sheet.locator('.sheet-double-tap-edit').waitFor()
      await p.waitForTimeout(600)
      const edit = await reach(p, '.sheet-double-tap-edit')
      expect(edit.across, 'Edit across').toBeGreaterThanOrEqual(44)
      expect(edit.down, 'Edit down').toBeGreaterThanOrEqual(44)
      // A reaction above keeps its foot, and the first row its top.
      const own = await sheet.evaluate((el) => [...el.querySelectorAll<HTMLElement>('.sheet-quick, .sheet-item')].filter((b) => b.offsetWidth).slice(0, 9).every((b) => {
        const r = b.getBoundingClientRect(), x = r.x + r.width / 2
        return r.bottom > innerHeight || [r.top + 2, r.bottom - 2].every((y) => b.contains(document.elementFromPoint(x, y)))
      }))
      expect(own, 'the controls beside it keep their own').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 1032, height: 1376 }]] as const)
  test.skipIf(!behaviour)(`${name}: Copy on code answers 44pt, on one line, on a folded card and on a diff`, async () => {
    const code = await f.demo.kimaki.threads.create({ name: `Code ${name}` }), marks = (n: number, at = '') => Array.from({ length: n }, (_, i) => `${at}mark ${i}`).join('\n')
    for (const [lang, text] of [['ts', 'const tide = 3'], ['', marks(30)], ['diff', '+ one'], ['diff', marks(30, '+ ')]] as const) await code.send(`\`\`\`${lang}\n${text}\n\`\`\``)
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${code.id}`)
      await expect.poll(() => p.locator('.codeblock-copy').count()).toBe(4)
      for (const [i, what] of ['one line', 'folded', 'a diff', 'a folded diff'].entries()) {
        const card = p.locator('.codeblock').nth(i)
        await card.evaluate((el) => { el.setAttribute('data-at', String([...document.querySelectorAll('.codeblock')].indexOf(el))); el.querySelector('.codeblock-copy')!.scrollIntoView({ block: 'center' }) })
        await p.waitForTimeout(300)
        const at = await reach(p, `.codeblock[data-at="${i}"] .codeblock-copy`)
        expect.soft(at.across, `${what} across`).toBeGreaterThanOrEqual(43)
        expect.soft(at.down, `${what} down`).toBeGreaterThanOrEqual(43)
        expect.soft((await card.locator('.codeblock-copy').boundingBox())!.width, `${what} drawn as it was`).toBe(24)
        expect.soft(await card.locator('pre').evaluate((el) => el.scrollWidth - el.clientWidth), `${what} does not scroll`).toBeLessThanOrEqual(0)
      }
    } finally { await p.context().close() }
  }, 60_000)
