// An account near its limit is read on a light card too: its words, and the thin bar that alone says so by its colour.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { contrast as between } from './scale-kit.ts'
import { picture } from './scale-page-kit.ts'

const H = 3_600_000
let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const bot = await f.hub.store.addBot('beta')
  await f.hub.reload()
  const login = (who: string, used: number, more = {}) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.test`, status: 'ok', active: false,
    limits: [{ id: 'week', label: 'Weekly limit', used, window: 168 * H, resets_at: Date.now() + 40 * H }], threads: [], read_at: Date.now(), ...more })
  const sent = await fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ accounts: [login('garden', 92, { active: true }), login('studio', 20)] }) })
  expect(sent.status).toBe(200)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function usage(size: Size, theme: string): Promise<Page> {
  const p = await f.page(size, { theme })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().click()
  await p.locator('.user-panel > .machines-button').click()
  await p.getByRole('tab', { name: 'Usage' }).click()
  await p.locator('.machines-panel .db-account').nth(1).waitFor()
  return p
}

// How far its words stand from what is painted under them, as WCAG counts it.
const contrast = (l: Locator) => l.evaluate((el) => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const under: string[] = []
  for (let e: Element | null = el; e; e = e.parentElement) under.unshift(getComputedStyle(e).backgroundColor)
  const light = (layers: string[]) => {
    canvas.clearRect(0, 0, 1, 1)
    for (const c of layers) { canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1) }
    const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [a, b] = [light([...under, getComputedStyle(el).color]), light(under)].sort((x, y) => y - x)
  return (a! + 0.05) / (b! + 0.05)
})

for (const theme of ['light', 'dark'])
  test.skipIf(!behaviour)(`an account near its limit reads on its line, ${theme}`, async () => {
    const p = await usage('desktop', theme)
    const near = p.locator('.machines-panel .db-account.close')
    expect(await contrast(near.locator('.db-account-when'))).toBeGreaterThanOrEqual(4.5)
    const { width, height, at } = await picture(near.locator('.db-account-track'))
    expect(between(at(width * 0.92 - 3, height / 2), at(width - 2, height / 2))).toBeGreaterThanOrEqual(3)
    await p.context().close()
  }, 60_000)

for (const theme of ['light', 'vocorum', 'dark']) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: an account near its limit, ${size}, ${theme}`, async () => {
    const p = await usage(size, theme)
    await still(p, `near-limit-${size}-${theme}`)
    await p.context().close()
  }, 60_000)
