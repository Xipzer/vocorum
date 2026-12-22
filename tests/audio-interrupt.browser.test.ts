// Real retained message rows, browser pointer capture and floating player. The only
// media are silent synthetic PCM buffers served by interception in this context.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath), proof = process.env['AUDIO_PROOF']
const origin = 'http://127.0.0.1:9876/'
let browser: Browser, p: Page, errors: string[], script: string, css: string
function silence(seconds: number) {
  const size = seconds * 8000 * 2, data = Buffer.alloc(44 + size)
  data.write('RIFF'); data.writeUInt32LE(36 + size, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(8000, 24); data.writeUInt32LE(16000, 28)
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(size, 40)
  return data
}
beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  const bundle = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'isolated-rows', setup(b) {
      b.onLoad({ filter: /\/Chat\.tsx$/ }, a => ({ loader: 'tsx', contents: fs.readFileSync(a.path, 'utf8') + '\nexport { MessageItem, useRowFacts }' }))
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, a => a.kind === 'url-token' ? { path: a.path, external: true } : undefined)
    } }],
    stdin: { resolveDir, loader: 'tsx', contents: `
      import './stylesheets.ts'
      import { createRoot } from 'react-dom/client'
      import { MessageItem, useRowFacts } from './Chat.tsx'
      import { VoiceMini } from './VoiceMini.tsx'
      import { store } from './store.ts'
      const permissions = '1099511627775', guild = { id: '11', name: 'Example', permissions }
      const channel = { id: '71', guild_id: guild.id, name: 'Notes', type: 0, permissions }
      const me = { id: '31', username: 'Reader' }, a = { id: '32', username: 'Maple' }, b = { id: '33', username: 'Cedar' }
      store.data.state = { guild, guilds: [guild], me, users: [me, a, b], device: { id: 'fixture' }, bot: { id: '12' },
        channels: [channel], threads: [], machines: [], roles: [], members: [], features: [], favourites: [], commands: [], read: {} }
      const note = (id, author, file, seconds) => ({ id, author, channel_id: '71', type: 0, content: '', flags: 1 << 13,
        timestamp: '2026-11-01T10:00:00Z', embeds: [], mentions: [], voice_note: { attachment_id: file, duration_secs: seconds },
        attachments: [{ id: file, filename: 'marker.wav', content_type: 'audio/wav', duration_secs: seconds, waveform: btoa('abcdef'.repeat(24)),
          size: 44 + seconds * 16000, url: '/attachments/' + file + '/marker.wav?hm=sample&ex=fixture' }] })
      const rows = [note('81', a, '41', 20), note('82', b, '42', 32)]
      const root = createRoot(document.querySelector('#root'))
      const jump = id => { document.body.dataset.jump = id }
      function Row({ message }) {
        return <MessageItem message={message} channelId="71" facts={useRowFacts('71')} ctx={{}} compact current />
      }
      const draw = () => {
        store.data.messages['71'] = { list: rows.slice(), hasMore: false, loading: false }
        root.render(<><div style={{ position: 'relative', height: 110 }}><VoiceMini channelId="71" title="Notes" jump={jump} /></div>
          {rows.map((m,i) => <div key={i} id={'slot' + i}><Row message={m}/></div>)}</>)
      }
      store.loadState = () => new Promise(() => {})
      window.change = how => {
        if (how === 'access') return store.applyEvent('ACCESS_CHANGED', { guild_id: '11' })
        // An access check that keeps access, and one that settles with this chat gone (then given back).
        if (how === 'restore') return store.set({ pendingAccess: undefined })
        if (how === 'lost') return store.set({ pendingAccess: undefined, state: { ...store.data.state, channels: [] } })
        if (how === 'regain') return store.set({ state: { ...store.data.state, channels: [channel] } })
        // Another account, as the store's handoff does it: a new account epoch and viewer version.
        if (how === 'viewer') { Reflect.set(store, 'accountEpoch', Reflect.get(store, 'accountEpoch') + 1); return store.set({ viewerVersion: (store.data.viewerVersion ?? 0) + 1 }) }
        if (how === 'transcript') rows[0] = { ...rows[0], content: 'New transcript' }
        if (how === 'length') rows[0] = note('81', a, '41', 31)
        if (how === 'file') rows[0] = { ...note('81', a, '43', 14), flags: rows[0].flags }
        if (how === 'audio') rows[0] = { ...rows[0], flags: 0, voice_note: undefined }
        if (how === 'row') rows[0] = note('83', b, '41', 20)
        draw()
      }
      draw()
    ` },
  })
  script = bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text
  css = bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })
