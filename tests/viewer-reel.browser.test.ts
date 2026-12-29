// The viewer goes through all the pictures of a chat, as a phone's own album does: from the one he pressed on to those of the
// messages before and after it, also ones this device has not loaded, and the chat behind it stays as it was. It went round and
// round one message's pictures. And one zoom serves every hand: a finger, a mouse, a trackpad.
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn, memberDevice, pairedDevice } from './helpers.ts'
import { finger, settle } from './touch-kit.ts'

const MANY = 7, W = 390, H = 844
let f: Fold, long = '', drawings = ''
const sent: string[] = [], odd: Record<string, string> = {}
const flat = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } })
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const chat = await f.demo.kimaki.threads.create({ name: 'The harbour in pictures' })
  long = chat.id
  for (let i = 0; i < MANY; i++) {
    const files = [new AttachmentBuilder(await flat(1200, i % 2 ? 1600 : 800, `hsl(${i * 40}, 60%, 40%)`).jpeg().toBuffer(), { name: `view-${i}.jpg` })]
    // A covered one is opened in its own place alone.
    if (i === 3) files.push(new AttachmentBuilder(await flat(600, 600, '#222').jpeg().toBuffer(), { name: 'SPOILER_hidden.jpg' }))
    sent.push((await chat.send({ content: `View ${i}`, files })).id)
    // More than a page of a chat holds, so the first ones are not on the device.
    for (let k = 0; k < 14; k++) await chat.send(`Tide ${i}.${k}`)
  }
  const other = await f.demo.kimaki.threads.create({ name: 'Odd pictures' })
  drawings = other.id
  const put = async (name: string, attachment: Buffer) => { odd[name] = (await other.send({ content: name, files: [new AttachmentBuilder(attachment, { name })] })).id }
  await put('dot.png', await flat(16, 16, '#d33').png().toBuffer())
  await put('plan.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><script>document.title = "run"</script><rect width="800" height="500" fill="#2a6"/></svg>'))
  await put('large.jpg', await flat(4000, 3000, '#c63').jpeg().toBuffer())
  await put('harbour.webm', Buffer.from('no film any engine plays'))
  await put('tall.png', await flat(600, 6000, '#36c').png().toBuffer())
}, 180_000)
afterAll(async () => { await f?.stop() })

const viewer = (p: Page) => p.locator('.lightbox'), label = (p: Page) => viewer(p).getAttribute('aria-label')
const picture = (p: Page) => p.locator('.lightbox-stage img:not(.viewer-neighbour)')
const box = (p: Page) => picture(p).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
const rest = (p: Page) => viewer(p).evaluate(async (e) => { await Promise.allSettled(e.getAnimations({ subtree: true }).map((a) => a.finished)); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))) })
/** One finger across the glass, in its own time. */
async function draw(p: Page, dx: number, dy = 0, lift = true) {
  const hand = await finger(p), x = W / 2 - dx / 2, y = H / 2 - dy / 2
  await hand.down(y, x)
  for (let i = 1; i <= 6; i++) await hand.move(y + (dy * i) / 6, x + (dx * i) / 6, { quick: true })
  if (lift) await hand.up({ quick: true })
  return hand
}
/** What further pictures he comes near to are asked of the hub, and are here. */
function asked(p: Page) {
  let open = 0
  const search = (r: { url(): string }) => r.url().includes('/client/search')
  p.on('request', (r) => { if (search(r)) open++ })
  const over = (r: { url(): string }) => { if (search(r)) open-- }
  p.on('requestfinished', over).on('requestfailed', over)
  return async () => { await expect.poll(() => open, { timeout: 20_000 }).toBe(0); await rest(p) }
}
const twice = async (p: Page) => { for (let i = 0; i < 2; i++) { const hand = await finger(p); await hand.down(H / 2, W / 2); await hand.up({ quick: true }) } }

