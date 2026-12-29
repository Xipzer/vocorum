// The counts of a page that stays open are those of a page opened now. A mention can come and go without a new message:
// its message is deleted, or an edit puts the name in or takes it out. And the dot for new pins is still there when the
// page is opened again.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const badge = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"] .badge`)
/** Each number the row of a chat shows from now on, in turn. */
const noteBadge = (p: Page, id: string) => p.evaluate((id) => {
  const shown: string[] = (window as unknown as { shown: string[] }).shown = []
  const look = () => { const now = document.querySelector(`.channel-list [data-nav="${id}"] .badge`)?.textContent ?? ''; if (now !== shown.at(-1)) shown.push(now); requestAnimationFrame(look) }
  look()
}, id)
const noted = (p: Page) => p.evaluate(() => (window as unknown as { shown: string[] }).shown)

test.runIf(ready)('a mention that is deleted, edited in or edited out is counted as the hub counts it', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour lamps' })
  await at.send('The lamps are lit.')
  const p = await f.page('desktop')
  // What the hub says over the event line, held back by this much.
  let late = 0
  await p.routeWebSocket(/./, (page) => {
    const hub = page.connectToServer()
    hub.onMessage((m) => (late ? void setTimeout(() => page.send(m), late) : page.send(m)))
  })
  let asked = 0
  p.on('request', (r) => { if (r.url().includes('/client/inbox')) asked++ })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const me = `<@${f.owner}>`, one = await at.send(`${me} which lamp first?`), two = await at.send(`${me} and the pier?`)
  await badge(p, at.id).getByText('2', { exact: true }).waitFor()
  await one.delete()
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  await two.edit('The pier is done.')
  await badge(p, at.id).waitFor({ state: 'detached' })
  await two.edit(`The pier is done, ${me}.`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  const three = await at.send('The reef is next.')
  await (await pairedDevice(f.hub, 'elsewhere')).json(`/client/channels/${at.id}/messages/bulk-delete`, { method: 'POST', json: { message_ids: [two.id, three.id] } })
  await badge(p, at.id).waitFor({ state: 'detached' })

  // Counted in the hub's answer already, and told late over the event line: once, not twice.
  const four = await at.send(`${me} the buoy?`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  let five = false
  await p.route('**/client/inbox?*', async (route) => { if (!five) { five = true; await at.send(`${me} and the bell?`) } await route.continue() })
  late = 1500
  await four.delete()
  await expect.poll(() => five, { timeout: 5000 }).toBe(true)
  await p.waitForTimeout(2500)
  expect(await badge(p, at.id).textContent()).toBe('1')
  late = 0

  // A thread that is deleted takes its mentions along.
  const gone = await f.demo.kimaki.threads.create({ name: 'Old quay' })
  await gone.send(`${me} still here?`)
  await badge(p, gone.id).getByText('1', { exact: true }).waitFor()
  const inAll = () => p.locator('.rail-badge').first().textContent().then(Number), was = await inAll()
  await gone.delete()
  await expect.poll(inAll).toBe(was - 1)

  // An answer that grows as it is written, in a chat that has a mention: not one question for each edit.
  await at.send(`${me} look here`)
  await badge(p, at.id).getByText('2', { exact: true }).waitFor()
  const growing = await at.send('Tide'), before = asked
  for (let i = 0; i < 6; i++) await growing.edit(`Tide ${'in and out '.repeat(i + 1)}`)
  await p.locator(`.channel-list [data-nav="${at.id}"]`).click()
  await p.getByText('in and out in and out in and out in and out in and out in and out').first().waitFor()
  expect(asked).toBe(before)
  await p.context().close()
}, 60_000)

test.runIf(ready)('a mention edited in is counted, also when another chat is deleted before the hub has answered', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour charts' }), other = await f.demo.kimaki.threads.create({ name: 'Old charts' })
  const m = await at.send('The chart is drawn.'), p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const old = p.locator(`.channel-list [data-nav="${other.id}"]`)
  await old.waitFor()
  await p.route('**/client/inbox?*', async (route) => {
    const response = await route.fetch()
    if (await old.count()) { await other.delete(); await old.waitFor({ state: 'detached' }) }
    await route.fulfill({ response })
  })
  await m.edit(`The chart is drawn, <@${f.owner}>.`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor({ timeout: 8000 })
  await p.context().close()
}, 60_000)

test.runIf(ready)('a mention edited in is counted, also when what stood before it is read on another device meanwhile', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour maps' }), other = await pairedDevice(f.hub, 'maps')
  const first = await at.send('The map is old.'), m = await at.send('The map is drawn.'), p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator(`.channel-list [data-nav="${at.id}"]`).waitFor()
  let asked = 0
  await p.route('**/client/inbox?*', async (route) => {
    const response = await route.fetch()
    if (!asked++) { await other.json('/client/read', { method: 'PUT', json: { read: { [at.id]: first.id } } }); await p.waitForTimeout(1000) }
    await route.fulfill({ response })
  })
  await m.edit(`The map is drawn, <@${f.owner}>.`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor({ timeout: 8000 })
  await p.context().close()
}, 60_000)

test.runIf(ready)('the dot for new pins outlasts the page, until the pins are looked at', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour ropes' })
  const m = await at.send('Coil them to the left.')
  const p = await f.page('desktop')
  await f.go(p, `#/c/${at.id}`)
  const pins = p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' })
  await m.pin()
  await expect.poll(() => pins.getAttribute('aria-description')).toBe('New pins')
  await p.reload()
  await expect.poll(() => pins.getAttribute('aria-description').catch(() => null)).toBe('New pins')
  // Unpinned while nobody was here: looking at the list is enough.
  await p.goto('about:blank')
  await m.unpin()
  await f.go(p, `#/c/${at.id}`)
  await pins.click()
  await expect.poll(() => pins.getAttribute('aria-description')).toBeNull()
  await p.context().close()
}, 60_000)

