// What a window tells the hub of a hand on it (a touch, a press, the wheel or a key), for which an update that restarts the hub
// waits (update-pause.test.ts): at once after a pause, every twenty seconds while it stays on, and nothing in between.
// A recording is one too. The page's clock stands still and is run by hand. Both engines (FOLD_ENGINE=webkit).
import fs from 'node:fs'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { updateSources } from '../src/extensions.ts'
import { PutOff } from '../src/put-off.ts'
import { apply, waitsForHand } from '../src/updates.ts'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { finger, FLICK, stroke } from './touch-kit.ts'

// The updater is a process of its own. Here it runs in this one, on the test hub's own folder.
vi.mock('../src/discord/local.ts', async (original) => {
  const real = await original<typeof import('../src/discord/local.ts')>()
  return { ...real, detach: async (paths: Parameters<typeof apply>[0]) => void apply(paths, paths.root).catch(() => {}) }
})

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Told = { at: number; hand: unknown; recording?: true; visible: boolean; front: boolean }
// Each message about its window, with the page's own time, and how often the wheel came: that is not waited for by itself.
const listen = () => {
  const w = window as any, send = WebSocket.prototype.send
  Object.assign(w, { told: [], wheels: 0 })
  WebSocket.prototype.send = function (frame) {
    const { op, d } = typeof frame === 'string' ? JSON.parse(frame) : {}
    if (op === 'focus') w.told.push({ at: Math.round(performance.now()), hand: d.hand, recording: d.recording, visible: d.visible, front: d.front })
    w.line = this
    return send.call(this, frame)
  }
  window.addEventListener('wheel', () => { w.wheels++ }, { capture: true, passive: true })
}
/** What it has told since this was last asked. */
const told = (p: Page) => p.evaluate(() => (window as any).told.splice(0) as Told[])
const hands = async (p: Page) => (await told(p)).map((x) => x.hand)
/** So many seconds pass, in which the hub is heard: a browser's page gives up one that says nothing. */
async function pass(p: Page, seconds: number) {
  for (let left = seconds; left > 0; left -= 10) {
    await p.clock.runFor(Math.min(left, 10) * 1000)
    await heard(p)
  }
}
const heard = (p: Page) => p.evaluate(() => { (window as any).line.dispatchEvent(new MessageEvent('message', { data: '{"t":"PULSE"}' })) })
const wheel = async (p: Page, dy: number) => {
  const before = await p.evaluate(() => (window as any).wheels)
  await p.mouse.wheel(0, dy)
  await expect.poll(() => p.evaluate(() => (window as any).wheels)).toBeGreaterThan(before)
}

async function open(p: Page) {
  await p.addInitScript(listen)
  await p.clock.install()
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  await expect.poll(() => p.evaluate(() => (window as any).told.length)).toBeGreaterThan(0)
  await p.clock.pauseAt(await p.evaluate(() => Date.now()) + 1000)
  await pass(p, 3)
  return p
}
const middle = async (p: Page) => {
  const box = (await p.locator('.chat-history').boundingBox())!
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 3) }
}