test.skipIf(!behaviour)('phone: from the last picture of a chat back to its first, also those not loaded, and the chat behind stays', async () => {
  const p = await f.page({ width: W, height: H }, {}, { touch: true, ios: true }), here = asked(p)
  try {
    await f.go(p, `#/c/${long}`)
    const last = p.locator(`#m-${sent.at(-1)} .media-open`)
    await last.scrollIntoViewIfNeeded()
    expect(await p.locator(`#m-${sent[0]}`).count(), 'the first is not on the page').toBe(0)
    const at = () => p.locator(`#m-${sent.at(-1)}`).evaluate((e) => Math.round(e.getBoundingClientRect().top))
    await last.tap()
    await rest(p)
    const before = await at(), foot = () => viewer(p).locator('.lightbox-foot').evaluate((e) => [e.getBoundingClientRect().height, (e as HTMLElement).innerText.replace(/Today.*|\d.*/g, '').trim(), e.querySelectorAll('button').length])
    const same = await foot()
    expect(same[2], 'React').toBe(1)
    // Past the chat's last there is nothing: it gives a little, and comes back.
    const held = await draw(p, -200, 0, false)
    expect((await box(p)).x).toBeLessThan(-30)
    expect((await box(p)).x).toBeGreaterThan(-90)
    await held.up({ quick: true })
    await rest(p)
    expect(await label(p)).toBe(`view-${MANY - 1}.jpg`)
    expect((await box(p)).x).toBeCloseTo(0, 0)
    for (let i = MANY - 2; i >= 0; i--) {
      await here()
      await draw(p, 240)
      await expect.poll(() => label(p), { timeout: 15_000 }).toBe(`view-${i}.jpg`)
      await rest(p)
      expect(await foot(), `the foot at ${i}`).toEqual(same)
    }
    await draw(p, 240)
    await rest(p)
    expect(await label(p)).toBe('view-0.jpg')
    expect(await at()).toEqual(before)
    // A reaction to one whose message is not on the page.
    await viewer(p).locator('.lightbox-react').tap()
    await viewer(p).waitFor({ state: 'detached' })
    await settle(p, '.emoji-picker')
    const put = p.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/messages/${sent[0]}/reactions/`), { timeout: 15_000 })
    await p.locator('.emoji-picker .emoji-cell').first().tap()
    expect((await put).status()).toBe(204)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: a zoomed picture drawn on over its edge goes to the next, and Jump to its message', async () => {
  const p = await f.page({ width: W, height: H }, {}, { touch: true, ios: true }), here = asked(p)
  try {
    await f.go(p, `#/c/${long}`)
    const last = p.locator(`#m-${sent.at(-1)} .media-open`)
    await last.scrollIntoViewIfNeeded()
    await last.tap()
    await rest(p)
    const fit = await box(p)
    await twice(p)
    await rest(p)
    expect((await box(p)).w).toBeGreaterThan(fit.w * 1.9)
    // To its left edge, where it stops however far he throws it; then on.
    await draw(p, 380)
    await rest(p)
    expect((await box(p)).x).toBeCloseTo(0, 0)
    expect(await label(p)).toBe(`view-${MANY - 1}.jpg`)
    await draw(p, 240)
    await expect.poll(() => label(p)).toBe(`view-${MANY - 2}.jpg`)
    await rest(p)
    expect((await box(p)).w, 'at its fit').toBeCloseTo(W, 0)
    for (let i = MANY - 3; i >= 1; i--) { await here(); await draw(p, 240); await expect.poll(() => label(p), { timeout: 15_000 }).toBe(`view-${i}.jpg`); await rest(p) }
    await viewer(p).locator('.viewer-jump').tap()
    await viewer(p).waitFor({ state: 'detached' })
    await p.locator(`#m-${sent[1]}`).waitFor({ timeout: 15_000 })
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('computer: a trackpad zooms about the pointer, a wheel and a drag move the picture, and neither closes it', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  try {
    await f.go(p, `#/c/${long}`)
    const last = p.locator(`#m-${sent.at(-1)} .media-open`)
    await last.scrollIntoViewIfNeeded()
    await last.click()
    await rest(p)
    const fit = await box(p), at = { x: Math.round(fit.x + fit.w / 4), y: Math.round(fit.y + fit.h / 3) }
    // As the engine tells of a trackpad's pinch: Chromium a wheel with Ctrl, Safari a gesture.
    if (engine === 'webkit') await viewer(p).evaluate((el, { x, y }) => {
      for (const [type, scale] of [['gesturestart', 1], ['gesturechange', 2], ['gesturechange', 3], ['gestureend', 3]] as const) el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: x, clientY: y }))
    }, at)
    else await viewer(p).evaluate((el, { x, y }) => { for (let i = 0; i < 11; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true })) }, at)
    await rest(p)
    const big = await box(p)
    expect(big.w / fit.w).toBeCloseTo(3, 0)
    expect((at.x - big.x) / big.w).toBeCloseTo((at.x - fit.x) / fit.w, 1)
    expect((at.y - big.y) / big.h).toBeCloseTo((at.y - fit.y) / fit.h, 1)
    await viewer(p).evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaX: 40, deltaY: 30, clientX: 640, clientY: 400, bubbles: true, cancelable: true })))
    const moved = await box(p)
    expect([moved.x - big.x, moved.y - big.y].map(Math.round)).toEqual([-40, -30])
    await p.mouse.move(640, 400)
    await p.mouse.down()
    await p.mouse.move(700, 430, { steps: 4 })
    await p.mouse.up()
    await p.waitForTimeout(400)
    const drawn = await box(p)
    expect([drawn.x - moved.x, drawn.y - moved.y].map(Math.round), 'it follows the hand, and a drag is no click').toEqual([60, 30])
    await p.mouse.click(640, 400)
    await rest(p)
    expect((await box(p)).w).toBeCloseTo(fit.w, 0)
  } finally { await p.context().close() }
}, 90_000)

