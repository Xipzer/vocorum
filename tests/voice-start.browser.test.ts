// The real mic button, synthetic streams. Observe source PCM separately from the
// encoder: a paint, the media 'start' event and the first container packet are
// not evidence of the time at which input became available.
// A closed microphone is asked for once the press has been drawn (recorder.ts): `asked` waits for
// that request where a case needs one outstanding. A press that ends before its frame asks for none.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const enabled = behaviour && engine === 'chromium'
let f: Fold
beforeAll(async () => { if (enabled) f = await startFold({ motion: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function instrument(immediate: boolean) {
  const ctx = new AudioContext()
  const tone = ctx.createOscillator(), out = ctx.createMediaStreamDestination()
  tone.connect(out); tone.start(); await ctx.resume()
  const now = () => performance.now()
  const down: number[] = [], up: number[] = [], presses: number[] = []
  const sources: MediaStream[] = []
  const grants: (() => void)[] = []
  const captures: { index: number; time: number; packet?: number }[] = []
  const requests: { time: number; ready?: number; pcm?: number; firstTurn?: boolean }[] = []
  window.addEventListener('pointerdown', e => {
    if ((e.target as Element).closest('.mic:not(.send)')) { down.push(now()); presses.push(e.pointerId) }
  }, true)
  window.addEventListener('pointerup', () => up.push(now()), true)
  navigator.mediaDevices.getUserMedia = () => {
    const index = requests.length
    const entry: typeof requests[number] = { time: now() }
    requests.push(entry)
    const answer = new Promise<MediaStream>(resolve => {
      grants.push(() => {
        if (sources[index]) return
        const source = sources[index] = out.stream.clone()
        entry.ready = now()
        resolve(source)
      })
    })
    if (immediate) grants[index]!()
    void answer.then(stream => {
      // One grant continuation is enough to attach the recorder to a live source.
      queueMicrotask(() => { entry.firstTurn = captures.some(c => c.index === index) })
      const Processor = (window as unknown as { MediaStreamTrackProcessor: new (opts: {track: MediaStreamTrack}) => {readable: ReadableStream<{close(): void}>} }).MediaStreamTrackProcessor
      const reader = new Processor({ track: stream.getAudioTracks()[0]! }).readable.getReader()
      void reader.read().then(({ value }) => {
        if (value) { entry.pcm = now(); value.close() }
        return reader.cancel()
      }).catch(() => {})
    })
    return answer
  }
  const Native = window.MediaRecorder
  window.MediaRecorder = class extends Native {
    override start(slice?: number) {
      const capture: typeof captures[number] = { index: sources.indexOf(this.stream), time: now() }
      captures.push(capture)
      this.addEventListener('dataavailable', e => { if (e.data.size) capture.packet ??= now() })
      super.start(slice)
    }
  }
  return {
    grant: (index: number) => grants[index]?.(),
    mutedGrant() {
      grants[0]!()
      Object.defineProperty(sources[0]!.getAudioTracks()[0]!, 'muted', { value: true, configurable: true })
    },
    unmute() {
      const track = sources[0]!.getAudioTracks()[0]!
      Object.defineProperty(track, 'muted', { value: false })
      track.dispatchEvent(new Event('unmute'))
    },
    cancel: () => document.querySelector('.mic')!.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerType: 'touch', pointerId: presses.at(-1) })),
    interrupt: () => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 1000 } })),
    read: () => ({ down, up, requests, captures, live: sources.flatMap((s, i) => s.active ? [i] : []) }),
  }
}

async function scene(ios: boolean, immediate = false) {
  const p = await f.page('phone', { theme: ios ? 'vocorum' : 'dark' }, { touch: true, ios })
  const writes: string[] = [], errors: string[] = []
  p.on('pageerror', e => errors.push(e.message))
  await p.route(/\/client\/(uploads|channels\/\d+\/messages)$/, r => {
    if (r.request().method() !== 'POST') return r.fallback()
    writes.push(new URL(r.request().url()).pathname)
    return r.fulfill({ status: 409 })
  })
  // Replace the interface before the app loads, including for unrelated presses.
  await p.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw Error('unrequested opening') } })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const mic = p.getByRole('button', { name: 'Record a voice message' })
  await mic.waitFor()
  const rig = await p.evaluateHandle(instrument, immediate)
  const c = await p.context().newCDPSession(p)
  const box = (await mic.boundingBox())!, at = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
  const event = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: typeof at[]) => c.send('Input.dispatchTouchEvent', { type, touchPoints })
  const down = () => event('touchStart', [at]), up = () => event('touchEnd', [])
  const lock = async () => {
    await event('touchMove', [{ ...at, y: at.y - 102 }]); await p.locator('.rec-lock.on').waitFor({ timeout: 2000 }); await up()
  }
  const read = () => rig.evaluate(s => s.read())
  const grant = (i = 0) => rig.evaluate((s, k) => s.grant(k), i)
  const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const asked = (n = 1) => expect.poll(async () => (await read()).requests.length, { timeout: 2000 }).toBe(n)
  const save = async (name: string) => {
    await frame()
    const stats = await read(), dir = process.env['COLD_TRACE']
    if (dir) fs.writeFileSync(path.join(dir, `${name}-${ios ? 'app' : 'browser'}.json`), JSON.stringify({ ...stats, writes, errors }))
    expect(writes).toEqual([]); expect(errors).toEqual([])
    return stats
  }
  return { p, mic, down, up, lock, read, grant, frame, save, rig, at, event, asked }
}