test.skipIf(!ready)('a finger that scrolls for a while is told of every twenty seconds, a page nobody touches says nothing', async () => {
  const p = await open(await f.page('phone', { theme: 'dark' }))
  try {
    expect(new Set(await hands(p)), 'nobody has touched it yet').toEqual(new Set([null]))
    const at = await middle(p), one = engine === 'chromium' ? await finger(p, { x: at.x }) : null
    const swipe = async () => {
      if (!one) return stroke(p, at, 'down', FLICK)
      await one.down(at.y)
      for (const d of [20, 60, 110]) await one.move(at.y + d)
      await one.up()
    }
    for (let i = 0; i < 25; i++) {
      await swipe()
      await pass(p, 2)
    }
    const during = await told(p)
    expect(during.map((x) => x.hand)).toEqual([0, 0, 0])
    expect(during.slice(1).map((x, i) => x.at - during[i]!.at)).toEqual([20_000, 20_000])
    for (const seconds of [10, 60]) {
      await pass(p, seconds)
      expect(await told(p)).toEqual([])
    }
    await swipe()
    expect(await hands(p), 'the first after a pause').toEqual([0])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('the wheel, a key and a press are a hand, in a dialog too; beside another program input alone says nothing', async () => {
  const p = await open(await f.page('desktop', { theme: 'dark' }))
  const pause = async () => {
    await pass(p, 25)
    await told(p)
  }
  try {
    const { x, y } = await middle(p)
    await p.mouse.move(x, y)
    expect(new Set(await hands(p)), 'the pointer passes over it').toEqual(new Set([null]))
    const kinds: Array<[string, () => Promise<unknown>]> = [['the wheel', () => wheel(p, -120)], ['a key', () => p.keyboard.press('Tab')], ['a press', () => p.mouse.click(x, y)]]
    for (const [kind, act] of kinds) {
      await pause()
      await act()
      expect(await hands(p), kind).toEqual([0])
    }

    await p.keyboard.press('Control+k')
    const dialog = p.getByRole('dialog')
    await dialog.locator('input').waitFor()
    await pause()
    await p.keyboard.press('ArrowDown')
    expect(await hands(p), 'a key in a dialog').toEqual([0])
    await p.keyboard.press('Escape')
    await pass(p, 1)
    await dialog.waitFor({ state: 'detached' })

    // The test browser gives every page the focus: what the system would say is put in its place.
    const system = (focused: boolean) => p.evaluate((on) => {
      document.hasFocus = () => on
      window.dispatchEvent(new Event(on ? 'focus' : 'blur'))
    }, focused)
    await system(false)
    expect((await told(p)).map((x) => x.front)).toEqual([false])
    await pause()
    await wheel(p, 120)
    await pass(p, 3)
    expect(await told(p)).toEqual([])
    await system(true)
    expect((await told(p)).map((x) => [x.front, x.hand]), 'in front again it says when that was').toEqual([[true, 3]])
  } finally { await p.context().close() }
}, 120_000)

// A microphone that gives nothing, for both engines: what counts here is that it records.
const microphone = () => {
  const w = window as any, track = Object.assign(new EventTarget(), { readyState: 'live', muted: false, stop() {}, getSettings: () => ({}) })
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => stream, enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } })
  w.MediaRecorder = class { static isTypeSupported = () => true; state = 'recording'; mimeType = 'audio/mp4'; onstop?: () => void; start() {} stop() { this.state = 'inactive'; setTimeout(() => this.onstop?.()) } }
  // The WebKit of a computer without sound ends a page that asks for some.
  w.AudioContext = function () { throw new Error('no sound here') }
  w.unplugged = () => track.dispatchEvent(new Event('ended'))
}

