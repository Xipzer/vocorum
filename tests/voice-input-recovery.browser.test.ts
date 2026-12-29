import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { expect, test } from 'vitest'

const dist = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort().reverse().map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)))

// No microphone, speakers, service or real socket. Capture and playout are
// separate: a fake incoming frame must reach the player while input is denied.
const fakeCall = `
const inputs = [], outputs = [], requests = [], states = []
let socket, worklet, release, joins = 0, closed = 0, outgoing = 0, incoming = 0, peak = 0
const live = tracks => tracks.filter(t => t.readyState === 'live').length
function stream(list) {
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop() { this.readyState = 'ended' }, applyConstraints: async () => {} })
  list.push(track); peak = Math.max(peak, live(inputs))
  return { getTracks: () => [track], getAudioTracks: () => [track] }
}
const media = new EventTarget()
media.enumerateDevices = async () => [{kind:'audioinput', deviceId:'working', label:'Test headset'}]
media.getUserMedia = async options => {
  const id = options.audio.deviceId?.exact || 'default'
  requests.push(id)
  if (id !== 'working') throw new DOMException('Denied', 'NotAllowedError')
  await new Promise(resolve => { release = resolve })
  return stream(inputs)
}
Object.defineProperty(navigator, 'mediaDevices', {value:media})
delete window.AudioEncoder; delete window.AudioDecoder
window.Audio = class { play() { return Promise.resolve() } pause() {} }
const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } })
window.AudioContext = class {
  currentTime = 0
  audioWorklet = { addModule: async () => {} }
  createGain() { return node() }
  createMediaStreamSource() { return node() }
  createMediaStreamDestination() { return { stream: stream(outputs) } }
  createBuffer() { return { copyToChannel() {}, duration: 0.02 } }
  createBufferSource() { return { ...node(), start() { incoming++ }, stop() {} } }
  resume() { return Promise.resolve() }
  close() { return Promise.resolve() }
}
window.AudioWorkletNode = class {
  port = { close() {} }
  constructor() { worklet = this }
  disconnect() {}
}
window.WebSocket = class {
  static OPEN = 1; static CONNECTING = 0; static CLOSED = 3; readyState = 1
  constructor(url) {
    this.call = String(url).includes('/client/voice?')
    if (this.call) { joins++; socket = this }
    else window.hello = () => this.onmessage?.({ data: JSON.stringify({ t:'HELLO', d:{} }) })
    queueMicrotask(() => this.onopen?.({}))
  }
  send(data) {
    if (!this.call) return
    if (typeof data !== 'string') outgoing++
    else if (JSON.parse(data).op === 'state') states.push(JSON.parse(data).self_mute)
  }
  close() { this.readyState = 3; if (this.call) closed++ }
}
window.fixture = {
  play: () => socket.onmessage({data:new Uint8Array([1, 49, 0, 0]).buffer}),
  speak: () => worklet?.port.onmessage?.({data:{level:1,pcm:new Float32Array(960)}}),
  unplug: () => {
    const input = inputs.at(-1)
    input.readyState = 'ended'
    input.dispatchEvent(new Event('ended'))
  },
  // A phone call has the microphone, and has given it back.
  taken: () => { const input = inputs.at(-1); input.muted = true; input.dispatchEvent(new Event('mute')) },
  given: () => { const input = inputs.at(-1); input.muted = false; input.dispatchEvent(new Event('unmute')) },
  release: () => release(),
  inspect: () => ({requests, states, joins, closed, incoming, outgoing, peak,
    inputs: live(inputs), outputs: live(outputs), acquired: inputs.length})
}`

const inspect = (p: Page) => p.evaluate(() => Reflect.get(window, 'fixture').inspect())
const act = (p: Page, name: string) => p.evaluate(key => Reflect.get(window, 'fixture')[key](), name)