afterEach(async () => { await p?.context().close(); expect(errors).toEqual([]) })
const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const save = (name: string, data: unknown) => {
  if (proof) fs.writeFileSync(path.join(proof, name + '.json'), JSON.stringify(data, null, 2) + '\n')
}
async function open(theme: string, hold = false) {
  errors = []
  const ctx = await browser.newContext({ viewport: { width: 640, height: 844 }, serviceWorkers: 'block' })
  p = await ctx.newPage()
  p.setDefaultTimeout(2500)
  p.on('pageerror', e => errors.push(e.message))
  const release = Promise.withResolvers<void>()
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', async r => {
    const req = r.request(), url = req.url()
    if (req.method() !== 'GET') errors.push(req.method())
    if (url === origin) return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html ${theme === 'dark' ? 'data-theme="dark"' : ''}><body><main id="root"></main></body></html>` })
    if (url === origin + 'row.js') return r.fulfill({ contentType: 'application/javascript', body: script })
    if (url === origin + 'row.css') return r.fulfill({ contentType: 'text/css', body: css })
    if (url.startsWith(origin + 'attachments/')) {
      if (hold && url.includes('/41/')) await release.promise
      const data = silence(url.includes('/41/') ? 20 : url.includes('/42/') ? 32 : 14)
      const range = req.headers()['range'], at = Number(range?.match(/bytes=(\d+)/)?.[1] ?? 0)
      return r.fulfill({ status: range ? 206 : 200, contentType: 'audio/wav', body: data.subarray(at), headers: {
        'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${at}-${data.length - 1}/${data.length}` } : {}),
      } })
    }
    return r.abort()
  })
  await p.goto(origin)
  await p.addStyleTag({ url: '/row.css' })
  await p.addScriptTag({ url: '/row.js' })
  await p.locator('#slot0 .voice-wave').waitFor()
  await p.evaluate(() => {
    Reflect.set(window, 'original', document.querySelector('#slot0 audio'))
  })
  return release.resolve
}
const change = async (how: string) => { await p.evaluate(how => Reflect.get(window, 'change')(how), how); await frame() }
const state = () => p.evaluate(() => {
  const el = document.querySelector<HTMLAudioElement>('#slot0 audio'), old = Reflect.get(window, 'original') as HTMLAudioElement
  const wave = document.querySelector('#slot0 .voice-wave'), b = document.querySelector<HTMLAudioElement>('#slot1 audio')
  return { same: old === el, oldPaused: old.paused, paused: el?.paused, time: el?.currentTime, otherPaused: b?.paused,
    max: Number(wave?.getAttribute('aria-valuemax')), now: Number(wave?.getAttribute('aria-valuenow')),
    focused: document.activeElement === wave, connected: old.isConnected,
    dock: document.querySelector('.voice-mini-source strong')?.textContent ?? null, jump: document.body.dataset.jump,
    unavailable: !!document.querySelector('.voice-unavailable') }
})
async function scrub() {
  const wave = p.locator('#slot0 .voice-wave'), rect = (await wave.boundingBox())!
  const at = (x: number) => p.mouse.move(rect.x + rect.width * x, rect.y + rect.height / 2)
  await at(0.22); await p.mouse.down(); await at(0.4); await frame()
  return at
}
async function update(time: number) {
  await p.locator('#slot0 audio').evaluate((el: HTMLAudioElement, t) => {
    el.currentTime = t
    el.dispatchEvent(new Event('seeked'))
  }, time)
  await frame()
}
for (const theme of ['vocorum', 'dark']) {
  for (const how of ['file', 'row', 'access', 'lost', 'viewer', 'length', 'metadata', 'transcript', 'seek'] as const) {
    check(`waveform release after ${how}: ${theme}`, async () => {
      await open(theme)
      const move = await scrub(), before = await state()
      expect(before.focused).toBe(true)
      expect(before.time).toBeCloseTo(8, 0)
      if (how === 'lost') { await change('access'); await change('lost'); await change('regain') }
      else await change(how)
      if (how === 'access') await change('restore')
      if (how === 'metadata') await p.locator('#slot0 audio').evaluate(el => {
        Object.defineProperty(el, 'duration', { value: 26 })
        el.dispatchEvent(new Event('durationchange'))
      })
      if (how !== 'transcript') await update(3)
      const incoming = await state()
      if (!['seek', 'length', 'metadata'].includes(how)) await move(0.8)
      await p.mouse.up(); await frame()
      const after = await state()
      save(`${theme}-${how}`, { before, incoming, after })
      // An access check that keeps access keeps the same player; only a settled loss retires it.
      const same = ['access', 'length', 'metadata', 'transcript', 'seek'].includes(how)
      const max = how === 'length' ? 31 : how === 'metadata' ? 26 : how === 'file' ? 14 : 20
      expect(after).toMatchObject({ max, focused: same, same, paused: true, dock: null })
      expect(after.time).toBeCloseTo(how === 'transcript' ? 16 : how === 'access' ? 16 : 3, 0)
      if (same) {
        await p.keyboard.press('ArrowRight'); await frame()
        expect((await state()).time).toBeCloseTo(how === 'transcript' || how === 'access' ? 20 : 8, 0)
      }
    })
  }

  for (const how of ['row', 'file', 'access', 'lost', 'transcript']) check(`playing note after ${how}: ${theme}`, async () => {
    await open(theme)
    await p.locator('#slot0 .voice-play').click()
    await p.locator('.voice-mini-source').waitFor()
    await p.waitForFunction(() => document.querySelector('audio')!.readyState >= 2)
    const move = await scrub(), before = await state()
    if (how === 'lost') { await change('access'); await change('lost') }
    else await change(how)
    await move(0.75); await p.mouse.up(); await frame()
    const after = await state()
    save(`${theme}-playing-${how}`, { before, after })
    if (how === 'transcript' || how === 'access') expect(after).toMatchObject({ dock: 'Maple', same: true, focused: true, paused: false })
    else expect(after).toMatchObject({ oldPaused: true, connected: false, focused: false, dock: null })
    if (how === 'row') {
      await p.locator('#slot0 .voice-play').click()
      await p.locator('.voice-mini-source').click()
      expect(await state()).toMatchObject({ jump: '83', dock: 'Cedar' })
    }
  })

  for (const action of ['switch', 'access', 'close', 'toggle', 'source', 'dismiss'] as const) check(`pending playback ${action}: ${theme}`, async () => {
    const release = await open(theme, true)
    try {
      await p.locator('#slot0 .voice-play').click()
      await p.locator('.voice-mini-source').waitFor()
      const before = await state()
      const press = action === 'toggle' || action === 'source' || action === 'dismiss'
      if (press) {
        const button = p.locator('.voice-mini-' + (action === 'dismiss' ? 'close' : action))
        await button.hover()
        await p.mouse.down()
        expect(await button.evaluate(el => el === document.activeElement)).toBe(true)
      }
      if (action === 'access') await change('access')
      else if (action === 'close') await p.locator('.voice-mini-close').click()
      else {
        await p.locator('#slot1 .voice-play').evaluate(el => (el as HTMLElement).click())
        await p.waitForFunction(() => document.querySelector('#slot1 audio')!.getAttribute('src') && document.querySelector<HTMLAudioElement>('#slot1 audio')!.readyState >= 2)
      }
      const switched = await state()
      release()
      if (press) await p.mouse.up()
      await p.waitForTimeout(160)
      const after = await state()
      save(`${theme}-pending-${action}`, { before, switched, after })
      // An access check that keeps access lets the pending note start; the rest stop it.
      expect(after).toMatchObject({ oldPaused: action !== 'access', unavailable: false })
      if (action === 'access') expect(after.dock).toBe('Maple')
      else if (action === 'switch' || press) {
        expect(after).toMatchObject({ dock: 'Cedar', otherPaused: false, jump: undefined })
        await p.locator('.voice-mini-source').click()
        expect((await state()).jump).toBe('82')
      } else expect(after.dock).toBeNull()
    } finally { release() }
  })

  // A plain audio file retires with its row or with another account; an access check keeps it.
  for (const how of ['file', 'viewer', 'access']) check(`an audio file's player ${how === 'access' ? 'stays through' : 'retires on'} ${how}: ${theme}`, async () => {
    await open(theme)
    await change('audio')
    const control = p.locator('#slot0 .audio-player audio')
    await control.evaluate((el: HTMLAudioElement) => { el.load(); Reflect.set(window, 'original', el) })
    await p.waitForFunction(() => document.querySelector<HTMLAudioElement>('#slot0 audio')!.readyState >= 2)
    await p.locator('#slot0 .audio-rail').focus()
    await p.keyboard.press('ArrowRight')
    await frame()
    const before = await state()
    await change(how)
    if (how === 'access') await change('restore')
    await update(3)
    await p.evaluate(() => {
      const old = Reflect.get(window, 'original') as HTMLAudioElement
      old.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      old.dispatchEvent(new Event('seeked'))
    })
    const after = await state()
    save(`${theme}-native-${how}`, { before, after })
    expect(before.time).toBeGreaterThan(0)
    if (how === 'access') expect(after).toMatchObject({ same: true, connected: true, time: 3 })
    else expect(after).toMatchObject({ same: false, oldPaused: true, connected: false, time: 3, dock: null })
  })
}
