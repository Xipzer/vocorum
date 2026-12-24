// In-flight search pages belong to the words and sort order that requested them.
// Changing the query must never leave a result for the previous one tappable.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.kimaki.send('First orchard note')
  await f.demo.kimaki.send('Second orchard note')
  await f.demo.kimaki.send('New harbour entry')
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('desktop: going straight to a page, retrying it and sorting fetch only the requested results', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  const requests: string[] = []
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.route('**/client/search?*', async route => {
      const params = new URL(route.request().url()).searchParams
      if (params.get('q') !== 'orchard') return route.continue()
      const offset = Number(params.get('offset'))
      requests.push(`${params.get('order')}:${offset}`)
      if (requests.length === 2) return route.fulfill({ status: 500, body: 'Please retry' })
      const sample = await (await route.fetch({ url: route.request().url().replace(/offset=\d+/, 'offset=0') })).json()
      const row = sample.results[0]
      const results = Array.from({ length: Math.min(25, 51 - offset) }, (_, i) => ({ ...row, message: { ...row.message, id: `${i + 1}` }, snippet: `Orchard row ${offset + i + 1}` }))
      await route.fulfill({ json: { total: 51, results } })
    })
    await p.keyboard.press('Control+f')
    await p.getByRole('textbox', { name: 'Search messages' }).fill('orchard')
    const pages = p.getByRole('navigation', { name: 'Result pages' })
    await pages.getByRole('button', { name: '3' }).click()
    await p.getByRole('button', { name: 'Retry' }).click()
    await p.getByText('Orchard row 51', { exact: true }).waitFor()
    expect(await pages.getByRole('button', { name: 'Next' }).isDisabled()).toBe(true)
    await pages.getByRole('button', { name: 'Previous' }).click()
    await p.getByText('Orchard row 26', { exact: true }).waitFor()
    await p.getByRole('button', { name: 'Sort', exact: true }).click()
    await p.getByRole('menuitemradio', { name: 'Most Relevant' }).click()
    await p.getByText('Orchard row 1', { exact: true }).waitFor()
    expect(requests).toEqual(['newest:0', 'newest:50', 'newest:50', 'newest:25', 'relevance:0'])
  } finally { await p.context().close() }
}, 30_000)

for (const [name, size, flags] of [
  ['desktop', 'desktop', { windows: true }],
  ['phone', 'phone', { touch: true }], ['phone-app', 'phone', { touch: true, ios: true }],
  ['tablet', { width: 1376, height: 1032 }, { touch: true }], ['tablet-app', { width: 1376, height: 1032 }, { touch: true, ios: true }],
] as const) test.skipIf(!ready)(`${name}: a later page cannot replace a different search, and Retry keeps the first page`, async () => {
  for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
    const p = await f.page(size, { theme }, flags)
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let attempts = 0
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.route('**/client/search?*', async route => {
        const params = new URL(route.request().url()).searchParams
        if (params.get('q') !== 'orchard') return route.continue()
        if (params.get('offset') === '1') {
          attempts++
          if (attempts === 1) await held
          if (attempts === 2) return route.fulfill({ status: 500, body: 'Search temporarily unavailable' })
        }
        const page = await (await route.fetch()).json()
        await route.fulfill({ json: { ...page, results: page.results.slice(0, 1) } })
      })
      if (size === 'desktop') await p.keyboard.press('Control+f')
      else await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
      const field = p.getByRole('textbox', { name: 'Search messages' })
      const panel = p.locator('.search-panel')
      const more = panel.getByRole('button', { name: 'Load more' })
      const results = panel.locator('.result')
      await field.fill('orchard')
      await more.click()
      await expect.poll(() => attempts).toBe(1)
      await field.fill('harbour')
      await results.filter({ hasText: 'New harbour entry' }).waitFor()
      const old = p.waitForResponse(r => r.url().includes('/client/search?') && new URL(r.url()).searchParams.get('offset') === '1')
      release()
      await (await old).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stage) await panel.screenshot({ path: `${shots}/${stage}-${name}-${theme}.png` })
      if (stage === 'before') continue
      expect(await results.allInnerTexts()).toEqual([expect.stringContaining('New harbour entry')])
      await field.fill('orchard')
      await more.click()
      const retry = panel.getByRole('button', { name: 'Retry' })
      await retry.waitFor()
      expect(await results.count()).toBe(1)
      await retry.click()
      await expect.poll(() => results.count()).toBe(2)
      expect(await results.allInnerTexts()).toEqual([expect.stringContaining('Second orchard note'), expect.stringContaining('First orchard note')])
      expect(attempts).toBe(3)
      // An unfinished filter has suggestions, not a result page or an error
      // carried over from the words it replaced.
      await field.fill('from:')
      await panel.getByRole('listbox').waitFor()
      expect(await results.count()).toBe(0)
      expect(await retry.count()).toBe(0)
      expect(await p.getByRole('status', { name: 'Searching' }).count()).toBe(0)
    } finally { release(); await p.context().close() }
  }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: pictures come where their outlines stood`, async () => {
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await f.demo.kimaki.send({ content: 'The harbour', files: [new AttachmentBuilder(png, { name: 'harbour.png' })] })
  await f.hub.search.flush()
  const p = await f.page(size)
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  try {
    await p.route('**/client/search?*', async (r) => { if (new URL(r.request().url()).searchParams.get('q')?.includes('has:')) await held; await r.continue().catch(() => {}) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header [aria-label="Search messages"]:visible, .search-bar:visible').first().click()
    await p.locator('.search-tab', { hasText: 'Media' }).click()
    const top = (first: string) => p.locator(first).first().evaluate((el) => Math.round(el.getBoundingClientRect().top))
    const outline = await top('.search-panel .outlines .outline-mark')
    release()
    expect(await top('.search-media-tile')).toBe(outline)
  } finally { release(); await p.context().close() }
}, 60_000)
