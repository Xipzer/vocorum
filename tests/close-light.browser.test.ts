// A way out drawn as an icon looks like the icons beside it (R204): nothing behind it at rest; pressed, a light as theirs,
// smaller than its 44pt target and clear of the panel's edge.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold } from './fold-kit.ts'

let f: Fold, thread: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'A film to look at' })
  await t.send({ content: 'Reading', files: [{ name: 'reading.md', attachment: Buffer.from('## Details\n' + 'A paragraph.\n\n'.repeat(40)) }] })
  thread = t
}, 90_000)
afterAll(async () => { await f?.stop() })

// The light a press draws on it is its box; its target reaches past that.
const light = (p: Page, name: string | RegExp) => p.locator('.workspace-pop').getByRole('button', { name, exact: true }).evaluate((el) => {
  const r = el.getBoundingClientRect(), pop = el.closest('.workspace-pop')!.getBoundingClientRect(), past = -parseFloat(getComputedStyle(el, '::before').top)
  return { ground: getComputedStyle(el).backgroundColor, target: r.width + 2 * past, high: r.height + 2 * past, wide: r.width, middle: r.top + r.height / 2, top: r.top - pop.top, end: pop.right - r.right }
})

for (const theme of ['dark', 'light']) test.skipIf(!ready)(`an iPad's Workspace, ${theme}: its X is drawn as the icons beside it, small, over the chat and full`, async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme }, { touch: true, ios: true })
  await f.go(p, `#/c/${thread.id}?w=reading.md@1`)
  await p.locator('.workspace-pop').waitFor()
  for (const [size, press] of [['small', null], ['over the chat', 'Cover the chat'], ['full', 'Full screen']] as const) {
    if (press) await p.locator('.workspace-pop').getByRole('button', { name: press, exact: true }).tap()
    await p.waitForTimeout(500)
    const x = await light(p, 'Close'), beside = await light(p, /^(Full screen|Exit full screen)$/)
    expect(x.ground, size).toBe('rgba(0, 0, 0, 0)')
    expect(beside.ground, size).toBe(x.ground)
    expect([x.target, x.high], size).toEqual([44, 44])
    expect(x.wide, size).toBe(beside.wide)
    expect(Math.abs(x.middle - beside.middle), size).toBeLessThanOrEqual(0.5)
    expect(x.top, size).toBeGreaterThanOrEqual(6)
    expect(x.end, size).toBeGreaterThanOrEqual(6)
    if (!press) await still(p, `workspace-x-${theme}`)
  }
  const at = (await p.locator('.workspace-pop').getByRole('button', { name: 'Close', exact: true }).boundingBox())!
  const middle = { x: at.x + at.width / 2, y: at.y + at.height / 2 }
  await p.mouse.move(middle.x, middle.y)
  await p.mouse.down()
  await p.waitForTimeout(200)
  const held = await light(p, 'Close')
  expect(held.ground).not.toBe('rgba(0, 0, 0, 0)')
  expect(held.wide).toBe(32)
  await still(p, `workspace-x-held-${theme}`, undefined, { pointer: middle })
  await p.mouse.up()
  await p.locator('.workspace-pop').waitFor({ state: 'hidden' })
  await p.context().close()
}, 60_000)
