// A message's own menu while the message changes: an agent goes on writing in the one he holds, or it is taken away. The menu
// stays and acts on the words as they are now, a hold under way still opens it, a confirmation (of the words he saw) goes,
// and what goes by itself goes the way it came, not from one frame to the next. Phone and iPad, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const open = async (size: 'phone' | 'ipad') => {
  const p = await f.page(size === 'phone' ? 'phone' : { width: 1180, height: 820 }, {}, { touch: true })
  await p.addInitScript(() => {
    const w = window as unknown as { copied: string[] }
    w.copied = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void w.copied.push(text) } })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  return p
}
const row = async (p: Page, id: string, words: string) => {
  const it = p.locator(`#m-${id}`)
  await it.getByText(words).waitFor()
  return it
}
/** Every frame's place of the sheet from here on: its top, or null once it is gone. */
const film = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { film: Array<number | null> }
  w.film = []
  const one = () => {
    const el = document.querySelector('.sheet')
    w.film.push(el ? Math.round(el.getBoundingClientRect().top) : null)
    if (el || w.film.length < 2) requestAnimationFrame(one)
  }
  requestAnimationFrame(one)
})
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { film: Array<number | null> }).film)

for (const size of ['phone', 'ipad'] as const) {
  test.skipIf(!behaviour)(`${size}: the menu of a message that is written on stays, and copies the words as they are now`, async () => {
    const p = await open(size)
    try {
      const said = await f.demo.website.send(`The first words ${size}`), sheet = p.locator('.sheet')
      const it = await row(p, said.id, 'The first words')
      await holdRow(it)
      await sheet.getByText('Copy Text').waitFor()
      await said.edit(`The words after that ${size}`)
      await it.getByText('The words after that').waitFor()
      await p.waitForTimeout(500)
      expect(await sheet.count()).toBe(1)
      await sheet.getByText('Copy Text').tap()
      await sheet.waitFor({ state: 'detached' })
      expect(await p.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([`The words after that ${size}`])

      // Changed while the finger is still down.
      await holdRow(it, { during: async () => { await said.edit(`Once more ${size}`) } })
      await it.getByText('Once more').waitFor()
      await sheet.getByText('Copy Text').waitFor()
      // Changed as he is asked: what he would delete is not what he saw.
      await sheet.getByText('Delete Message').evaluate((el) => (el as HTMLElement).click())
      await p.getByText('Are you sure', { exact: false }).or(p.locator('.sheet .sheet-title')).first().waitFor()
      await expect.poll(() => sheet.count()).toBe(1)
      await said.edit(`And again ${size}`)
      await it.getByText('And again').waitFor()
      await sheet.waitFor({ state: 'detached' })
      expect(await it.count()).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: the menu of a message that is taken away slides down`, async () => {
    const p = await open(size)
    try {
      const said = await f.demo.website.send(`Not for long ${size}`), sheet = p.locator('.sheet')
      const it = await row(p, said.id, 'Not for long')
      await holdRow(it)
      await sheet.getByText('Copy Text').waitFor()
      await p.waitForTimeout(500)
      const from = Math.round((await sheet.boundingBox())!.y)
      await film(p)
      await said.delete()
      await sheet.waitFor({ state: 'detached' })
      const tops = (await filmed(p)).filter((top) => top !== null)
      expect(tops.at(-1)).toBeGreaterThan(from + 200)
      expect(new Set(tops).size).toBeGreaterThan(3)
      await expect.poll(() => it.count()).toBe(0)
      expect(p.url()).toContain(f.demo.website.id)
    } finally { await p.context().close() }
  }, 60_000)
}