for (const theme of ['vocorum', 'dark']) for (const mode of ['listener', 'recover', 'late', 'muted', 'unplugged']) {
  test.skipIf(!executablePath || !fs.existsSync(path.join(dist, 'index.html')))(`voice input: ${mode}, ${theme}`, async () => {
    const browser = await chromium.launch({ executablePath: executablePath || undefined, args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] })
    const errors: string[] = []
    try {
      const phone = mode === 'unplugged' ? theme === 'vocorum' : theme === 'dark'
      const p = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone, offline: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
      p.setDefaultTimeout(3500)
      p.on('pageerror', e => errors.push(e.message))
      await p.addInitScript(fakeCall)
      await p.addInitScript(({ theme, mode }) => {
        localStorage.setItem('theme', theme)
        if (mode === 'muted') localStorage.setItem('voice:mute', '1')
      }, { theme, mode })
      const origin = 'http://127.0.0.1:49993'
      const guild = { id: '100', name: 'Studio', owner_id: '101', permissions: '8' }
      await p.route('**/*', r => {
        const u = new URL(r.request().url()), key = u.pathname
        if (u.origin !== origin || r.request().method() !== 'GET') return r.abort()
        if (key === '/client/state') return r.fulfill({ json: { guild, guilds: [guild], me: { id: '101' }, bot: { id: '103' }, device: { id: '102', name: 'Desk' },
          channels: [{ id: '104', name: 'Lounge', guild_id: '100', type: 2, permissions: '8' }], users: [{ id: '101', username: 'Alex' }], members: {}, roles: {},
          voice_states: [], threads: [], machines: [], read: {}, commands: [], favourites: [], machine_bots: {} } })
        if (key.startsWith('/client/avatars/')) return r.fulfill({ status: 404 })
        if (key.startsWith('/client/')) return r.fulfill({ json: { signedIn: true, local: true, messages: [], machines: [], channels: [], sessions: [], services: [], threads: [], requests: [], bookmarks: [], mentions: [], schedules: [], state: null } })
        const file = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
        return file.startsWith(dist + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.abort()
      })
      const shot = async (step: string) => {
        const dir = process.env['HUB_SCREENSHOTS']
        if (!dir) return
        const name = path.join(dir, `${process.env['FOLD_SHOTS']}-${theme}-${mode}-${step}`)
        await p.screenshot({ path: `${name}.png` })
        fs.writeFileSync(`${name}.json`, JSON.stringify(await inspect(p)))
      }
      await p.goto(`${origin}/#/c/104`)
      await p.waitForFunction(() => !!Reflect.get(window, 'hello'))
      await p.evaluate(() => Reflect.get(window, 'hello')())
      const controls = p.getByRole('toolbar', { name: 'Voice controls' })
      const button = (name: string) => controls.getByRole('button', { name, exact: true })
      await button('Join Voice').click()
      await expect.poll(() => p.locator('.voice-view .chat-sub').innerText()).toContain('Listen-only')
      await act(p, 'play')
      await shot('denied')
      expect(await button('Unmute').isDisabled()).toBe(true)
      expect(await inspect(p)).toMatchObject({ joins: 1, requests: ['default'], states: [true], incoming: 1, outgoing: 0, inputs: 0 })
      if (mode === 'listener' && phone) {
        // What went wrong floats over the call, and the drawer that opens over the call lies over that too.
        await p.locator('.voice-main > .error-pill').waitFor()
        await p.getByRole('button', { name: 'Audio Output' }).click()
        await p.locator('.sheet').waitFor()
        expect(await p.locator('.voice-main > .error-pill').evaluate((el) => {
          const r = el.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return [top !== el && !el.contains(top), Boolean(top?.closest('.sheet-layer'))]
        })).toEqual([true, true])
        await p.keyboard.press('Escape'); await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      }
      if (mode !== 'listener') {
        await button('Voice Settings').click()
        await p.locator('.sheet').first().waitFor()
        await shot('options')
        expect((await inspect(p)).requests).toEqual(['default'])
        const retry = p.locator('.sheet-item', { hasText: 'Test headset' })
        expect(await retry.count()).toBe(1)
        await retry.click()
        await expect.poll(async () => (await inspect(p)).requests).toEqual(['default', 'working'])
        await p.locator('.sheet-layer').waitFor({ state: 'detached' })
        if (mode === 'late') {
          await button('Leave voice').click()
          await act(p, 'release')
          await expect.poll(async () => (await inspect(p)).acquired).toBe(1)
        } else {
          await act(p, 'release')
          await expect.poll(() => button('Unmute').isEnabled()).toBe(true)
          await act(p, 'play')
          await act(p, 'speak')
          await shot('recovered')
          const held = await inspect(p)
          expect(held).toMatchObject({ inputs: 1, acquired: 1, incoming: 2, outgoing: 0, joins: 1, closed: 0 })
          expect(held.states).not.toContain(false)
          expect(await p.locator('.error-pill').count()).toBe(0)
          if (mode === 'recover' || mode === 'unplugged') {
            await button('Unmute').click()
            await act(p, 'speak')
            expect(await inspect(p)).toMatchObject({ outgoing: 1 })
            if (mode === 'recover') {
              // Nothing went wrong: others see him muted for as long, and he need not press anything.
              await act(p, 'taken')
              expect((await inspect(p)).states.at(-1)).toBe(true)
              expect([await button('Mute').count(), await p.locator('.error-pill').count()]).toEqual([1, 0])
              await act(p, 'given')
              await act(p, 'speak')
              const back = await inspect(p)
              expect([back.states.at(-1), back.outgoing, back.requests.length, back.inputs]).toEqual([false, 2, 2, 1])
            }
            if (mode === 'unplugged') {
              // A headset can disappear while the call and player stay alive.
              // No more audio may leave, even from an already queued frame.
              await act(p, 'unplug')
              await act(p, 'speak')
              await act(p, 'play')
              const lost = await inspect(p)
              expect.soft(lost).toMatchObject({ outgoing: 1, incoming: 3, inputs: 0, joins: 1, closed: 0 })
              expect.soft(lost.states.at(-1)).toBe(true)
              expect.soft(await p.locator('.voice-view .chat-sub').innerText()).toContain('Listen-only')
              await button('Voice Settings').click()
              await p.locator('.sheet').first().waitFor()
              await shot('unplugged')
              expect.soft(await p.locator('.sheet-item', { hasText: 'Test headset' }).count()).toBe(1)
              await p.keyboard.press('Escape')
            }
          }
        }
      }
      if (mode !== 'late') await button('Leave voice').click()
      await button('Join Voice').waitFor()
      await shot('left')
      const final = await inspect(p)
      expect(final).toMatchObject({ inputs: 0, outputs: 0, joins: 1, closed: 1, peak: mode === 'listener' ? 0 : 1 })
      expect(final.requests).toHaveLength(mode === 'listener' ? 1 : 2)
      if (mode !== 'recover' && mode !== 'unplugged') expect(final.states).not.toContain(false)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  }, 20_000)
}
