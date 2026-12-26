// A picture's or a film's versions in the Workspace: the one he steps to stands there in the next frame, and so do the two he
// compares. Only the one shown was asked for, so its place was empty until the next had come and was decoded, and in WebKit the
// old film stood there meanwhile under the new one's name.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, calls, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { inSight, more, paced, paintedFrames } from './painted-frames.ts'

const COLOURS = { desk: [200, 70, 60], laptop: [60, 160, 90], studio: [60, 100, 200], lamp: [210, 180, 60] } as const
type Name = keyof typeof COLOURS
const FILMS = { desk: COLOURS.desk, laptop: COLOURS.laptop, studio: COLOURS.studio }
const SHAPES: Record<Name, [number, number]> = { desk: [1500, 2100], laptop: [1600, 1600], studio: [2400, 1000], lamp: [1179, 2556] }
// A photo's grain, so the browser has something to decode.
function photo(name: Name) {
  const [width, height] = SHAPES[name], raw = Buffer.alloc(width * height * 3)
  for (let n = 0, seed = 7; n < raw.length; n++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; raw[n] = COLOURS[name][n % 3]! + (seed % 13) - 6 }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer()
}
// Three seconds of each colour, in a file: written to a pipe it has no index, and a player finds no place in it.
function film(...names: Name[]) {
  const to = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'version-step-')), 'walk.webm'), size = names[0] === 'laptop' ? '360x640' : '640x360'
  try {
    execFileSync('ffmpeg', ['-v', 'error', ...names.flatMap((name) => ['-f', 'lavfi', '-t', '3', '-i', `color=c=0x${Buffer.from(COLOURS[name]).toString('hex')}:size=${size}:rate=10`]), '-filter_complex', `concat=n=${names.length}`, '-c:v', 'libvpx', '-g', '5', '-threads', '1', to])
    return fs.readFileSync(to)
  } finally { fs.rmSync(path.dirname(to), { recursive: true }) }
}
let f: Fold, thread: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  thread = (await f.demo.kimaki.threads.create({ name: 'Plans of the room' })).id
  const put = async (item: string, type: string, file: Buffer) => expect((await fetch(`${f.hub.localUrl}/hub/workspace/${thread}/items/${item}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': 'doc', 'x-ws-title': item }, body: new Uint8Array(file) })).status).toBe(200)
  for (const name of Object.keys(COLOURS) as Name[]) await put('plan', 'image/jpeg', await photo(name))
  for (const name of Object.keys(FILMS) as Name[]) await put('walk', 'video/webm', film(name))
  for (const names of [['studio'], ['desk', 'laptop']] as const) await put('tour', 'video/webm', film(...names))
}, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

/** The second version in the Workspace, each file a while on its way. */
async function open(name: 'phone' | 'computer', item: string) {
  const touch = name === 'phone', p = await f.page(touch ? { width: 393, height: 852 } : { width: 1280, height: 800 }, { theme: 'dark' }, { touch, ios: touch, scale: 2 })
  await p.route(/\/attachments\/\d+\/(plan|walk|tour)/i, async (r) => { await new Promise((done) => setTimeout(done, 300)); await r.continue().catch(() => {}) })
  await f.go(p, `#/c/${thread}?w=${item}@2`)
  return p
}
/** What stands in the Workspace's body from the press on, each once, in its order. */
async function seen(p: Page, button: string, colours: Record<string, readonly number[]> = COLOURS) {
  const film = await paintedFrames(p), area = (await p.locator('.look-body').boundingBox())!
  await more(film, 2)
  await p.locator('.workspace-pop').getByRole('button', { name: button, exact: true }).click()
  await Promise.all([more(film, 12), p.waitForTimeout(900)])
  await film.stop()
  const all = await Promise.all(film.all.map(async (frame) => [...(await inSight(p, frame, area, colours)).keys()].join(' and ') || 'nothing'))
  return all.filter((what, i) => what !== all[i - 1])
}

for (const name of inTurn(['phone', 'computer'] as const, 1)) test.skipIf(!behaviour)(`${name}: a step to another version, and Compare, go from picture to picture`, async () => {
  const p = await open(name, 'plan')
  try {
    await p.locator('img.look-image:not([data-arriving])').waitFor({ timeout: 20_000 })
    await p.waitForTimeout(1500)
    await paced(p)
    const compare = 'Compare with the previous version'
    expect({ newer: await seen(p, 'Newer version'), compared: await seen(p, compare), alone: await seen(p, compare), back: await seen(p, 'Older version'), older: await seen(p, 'Older version') }).toEqual({
      newer: ['laptop', 'studio'], compared: ['studio', 'laptop and studio'], alone: ['laptop and studio', 'studio'], back: ['studio', 'laptop'], older: ['laptop', 'desk'],
    })
  } finally { await p.context().close() }
}, 90_000)

for (const name of inTurn(['computer', 'phone'] as const, 1)) test.skipIf(!behaviour || !calls)(`${name}: a step to another version of a film goes from film to film`, async () => {
  const p = await open(name, 'walk')
  try {
    await expect.poll(() => p.locator('.plain-video video').evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 20_000 }).toBeGreaterThan(1)
    await p.waitForTimeout(1500)
    await paced(p)
    expect({ newer: await seen(p, 'Newer version', FILMS), back: await seen(p, 'Older version', FILMS), older: await seen(p, 'Older version', FILMS) }).toEqual({ newer: ['laptop', 'studio'], back: ['studio', 'laptop'], older: ['laptop', 'desk'] })
    await expect.poll(() => p.locator('.look-still').count(), { message: 'nothing behind a film that shows its own' }).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

// WebKit's player on Linux says it is there while it still shows the start.
for (const name of inTurn(['phone', 'computer'] as const, 1)) test.skipIf(!behaviour || engine === 'webkit')(`${name}: a step back to a film he had played part of goes to where he left it`, async () => {
  const p = await open(name, 'tour'), film = p.locator('.plain-video video')
  try {
    await expect.poll(() => film.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 20_000 }).toBeGreaterThan(1)
    await film.evaluate((el: HTMLVideoElement) => new Promise((done) => { el.addEventListener('seeked', done, { once: true }); el.currentTime = 4.5 }))
    await p.waitForTimeout(1500)
    await paced(p)
    expect({ older: await seen(p, 'Older version', FILMS), back: await seen(p, 'Newer version', FILMS) }).toEqual({ older: ['laptop', 'studio'], back: ['studio', 'laptop'] })
    expect(await film.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(4.5)
    await expect.poll(() => p.locator('.look-still').count(), { message: 'nothing behind a film that shows its own' }).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || !calls)('a film that could not be read, asked for again, has its still behind it until it shows its own', async () => {
  const p = await f.page('desktop'), film = p.locator('.plain-video'), still = film.locator('.look-still')
  let cut = true, free = () => {}
  const wait = new Promise<void>((done) => { free = done })
  await p.route(({ pathname, search }) => pathname.endsWith('/walk.webm') && !search.includes('poster='), async (r) => { if (cut) return r.abort(); await wait; await r.continue().catch(() => {}) })
  try {
    await f.go(p, `#/c/${thread}?w=walk@2`)
    const retry = p.locator('.workspace-pop').getByRole('button', { name: 'Retry' })
    await retry.waitFor({ timeout: 20_000 })
    cut = false
    await retry.click()
    await still.waitFor()
    free()
    await expect.poll(() => still.count()).toBe(0)
    expect(await film.locator('video').evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThan(1)
  } finally { free(); await p.context().close() }
}, 60_000)