test.runIf(ready)('a saved message names its chat as it is called now, and goes with it', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour bells' })
  const m = await at.send('Two strokes at noon.')
  await (await pairedDevice(f.hub, 'saver')).json(`/client/bookmarks/${at.id}/${m.id}`, { method: 'PUT' })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.getByRole('button', { name: /^Inbox/ }).first().click()
  await p.getByRole('tab', { name: 'Bookmarks' }).click()
  const list = p.locator('.reminder-row')
  await list.getByText('Harbour bells').waitFor()
  await at.setName('Bells of the old pier')
  await list.getByText('Bells of the old pier').waitFor()
  await list.getByText('Harbour bells').waitFor({ state: 'detached' })
  await at.delete()
  await list.getByText('Two strokes at noon.').waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)

test.runIf(ready)('a chat read elsewhere while a state is on its way keeps no mention that came with it', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour keys' }), beside = await f.demo.kimaki.threads.create({ name: 'Harbour doors' })
  await at.send(`<@${f.owner}> which key first?`)
  await beside.send(`<@${f.owner}> which door?`)
  const p = await f.page('desktop'), lines = new Set<WebSocketRoute>(), other = await pairedDevice(f.hub, 'reader')
  await p.routeWebSocket('**/client/events', (page) => { page.connectToServer(); lines.add(page) })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  let held = 0
  await p.route('**/client/state*', async (route) => { held++; const response = await route.fetch(); await p.waitForTimeout(2500); await route.fulfill({ response }) })
  for (const line of lines) await line.close({ code: 1001 })
  await expect.poll(() => held).toBeGreaterThan(0)
  await p.waitForTimeout(500)
  await other.json('/client/mentions/dismiss', { method: 'POST', json: { channel_id: beside.id } })
  const last = await at.send('The left one.')
  await other.json('/client/read', { method: 'PUT', json: { read: { [at.id]: last.id } } })
  await badge(p, at.id).waitFor({ state: 'detached', timeout: 1500 })
  await p.waitForTimeout(3500)
  expect(await badge(p, at.id).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.runIf(ready)('a mention that comes while a state is on its way stays, also when another chat was dismissed just before it', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour bolts' }), beside = await f.demo.kimaki.threads.create({ name: 'Harbour nuts' })
  await at.send('The bolts are in.')
  await beside.send(`<@${f.owner}> which nut?`)
  const p = await f.page('desktop'), lines = new Set<WebSocketRoute>(), other = await pairedDevice(f.hub, 'bolts')
  await p.routeWebSocket('**/client/events', (page) => { page.connectToServer(); lines.add(page) })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await badge(p, beside.id).getByText('1', { exact: true }).waitFor()
  await noteBadge(p, at.id)
  // What the page asks for a chat by itself is late: what it shows until then is seen.
  await p.route('**/client/inbox*', async (route) => { const response = await route.fetch(); await p.waitForTimeout(300); await route.fulfill({ response }).catch(() => {}) })
  let held = 0
  // The hub reads the state after both have happened, and they are told while it is on its way.
  await p.route('**/client/state*', async (route) => {
    if (held++) return route.continue()
    await p.waitForTimeout(500)
    await other.json('/client/mentions/dismiss', { method: 'POST', json: { channel_id: beside.id } })
    await at.send(`<@${f.owner}> which bolt?`)
    const response = await route.fetch()
    await p.waitForTimeout(1000)
    await route.fulfill({ response })
  })
  for (const line of lines) await line.close({ code: 1001 })
  await badge(p, beside.id).waitFor({ state: 'detached' })
  await p.waitForTimeout(2500)
  expect(held).toBeGreaterThan(0)
  expect(await badge(p, at.id).allTextContents()).toEqual(['1'])
  expect(await badge(p, beside.id).count()).toBe(0)
  expect(await noted(p)).toEqual(['', '1'])
  await p.context().close()
}, 60_000)

test.runIf(ready)('a chat read in part elsewhere while a state is on its way does not show the number from before that read again', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour cranes' }), me = `<@${f.owner}>`
  const [, second] = [await at.send(`${me} which crane?`), await at.send(`${me} and which hook?`), await at.send(`${me} and which chain?`)]
  const p = await f.page('desktop'), lines = new Set<WebSocketRoute>(), other = await pairedDevice(f.hub, 'cranes')
  await p.routeWebSocket('**/client/events', (page) => { page.connectToServer(); lines.add(page) })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await badge(p, at.id).getByText('3', { exact: true }).waitFor()
  await noteBadge(p, at.id)
  await p.route('**/client/inbox*', async (route) => { const response = await route.fetch(); await p.waitForTimeout(400); await route.fulfill({ response }).catch(() => {}) })
  let held = 0
  // The hub reads the state before that read, and the page hears of it first.
  await p.route('**/client/state*', async (route) => {
    if (held++) return route.continue()
    const response = await route.fetch()
    await p.waitForTimeout(700)
    await other.json('/client/read', { method: 'PUT', json: { read: { [at.id]: second.id } } })
    await badge(p, at.id).getByText('1', { exact: true }).waitFor()
    await route.fulfill({ response })
  })
  for (const line of lines) await line.close({ code: 1001 })
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  await p.waitForTimeout(2000)
  expect(held).toBeGreaterThan(0)
  expect(await noted(p)).toEqual(['3', '1'])
  await p.context().close()
}, 60_000)