test.skipIf(!ready)('a recording nobody touches is a hand as long as it runs, also in a window nobody sees, and the hub waits until a minute after its end', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  await p.addInitScript(microphone)
  await open(p)
  // The hub's clock goes with the page's.
  let ahead = 0
  const now = performance.now.bind(performance), clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead)
  const waits = async (minutes = 0) => (await waitsForHand({}, '.', '', f.hub.events.untouched(), f.hub.events.untouched('recorded'), minutes * 60_000)) > 0
  const both = async (seconds: number, holds = true) => {
    for (let at = 10; at <= seconds; at += 10) {
      await p.clock.fastForward(10_000)
      await heard(p)
      ahead += 10_000
      if (holds) expect(await waits(), `after ${at} s`).toBe(true)
    }
  }
  const seen = (on: boolean) => p.evaluate((on) => {
    document.hasFocus = () => on
    for (const [name, value] of [['visibilityState', on ? 'visible' : 'hidden'], ['hidden', !on]] as const) Object.defineProperty(document, name, { get: () => value, configurable: true })
    window.dispatchEvent(new Event(on ? 'focus' : 'blur'))
    document.dispatchEvent(new Event('visibilitychange'))
  }, on)
  try {
    const time = p.locator('.recording-label .num')
    await told(p)
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await expect.poll(async () => { await p.clock.runFor(100); return time.count() }).toBe(1)
    const begun = await told(p)
    expect(begun.at(-1), 'said as it begins').toMatchObject({ hand: 0, recording: true })
    await expect.poll(() => waits()).toBe(true)
    expect([await waits(20), await waits(25)], 'past the twenty minutes').toEqual([true, false])

    // Longer than the five minutes after which a window nobody touches counts as left.
    await both(360)
    const inView = [...begun, ...await told(p)]
    expect(inView.filter((x) => !x.visible || x.hand !== 0)).toEqual([])
    await seen(false)
    await both(90)
    const hidden = await told(p)
    expect(hidden.filter((x) => x.visible || !x.recording)).toEqual([])
    const times = [...new Set([...inView, ...hidden].map((x) => x.at))]
    expect(times.length).toBeGreaterThan(20)
    expect(new Set(times.slice(1).map((at, i) => Math.round((at - times[i]!) / 1000)))).toEqual(new Set([20]))

    // Its end counts by itself: nobody presses anything.
    await seen(true)
    await told(p)
    await p.evaluate(() => (window as any).unplugged())
    await expect.poll(async () => { await p.clock.runFor(100); return time.count() }).toBe(0)
    expect((await told(p)).map((x) => [x.hand, x.recording]), 'said as it ends').toEqual([[0, undefined]])
    await both(50)
    await both(30, false)
    expect([await waits(), await waits(20)]).toEqual([false, false])
  } finally {
    clock.mockRestore()
    await p.context().close()
  }
}, 120_000)

// The app around the page, standing in: it keeps the page's last message and sends it by itself on each new connection.
const shell = () => {
  const w = window as any, app = w.__TAURI_INTERNALS__, { invoke, transformCallback } = app
  const callbacks = new Map<number, (m: unknown) => void>()
  let hub: WebSocket | undefined, last = '', page = 0, index = 0
  const tell = (message: unknown) => callbacks.get(page)?.({ index: index++, message })
  w.connect = () => {
    if (hub) tell({ t: 'CLOSED' })
    hub?.close()
    const ws = (hub = new WebSocket(`ws://${location.host}/client/events`))
    // What it was told as the hand came. The page may have said something else of its window since, at any time.
    const kept = last && JSON.stringify({ op: 'focus', d: { ...JSON.parse(last).d, hand: 0 } })
    ws.onmessage = (m) => {
      if (ws !== hub) return
      const frame = JSON.parse(m.data)
      if (frame.t === 'HELLO' && kept) ws.send(kept)
      tell(frame)
    }
  }
  Object.assign(app, {
    transformCallback: (cb: (m: unknown) => void, once?: boolean) => { const id = transformCallback(cb, once); callbacks.set(id, cb); return id },
    invoke: async (cmd: string, args: any) => {
      if (cmd === 'events_subscribe') { page = args.channel.id; return w.connect() }
      if (cmd !== 'set_focus') return invoke(cmd, args)
      last = JSON.stringify({ op: 'focus', d: args.focus })
      if (hub?.readyState === 1) hub.send(last)
    },
  })
}

