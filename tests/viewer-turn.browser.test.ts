// Turning from picture to picture in the viewer, as it is painted: the one that has come stays, never the one before it
// again, never nothing. The strip was put to rest before the next picture was drawn, so the old one stood there once more
// after every turn; and the next one's <img> was emptied until its file was decoded. And both come and go over the edge of the
// stage: the pictures stood a gutter apart, so beside one narrower than the stage a piece of the other was in sight to the end.
// The pages of a document are drawn on the device: one he had not come near was an empty screen until it was drawn.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { AttachmentBuilder } from 'discord.js'
import type { Page, Route } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, calls, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { inSight, more, paced, paintedFrames } from './painted-frames.ts'

const COLOURS = { desk: [200, 70, 60], laptop: [60, 160, 90], studio: [60, 100, 200], lamp: [210, 180, 60], walk: [150, 70, 170] } as const
type Name = keyof typeof COLOURS
const NAMES = ['desk', 'laptop', 'studio', 'lamp'] as const
// Upright, square, wide, and a phone's own screen.
const SHAPES = [[1500, 2100], [1600, 1600], [2400, 1000], [1179, 2556]] as const
const V2 = 1 << 15
type Sent = { thread: string; message: string }
let f: Fold, numbered: Sent, together: Sent, film: Sent, reader: string
// A photo's grain, so the browser has something to decode.
const photo = async (name: Name, i: number) => {
  const [width, height] = SHAPES[i]!, raw = Buffer.alloc(width * height * 3)
  for (let n = 0, seed = 7 + i; n < raw.length; n++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; raw[n] = COLOURS[name][n % 3]! + (seed % 13) - 6 }
  return new AttachmentBuilder(await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer(), { name: `${name}.jpg` })
}
// A document whose pages have one colour each.
const PAGES = ['desk', 'laptop', 'studio', 'lamp', 'walk', 'desk', 'laptop', 'studio'] as const
function pages() {
  const count = PAGES.length, fill = PAGES.map((name) => `${COLOURS[name].map((v) => (v / 255).toFixed(3)).join(' ')} rg 0 0 612 792 re f`)
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${PAGES.map((_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    ...PAGES.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${3 + count + i} 0 R /Resources << >> >>`),
    ...fill.map((page) => `<< /Length ${page.length} >>\nstream\n${page}\nendstream`),
  ]
  let out = '%PDF-1.4\n'
  const at = parts.map((part, i) => { const from = out.length; out += `${i + 1} 0 obj\n${part}\nendobj\n`; return from }), xref = out.length
  return Buffer.from(`${out}xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((from) => `${String(from).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  reader = (await f.demo.kimaki.threads.create({ name: 'The plans on paper' })).id
  expect((await fetch(`${f.hub.localUrl}/hub/workspace/${reader}/items/plans`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/pdf', 'x-ws-kind': 'doc', 'x-ws-title': 'Plans' }, body: new Uint8Array(pages()) })).status).toBe(200)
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
  await vi.waitFor(async () => { if ([...(await f.hub.store.looks(ids)).values()].filter((look) => look.tint).length < ids.length) throw new Error('no colours yet') }, { timeout: 60_000, interval: 200 })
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
  // No hand scrolls here: a chat that is still settling at its end takes the list back there, and a picture out of view is not loaded.
  await expect.poll(async () => { await tile.scrollIntoViewIfNeeded(); return tile.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth) }).toBeGreaterThan(0)
  await (size === DESKTOP ? tile.click() : tile.tap())
  await viewer(p).waitFor()
  await expect.poll(() => viewer(p).locator('.lightbox-stage img').first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeTruthy()
  await p.waitForTimeout(700)
  await paced(p)
  return { p, free }
}
/** Fingers across the picture, one stroke each, by their own clock: so far, or so far and then back to there. `gap`: frames
 *  from a lift to the next finger. `held`: the landing stands still a moment before its end. */
const swipes = (p: Page, ways: Array<number | [number, number]>, gap = 2, held = false) => p.locator('.lightbox-stage').evaluate(async (stage, { ways, gap, held }) => {
  const frame = () => new Promise(requestAnimationFrame)
  for (const way of ways) {
    const places = [way].flat(), target = stage.querySelector('img:not(.viewer-neighbour)') ?? stage, from = innerWidth / 2 - places[0]! / 2, y = innerHeight / 2
    let at = performance.now()
    const send = (type: string, x: number) => {
      const point = { identifier: 1, target, clientX: x, clientY: y }, touches = type === 'touchend' ? [] : [point], e = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(e, { touches: { value: touches }, targetTouches: { value: touches }, changedTouches: { value: [point] }, timeStamp: { value: at } })
      target.dispatchEvent(e)
    }
    send('touchstart', from)
    let x = 0
    for (const place of places) for (let i = 1, was = x; i <= 4; i++) { at += 16; x = was + ((place - was) * i) / 4; send('touchmove', from + x); await frame() }
    at += 8
    send('touchend', from + x)
    if (held) for (const run of stage.getAnimations()) { run.pause(); run.currentTime = Number(run.effect!.getComputedTiming().endTime) - 0.1 }
    for (let i = 0; i < gap; i++) await frame()
  }
}, { ways, gap, held })

/** What the bar says from now on and where its picture lies, each time that is another thing in the frame about to be painted. */
const bar = (p: Page) => p.evaluateHandle(() => {
  const all: string[] = []
  const look = () => {
    const box = document.querySelector('.lightbox')!, stage = box.querySelector<HTMLElement>('.lightbox-stage')!, r = stage.querySelector('img:not(.viewer-neighbour)')!.getBoundingClientRect()
    const place = stage.style.transform || stage.getAnimations().length ? 'on its way' : [r.x, r.y, r.width, r.height].map((v) => v.toFixed(2)).join(' ')
    const now = `${box.getAttribute('aria-label')}, ${box.querySelector('.lightbox-count')!.textContent}, ${place}`
    if (all.at(-1) !== now) all.push(now)
    requestAnimationFrame(look)
  }
  look()
  return all
})
const said = (name: (typeof NAMES)[number], place = '[\\d. ]+') => expect.stringMatching(new RegExp(`^${name}\\.jpg, ${NAMES.indexOf(name) + 1} of 4, ${place}$`))
/** On to that picture, whatever went before. */
async function to(p: Page, name: Name) {
  for (let i = 0; i < NAMES.length && !(await label(p))?.includes(name); i++) { await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200) }
  await p.waitForTimeout(600)
}

/** The stage, while the strip is at rest. */
const stageOf = async (p: Page) => (await p.locator('.lightbox-stage').boundingBox())!
/** Runs `turn` and tells what was painted: which pictures in their order, how often an earlier one came back, how often there was
 *  none, and how often two at once: the strip on its way. */
async function painted(p: Page, order: Name[], turn: () => Promise<unknown>, after?: () => void) {
  const film = await paintedFrames(p), stage = await stageOf(p)
  await more(film, 2)
  // From the last frame before the turn on: the picture he has just come to may not have been painted yet in the first.
  film.all.splice(0, film.all.length - 1)
  await turn()
  await Promise.all([more(film, 8), p.waitForTimeout(500)])
  after?.()
  await Promise.all([more(film, 12), p.waitForTimeout(900)])
  await film.stop()
  const frames = await Promise.all(film.all.map(async (frame) => [...(await inSight(p, frame, stage, COLOURS)).keys()]))
  let furthest = 0, back = 0
  for (const seen of frames.filter((names) => names.length)) {
    const at = Math.max(...seen.map((name) => order.indexOf(name)))
    if (at < furthest) back++
    furthest = Math.max(furthest, at)
  }
  const nothing = frames.filter((names) => !names.length).length, two = frames.filter((names) => names.length > 1).length
  const runs = frames.map((names) => names.join('+') || 'nothing').reduce<Array<[string, number]>>((all, s) => { const last = all.at(-1); if (last?.[0] === s) last[1]++; else all.push([s, 1]); return all }, [])
  if (process.env['TURNS']) fs.appendFileSync(process.env['TURNS'], `${engine} | ${expect.getState().currentTestName} | ${order.join(' > ')} | ${frames.length} frames, ${back} back, ${nothing} nothing, ${two} two | ${runs.map(([s, n]) => `${s} x${n}`).join(', ')}\n`)
  return { back, nothing, two, last: frames.at(-1)!.join('+'), frames: frames.length }
}

// A round before a release has one of these and one of the next, of kept files the one and of slow ones the other.
const LINES = { 'kept files': () => false, 'slow files': ({ name }: { name: Name }) => name !== 'desk' }
for (const [sent, line] of inTurn([['numbered', 'kept files'], ['together', 'slow files'], ['together', 'kept files'], ['numbered', 'slow files']] as const, 1)) {
  test.skipIf(!behaviour)(`phone, ${sent}, ${line}: a swipe on, two quick ones, and one past the message's last`, async () => {
    const { p, free } = await open(PHONE, { numbered, together }[sent], LINES[line])
    try {
      const one = await painted(p, ['desk', 'laptop'], () => swipes(p, [-240]))
      expect.soft(await label(p)).toContain('laptop')
      const two = await painted(p, ['laptop', 'studio', 'lamp'], () => swipes(p, [-240, -240]))
      expect.soft(await label(p), 'both count').toContain('lamp')
      await to(p, 'lamp')
      // On to the next message's first. After the last of the chat there is nothing: it stays.
      const more = sent === 'numbered', after = more ? 'desk' : 'lamp', before = more ? 'lamp' : 'studio'
      const round = await painted(p, more ? ['lamp', 'desk'] : ['lamp'], () => swipes(p, [-240]), free)
      expect.soft(await label(p)).toContain(after)
      expect.soft(await viewer(p).locator('.viewer-jump').count(), 'the way to another message').toBe(more ? 1 : 0)
      const back = await painted(p, [after, before], () => swipes(p, [240]))
      expect.soft(await label(p)).toContain(before)
      expect({ one, two, round, back }).toMatchObject({ one: { back: 0, nothing: 0, last: 'laptop' }, two: { back: 0, nothing: 0, last: 'lamp' }, round: { back: 0, nothing: 0, last: after }, back: { back: 0, nothing: 0, last: before } })
    } finally { free(); await p.context().close() }
  }, 90_000)
}
for (const [name, line] of inTurn([['computer', 'slow files'], ['iPad', 'kept files'], ['iPad', 'slow files'], ['computer', 'kept files']] as const, 1)) {
  const size = name === 'iPad' ? TABLET : DESKTOP
  test.skipIf(!behaviour)(`${name}, ${line}: the keys and ${name === 'iPad' ? 'a finger' : 'the arrows'}, both ways and to the chat's first`, async () => {
    const { p, free } = await open(size, numbered, LINES[line])
    try {
      const go = (way: 'prev' | 'next') => (size === DESKTOP ? p.locator(`.lightbox-nav.${way}`).click() : swipes(p, [way === 'next' ? -400 : 400]))
      const key = await painted(p, ['desk', 'laptop'], () => p.keyboard.press('ArrowRight'))
      const on = await painted(p, ['laptop', 'studio'], () => go('next'))
      const back = await painted(p, ['studio', 'laptop'], () => go('prev'), free)
      const round = await painted(p, ['laptop', 'desk'], async () => { await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft') })
      expect.soft(await label(p)).toContain('desk')
      // Only a finger slides them: else the one is there in the frame after the other.
      const cut = { back: 0, nothing: 0, two: 0 }, way = size === DESKTOP ? cut : { back: 0, nothing: 0 }
      expect({ key, on, back, round }).toMatchObject({ key: { ...cut, last: 'laptop' }, on: { ...way, last: 'studio' }, back: { ...way, last: 'laptop' }, round: { ...cut, last: 'desk' } })
    } finally { free(); await p.context().close() }
  }, 90_000)
}

for (const [name, size, reach] of inTurn([['phone', PHONE, 300], ['iPad', TABLET, 900]] as const, 1)) test.skipIf(!behaviour)(`${name}: as the strip comes to rest nothing of the other picture is left in sight, turned or called off, whatever their shapes`, async () => {
  const { p } = await open(size, numbered, () => false)
  try {
    const film = await paintedFrames(p), stage = await stageOf(p)
    // In the last moment of its landing the strip looks as it does once it is done, to the px, but for the recorder's own.
    const landing = async (what: string, stays: Name, way: number | [number, number]) => {
      await swipes(p, [way], 0, true)
      await more(film, 6)
      const last = await inSight(p, film.all.at(-1)!, stage, COLOURS)
      await p.locator('.lightbox-stage').evaluate((el) => { for (const run of el.getAnimations()) run.play() })
      await expect.poll(() => viewer(p).locator('.viewer-neighbour').count()).toBe(0)
      await more(film, 6)
      const rest = await inSight(p, film.all.splice(0).at(-1)!, stage, COLOURS)
      if (process.env['TURNS']) fs.appendFileSync(process.env['TURNS'], `${engine} | ${name} | ${what} | ${[last, rest].map((seen) => [...seen].map(([n, [from, to]]) => `${n} ${from} to ${to}`).join(', ')).join(' | ')}\n`)
      expect.soft([last, rest].map((seen) => [...seen.keys()]), what).toEqual([[stays], [stays]])
      expect.soft(Math.max(...[0, 1].map((i) => Math.abs(last.get(stays)![i]! - rest.get(stays)![i]!))), `${what}: how far it moves then`).toBeLessThanOrEqual(1)
    }
    for (const by of [1, -1]) for (let i = 0; i < NAMES.length; i++) {
      const [here, there] = [i, i + 1].map((n) => NAMES[(n * by + NAMES.length) % NAMES.length]!) as [Name, Name], lift = (-by * reach * 2) / 3
      await landing(`${here}, ${there} called off`, here, [-by * reach, lift])
      await landing(`${here} to ${there}`, there, lift)
    }
    await film.stop()
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour || !calls)('phone: a film among pictures comes in as its still, which stands until it plays', async () => {
  const { p, free } = await open(PHONE, film, ({ name, whole }) => name === 'walk' && whole)
  try {
    expect(await painted(p, ['desk', 'walk'], () => swipes(p, [-240]), free)).toMatchObject({ back: 0, nothing: 0, last: 'walk' })
    expect(await label(p)).toBe('walk.webm')
    await expect.poll(() => viewer(p).locator('.viewer-still').count(), { message: 'nothing behind a film that shows its own' }).toBe(0)
  } finally { free(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: the name and the number change in the frame in which the picture lands, and it lies still as its file takes its place', async () => {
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

type Drawing = { late: number; held: boolean; lost: boolean; free: () => void; large: string[]; alive: Set<string> }
/** The viewer on that page of the document. The test has its hand on the drawing: `late`: ms more for each page, `held`: none
 *  is done before `free`, `lost`: none can be. It is told which were drawn for the viewer, and which drawings are still held. */
async function read(size: { width: number; height: number }, page: number) {
  const p = await f.page(size, { theme: 'dark' }, { touch: size !== DESKTOP, ios: size !== DESKTOP, scale: 2 })
  await p.addInitScript((colours) => {
    const wait: Array<() => void> = [], drawn = new WeakSet<Blob>()
    const hand: Drawing = { late: 0, held: false, lost: false, free: () => { hand.held = false; for (const go of wait.splice(0)) go() }, large: [], alive: new Set() }
    Object.assign(window, { hand })
    const { createObjectURL, revokeObjectURL } = URL
    // Made at once: Chromium does it in its idle time, and a paced page has none.
    HTMLCanvasElement.prototype.toBlob = function (done, type) {
      const [r, g, b] = this.getContext('2d')!.getImageData(9, 9, 1, 1).data as unknown as number[], near = (c: readonly number[]) => Math.abs(c[0]! - r!) + Math.abs(c[1]! - g!) + Math.abs(c[2]! - b!)
      const stage = document.querySelector('.lightbox-stage'), fits = stage && Math.abs(this.width - Math.min(stage.clientWidth, (stage.clientHeight * 612) / 792) * devicePixelRatio) < 2
      const blob = new Blob([Uint8Array.from(atob(this.toDataURL(type).split(',')[1]!), (c) => c.charCodeAt(0))], { type })
      drawn.add(blob)
      const go = () => setTimeout(() => {
        done(hand.lost ? null : blob)
        if (fits) hand.large.push(Object.entries(colours).sort(([, x], [, y]) => near(x) - near(y))[0]![0])
      }, hand.late)
      if (hand.held) wait.push(go)
      else go()
    }
    URL.createObjectURL = (what) => { const url = createObjectURL.call(URL, what); if (drawn.has(what as Blob)) hand.alive.add(url); return url }
    URL.revokeObjectURL = (url) => { hand.alive.delete(url); revokeObjectURL.call(URL, url) }
  }, COLOURS)
  await f.go(p, `#/c/${reader}?w=plans`)
  const there = p.locator(`.pdf-page[data-page="${page}"]`)
  await there.locator('img').waitFor({ timeout: 20_000 })
  await (size === DESKTOP ? there.click() : there.tap())
  await viewer(p).waitFor()
  await p.waitForTimeout(1000)
  await paced(p)
  return p
}
const hand = <T>(p: Page, run: (hand: Drawing) => T) => p.evaluate(`(${run})(window.hand)`) as Promise<T>
const onPage = (p: Page, n: number) => expect.poll(() => label(p)).toMatch(new RegExp(`, page ${n} of ${PAGES.length}$`))

for (const [name, size, way] of inTurn([['phone', PHONE, -240], ['iPad', TABLET, -400], ['computer', DESKTOP, 0]] as const, 1)) test.skipIf(!behaviour)(`${name}: a document's pages turn as pictures do, also those he had not come near`, async () => {
  const p = await read(size, 2)
  try {
    expect.soft(await hand(p, (hand) => hand.large), 'the one he looks at, then those he can turn to').toEqual(['laptop', 'studio', 'desk'])
    await hand(p, (hand) => { hand.late = 300 })
    const on = (times = 1) => (way ? swipes(p, Array(times).fill(way)) : p.locator('.lightbox-nav.next').click({ clickCount: times }))
    const near = await painted(p, ['laptop', 'studio'], on)
    const far = await painted(p, ['studio', 'lamp'], on)
    const quick = await painted(p, ['lamp', 'walk', 'desk'], () => on(2))
    await onPage(p, 6)
    const key = await painted(p, ['desk', 'laptop'], () => p.keyboard.press('ArrowRight'))
    const back = await painted(p, ['laptop', 'desk', 'walk'], async () => { await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft') })
    await onPage(p, 5)
    const still = { back: 0, nothing: 0 }
    expect({ near, far, quick, key, back }).toMatchObject({ near: { ...still, last: 'studio' }, far: { ...still, last: 'lamp' }, quick: { ...still, last: 'desk' }, key: { ...still, two: 0, last: 'laptop' }, back: { ...still, two: 0, last: 'walk' } })
    expect([near, far].every(({ two }) => (way ? two > 0 : !two)), 'the finger takes the next page along').toBe(true)
    // Held: the pages of the column, and three for the viewer. Once it is closed, those of the column alone.
    const column = () => p.locator('.pdf-page img').count()
    await expect.poll(async () => (await hand(p, (hand) => hand.alive.size)) - (await column())).toBe(3)
    await p.keyboard.press('Escape')
    await viewer(p).waitFor({ state: 'detached' })
    await expect.poll(async () => (await hand(p, (hand) => hand.alive.size)) - (await column())).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: a page not drawn yet is waited for on the one before, with its name; one that cannot be drawn says its own in its place', async () => {
  const p = await read(PHONE, 2)
  try {
    await onPage(p, 2)
    await swipes(p, [-240])
    await onPage(p, 3)
    await expect.poll(() => hand(p, (hand) => hand.large)).toEqual(['laptop', 'studio', 'desk', 'lamp'])
    await hand(p, (hand) => { hand.held = true })
    const says = await p.evaluateHandle(() => { const all: string[] = []; const look = () => { const now = document.querySelector('.lightbox')!.getAttribute('aria-label')!; if (all.at(-1) !== now) all.push(now); requestAnimationFrame(look) }; look(); return all })
    await p.keyboard.press('ArrowRight')
    await onPage(p, 4)
    const waited = await painted(p, ['lamp', 'desk'], async () => { await swipes(p, [-240]); await p.keyboard.press('ArrowRight') }, () => { void hand(p, (hand) => hand.free()) })
    expect(waited).toMatchObject({ back: 0, nothing: 0, last: 'desk' })
    expect((await says.jsonValue()).map((name) => /page \d/.exec(name)![0])).toEqual(['page 3', 'page 4', 'page 6'])
    await p.waitForTimeout(600)
    await hand(p, (hand) => { hand.lost = true })
    await p.keyboard.press('ArrowRight')
    await onPage(p, 7)
    await p.keyboard.press('ArrowRight')
    await onPage(p, 8)
    const lost = viewer(p).locator('.lightbox-stage img')
    expect(await lost.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.alt])).toEqual([0, 'Plans, page 8 of 8'])
    await hand(p, (hand) => { hand.lost = false })
    await p.keyboard.press('ArrowLeft')
    await onPage(p, 7)
  } finally { await p.context().close() }
}, 90_000)
