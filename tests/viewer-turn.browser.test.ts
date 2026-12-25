// Turning from picture to picture in the viewer, as it is painted: the one that has come stays, never the one before it
// again, never nothing. The strip was put to rest before the next picture was drawn, so the old one stood there once more
// after every turn; and the next one's <img> was emptied until its file was decoded.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { AttachmentBuilder } from 'discord.js'
import type { Page, Route } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { colours, paced, paintedFrames, type Painted } from './painted-frames.ts'

const COLOURS = { desk: [200, 70, 60], laptop: [60, 160, 90], studio: [60, 100, 200], lamp: [210, 180, 60], walk: [150, 70, 170] } as const
type Name = keyof typeof COLOURS
const NAMES = ['desk', 'laptop', 'studio', 'lamp'] as const
const V2 = 1 << 15
type Sent = { thread: string; message: string }
let f: Fold, numbered: Sent, together: Sent, film: Sent
// A photo's grain, so the browser has something to decode.
const photo = async (name: Name, i: number) => {
  const width = i === 2 ? 2000 : 1500, height = i === 2 ? 1400 : 2100, raw = Buffer.alloc(width * height * 3)
  for (let n = 0, seed = 7 + i; n < raw.length; n++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; raw[n] = COLOURS[name][n % 3]! + (seed % 13) - 6 }
  return new AttachmentBuilder(await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer(), { name: `${name}.jpg` })
}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const thread = await f.demo.kimaki.threads.create({ name: 'Pictures of the studio' }), films = await f.demo.kimaki.threads.create({ name: 'A film of the studio' })
  const files = await Promise.all(NAMES.map(photo))
  // As an agent sends them: numbered, each in a gallery of its own. And as a person does.
  numbered = { thread: thread.id, message: (await thread.send({ flags: V2, files, components: NAMES.flatMap((name, i) => [{ type: 10, content: `${i + 1}. The ${name}` }, { type: 12, items: [{ media: { url: `attachment://${name}.jpg` } }] }]) } as never)).id }
  together = { thread: thread.id, message: (await thread.send({ content: 'All four', files })).id }
  const walk = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${Buffer.from(COLOURS.walk).toString('hex')}:size=640x360:rate=10`, '-t', '3', '-c:v', 'libvpx', '-threads', '1', '-f', 'webm', 'pipe:1'])
  film = { thread: films.id, message: (await films.send({ content: 'With a film', files: [files[0]!, new AttachmentBuilder(walk, { name: 'walk.webm' })] })).id }
  // Asked for once: the hub has the small copies and the film's still now, and from them the colours.
  const first = await f.page('phone', {}, { ios: true })
  await f.go(first, `#/c/${thread.id}`)
  const ids = await first.evaluate(async (threads) => {
    const files = (await Promise.all(threads.map(async (c) => (await (await fetch(`/client/channels/${c}/messages`)).json() as { messages: Array<{ attachments: Array<{ id: string; url: string }> }> }).messages))).flat().flatMap((m) => m.attachments)
    await Promise.all(files.map(({ url }) => fetch(`${url}${url.includes('?') ? '&' : '?'}${url.includes('.webm') ? 'poster=1' : 'width=800'}`)))
    return files.filter(({ url }) => !url.includes('.webm')).map((a) => a.id)
  }, [thread.id, films.id])
  await vi.waitFor(async () => { if ((await f.hub.store.tints(ids)).size < ids.length) throw new Error('no colours yet') }, { timeout: 60_000, interval: 200 })
  await first.context().close()
}, 180_000)
afterAll(async () => { await f?.stop() })

