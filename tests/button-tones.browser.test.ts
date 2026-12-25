// What a button's colour says: green confirms. In every theme.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const wear = (p: Page, theme: string) => p.evaluate((theme) => { document.documentElement.dataset['theme'] = theme }, theme)
/** The button's ground, the one the token stands for, and how well its words read on it. */
const look = (button: Locator, token: string) => button.evaluate((el, token) => {
  el.style.transition = 'none'
  const probe = document.body.appendChild(document.createElement('i'))
  probe.style.background = `var(${token})`
  const ground = getComputedStyle(el).backgroundColor, want = getComputedStyle(probe).backgroundColor
  probe.remove()
  const light = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.map(Number).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
  const [hi, lo] = [light(ground), light(getComputedStyle(el).color)].sort((a, b) => b - a)
  return { ground, want, reads: (hi! + 0.05) / (lo! + 0.05) }
}, token)
const holds = async (button: Locator, token: string, where: string) => {
  const { ground, want, reads } = await look(button, token)
  expect.soft(ground, where).toBe(want)
  expect.soft(reads, `${where}: its words`).toBeGreaterThanOrEqual(4.5)
}
const THEMES = ['vocorum', 'light', 'ash', 'dark', 'onyx']

test.skipIf(!behaviour)('Create of a new server is green, as whatever else makes or confirms', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail').getByRole('button', { name: 'Add a Server' }).click()
    const create = p.getByRole('dialog', { name: 'Create Your Server' }).getByRole('button', { name: 'Create', exact: true })
    for (const theme of THEMES) { await wear(p, theme); await holds(create, '--success-button', theme) }
  } finally { await p.context().close() }
}, 60_000)
