import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

test.skipIf(!ready)('pinning, dragging and repinning persist in the hub across two actual sidebars', async () => {
  const f = await startFold()
  try {
    const threads = await Promise.all(['One', 'Two', 'Three'].map(name => f.demo.website.threads.create({ name })))
    for (const t of threads) await t.send('Initial message')
    const [a, b, normal] = threads.map(t => t.id) as [string, string, string]
    const p = await f.page('desktop')
    const other = await f.page('desktop')
    try {
      await Promise.all([p, other].map(page => f.go(page, `#/c/${normal}`)))
      const row = (id: string) => p.locator(`.sidebar .channel[data-nav="${id}"]`)
      const order = (page: typeof p) => page.locator('.sidebar .channel[data-nav]').evaluateAll((rows, wanted) =>
        rows.map(el => el.getAttribute('data-nav')!).filter(id => wanted.includes(id)), [a, b, normal])
      const change = async (id: string, name: string) => {
        await row(id).click({ button: 'right' })
        const saved = p.waitForResponse(r => r.url().endsWith(`/client/favourites/${id}`))
        await p.getByRole('menuitem', { name, exact: true }).click()
        expect((await saved).ok()).toBe(true)
      }
      await change(b, 'Add to Favorites')
      await change(a, 'Add to Favorites')
      await expect.poll(() => order(other)).toEqual([a, b, normal])
      const saved = p.waitForResponse(r => r.url().endsWith('/client/favourites'))
      await row(b).dragTo(row(a), { targetPosition: { x: 20, y: 2 } })
      expect((await saved).ok()).toBe(true)
      await expect.poll(() => order(other)).toEqual([b, a, normal])
      await threads[2]!.send('Another arrival')
      await other.reload()
      await expect.poll(() => order(other)).toEqual([b, a, normal])
      await change(a, 'Remove from Favorites')
      await change(a, 'Add to Favorites')
      await expect.poll(() => order(other)).toEqual([a, b, normal])
      expect(await p.locator('.sidebar .category-name', { hasText: 'Favorites' }).count()).toBe(0)
    } finally { await Promise.all([p, other].map(page => page.context().close())) }
  } finally { await f.stop() }
}, 60_000)

test.skipIf(!ready)('pinned threads move only within their parent and keep their order through live messages and late responses', async () => {
  const f = await startFold()
  try {
    const a = await f.demo.website.threads.create({ name: 'First pin' })
    const b = await f.demo.website.threads.create({ name: 'Second pin' })
    const normal = await f.demo.website.threads.create({ name: 'Newer thread' })
    const other = await f.demo.kimaki.threads.create({ name: 'Other parent' })
    for (const c of [a, b, normal, other]) await c.send('Initial message')
    const page = await f.page('desktop')
    const previous = [a.id, other.id, b.id], moved = [b.id, other.id, a.id]
    const calls: unknown[] = []
    let release!: () => void
    const held = new Promise<void>(r => { release = r })
    await page.route('**/client/state*', async r => {
      const response = await wholeState(r)
      await r.fulfill({ json: { ...await response.json(), favourites: previous } })
    })
    await page.route('**/client/favourites', async r => {
      const request = r.request()
      calls.push([request.method(), request.postDataJSON()])
      const late = calls.length === 2
      if (late) await held
      await r.fulfill({ json: { favourites: late ? previous : moved } })
    })
    const row = (id: string) => page.locator(`.sidebar .channel[data-nav="${id}"]`)
    const ids = [a.id, b.id, normal.id]
    const order = () => page.locator('.sidebar .channel[data-nav]').evaluateAll((rows, wanted) =>
      rows.map(el => el.getAttribute('data-nav')!).filter(id => wanted.includes(id)), ids)
    try {
      await f.go(page, `#/c/${normal.id}`)
      await expect.poll(order).toEqual(ids)
      await row(b.id).dragTo(row(other.id))
      expect(calls).toHaveLength(0)
      await row(b.id).dragTo(row(a.id), { targetPosition: { x: 30, y: 3 } })
      await expect.poll(order).toEqual([b.id, a.id, normal.id])
      expect(calls).toEqual([['PUT', { previous, order: moved }]])
      await a.send('A new message does not move a pin')
      await row(a.id).and(page.locator('.unread')).waitFor()
      expect(await order()).toEqual([b.id, a.id, normal.id])
      expect(await row(other.id).count()).toBe(1)
      await row(a.id).press('Control+Shift+ArrowUp')
      await expect.poll(() => calls.length).toBe(2)
      expect(calls[1]).toEqual(['PUT', { previous: moved, order: previous }])
      // A new order from another window wins over a late HTTP response.
      f.hub.events.send('FAVOURITES_UPDATE', { favourites: [b.id, other.id] }, { userId: f.owner })
      await row(a.id).locator('.channel-pin').waitFor({ state: 'detached' })
      const landed = page.waitForResponse('**/client/favourites')
      release()
      await (await landed).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      expect(await order()).toEqual([b.id, normal.id, a.id])
      expect(await row(a.id).locator('.channel-pin').count()).toBe(0)
    } finally { release(); await page.context().close() }
  } finally { await f.stop() }
}, 60_000)