test.runIf(ready)('a mention the state counted already is not lost when a dismissal from before it is told after that state', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour gates' }), beside = await f.demo.kimaki.threads.create({ name: 'Harbour locks' }), other = await pairedDevice(f.hub, 'gates')
  await at.send('The gate is open.')
  await beside.send(`<@${f.owner}> which lock?`)
  const p = await f.page('desktop'), lines = new Set<WebSocketRoute>()
  // A slow line: what the hub says over it waits here, in its order.
  let waits: Array<() => void> | null = null
  await p.routeWebSocket('**/client/events', (page) => {
    page.connectToServer().onMessage((m) => (waits ? void waits.push(() => page.send(m)) : page.send(m)))
    lines.add(page)
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await badge(p, beside.id).getByText('1', { exact: true }).waitFor()
  let states = 0
  await p.route('**/client/state*', async (route) => {
    if (states++) return route.continue()
    waits = []
    await other.json('/client/mentions/dismiss', { method: 'POST', json: { channel_id: beside.id } })
    await at.send(`The gate shuts, <@${f.owner}>.`)
    await expect.poll(async () => (await other.json('/client/state')).mentions[at.id]).toBe(1)
    await route.continue()
  })
  for (const line of lines) await line.close({ code: 1001 })
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  await p.waitForTimeout(500)
  for (const say of waits!) say()
  waits = null
  await badge(p, beside.id).waitFor({ state: 'detached' })
  await p.waitForTimeout(1500)
  expect(await badge(p, at.id).allTextContents()).toEqual(['1'])
  await p.context().close()
}, 60_000)

test.runIf(ready)('a mention read as it comes does not count again because one elsewhere is dismissed before the hub has that read', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour bells' }), beside = await f.demo.kimaki.threads.create({ name: 'Harbour horns' }), other = await pairedDevice(f.hub, 'bells')
  await at.send('The bell is up.')
  await beside.send(`<@${f.owner}> which horn?`)
  const p = await f.page('desktop')
  await f.go(p, `#/c/${at.id}`)
  await badge(p, beside.id).getByText('1', { exact: true }).waitFor()
  await p.waitForTimeout(800)
  let reads = 0
  await p.route('**/client/read', async (route) => {
    if (!route.request().postData()?.includes(at.id)) return route.continue()
    reads++
    await other.json('/client/mentions/dismiss', { method: 'POST', json: { channel_id: beside.id } })
    await badge(p, beside.id).waitFor({ state: 'detached' })
    await p.waitForTimeout(500)
    await route.continue().catch(() => {})
  })
  // The row of the open chat shows no number; the title counts it.
  const whole = async () => Number(/^\((\d+)\)/.exec(await p.title())?.[1] ?? 0)
  await at.send(`The bell rings, <@${f.owner}>.`)
  await expect.poll(() => reads).toBeGreaterThan(0)
  await badge(p, beside.id).waitFor({ state: 'detached' })
  await p.waitForTimeout(1500)
  expect((await other.json('/client/state')).mentions[at.id]).toBeUndefined()
  const open = await whole()
  await p.reload()
  await p.locator('.channel-list [data-nav]').first().waitFor()
  await p.waitForTimeout(1500)
  expect(open, 'as on a page opened now').toBe(await whole())
  await p.context().close()
}, 60_000)

