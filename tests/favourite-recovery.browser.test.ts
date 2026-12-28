import { afterEach, expect, test, vi } from 'vitest'
import { api, ApiError, type HubState } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'
import { ready, startFold, watchSockets } from './fold-kit.ts'
import { HttpError } from '../src/auth.ts'

const saved = store.data
const previous = ['1', '2', '3'], order = ['3', '1', '2']
const snapshot = (favourites: string[]) => ({
  bot: { id: '10' }, me: { id: '11' }, device: { id: '12' }, guild: { id: '13' }, channels: [], threads: [], favourites,
} as unknown as HubState)
const interrupted = new ApiError(503, 'Pins or permissions are changing. Try again.')
function setup() {
  store.data = { ...saved, state: snapshot(previous), favourites: previous, accessVersion: 1, viewerVersion: 1 }
  const say = vi.spyOn(store, 'fail').mockImplementation(() => () => {})
  const send = vi.spyOn(api, 'reorderFavourites').mockRejectedValue(interrupted)
  const read = vi.spyOn(api, 'state').mockResolvedValue(snapshot(order))
  return { send, read, say }
}
afterEach(() => { vi.restoreAllMocks(); store.data = saved })

test('one failed read after a 503 is retried, the drag is not', async () => {
  const { send, read, say } = setup()
  read.mockRejectedValueOnce(interrupted)
  const state = store.data.state
  await store.reorderFavourites(order, previous)
  expect(store.data.favourites).toEqual(order)
  expect(store.data.state).toBe(state)
  expect(send).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledTimes(2)
  expect(say).not.toHaveBeenCalled()
})

test('a stale reader gets the winner on conflict, never resubmits its own choice', async () => {
  const { send, read } = setup()
  send.mockRejectedValueOnce(new ApiError(409, 'Your pins changed. Try again.'))
  await store.reorderFavourites(['2', '1', '3'], previous)
  expect(store.data.favourites).toEqual(order)
  expect(send).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
})

test('unreachable pin reads stop and leave the last confirmed list intact', async () => {
  const { send, read, say } = setup()
  read.mockRejectedValue(interrupted)
  await store.reorderFavourites(order, previous)
  expect(store.data.favourites).toBe(previous)
  expect(read).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledOnce()
  expect(say).toHaveBeenCalledOnce()
})

test('a permission conflict during a pin read gets a second read, but a denial stops it', async () => {
  const { send, read } = setup()
  read.mockRejectedValueOnce(new ApiError(409, 'Permissions are changing. Try again.'))
    .mockRejectedValueOnce(new ApiError(403, 'Access denied'))
  await store.reorderFavourites(order, previous)
  expect(store.data.favourites).toBe(previous)
  expect(read).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledOnce()
  read.mockClear().mockRejectedValueOnce(new ApiError(403, 'Access denied'))
  await store.reorderFavourites(order, previous)
  expect(read).toHaveBeenCalledOnce()
  expect(store.data.favourites).toBe(previous)
})

test('a reconnect completing before the saved write cannot swallow its failed acknowledgement', async () => {
  const { send, read } = setup()
  const reply = Promise.withResolvers<{ favourites: string[] }>()
  send.mockReturnValueOnce(reply.promise)
  const pending = store.reorderFavourites(order, previous)
  store.data = { ...store.data, favourites: [...previous], accessVersion: 2 }
  reply.reject(interrupted)
  await pending
  expect(store.data.favourites).toEqual(order)
  expect(read).toHaveBeenCalledOnce()
})

test('an interrupted toggle follows the saved pin without a second edit', async () => {
  const { read } = setup()
  const pin = vi.spyOn(api, 'favourite').mockRejectedValue(interrupted)
  read.mockResolvedValue(snapshot(['4', ...previous]))
  await store.toggleFavourite('4')
  expect(store.data.favourites).toEqual(['4', ...previous])
  expect(pin).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
})

