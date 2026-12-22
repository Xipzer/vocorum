// Amber words and thin bars are read on a light card too: the pale --warn is for fills and edges,
// --warn-text for what is read.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'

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
  await p.locator('.machines-panel .db-acct').nth(1).waitFor()
  return p
}

// How far an element's colour stands from what is painted under it, as WCAG counts it.
const contrast = (l: Locator, of: 'color' | 'backgroundColor') => l.evaluate((el, of) => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const under: string[] = []
  for (let e: Element | null = of === 'color' ? el : el.parentElement; e; e = e.parentElement) under.unshift(getComputedStyle(e).backgroundColor)
  const light = (layers: string[]) => {
    canvas.clearRect(0, 0, 1, 1)
    for (const c of layers) { canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1) }
    const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [a, b] = [light([...under, getComputedStyle(el)[of]]), light(under)].sort((x, y) => y - x)
  return (a! + 0.05) / (b! + 0.05)
}, of)

for (const theme of ['light', 'dark'])
  test.skipIf(!behaviour)(`an account near its limit reads on its card, ${theme}`, async () => {
    const p = await usage('desktop', theme)
    const near = p.locator('.machines-panel .db-acct.close')
    expect(await contrast(near.locator('.db-acct-state'), 'color')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(p.locator('.machines-panel .db-using-acct.close .db-using-name'), 'color')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(near.locator('.db-limit-track i'), 'backgroundColor')).toBeGreaterThanOrEqual(3)
    await p.context().close()
  }, 60_000)

test('no stylesheet writes words in the pale amber', () => {
  const root = path.resolve(import.meta.dirname, '../web/src')
  const found = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.css'))
    .flatMap((name) => fs.readFileSync(path.join(root, name), 'utf8').split('\n').flatMap((line, i) => (/(^|[\s;{])color:\s*var\(--warn\)/.test(line) ? [`${name}:${i + 1}`] : [])))
  expect(found).toEqual([])
})

for (const theme of ['light', 'vocorum', 'dark']) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: an account near its limit, ${size}, ${theme}`, async () => {
    const p = await usage(size, theme)
    await still(p, `near-limit-${size}-${theme}`)
    await p.context().close()
  }, 60_000)