const PHONE = { width: 393, height: 852 }, TABLET = { width: 1180, height: 820 }, DESKTOP = { width: 1280, height: 800 }
const viewer = (p: Page) => p.locator('.lightbox')
const label = (p: Page) => viewer(p).getAttribute('aria-label')
const file = (r: Route) => { const url = new URL(r.request().url()); return { name: /(\w+)\.\w+$/.exec(url.pathname)?.[1] as Name, whole: !/width=|poster=/.test(url.search) } }
/** The viewer on the first of a message's pictures. `held`: the files that do not come before `free`. */
async function open(size: { width: number; height: number }, { thread, message }: Sent, held: (file: { name: Name; whole: boolean }) => boolean, colourless = false) {
  const p = await f.page(size, { theme: 'dark' }, { touch: size !== DESKTOP, ios: size !== DESKTOP, scale: 2 })
  let free!: () => void
  const wait = new Promise<void>((resolve) => { free = resolve })
  await p.route('**/attachments/**', async (r) => { if (held(file(r))) await wait; await r.continue().catch(() => {}) })
  if (colourless) await p.route(`**/client/channels/${thread}/messages?*`, async (r) => { const response = await r.fetch(), json = await response.json(); for (const m of json.messages) for (const a of m.attachments) delete a.tint; await r.fulfill({ response, json }) })
  await f.go(p, `#/c/${thread}`)
  const tile = p.locator(`#m-${message} .media-open`).first()
  await tile.scrollIntoViewIfNeeded()
  await expect.poll(() => tile.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await (size === DESKTOP ? tile.click() : tile.tap())
  await viewer(p).waitFor()
  await expect.poll(() => viewer(p).locator('.lightbox-stage img').first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeTruthy()
  await p.waitForTimeout(700)
  await paced(p)
  return { p, free }
}
/** Fingers across the picture, one stroke each, by their own clock. `gap`: frames from a lift to the next finger. */
const swipes = (p: Page, ways: number[], gap = 2) => p.locator('.lightbox-stage').evaluate(async (stage, { ways, gap }) => {
  const frame = () => new Promise(requestAnimationFrame)
  for (const way of ways) {
    const target = stage.querySelector('img:not(.viewer-neighbour)') ?? stage, from = innerWidth / 2 - way / 2, y = innerHeight / 2
    let at = performance.now()
    const send = (type: string, x: number) => {
      const point = { identifier: 1, target, clientX: x, clientY: y }, touches = type === 'touchend' ? [] : [point], e = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(e, { touches: { value: touches }, targetTouches: { value: touches }, changedTouches: { value: [point] }, timeStamp: { value: at } })
      target.dispatchEvent(e)
    }
    send('touchstart', from)
    for (let i = 1; i <= 4; i++) { at += 16; send('touchmove', from + (way * i) / 4); await frame() }
    at += 8
    send('touchend', from + way)
    for (let i = 0; i < gap; i++) await frame()
  }
}, { ways, gap })

/** What the bar says from now on and where its picture lies, each time that is another thing in the frame about to be painted. */
const bar = (p: Page) => p.evaluateHandle(() => {
  const all: string[] = []
  const look = () => {
    const box = document.querySelector('.lightbox')!, stage = box.querySelector<HTMLElement>('.lightbox-stage')!, r = stage.querySelector('img:not(.viewer-neighbour)')!.getBoundingClientRect()
    const place = stage.style.transform || stage.getAnimations().length ? 'on its way' : [r.x, r.y, r.width, r.height].map((v) => v.toFixed(2)).join(' ')
    const now = `${box.getAttribute('aria-label')}, ${box.querySelector('.lightbox-meta')!.textContent}, ${place}`
    if (all.at(-1) !== now) all.push(now)
    requestAnimationFrame(look)
  }
  look()
  return all
})
const said = (name: (typeof NAMES)[number], place = '[\\d. ]+') => expect.stringMatching(new RegExp(`^${name}\\.jpg, ${NAMES.indexOf(name) + 1} of 4 · [\\d.]+ KB, ${place}$`))
/** On to that picture, whatever went before. */
async function to(p: Page, name: Name) {
  for (let i = 0; i < NAMES.length && !(await label(p))?.includes(name); i++) { await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200) }
  await p.waitForTimeout(600)
}

/** What is seen in the middle of the stage: a picture, or nothing. Two at once is the strip on its way. */
async function middle(p: Page, frame: Painted) {
  const { x, y, width, height } = (await p.locator('.lightbox-stage').boundingBox())!, reach = Math.min(width, height) / 6
  const seen = (await colours(frame, [-reach, 0, reach].map((d) => ({ x: x + width / 2 + d, y: y + height / 2 })), p.viewportSize()!.width)).map((c) =>
    Math.max(...c) < 60 ? 'nothing' : (Object.keys(COLOURS) as Name[]).reduce((a, b) => (far(c, a) <= far(c, b) ? a : b)))
  return [...new Set(seen)]
}
const far = (c: number[], name: Name) => Math.hypot(...COLOURS[name].map((v, i) => v - c[i]!))
/** Runs `turn` and tells what was painted: which pictures in their order, how often an earlier one came back and how often there was none. */
async function painted(p: Page, order: Name[], turn: () => Promise<unknown>, after?: () => void) {
  const film = await paintedFrames(p)
  const more = (n: number) => { const from = film.all.length; return vi.waitFor(() => { if (film.all.length < from + n) throw new Error('too few frames') }, { timeout: 15_000 }) }
  await more(2)
  await turn()
  await Promise.all([more(8), p.waitForTimeout(500)])
  after?.()
  await Promise.all([more(12), p.waitForTimeout(900)])
  await film.stop()
  const frames = await Promise.all(film.all.map((frame) => middle(p, frame)))
  let furthest = 0, back = 0, nothing = 0
  for (const seen of frames) {
    if (seen.join() === 'nothing') { nothing++; continue }
    const at = Math.max(...seen.map((s) => order.indexOf(s as Name)))
    if (at < furthest) back++
    furthest = Math.max(furthest, at)
  }
  const runs = frames.map((s) => s.join('+')).reduce<Array<[string, number]>>((all, s) => { const last = all.at(-1); if (last?.[0] === s) last[1]++; else all.push([s, 1]); return all }, [])
  if (process.env['TURNS']) fs.appendFileSync(process.env['TURNS'], `${engine} | ${expect.getState().currentTestName} | ${order.join(' > ')} | ${frames.length} frames, ${back} back, ${nothing} nothing | ${runs.map(([s, n]) => `${s} x${n}`).join(', ')}\n`)
  return { back, nothing, last: frames.at(-1)!.join('+'), frames: frames.length }
}

for (const [line, held] of [['kept files', () => false], ['slow files', ({ name }: { name: Name }) => name !== 'desk']] as const) {
  for (const [sent, message] of [['numbered', () => numbered], ['together', () => together]] as const) {
    test.skipIf(!behaviour)(`phone, ${sent}, ${line}: a swipe on, two quick ones, and one round the end`, async () => {
      const { p, free } = await open(PHONE, message(), held)
      try {
        const one = await painted(p, ['desk', 'laptop'], () => swipes(p, [-240]))
        expect.soft(await label(p)).toContain('laptop')
        const two = await painted(p, ['laptop', 'studio', 'lamp'], () => swipes(p, [-240, -240]))
        expect.soft(await label(p), 'both count').toContain('lamp')
        await to(p, 'lamp')
        const round = await painted(p, ['lamp', 'desk'], () => swipes(p, [-240]), free)
        expect.soft(await label(p)).toContain('desk')
        await to(p, 'desk')
        const back = await painted(p, ['desk', 'lamp'], () => swipes(p, [240]))
        expect.soft(await label(p)).toContain('lamp')
        expect({ one, two, round, back }).toMatchObject({ one: { back: 0, nothing: 0, last: 'laptop' }, two: { back: 0, nothing: 0, last: 'lamp' }, round: { back: 0, nothing: 0, last: 'desk' }, back: { back: 0, nothing: 0, last: 'lamp' } })
      } finally { free(); await p.context().close() }
    }, 90_000)
  }
  for (const [name, size, by] of [['computer', DESKTOP, 'the arrows'], ['iPad', TABLET, 'a finger']] as const) test.skipIf(!behaviour)(`${name}, ${line}: the keys and ${by}, both ways and round the end`, async () => {
    const { p, free } = await open(size, numbered, held)
    try {
      const go = (way: 'prev' | 'next') => (size === DESKTOP ? p.locator(`.lightbox-nav.${way}`).click() : swipes(p, [way === 'next' ? -400 : 400]))
      const key = await painted(p, ['desk', 'laptop'], () => p.keyboard.press('ArrowRight'))
      const on = await painted(p, ['laptop', 'studio'], () => go('next'))
      const back = await painted(p, ['studio', 'laptop'], () => go('prev'), free)
      const round = await painted(p, ['laptop', 'desk', 'lamp'], async () => { await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft') })
      expect.soft(await label(p)).toContain('lamp')
      expect({ key, on, back, round }).toMatchObject({ key: { back: 0, nothing: 0, last: 'laptop' }, on: { back: 0, nothing: 0, last: 'studio' }, back: { back: 0, nothing: 0, last: 'laptop' }, round: { back: 0, nothing: 0, last: 'lamp' } })
    } finally { free(); await p.context().close() }
  }, 90_000)
}

// Some Linux WebKit builds crash on video without the GStreamer WebM plugins.
test.skipIf(!behaviour || engine === 'webkit')('phone: a film among pictures comes in as its still, which stands until it plays', async () => {
  const { p, free } = await open(PHONE, film, ({ name, whole }) => name === 'walk' && whole)
  try {
    expect(await painted(p, ['desk', 'walk'], () => swipes(p, [-240]), free)).toMatchObject({ back: 0, nothing: 0, last: 'walk' })
    expect(await label(p)).toBe('walk.webm')
    await expect.poll(() => viewer(p).locator('.viewer-still').count(), { message: 'nothing behind a film that shows its own' }).toBe(0)
  } finally { free(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: the name, the number and the size in the bar change in the frame in which the picture lands, and it lies still as its file takes its place', async () => {
  const { p, free } = await open(PHONE, numbered, ({ name, whole }) => name === 'laptop' && whole)
  try {
    const says = await bar(p), source = () => viewer(p).locator('.lightbox-stage img').evaluate((img: HTMLImageElement) => img.currentSrc)
    await swipes(p, [-240])
    await expect.poll(source).toContain('width=')
    free()
    await expect.poll(source).toMatch(/laptop\.jpg(\?(?!.*width=)|$)/)
    await p.waitForTimeout(200)
    expect(await says.jsonValue()).toEqual([said('desk'), said('desk', 'on its way'), said('laptop')])
  } finally { free(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: with nothing yet to show of the next, not even its colours, this one stays with its name until there is; steps meanwhile add up', async () => {
  const { p, free } = await open(PHONE, numbered, ({ name }) => name !== 'desk', true)
  try {
    const says = await bar(p)
    const waited = await painted(p, ['desk', 'studio'], async () => { await swipes(p, [-240]); await p.keyboard.press('ArrowRight') }, () => { free() })
    expect(waited).toMatchObject({ back: 0, nothing: 0, last: 'studio' })
    expect(await says.jsonValue()).toEqual([said('desk'), said('studio')])
  } finally { free(); await p.context().close() }
}, 90_000)