for (const change of ['newer order', 'access', 'different viewer', 'different hub', 'different device']) {
  test(`a late read after a failed reorder loses to ${change}`, async () => {
    const { read, send } = setup()
    const next = snapshot(order)
    read.mockImplementationOnce(async () => {
      if (change === 'newer order') store.data = { ...store.data, favourites: ['4', ...previous] }
      if (change === 'access') store.data = { ...store.data, accessVersion: 2, pendingAccess: new Set(['13']) }
      if (change === 'different viewer') next.me.id = '21'
      if (change === 'different hub') next.bot.id = '22'
      if (change === 'different device') next.device.id = '23'
      return next
    })
    await store.reorderFavourites(order, previous)
    expect(store.data.favourites).toEqual(change === 'newer order' ? ['4', ...previous] : previous)
    expect(read).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
  })
}

test.skipIf(!ready)('after a committed drag loses publication both tabs read the saved order once', async () => {
  const f = await startFold()
  try {
    const guild = f.demo.website.guild
    const category = await guild.channels.create({ name: 'Meadow', type: 4 })
    const make = (name: string) => guild.channels.create({ name, parent: category.id, type: 0 })
    const a = await make('alder'), b = await make('birch'), c = await make('cedar')
    for (const item of [c, b, a]) await f.hub.store.setFavourite(f.owner, item.id, true)
    const page = await f.page('desktop'), peer = await page.context().newPage()
    const group = '.sidebar .category:has(.category-name:has-text("Meadow")) .channel'
    const orders = () => Promise.all([page, peer].map(w => w.locator(`${group} .channel-name`).allTextContents()))
    const reads = [0, 0]
    let writes = 0
    for (const w of [page, peer]) {
      await f.go(w, `#/c/${f.demo.website.id}`)
      await w.locator(`${group} .channel-pin`).first().waitFor()
    }
    await expect.poll(orders).toEqual(Array(2).fill(['alder', 'birch', 'cedar']))
    for (const [i, w] of [page, peer].entries()) w.on('request', r => {
      const path = new URL(r.url()).pathname
      if (path === '/client/state') reads[i] = reads[i]! + 1
      if (path.startsWith('/client/favourites')) writes++
    })
    const read = f.hub.store.favourites.bind(f.hub.store)
    let fail = true
    vi.spyOn(f.hub.store, 'favourites').mockImplementation(async id => {
      const list = await read(id)
      if (fail && id === f.owner && list[0] === c.id) {
        fail = false
        throw new HttpError(503, 'Pin read interrupted')
      }
      return list
    })
    const response = page.waitForResponse('**/client/favourites')
    const row = (id: string) => page.locator(`.sidebar .channel[data-nav="${id}"]`)
    await row(c.id).dragTo(row(a.id), { targetPosition: { x: 32, y: 3 } })
    expect((await response).status()).toBe(503)
    expect(await read(f.owner)).toEqual([c.id, a.id, b.id])
    await expect.poll(orders).toEqual(Array(2).fill(['cedar', 'alder', 'birch']))
    expect(reads).toEqual([1, 1])
    expect(writes).toBe(1)
  } finally { await f.stop() }
}, 30_000)

for (const pin of [true, false]) {
  test(`a fresh remote order preserves a pending ${pin ? 'pin' : 'unpin'} until its refusal`, async () => {
    setup()
    const reply = Promise.withResolvers<void>()
    const send = vi.spyOn(api, 'favourite').mockReturnValue(reply.promise)
    const pending = store.toggleFavourite(pin ? '4' : '2')
    store.apply('FAVOURITES_UPDATE', { favourites: order })
    expect.soft(store.data.favourites).toEqual(pin ? ['4', ...order] : ['3', '1'])
    reply.reject(new ApiError(403, 'Refused'))
    await expect(pending).rejects.toThrow('Refused')
    expect(store.data.favourites).toEqual(order)
    expect(send).toHaveBeenCalledOnce()
  })
}