for (const ios of [true, false]) {
  const label = ios ? 'app' : 'browser'
  for (const direct of [true, false]) test.skipIf(!enabled)(`cold ${direct ? 'immediate press' : 'lock before grant'} reaches live capture on grant, ${label}`, async () => {
    const { p, down, up, lock, read, grant, frame, save, rig } = await scene(ios, direct)
    try {
      await down()
      if (!direct) {
        await lock()
        expect((await read()).captures).toEqual([])
        await grant()
      }
      await expect.poll(async () => (await read()).captures[0]?.packet, { timeout: 4000 }).toBeGreaterThan(0)
      const s = await save(direct ? 'press' : 'lock')
      expect(s.requests).toHaveLength(1); expect(s.captures).toHaveLength(1)
      expect(s.requests[0]!.pcm).toBeGreaterThan(0)
      expect(s.captures[0]!.index).toBe(0)
      expect.soft(s.requests[0]!.firstTurn).toBe(true)
      if (direct) {
        await rig.evaluate(s => s.interrupt()); await up()
        // The finger was lost, not the recording: it goes on, and the late lift sends nothing.
        await frame()
        expect([await p.locator('.recording-label').count(), await p.locator('.rec-lock').count()]).toEqual([1, 0])
      }
      await p.getByRole('button', { name: 'Discard voice message' }).tap()
      await save(direct ? 'interrupted' : 'discarded')
    } finally { await p.context().close() }
  })

  for (const end of ['tap', 'lift', 'cancel', 'resume', 'escape'] as const) test.skipIf(!enabled)(`a cold ${end} retires its grant immediately, ${label}`, async () => {
    const { p, mic, down, up, lock, grant, rig, save } = await scene(ios)
    try {
      await down()
      if (end === 'lift') await p.waitForTimeout(350)
      if (end === 'cancel') await rig.evaluate(s => s.cancel())
      if (end === 'resume') await rig.evaluate(s => s.interrupt())
      if (end === 'escape') { await lock(); await p.keyboard.press('Escape') }
      else await up()
      await mic.waitFor({ timeout: 2000 }); await grant()
      const s = await save(end)
      if (end === 'tap') expect(s.up[0]! - s.down[0]!).toBeLessThan(300)
      // Ended before its frame was drawn, the press asked for no microphone at all.
      if (end === 'lift' || end === 'escape') expect(s.requests).toHaveLength(1)
      else expect(s.requests.length).toBeLessThanOrEqual(1)
      expect(s.captures).toEqual([]); expect(s.live).toEqual([])
    } finally { await p.context().close() }
  })

  for (const edge of ['cancel', 'interrupt'] as const) test.skipIf(!enabled)(`a ${edge} before the grant callback wins, ${label}`, async () => {
    const { p, down, up, rig, save, asked } = await scene(ios)
    try {
      await down(); await asked()
      await rig.evaluate((s, how) => { s.grant(0); s[how]() }, edge)
      await up()
      const result = await save('same-turn-' + edge)
      expect(result.captures).toEqual([]); expect(result.live).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!enabled)(`a cancelled waiting track closes before the next press, ${label}`, async () => {
    const { p, down, up, rig, frame, read, save, mic, grant, lock, asked } = await scene(ios)
    try {
      await down(); await asked(); await rig.evaluate(s => s.mutedGrant()); await frame()
      expect((await read()).live).toEqual([0])
      await rig.evaluate(s => s.cancel()); await up(); await mic.waitFor()
      const stopped = await read()
      await down(); await lock(); await asked(2); await grant(1); await rig.evaluate(s => s.unmute())
      const result = await save('cancel-muted')
      expect.soft(stopped.live).toEqual([])
      expect.soft(result.live).toEqual([1]); expect.soft(result.captures.map(c => c.index)).toEqual([1])
      await p.getByRole('button', { name: 'Discard voice message' }).tap()
    } finally { await p.context().close() }
  })

  for (const oldFirst of [true, false]) test.skipIf(!enabled)(`a second press has an independent cold grant, ${oldFirst ? 'old first' : 'new first'}, ${label}`, async () => {
    const { p, mic, down, up, lock, grant, frame, read, save, asked } = await scene(ios)
    try {
      await down(); await asked(); await up(); await mic.waitFor(); await down(); await lock(); await asked(2)
      await grant(oldFirst ? 0 : 1); await frame()
      const midway = await read()
      await grant(oldFirst ? 1 : 0)
      const result = await save(oldFirst ? 'old-first' : 'new-first')
      expect.soft(midway.requests).toHaveLength(2)
      expect.soft(midway.captures.map(c => c.index)).toEqual(oldFirst ? [] : [1])
      expect.soft(result.live).toEqual([1]); expect.soft(result.captures.map(c => c.index)).toEqual([1])
      await p.getByRole('button', { name: 'Discard voice message' }).tap()
    } finally { await p.context().close() }
  })

  for (const kind of ['right', 'middle', 'second finger'] as const) test.skipIf(!enabled)(`no request from ${kind}, ${label}`, async () => {
    const { p, mic, at, event, up, save } = await scene(ios)
    try {
      await mic.focus()
      if (kind === 'second finger') {
        const other = { x: 30, y: 215, id: 2 }
        await event('touchStart', [other]); await event('touchStart', [other, at]); await up()
      } else await mic.click({ button: kind })
      expect((await save(kind.replace(' ', '-'))).requests).toEqual([])
    } finally { await p.context().close() }
  })
}