for (const size of inTurn(['desktop', 'phone'] as const, 1)) test.skipIf(!behaviour)(`${size}: a tiny picture opens, a drawing is seen and runs nothing, and a tall one fills the glass`, async () => {
  const p = await f.page(size, {}, size === 'phone' ? { ios: true } : {}), press = (l: ReturnType<Page['locator']>) => (size === 'phone' ? l.tap() : l.click())
  try {
    await f.go(p, `#/c/${drawings}`)
    const open = async (name: string) => {
      const tile = p.locator(`#m-${odd[name]} .media-open`)
      await tile.scrollIntoViewIfNeeded()
      await tile.hover().catch(() => {})
      await press(tile)
      await viewer(p).waitFor()
      await expect.poll(() => picture(p).evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      await rest(p)
      return box(p)
    }
    const close = async () => { await p.keyboard.press('Escape'); await viewer(p).waitFor({ state: 'detached' }) }
    expect((await open('dot.png')).w).toBeCloseTo(16, 0)
    await close()
    const plan = await p.locator(`#m-${odd['plan.svg']} .media-cell`).boundingBox()
    expect(plan!.width / plan!.height, 'its place is known before it comes').toBeCloseTo(1.6, 1)
    expect((await open('plan.svg')).w).toBeGreaterThan(300)
    expect(await p.title()).not.toBe('run')
    await close()
    const fit = await open('tall.png'), glass = p.viewportSize()!.width
    if (size === 'phone') { const { width, height } = p.viewportSize()!; await p.touchscreen.tap(width / 2, height / 2); await p.touchscreen.tap(width / 2, height / 2) }
    else await picture(p).click()
    await expect.poll(async () => (await box(p)).w).toBeGreaterThan(Math.min(glass, 600) * 0.95)
    expect(fit.w).toBeLessThan(110)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a drawing is given as a picture to look at and, opened by its address, as a file to keep', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${drawings}`)
    const [type, kept, may] = await p.evaluate(async (channel) => {
      const { messages } = await (await fetch(`/client/channels/${channel}/messages`)).json() as { messages: Array<{ attachments: Array<{ url: string; filename: string }> }> }
      const r = await fetch(messages.flatMap((m) => m.attachments).find((a) => a.filename === 'plan.svg')!.url)
      return ['content-type', 'content-disposition', 'content-security-policy'].map((h) => r.headers.get(h)!)
    }, drawings)
    expect(type).toBe('image/svg+xml')
    expect(kept).toMatch(/^attachment/)
    expect(may).toContain('sandbox')
    expect(may).toContain("default-src 'none'")
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a large photo stands as the copy for this screen until he zooms into it, and that copy goes under it as it moves', async () => {
  const p = await f.page({ width: W, height: H }, {}, { touch: true, ios: true, scale: 3 })
  try {
    await f.go(p, `#/c/${drawings}`)
    const tile = p.locator(`#m-${odd['large.jpg']} .media-open`)
    await tile.scrollIntoViewIfNeeded()
    await tile.tap()
    await rest(p)
    const source = () => picture(p).evaluate((e) => (e as HTMLImageElement).currentSrc)
    await expect.poll(() => picture(p).evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThanOrEqual(W * 3)
    expect(await source()).toContain('width=')
    const under = () => viewer(p).locator('.viewer-under').evaluate((e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { seen: s.visibility === 'visible', x: r.x, w: r.width } })
    expect((await under()).seen, 'at rest it is not drawn').toBe(false)
    const hand = await finger(p), two = (d: number) => [{ x: W / 2, y: H / 2 - d / 2, id: 0 }, { x: W / 2, y: H / 2 + d / 2, id: 1 }]
    await hand.down(two(100))
    for (let i = 1; i <= 6; i++) await hand.move(two(100 + i * 25), undefined, { quick: true })
    const there = await box(p), below = await under()
    expect(below.seen).toBe(true)
    expect(Math.abs(below.x - there.x) + Math.abs(below.w - there.w), 'where the picture is').toBeLessThan(2)
    await hand.up({ quick: true })
    await expect.poll(source, { timeout: 15_000 }).not.toContain('width=')
    expect((await box(p)).w / W, 'the zoom stays as the file takes its place').toBeCloseTo(2.5, 0)
    await expect.poll(async () => (await under()).seen).toBe(false)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone: a film opened large has its still and its own box before anything of it has come', async () => {
  const p = await f.page({ width: W, height: H }, {}, { touch: true, ios: true })
  try {
    // The hub's still, and its size, of a film that does not come.
    await p.route(`**/client/channels/${drawings}/messages?*`, async (r) => { const response = await r.fetch(), json = await response.json(); for (const m of json.messages) for (const a of m.attachments) if (a.filename === 'harbour.webm') Object.assign(a, { width: 1280, height: 720 }); await r.fulfill({ response, json }) })
    let free!: () => void
    const held = new Promise<void>((resolve) => { free = resolve })
    await p.route('**/attachments/**harbour.webm**', async (r) => { if (r.request().url().includes('poster=')) return r.fulfill({ contentType: 'image/jpeg', body: await flat(1280, 720, '#d22').jpeg().toBuffer() }); await held; await r.abort().catch(() => {}) })
    await f.go(p, `#/c/${drawings}`)
    const film = p.locator(`#m-${odd['harbour.webm']}`)
    await film.locator('.video-expand').scrollIntoViewIfNeeded()
    await film.locator('.video-expand').tap()
    await viewer(p).locator('video').waitFor()
    await rest(p)
    const at = (await viewer(p).locator('video').boundingBox())!
    expect([at.width, at.height].map(Math.round)).toEqual([W, Math.round((W * 9) / 16)])
    await expect.poll(async () => { const [r, g] = await sharp(await p.screenshot({ clip: { x: at.x + 20, y: at.y + 20, width: 4, height: 4 } })).removeAlpha().raw().toBuffer(); return r! > 180 && g! < 80 }, { message: 'its still' }).toBe(true)
    free()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a direct chat is gone through as well, and a channel\'s own pictures leave out those in its threads', async () => {
  const me = await pairedDevice(f.hub), robin = await memberDevice(f.hub, 'robin')
  const post = async (device: typeof me, channel: string, name?: string) => {
    const file = name && (await device.json('/client/uploads', { method: 'POST', headers: { 'content-type': 'image/png', 'x-filename': name }, body: await flat(400, 300, '#584').png().toBuffer() })).id
    return (await device.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: file ? `Here is ${name}` : 'And so on', ...(file && { attachmentIds: [file] }) } })).id as string
  }
  const direct = (await me.json('/client/dms', { method: 'POST', json: { user_id: robin.userId } })).id as string
  await post(robin.device, direct, 'first.png')
  for (let i = 0; i < 55; i++) await post(i % 2 ? me : robin.device, direct)
  const last = await post(robin.device, direct, 'last.png')
  // A thread's picture lies between two of the channel's.
  const channel = f.demo.website.id
  await post(me, channel, 'early.png')
  await (await f.demo.website.threads.create({ name: 'A side matter' })).send({ files: [new AttachmentBuilder(await flat(300, 300, '#999').png().toBuffer(), { name: 'aside.png' })] })
  for (let i = 0; i < 55; i++) await post(me, channel)
  const late = await post(me, channel, 'late.png')
  const p = await f.page('desktop')
  try {
    for (const [where, message, from, to] of [[direct, last, 'last.png', 'first.png'], [channel, late, 'late.png', 'early.png']] as const) {
      await f.go(p, `#/c/${where}`)
      const tile = p.locator(`#m-${message} .media-open`)
      await tile.scrollIntoViewIfNeeded()
      await tile.click()
      await expect.poll(() => label(p)).toBe(from)
      await viewer(p).locator('.lightbox-nav.prev').click({ timeout: 15_000 })
      await expect.poll(() => label(p)).toBe(to)
      await p.keyboard.press('Escape')
      await viewer(p).waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a private answer\'s picture, which has no React of its own, is passed over from its neighbours', async () => {
  const p = await f.page('desktop')
  try {
    await p.route(`**/client/channels/${long}/messages?*`, async (r) => { const response = await r.fetch(), json = await response.json(); for (const m of json.messages) if (m.id === sent.at(-2)) m.private_reply = true; await r.fulfill({ response, json }) })
    await f.go(p, `#/c/${long}`)
    const last = p.locator(`#m-${sent.at(-1)} .media-open`)
    await last.scrollIntoViewIfNeeded()
    await last.click()
    await expect.poll(() => label(p)).toBe(`view-${MANY - 1}.jpg`)
    await viewer(p).locator('.lightbox-nav.prev').click()
    await expect.poll(() => label(p)).toBe(`view-${MANY - 3}.jpg`)
  } finally { await p.context().close() }
}, 60_000)