test.runIf(ready)('marked unread on another device while it stands open: the mentions of it stand here too, also as more is said, until it is read elsewhere', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour ropes' }), other = await pairedDevice(f.hub, 'ropes')
  const one = await at.send(`<@${f.owner}> which rope?`), two = await at.send(`<@${f.owner}> and which knot?`)
  // Dismissed: the page knows its words, and only the hub that it no longer counts.
  await other.json('/client/mentions/dismiss', { method: 'POST', json: { message_ids: [two.id] } })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${at.id}`)
  await p.locator('.message').filter({ hasText: 'which knot' }).waitFor()
  await p.waitForTimeout(800)
  expect(await badge(p, at.id).count()).toBe(0)
  await other.json('/client/read', { method: 'PUT', json: { unread: { [at.id]: one.id } } })
  await badge(p, at.id).getByText('1', { exact: true }).waitFor()
  const last = await at.send('The rope is here.')
  await p.locator('.message').filter({ hasText: 'The rope is here' }).waitFor()
  await p.waitForTimeout(1200)
  expect(await badge(p, at.id).allTextContents()).toEqual(['1'])
  expect((await other.json('/client/state')).mentions[at.id]).toBe(1)
  await other.json('/client/read', { method: 'PUT', json: { read: { [at.id]: last.id } } })
  await badge(p, at.id).waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)

test.runIf(ready)('a reaction that comes while the chat is on its way is there, and once', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour boats' })
  const before = await at.send('The red boat is in.'), after = await at.send('The blue boat is in.')
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.route(`**/client/channels/${at.id}/messages*`, async (route) => {
    await before.react('👍')
    const response = await route.fetch()
    await after.react('🎉')
    await p.waitForTimeout(1200)
    await route.fulfill({ response })
  })
  await p.locator(`.channel-list [data-nav="${at.id}"]`).click()
  const says = (m: { id: string }) => p.locator(`#m-${m.id} .reaction:not(.add)`).allTextContents()
  await p.getByText('The blue boat is in.').first().waitFor()
  await expect.poll(async () => [await says(before), await says(after)]).toEqual([['1'], ['1']])
  await p.context().close()
}, 60_000)

test.runIf(ready)('a new name told late does not bring back the last message of before', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Harbour nets' }), first = await at.send('The nets are dry.')
  const other = await pairedDevice(f.hub, 'mender')
  await other.json('/client/read', { method: 'PUT', json: { read: { [at.id]: first.id } } })
  const p = await f.page('desktop')
  // The name was read before the message that came at the same time, and is told after it.
  await p.routeWebSocket('**/client/events', (page) => {
    const hub = page.connectToServer()
    hub.onMessage((said) => {
      const frame = JSON.parse(String(said)) as { t: string; d: { id?: string; last_message_id?: string } }
      if (frame.t === 'THREAD_UPDATE' && frame.d.id === at.id) frame.d.last_message_id = first.id
      page.send(JSON.stringify(frame))
    })
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const row = p.locator(`.channel-list [data-nav="${at.id}"]`)
  await row.waitFor()
  await at.send('Two of them are torn.')
  await expect.poll(async () => await row.getAttribute('aria-description') ?? '').toContain('Unread messages')
  await at.setName('Nets of the old pier')
  await row.getByText('Nets of the old pier').waitFor()
  await p.waitForTimeout(500)
  expect(await row.getAttribute('aria-description') ?? '').toContain('Unread messages')
  await p.context().close()
}, 60_000)