test('a newer unpin wins after socket confirmation but before the HTTP acknowledgement', async () => {
  setup()
  const reply = Promise.withResolvers<void>()
  vi.spyOn(api, 'favourite').mockReturnValue(reply.promise)
  const pending = store.toggleFavourite('4')
  store.apply('FAVOURITES_UPDATE', { favourites: ['4', ...previous] })
  store.apply('FAVOURITES_UPDATE', { favourites: order })
  reply.resolve()
  await pending
  expect(store.data.favourites).toEqual(order)
})

test('a new permission snapshot retires outstanding optimistic pins', async () => {
  setup()
  const reply = Promise.withResolvers<void>()
  vi.spyOn(api, 'favourite').mockReturnValue(reply.promise)
  const pending = store.toggleFavourite('4')
  store.data = { ...store.data, accessVersion: 2 }
  store.apply('FAVOURITES_UPDATE', { favourites: ['3'] })
  reply.resolve()
  await pending
  expect(store.data.favourites).toEqual(['3'])
})

test.skipIf(!ready)('an idle independent session receives a committed drag even if publication failed', async () => {
  const f = await startFold()
  try {
    const guild = f.demo.website.guild
    const group = await guild.channels.create({ name: 'Orchard', type: 4 })
    const make = (name: string) => guild.channels.create({ name, parent: group.id, type: 0 })
    const a = await make('apple'), b = await make('berry'), c = await make('cherry')
    for (const item of [b, a]) await f.hub.store.setFavourite(f.owner, item.id, true)
    // Fold pairs its two size classes independently. Give both a desktop
    // viewport; the idle reader has its own session and storage partition.
    const writer = await f.page('desktop', { theme: 'dark' })
    const idle = await f.page('phone', { theme: 'vocorum' }, { touch: false })
    await idle.setViewportSize(writer.viewportSize()!)
    const frames: string[][] = []
    const devices = new Set<string>()
    for (const p of [writer, idle]) {
      watchSockets(p, { received: payload => {
        const { t, d } = JSON.parse(payload)
        if (t === 'HELLO') devices.add(d.deviceId)
        if (p === idle && t === 'FAVOURITES_UPDATE') frames.push(d.favourites)
      } })
      await f.go(p, `#/c/${c.id}`)
      await p.locator(`.sidebar [data-nav="${a.id}"] .channel-pin`).waitFor()
    }
    expect(devices.size).toBe(2)
    const rows = idle.locator('.sidebar .category:has(.category-name:has-text("Orchard")) .channel-name')
    expect(await rows.allTextContents()).toEqual(['apple', 'berry', 'cherry'])
    let refreshes = 0, writes = 0
    idle.on('request', req => { if (new URL(req.url()).pathname === '/client/state') refreshes++ })
    writer.on('request', req => { if (new URL(req.url()).pathname.startsWith('/client/favourites')) writes++ })
    const read = f.hub.store.favourites.bind(f.hub.store)
    let fail = true
    vi.spyOn(f.hub.store, 'favourites').mockImplementation(async id => {
      const list = await read(id)
      if (fail && id === f.owner && list[0] === b.id) {
        fail = false
        throw new HttpError(503, 'Pin read interrupted')
      }
      return list
    })
    const row = (id: string) => writer.locator(`.sidebar .channel[data-nav="${id}"]`)
    const reply = writer.waitForResponse('**/client/favourites')
    await row(b.id).dragTo(row(a.id), { targetPosition: { x: 32, y: 3 } })
    expect((await reply).status()).toBe(503)
    expect(await read(f.owner)).toEqual([b.id, a.id])
    await expect.poll(() => rows.allTextContents(), { timeout: 3000 }).toEqual(['berry', 'apple', 'cherry'])
    expect(frames).toEqual([[b.id, a.id]])
    expect(refreshes).toBe(0)
    expect(writes).toBe(1)
  } finally { await f.stop() }
}, 30_000)
