import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

for (const removeFocus of [false, true]) {
  test.skipIf(!ready)(`a changed search page keeps identity without a fetch loop (focused hit removed: ${removeFocus})`, async () => {
    const f = await startFold()
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    try {
      const c = f.demo.website
      const one = await c.send('Alpine first'), two = await c.send('Alpine second'), three = await c.send('Alpine third')
      await f.hub.search.flush()
      const p = await f.page('phone', {}, { ios: true })
      const origin = `#/c/${f.demo.kimaki.id}`
      await f.go(p, origin)
      const offsets: number[] = []
      const query = 'Alpine in:website'
      // Two results per page. After insertion the offset now points to the
      // last hit on page one. Hold that snapshot across a deletion.
      let paused = false
      await p.route('**/client/search?*', async route => {
        const params = new URL(route.request().url()).searchParams
        if (params.get('q') !== query) return route.continue()
        const offset = Number(params.get('offset'))
        offsets.push(offset)
        if (offset === 2 && !paused) {
          await c.send('Alpine newest')
          await f.hub.search.flush()
        }
        const page = await (await route.fetch()).json()
        if (offset === 2 && !paused) {
          paused = true
          await held
        }
        await route.fulfill({ json: { ...page, results: page.results.slice(0, 2) } })
      })
      await p.keyboard.press('Control+Shift+F')
      const field = p.locator('.search-page-field input')
      await field.fill(query)
      const active = p.locator(`[data-result="${three.id}"]`)
      await active.focus()
      const more = p.getByRole('button', { name: 'Load more' })
      await more.evaluate(el => (el as HTMLButtonElement).click()) // Keep the keyboard on the hit.
      await expect.poll(() => paused).toBe(true)
      const gone = removeFocus ? three : two
      await gone.delete()
      await f.hub.events.flush()
      await f.hub.search.flush()
      await p.locator(`[data-result="${gone.id}"]`).waitFor({ state: 'detached' })
      release()
      const rows = p.locator('.search-panel [data-result]')
      await expect.poll(() => rows.filter({ hasText: 'Alpine newest' }).count(), { timeout: 3000 }).toBe(1)
      await p.waitForTimeout(550) // The invalidation must settle, not start another page read.
      expect(offsets).toEqual([0, 2, 0])
      const ids = await rows.evaluateAll(els => els.map(el => el.getAttribute('data-result')))
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids).not.toContain(gone.id)
      expect(ids).not.toContain(one.id)
      expect(await field.inputValue()).toBe(query)
      expect(await (removeFocus ? field : active).evaluate(el => el === document.activeElement)).toBe(true)
      if (removeFocus) {
        await p.keyboard.press('Enter')
        expect(new URL(p.url()).hash).toBe(origin)
      } else {
        await p.keyboard.press('Enter')
        await p.locator(`#m-${three.id}.highlight`).waitFor()
      }
    } finally { release(); await f.stop() }
  }, 35_000)
}

test.skipIf(!ready)('overlapping pages consume the wire offset once and phone Back works during the next load', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    for (let i = 1; i <= 4; i++) await f.demo.website.send(`Alpine ${i}`)
    await f.hub.search.flush()
    const p = await f.page('phone', {}, { ios: true })
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Keep this draft')
    const offsets: number[] = []
    await p.route('**/client/search?*', async route => {
      const u = new URL(route.request().url())
      if (u.searchParams.get('q') !== 'Alpine') return route.continue()
      const offset = Number(u.searchParams.get('offset'))
      offsets.push(offset)
      if (offset === 2) {
        await f.demo.website.send('Alpine newest')
        await f.hub.search.flush()
      }
      if (offset >= 4) await held
      const page = await (await route.fetch()).json()
      await route.fulfill({ json: { ...page, results: page.results.slice(0, 2) } })
    })
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Alpine')
    const more = p.getByRole('button', { name: 'Load more' })
    await more.tap()
    await p.locator('.search-panel .result', { hasText: 'Alpine 2' }).waitFor()
    expect.soft(await p.locator('.search-panel .result').count()).toBe(3)
    await more.tap()
    await expect.poll(() => offsets).toEqual([0, 2, 4])
    await p.locator('.search-panel .panel-back').tap()
    await field.waitFor({ state: 'detached' })
    const late = p.waitForResponse(r => new URL(r.url()).searchParams.get('offset') === '4')
    release()
    await late
    expect(await field.count()).toBe(0)
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await draft.inputValue()).toBe('Keep this draft')
  } finally { release(); await f.stop() }
}, 30_000)

test.skipIf(!ready)('a held numbered page leaves typing in the search field', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    await f.demo.website.send('Alpine notes')
    await f.hub.search.flush()
    const p = await f.page('desktop', {}, { windows: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Original draft')
    let paused = false
    await p.route('**/client/search?*', async route => {
      const u = new URL(route.request().url())
      if (u.searchParams.get('q') !== 'Alpine') return route.continue()
      if (u.searchParams.get('offset') === '25') {
        paused = true
        await held
        return route.continue()
      }
      const page = await (await route.fetch()).json()
      const r = page.results[0]
      const results = Array.from({ length: 25 }, (_, i) => ({ ...r, message: { ...r.message, id: String(i + 1) } }))
      await route.fulfill({ json: { total: 26, results } })
    })
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Alpine')
    await p.locator('.search-pages').getByRole('button', { name: 'Next' }).press('Enter')
    await expect.poll(() => paused).toBe(true)
    await p.keyboard.type(' notes')
    expect(await field.inputValue()).toBe('Alpine notes')
    expect(await draft.inputValue()).toBe('Original draft')
  } finally { release(); await f.stop() }
}, 30_000)