test.skipIf(!ready)('the app sends the last message again after a reconnect: an old hand in it is none, for the page says how old it is', async () => {
  const p = await f.page('desktop', { theme: 'dark' }, { windows: true })
  await p.addInitScript(shell)
  await open(p)
  const untouched = () => Math.floor(f.hub.events.untouched() / 1000)
  try {
    await told(p)
    await p.keyboard.press('Tab')
    // The page tells its app once nothing moves, a second later at the most (native.ts whenStill).
    await p.clock.runFor(2000)
    expect(await hands(p)).toEqual([0])
    await expect.poll(untouched).toBeLessThan(0)
    await p.clock.runFor(180_000)
    // Something else of its window may be told meanwhile, on a busy computer: never a new hand.
    expect((await hands(p)).filter((ago) => ago === 0)).toEqual([])
    for (const ago of [182, 242]) {
      await hands(p)
      await p.evaluate(() => (window as any).connect())
      const said: number[] = [], after = () => said.slice(said.indexOf(0) + 1)
      await expect.poll(async () => { await p.clock.runFor(100); said.push(...(await hands(p)).map(Number)); return said.includes(0) && after().some((x) => x >= ago) }, { message: 'the old hand by the app, and after it how old it is by the page' }).toBe(true)
      expect(after()).not.toContain(0)
      await expect.poll(untouched).toBeGreaterThanOrEqual(ago)
      await p.clock.runFor(60_000)
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('somebody takes the app in hand while an update is prepared: the page says that it is there and no more that it goes in, until it does at the next pause', async () => {
  const p = await f.page('desktop', { theme: 'dark' }), { config, paths } = f.hub.options
  const version = (letter: string) => ({ commit: letter.repeat(40), date: '2026-12-01T11:00:00+00:00', title: `Version ${letter}`, notes: [] })
  let prepared = () => {}, went = 0, ahead = 0
  updateSources.push({
    runs: () => true, ownBackup: true,
    look: async () => ({ current: version('b'), source: 'test', target: version('c').commit, available: [version('c')], blocked: null }),
    install: async (_paths, _repo, _found, step) => {
      step('restart', 'Switching the hub to it')
      await new Promise<void>((resolve) => { prepared = resolve })
      if ((await f.hub.lastCall(undefined, true)).calls) throw new PutOff()
      went++
    },
  })
  const now = performance.now.bind(performance), clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead)
  const says = async () => (await p.locator('.updates-page .settings-item-text').first().innerText()).trim()
  const bar = () => p.evaluate(() => (window as any).bar as number[])
  try {
    // The one before went in an hour ago.
    const at = Date.now() - 3_600_000
    fs.writeFileSync(`${paths.root}/update.json`, JSON.stringify({ run: { from: version('a').commit, to: version('b').commit, started_at: at, finished_at: at + 60_000, status: 'done', step: 'restart', error: null } }))
    Object.assign(config, { updates: 'auto', updatesWhileBusy: true })
    await f.go(p, '#/channels')
    // Opened with no hand on it: such a click comes from no finger, button or key.
    for (const way of [p.locator('.user-panel-me'), p.locator('.profile-dock button').or(p.getByRole('button', { name: 'User settings' })), p.getByRole('button', { name: 'Updates', exact: true })]) await way.first().dispatchEvent('click')
    await p.locator('.updates-page').waitFor()
    await p.evaluate(() => {
      const bar: number[] = (window as any).bar = []
      new MutationObserver(() => bar.push(...[...document.querySelectorAll('.update-progress')].map((el) => Number(el.getAttribute('aria-valuenow'))))).observe(document.body, { subtree: true, childList: true, attributes: true })
    })
    await f.hub.updates.check()
    await expect.poll(says).toBe('Updating Vocorum\nRestarting.')
    await p.keyboard.press('Tab')
    await expect.poll(() => f.hub.events.untouched()).toBeLessThan(0)
    prepared()
    await expect.poll(says).toMatch(/^Update available\nChecked /)
    await expect.poll(() => p.locator('.update-progress').count()).toBe(0)
    expect(went).toBe(0)
    expect(Math.max(...await bar()), 'the bar never got to the end').toBeLessThan(100)

    ahead += 81_000
    await f.hub.updates.check()
    await expect.poll(says).toBe('Updating Vocorum\nRestarting.')
    prepared()
    await expect.poll(says).toMatch(/^Vocorum is up to date\nUpdated /)
    expect([went, (await bar()).at(-1)]).toEqual([1, 100])
  } finally {
    clock.mockRestore()
    updateSources.pop()
    Object.assign(config, { updates: null, updatesWhileBusy: null })
    await p.context().close()
  }
}, 120_000)
