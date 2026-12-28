// A saved page can fill a window, yet the newest fifty messages can fold
// into just a few rows. Measure the history *before* the first wheel.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const lines = (n: number, label: string) => Array.from({ length: n }, (_, i) => `${label} section ${i}`).join('\n')
const size = { width: 2560, height: 1438 }

for (const mode of ['unread', 'early', 'interrupted', 'full', 'retry', 'failed', 'channel'] as const)
test.skipIf(!behaviour)(`Jump to present with a saved history: ${mode}`, async () => {
  const room = mode === 'channel'
    ? await f.demo.website.guild.channels.create({ name: 'wildlife', type: 0 })
    : await f.demo.kimaki.threads.create({ name: `Survey ${mode}` })
  const other = await f.demo.kimaki.threads.create({ name: 'Archive' })
  const away = await other.send('Other room')
  const ids: string[] = []
  const send = async (text: string) => { ids.push((await room.send(text)).id) }
  for (let i = 0; i < 50; i++) await send(lines(4, `Notebook ${i}`))
  const p = await f.page(size, { theme: mode === 'channel' ? 'dark' : 'vocorum' }, { windows: true })
  const first = Promise.withResolvers<void>(), gap = Promise.withResolvers<void>(), older = Promise.withResolvers<void>()
  const read = async () => (await f.hub.store.readState(f.owner))[room.id]
  const pane = p.locator('.app > .chat .chat-history')
  const row = (i: number) => pane.locator(`#m-${ids.at(i)}`)
  const jump = p.locator('.present-bar button')
  const go = (id: string) => p.evaluate(id => { location.hash = `#/c/${id}` }, id)
  const requests: string[] = []
  let jumped = false
  const position = () => pane.evaluate((el, ids) => {
    const view = el.getBoundingClientRect()
    const newest = el.querySelector(`#m-${ids.at(-1)}`)?.getBoundingClientRect()
    const rows = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
    const visible = rows.filter(r => { const b = r.getBoundingClientRect(); return b.bottom > view.top && b.top < view.bottom && b.height })
    return { height: el.clientHeight, range: el.scrollHeight - el.clientHeight, scroll: el.scrollTop,
      gap: el.scrollHeight - el.clientHeight - el.scrollTop, newest: !!newest && newest.bottom <= view.bottom + 1 && newest.top >= view.top,
      empty: parseFloat(getComputedStyle(el.firstElementChild!).marginTop),
      first: Math.round((visible[0]?.getBoundingClientRect().top ?? view.bottom) - view.top),
      day: Math.round((el.querySelector('.day-divider')?.getBoundingClientRect().top ?? view.bottom) - view.top),
      ids: visible.map(r => ids.indexOf(r.id.slice(2))), total: rows.length,
      // Outlines within the reach they are asked for at: one further up waits until he comes near.
      pending: [...el.querySelectorAll('.history-skeleton')].filter(o => o.getBoundingClientRect().bottom > view.top - 2 * view.height).length, holes: el.querySelectorAll('.history-gap').length,
      button: !!document.querySelector('.present-bar'), unread: !!document.querySelector('.new-bar') }
  }, ids)
  try {
    await f.go(p, `#/c/${room.id}`)
    await row(49).waitFor()
    await expect.poll(read, { timeout: 15_000 }).toBe(ids[49])
    await expect.poll(() => p.evaluate(() => new Promise<number>(resolve => {
      const req = indexedDB.open('vocorum-messages')
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('pages')) { db.close(); resolve(0); return }
        const count = db.transaction('pages').objectStore('pages').count()
        count.onsuccess = () => { db.close(); resolve(count.result) }
      }
    })), { timeout: 10_000 }).toBeGreaterThan(0)
    await go(other.id)
    await pane.locator(`#m-${away.id}`).waitFor()
    await p.goto('about:blank')
    for (let i = 0; i < 50; i++) await send(lines(3, `Record ${i}`))
    for (let i = 0; i < 47; i++) await send(mode === 'full' ? lines(3, `Photo ${i}`) : `-# ┣ shell _check ${i}_`)
    await send(lines(18, 'North'))
    await send('✓ **Tally** · done')
    await send(lines(18, 'South'))
    await p.route(u => u.pathname === `/client/channels/${room.id}/messages`, async route => {
      // A hub from before `read=`: the stretch he left off in is asked for apart, and can fail or come late by itself.
      const url = new URL(route.request().url()), q = url.searchParams
      q.delete('read')
      const key = q.has('before') ? 'before' : q.has('after') ? 'after' : 'latest'
      const cursor = key === 'latest' ? key : `${key}:${ids.indexOf(q.get(key)!)}`
      requests.push(cursor)
      // The gap, from either side, and the saved page's own older history fail while he reads there, before the jump.
      if (mode === 'failed' && !jumped && key !== 'latest') return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      await (key === 'latest' ? first : key === 'after' ? gap : older).promise
      if (mode === 'retry' && cursor === 'before:100' && requests.filter(r => r === cursor).length === 1)
        return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      if (key !== 'latest') return route.continue({ url: url.href })
      // Fifty, though they fold to a few rows (filled-page): what fills the list after a jump is what is looked at here.
      const response = await route.fetch({ url: url.href }), page = await response.json() as { messages: unknown[]; hasMore: boolean }
      await route.fulfill({ response, json: { ...page, messages: page.messages.slice(-50), hasMore: true } })
    })
    await f.go(p, `#/c/${other.id}`)
    await go(room.id)
    await row(49).waitFor()
    await expect.poll(() => requests.includes('latest')).toBe(true)
    // The rows out of sight are drawn a moment later.
    await expect.poll(async () => (await position()).total).toBe(50)
    const kept = await position()
    expect(await read()).toBe(ids[49])
    const early = mode === 'early' || mode === 'interrupted'
    if (early || mode === 'channel') {
      // Far enough for Jump but still away from the paging threshold.
      await pane.hover()
      await p.mouse.wheel(0, -1600)
      await jump.waitFor()
    }
    if (early) {
      // Pressed in the same moment as his last move up: that move asks for nothing older any more.
      if (mode === 'early') await pane.dispatchEvent('wheel', { deltaY: -1 })
      await jump.click()
      await expect.poll(async () => (await position()).gap).toBeLessThanOrEqual(1)
      if (mode === 'interrupted') {
        await pane.hover()
        await p.mouse.wheel(0, -320)
        await expect.poll(async () => (await position()).gap).toBeGreaterThan(250)
        // WebKit animates the wheel: the place to keep is where it comes to rest.
        let last = NaN
        await expect.poll(async () => { const at = (await position()).gap, still = at === last; last = at; return still }, { interval: 120 }).toBe(true)
      }
    }
    const saved = await position()
    expect(await read()).toBe(ids[49])
    first.resolve()
    await row(-1).waitFor({ state: 'attached' })
    if (!early) {
      await pane.locator('.history-gap').first().waitFor({ state: 'attached' })
      // The page round the message he read last failed: the newest three can stand in the view with it.
      if (mode !== 'failed') await jump.waitFor()
      await p.locator('.new-bar').waitFor()
      expect(await read()).toBe(ids[49])
    }
    if (mode === 'failed') {
      await pane.locator('.history-gap').getByRole('button', { name: 'Retry' }).waitFor({ state: 'attached' })
      // His own move: one with no wheel can be taken for the page's layout, and undone.
      await pane.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); el.scrollTop = 0 })
      await pane.hover()
      await p.mouse.wheel(0, -200)
      await pane.getByRole('alert').filter({ hasText: "Couldn't load earlier messages." }).getByRole('button', { name: 'Retry' }).waitFor()
      await jump.waitFor()
    }
    const opened = await position(), before = mode === 'failed' ? requests.length : 0
    jumped = true
    if (!early) await jump.click()
    if (mode === 'unread') {
      await row(148).locator('.job-outcome').waitFor()
      await room.sendTyping()
      await p.locator('.status-line .footer-line').filter({ hasText: /is (typing|working)/ }).waitFor()
      const result = await fetch(`${f.origin}/hub/jobs/${room.id}/count`, {
        method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Tally', value: 3, max: 4, message_id: ids[148], detail: 'One area left' }),
      })
      expect(result.ok).toBe(true)
      await row(148).locator('.job-card.running').waitFor()
    }
    // As drawn: the outlines above the newest rows are made up for in the frame that first shows them.
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    // From near he is taken there in a glide: held is where that ends, with the gap still unanswered.
    if (mode !== 'interrupted') await expect.poll(async () => (await position()).newest, { timeout: 2000 }).toBe(true)
    const held = await position()
    gap.resolve()
    await p.waitForTimeout(400)
    const waiting = await position()
    older.resolve()
    if (mode === 'retry' && requests.includes('before:100')) {
      const retry = pane.getByRole('alert').filter({ hasText: "Couldn't load earlier messages." }).getByRole('button', { name: 'Retry' })
      await retry.waitFor()
      expect(requests.filter(r => r === 'before:100')).toHaveLength(1)
      await retry.click()
    }
    await expect.poll(async () => (await position()).pending).toBe(0)
    await p.waitForTimeout(350)
    const settled = await position()
    const readNewest = await read() === ids[149]
    console.log('PRESENT', JSON.stringify({ engine, mode, kept, saved, opened, held, waiting, settled, readNewest, requests }))
    if (mode === 'early') {
      // Pressed before the hub's newer page was here: that page is the present he asked for.
      expect(settled.newest).toBe(true)
      expect(settled.gap).toBeLessThanOrEqual(1)
      expect(settled.empty).toBeLessThanOrEqual(1)
      expect(settled.range).toBeGreaterThanOrEqual(settled.height / 2)
      expect(settled.button).toBe(false)
      await expect.poll(read, { timeout: 10_000 }).toBe(ids[149])
      return
    }
    if (mode === 'interrupted') {
      expect(settled.ids).toEqual(saved.ids)
      expect(Math.abs(settled.first - saved.first)).toBeLessThanOrEqual(1)
      expect(settled.button).toBe(true)
      expect(await read()).toBe(ids[49])
      return
    }
    expect(held.newest).toBe(true)
    expect(waiting.newest).toBe(true)
    expect(settled.newest).toBe(true)
    expect(settled.button).toBe(false)
    expect(settled.holes).toBe(0)
    expect(settled.gap).toBeLessThanOrEqual(1)
    expect(settled.empty).toBeLessThanOrEqual(1)
    expect(settled.range).toBeGreaterThanOrEqual(settled.height / 2)
    // A wheel before the jump can already have asked for the saved page's own earlier history, and the chat
    // opened at the message he read last asks for the stretch round it.
    expect(requests.slice(before).filter(r => r.startsWith('before:') && r !== 'before:0' && r !== 'before:49')).toEqual(mode === 'full' ? [] :
      mode === 'retry' ? ['before:100', 'before:100'] : ['before:100'])
    if (mode !== 'full') expect(await row(99).count()).toBe(1)
    await expect.poll(read, { timeout: 10_000 }).toBe(ids[149])
    await pane.hover()
    await p.mouse.wheel(0, -120)
    await expect.poll(async () => (await position()).gap).toBeGreaterThan(100)
  } finally {
    first.resolve()
    gap.resolve()
    older.resolve()
    await p.context().close()
  }
}, 120_000)
