// The small pictures of people, machines and servers are kept on the device (kept-faces.ts): a second start draws them in
// its first frame and asks for none of them again, a start with no hub draws them too, a new picture takes the place of the
// old one with no letter between, and what he may no longer see, or a sign-out, takes them off the device.
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, signedContext, startFold, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold
const guild = () => f.hub.options.config.guildId
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.hub.store.setGuildIcon(guild(), null)
}, 120_000)
afterAll(async () => { await f?.stop() })

// With a version: someone with no picture is asked for by name alone, and has none to keep.
const FACES = /\/client\/(avatars|machine-icons|guild-icons)\/.*\?v=/
/** A picture of one colour, made in the page. */
const picture = (p: Page, colour: string, size = 64) => p.evaluate(async ({ colour, size }) => {
  const c = Object.assign(document.createElement('canvas'), { width: size, height: size }), g = c.getContext('2d')!
  g.fillStyle = colour; g.fillRect(0, 0, size, size)
  return [...new Uint8Array(await (await new Promise<Blob>((done) => c.toBlob((b) => done(b!)))).arrayBuffer())]
}, { colour, size })
const put = (p: Page, path: string, bytes: number[]) => p.evaluate(async ({ path, bytes }) => (await fetch(path, { method: 'PUT', body: new Uint8Array(bytes) })).status, { path, bytes })
const mine = (p: Page) => p.locator('.user-panel img.avatar')
const server = (p: Page) => p.locator('.rail-item[data-rail-server] .rail-guild').first()
/** The colour drawn at an image's middle. */
const colour = (p: Page, sel: string) => p.locator(sel).first().evaluate((el) => {
  const img = el as HTMLImageElement
  if (img.tagName !== 'IMG' || !img.naturalWidth) return 'none'
  const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }), g = c.getContext('2d')!
  g.drawImage(img, 0, 0, 1, 1)
  return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).join()
})
const onDevice = (p: Page) => p.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-faces' && d.version)) return []
  return new Promise<string[]>((done) => {
    const open = indexedDB.open('vocorum-faces')
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('faces')) { db.close(); return done([]) }
      const all = db.transaction('faces').objectStore('faces').getAll()
      all.onsuccess = () => { db.close(); done((all.result as Array<{ src: string }>).map((k) => k.src).sort()) }
    }
  })
})
const startKept = (p: Page) => p.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'vocorum-start' && d.version) && new Promise<boolean>((done) => {
  const open = indexedDB.open('vocorum-start')
  open.onsuccess = () => {
    const db = open.result
    if (!db.objectStoreNames.contains('start')) { db.close(); return done(false) }
    const last = db.transaction('start').objectStore('start').get('last')
    last.onsuccess = () => { db.close(); done(!!last.result) }
  }
}))
/** Every frame until now: whether a face stood as anything but its picture. */
const watch = (p: Page) => p.addInitScript(() => {
  const seen = (window as unknown as { faces: string[] }).faces = [] as string[]
  const look = () => {
    for (const [name, sel] of [['mine', '.user-panel .avatar'], ['server', '.rail-item[data-rail-server] .rail-guild']] as const) {
      const el = document.querySelector(sel), img = el && (el.matches('img') ? el : el.querySelector('img')) as HTMLImageElement | null
      if (el) { const said = `${name} ${img?.complete && img.naturalWidth ? 'picture' : 'none'}`; if (!seen.includes(said)) seen.push(said) }
    }
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
})
const seen = (p: Page) => p.evaluate(() => (window as unknown as { faces: string[] }).faces.slice().sort())

test.skipIf(!behaviour)('a second start draws the faces at once and asks for none; so does one with no hub', async () => {
  const p = await f.page('desktop')
  try {
    let away = false
    await p.routeWebSocket('**/client/events', (client) => { if (away) client.close(); else client.connectToServer() })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    expect(await put(p, '/client/me/avatar', await picture(p, '#c00000'))).toBe(200)
    expect(await put(p, `/client/guilds/${guild()}/icon`, await picture(p, '#00c000'))).toBe(200)
    await expect.poll(() => onDevice(p)).toHaveLength(2)
    await mine(p).waitFor(); await server(p).locator('img').waitFor()
    // Each names its own bytes, so the browser may keep it for good too.
    for (const src of await onDevice(p)) expect(await p.evaluate(async (src) => (await fetch(src)).headers.get('cache-control'), src)).toBe('private, max-age=31536000, immutable')
    expect(await p.evaluate(async (src) => (await fetch(src)).headers.get('cache-control'), `/client/guild-icons/${guild()}?v=another`)).toBe('private, max-age=86400')

    const asked: string[] = []
    p.on('request', (r) => { if (FACES.test(r.url())) asked.push(r.url()) })
    await watch(p)
    await p.reload()
    await mine(p).waitFor()
    await p.waitForTimeout(1500)
    expect(await seen(p)).toEqual(['mine picture', 'server picture'])
    expect(asked).toEqual([])
    expect(await colour(p, '.user-panel img.avatar')).toBe('192,0,0')

    // What a start with no hub opens on (kept-start.ts) is whole.
    await expect.poll(() => startKept(p), { timeout: 15_000 }).toBe(true)
    away = true
    await p.route('**/client/**', (r) => r.abort())
    await p.reload()
    await p.locator('.offline-notice').waitFor()
    await p.waitForTimeout(500)
    expect(await seen(p)).toEqual(['mine picture', 'server picture'])
    expect(asked).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a picture whose version is not its bytes (brought over from Discord) is asked about at a start, and sent again only when it is another', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    expect(await put(p, `/client/guilds/${guild()}/icon`, await picture(p, '#00c000'))).toBe(200)
    await f.hub.store.setGuildIcon(guild(), 'a_discordsown')
    await f.hub.refreshGuilds()
    const answers: number[] = [], { settings } = f.hub, serve = settings.serveImage
    settings.serveImage = function (req, res, file) {
      serve.call(settings, req, res, file)
      if (file.includes('guild-icon')) answers.push(res.statusCode)
    }
    onTestFinished(() => { settings.serveImage = serve })
    await p.reload()
    await expect.poll(() => onDevice(p)).toContainEqual(expect.stringContaining('a_discordsown'))
    answers.length = 0
    await p.reload()
    await expect.poll(() => answers).toEqual([204])
    await expect.poll(() => colour(p, '.rail-item[data-rail-server] .rail-guild img')).toBe('0,192,0')
    // Others now, under the same version, which the browser still has the old ones of: the page is there as they change,
    // and shows the new ones without another start.
    expect(await put(p, `/client/guilds/${guild()}/icon`, await picture(p, '#0000c0'))).toBe(200)
    await expect.poll(() => onDevice(p)).not.toContainEqual(expect.stringContaining('a_discordsown'))
    await f.hub.store.setGuildIcon(guild(), 'a_discordsown')
    await f.hub.refreshGuilds()
    await expect.poll(() => onDevice(p)).toContainEqual(expect.stringContaining('a_discordsown'))
    await expect.poll(() => colour(p, '.rail-item[data-rail-server] .rail-guild img')).toBe('0,0,192')
    await p.reload()
    await expect.poll(() => colour(p, '.rail-item[data-rail-server] .rail-guild img')).toBe('0,0,192')
  } finally {
    await f.hub.store.setGuildIcon(guild(), null)
    await f.hub.refreshGuilds()
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a new picture comes behind the old one, a picture taken away goes, and a sign-out leaves none', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await put(p, '/client/me/avatar', await picture(p, '#c00000'))
    await put(p, `/client/guilds/${guild()}/icon`, await picture(p, '#00c000'))
    await expect.poll(() => onDevice(p)).toHaveLength(2)
    await watch(p)
    await p.reload()
    await mine(p).waitFor()
    const before = await onDevice(p)
    // Slow to come: the old one stands meanwhile.
    await p.route('**/client/avatars/**', async (r) => { await new Promise((done) => setTimeout(done, 1000)); await r.continue() })
    await put(p, '/client/me/avatar', await picture(p, '#0000c0'))
    await p.waitForTimeout(400)
    expect(await colour(p, '.user-panel img.avatar')).toBe('192,0,0')
    await expect.poll(() => colour(p, '.user-panel img.avatar')).toBe('0,0,192')
    expect(await seen(p)).toEqual(['mine picture', 'server picture'])
    await expect.poll(async () => (await onDevice(p)).filter((src) => !before.includes(src)).length).toBe(1)
    expect(await onDevice(p)).toHaveLength(2)

    expect(await p.evaluate(async (path) => (await fetch(path, { method: 'DELETE' })).status, `/client/guilds/${guild()}/icon`)).toBe(200)
    await expect.poll(() => server(p).locator('img').count()).toBe(0)
    await expect.poll(async () => (await onDevice(p)).map((src) => src.split('/')[2])).toEqual(['avatars'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a member keeps only the faces he may see, and none after he is signed out', async () => {
  const owner = await f.page('desktop')
  const { userId, device } = await memberDevice(f.hub, 'faces')
  const context = await f.browser.newContext({ viewport: { width: 1200, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': 'faces@example.test' } })
  await signedContext(context, device.cookie!, f.origin, 'faces@example.test')
  const p = await context.newPage()
  try {
    await f.go(owner, `#/c/${f.demo.thread.id}`)
    await put(owner, `/client/guilds/${guild()}/icon`, await picture(owner, '#00c000'))
    await put(owner, '/client/machine-icons/workstation/avatar', await picture(owner, '#c0c000'))
    await p.goto(`${f.origin}/#/c/${f.demo.website.id}`)
    await server(p).locator('img').waitFor()
    await expect.poll(() => onDevice(p)).toContainEqual(expect.stringContaining('guild-icons'))
    const state = await p.evaluate(async () => (await fetch('/client/state')).json()) as { machine_icons?: Record<string, unknown>; users: Array<{ id: string }> }
    for (const src of await onDevice(p)) expect(src.includes('machine-icons') ? Object.keys(state.machine_icons ?? {}).length : 1, src).toBeGreaterThan(0)
    // The hub signs the device out.
    for (const d of (await f.hub.store.listDevices()).filter((d) => f.hub.userOf(d) === userId)) await f.hub.store.revokeDevice(d.id)
    await p.reload()
    await expect.poll(() => onDevice(p)).toEqual([])
  } finally { await context.close(); await owner.context().close() }
}, 90_000)

// An iPhone on a train in a tunnel: the hub is not refused, it never answers.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: with a hub that never answers, a face the device has is drawn and one it lacks is a colour with the sign, never an empty circle`, async () => {
  const p = await f.page(size)
  try {
    let away = false
    await p.routeWebSocket('**/client/events', (client) => { if (!away) client.connectToServer() })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await put(p, '/client/machine-icons/workstation/avatar', await picture(p, '#c0c000'))
    const face = p.locator('.app > .chat .message .avatar').first()
    await expect.poll(() => onDevice(p)).toContainEqual(expect.stringContaining('machine-icons'))
    await expect.poll(() => startKept(p), { timeout: 15_000 }).toBe(true)
    await p.waitForTimeout(1800) // the chat's own page (message-cache.ts)
    away = true
    await p.route('**/client/**', () => {})
    const state = () => face.evaluate((el) => (el.matches('img') ? ((el as HTMLImageElement).naturalWidth ? 'picture' : 'empty') : el.matches('.plain') ? 'plain' : 'empty'))
    await p.reload()
    await face.waitFor({ timeout: 15_000 })
    expect(await state()).toBe('picture')
    // The device lost it.
    await p.evaluate(() => new Promise<void>((done) => {
      const open = indexedDB.open('vocorum-faces')
      open.onsuccess = () => { const tx = open.result.transaction('faces', 'readwrite'); tx.objectStore('faces').clear(); tx.oncomplete = () => { open.result.close(); done() } }
    }))
    await p.reload()
    await face.waitFor({ timeout: 15_000 })
    expect(await state()).toBe('plain')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a server picture that is slow the first time leaves its letters there meanwhile, not an empty tile', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    expect(await put(p, `/client/guilds/${guild()}/icon`, await picture(p, '#00c000'))).toBe(200)
    await p.addInitScript(() => void indexedDB.deleteDatabase('vocorum-faces'))
    let send = () => {}
    const sent = new Promise<void>((done) => { send = done })
    await p.route('**/client/guild-icons/**', async (r) => { await sent; await r.continue() })
    await p.reload()
    await server(p).waitFor()
    await p.waitForTimeout(700)
    expect(await server(p).evaluate((el) => [/^\p{L}{1,3}$/u.test((el as HTMLElement).innerText.trim()), el.querySelectorAll('img').length])).toEqual([true, 0])
    send()
    await expect.poll(() => server(p).locator('img').evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([64])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('a large face is drawn from the device but not held unpacked; a small one is held', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await put(p, '/client/me/avatar', await picture(p, '#c00000', 1024))
    await put(p, `/client/guilds/${guild()}/icon`, await picture(p, '#00c000'))
    await expect.poll(async () => (await onDevice(p)).map((src) => src.split('/')[2])).toEqual(expect.arrayContaining(['avatars', 'guild-icons']))
    await p.addInitScript(() => {
      const made = (window as unknown as { made: WeakRef<HTMLImageElement>[] }).made = [] as WeakRef<HTMLImageElement>[]
      window.Image = new Proxy(window.Image, { construct: (Real) => { const image = new Real(); made.push(new WeakRef(image)); return image } })
    })
    await p.reload()
    await mine(p).waitFor(); await server(p).locator('img').waitFor()
    expect(await colour(p, '.user-panel img.avatar')).toBe('192,0,0')
    expect(await mine(p).getAttribute('src')).toMatch(/^blob:/)
    const cdp = await p.context().newCDPSession(p)
    await expect.poll(async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      return p.evaluate(() => (window as unknown as { made: WeakRef<HTMLImageElement>[] }).made.map((ref) => ref.deref()).filter((i) => i?.src.startsWith('blob:') && /avatars|guild-icons/.test(i.src)).map((i) => i!.naturalWidth))
    }).toEqual([64])
  } finally { await p.context().close() }
}, 60_000)
