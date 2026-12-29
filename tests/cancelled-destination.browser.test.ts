import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold, old: string, latest: string
const check = test.skipIf(!behaviour)
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  old = (await f.demo.website.send('Glasshouse inventory')).id
  for (let i = 0; i < 164; i++) await f.demo.website.send(`Planting tray ${i}`)
  latest = (await f.demo.website.send('This week’s checklist')).id
  await f.hub.search.flush()
}, 35_000)
afterAll(async () => { await f?.stop() })

for (const reopen of [false, true]) check(`phone Back retires an old message link even if the chat ${reopen ? 'is reopened' : 'stays mounted'}`, async () => {
  const p = await f.page('phone', {}, { ios: true })
  const gate = Promise.withResolvers<void>()
  try {
    const channel = f.demo.website.id
    const url = `**/channels/${channel}/messages?*`
    await f.go(p, `#/c/${channel}`)
    const tail = p.locator(`.chat-history #m-${latest}`)
    await tail.waitFor()
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Keep these notes')
    await draft.blur()
    const pane = p.locator('.chat-history').first()
    await pane.evaluate(el => { el.scrollTop -= 300 })
    let paused = false
    await p.route(url, async route => {
      if (!new URL(route.request().url()).searchParams.has('before')) return route.fallback()
      // WebKit uses the fixture's context route to pair each localhost read.
      const response = engine === 'chromium' ? await route.fetch() : undefined
      paused = true
      await gate.promise
      if (response) await route.fulfill({ response }).catch(() => {})
      else await route.fallback()
    })
    await p.evaluate(hash => { location.hash = hash }, `#/c/${channel}/${old}`)
    await expect.poll(() => paused, { timeout: 15_000 }).toBe(true)
    await p.locator('.chat-header .menu').first().tap()
    const row = p.locator(`.sidebar.open [data-nav="${channel}"]`).first()
    await row.waitFor()
    if (reopen) await row.tap()
    const y = () => tail.evaluate(el => el.getBoundingClientRect().top)
    const at = await y()
    const seen = (await f.hub.store.readState(f.owner))[channel]
    const done = p.waitForResponse(r => new URL(r.url()).pathname.endsWith(`/channels/${channel}/messages`) && new URL(r.url()).searchParams.has('before'))
    gate.resolve()
    await done
    await p.waitForTimeout(500)
    expect.soft(await p.locator('.chat-history .highlight').count()).toBe(0)
    expect.soft(await p.locator(`.chat-history #m-${old}`).count()).toBe(0)
    expect.soft(await y()).toBeCloseTo(at, 0)
    expect(await row.count()).toBe(reopen ? 0 : 1)
    expect(await draft.inputValue()).toBe('Keep these notes')
    expect((await f.hub.store.readState(f.owner))[channel]).toBe(seen)
    // Reopening is not permission for the old lookup. A new explicit link is.
    if (reopen) {
      await p.evaluate(hash => { location.hash = hash }, `#/c/${channel}/${old}`)
      await p.locator(`.chat-history #m-${old}.highlight`).waitFor({ timeout: 15_000 })
    }
  } finally { gate.resolve(); await p.context().close() }
}, 90_000)

check('a held search jump cannot follow Back into a different search origin', async () => {
  const p = await f.page('phone', {}, { ios: true })
  const gate = Promise.withResolvers<void>()
  try {
    const dest = await f.demo.website.threads.create({ name: 'Tray checklist' })
    const hit = await dest.send('Seedlings report')
    await f.hub.search.flush()
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const url = `**/channels/${dest.id}/messages?*`
    let paused = false
    await p.route(url, async route => {
      paused = true
      await gate.promise
      await route.fallback()
    }, { times: 1 })
    const seen = (await f.hub.store.readState(f.owner))[dest.id]
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Seedlings')
    await p.locator(`[data-result="${hit.id}"]`).tap()
    await expect.poll(() => paused, { timeout: 15_000 }).toBe(true)
    await p.locator('.search-panel .panel-back').tap()
    await field.waitFor({ state: 'detached' })
    await p.locator('.chat-header .menu').first().tap()
    await p.locator(`.sidebar.open [data-nav="${f.demo.website.id}"]`).first().tap()
    await p.locator(`#m-${latest}`).waitFor()
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Second draft')
    await p.keyboard.press('Control+f')
    await field.fill('Planting')
    const result = p.locator('[data-result]').first()
    await result.waitFor()
    const position = () => result.evaluate(el => [el.getAttribute('data-result'), el.getBoundingClientRect().top])
    const at = await position()
    const done = p.waitForResponse(url)
    gate.resolve()
    await done
    await p.waitForTimeout(500)
    expect(new URL(p.url()).hash).toBe(`#/c/${f.demo.website.id}`)
    expect(await field.inputValue()).toBe('Planting')
    expect(await position()).toEqual(at)
    expect(await p.locator(`[data-result="${hit.id}"], #m-${hit.id}`).count()).toBe(0)
    expect(await draft.inputValue()).toBe('Second draft')
    expect((await f.hub.store.readState(f.owner))[dest.id]).toBe(seen)
  } finally { gate.resolve(); await p.context().close() }
}, 90_000)

check('an old account’s held search response cannot repopulate a new viewer’s results', async () => {
  const p = await f.page('desktop')
  const gate = Promise.withResolvers<void>()
  try {
    const other = await f.demo.website.threads.create({ name: 'Alpine beds' })
    const hit = await other.send('Hellebore inventory')
    await f.hub.search.flush()
    let switched = false, paused = false
    // The localhost WebKit fixture pairs HTTP but has no paired event socket.
    const change = { guild_id: other.guildId }
    let invalidate = () => { f.hub.events.send('ACCESS_CHANGED', change) }
    if (engine === 'webkit') await p.routeWebSocket('**/client/events*', socket => {
      // Nothing is heard on a line before its greeting.
      setTimeout(() => socket.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} })), 50)
      invalidate = () => socket.send(JSON.stringify({ t: 'ACCESS_CHANGED', d: change }))
    })
    await rewriteState(p, state => switched ? { ...state, me: { ...state.me, id: '391' },
      threads: state.threads.filter(t => t.id !== other.id) } : state)
    const query = (url: URL) => url.searchParams.get('q') === 'Hellebore'
    await p.route(query, async route => {
      const response = await route.fetch()
      paused = response.ok() && (await response.text()).includes(hit.id)
      await gate.promise
      await route.fulfill({ response }).catch(() => {})
    }, { times: 1 })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const seen = (await f.hub.store.readState(f.owner))[other.id]
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Hellebore')
    await expect.poll(() => paused, { timeout: 15_000 }).toBe(true)
    switched = true
    invalidate()
    await p.waitForFunction(() => location.hash === '#/channels', null, { timeout: 3500 })
    await field.waitFor({ state: 'detached' })
    await p.keyboard.press('Control+Shift+F')
    await field.fill('Planting')
    await p.locator('[data-result]').first().waitFor()
    const done = p.waitForResponse(r => query(new URL(r.url())), { timeout: 15_000 })
    gate.resolve()
    await done
    await p.waitForTimeout(500)
    expect(new URL(p.url()).hash).toBe('#/channels')
    expect(await field.inputValue()).toBe('Planting')
    expect(await p.locator(`[data-result="${hit.id}"], #m-${hit.id}`).count()).toBe(0)
    expect(await p.locator('.search-panel').innerText()).not.toContain('Hellebore')
    expect((await f.hub.store.readState(f.owner))[other.id]).toBe(seen)
  } finally { gate.resolve(); await p.context().close() }
}, 90_000)
