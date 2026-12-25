// Browser-test kit: a hub with the demo workstation, signed-in windows, stills for pairs, and a copy
// of the app built with a stand-in client extension, for what an edition can add:
// a rename suggester whose answers the page's localStorage sets.
//   fixture.suggest   "name:<text>" | "none" | "note:<text>" | "error:<text>" | "hang" (default a name)
//   fixture.suggestMs how long the answer takes
//   fixture.apply     "1": the edition renames, recording `window.fixtureApplied`
//   fixture.bubble    a voice room's id: the extension owns that room and floats its call as a face,
//                     whose level is `window.fixtureLevel` (a slow pulse while unset)
//   fixture.box       the message box that room's held words go to (a channel's id)
//   fixture.needs     how many items it holds for him (its Inbox count)
//   fixture.around    "1": that room draws round its face itself (a dashed circle) in place of the ring
// `window.fixtureAsked` and `window.fixtureAborted` count the suggestions asked for and aborted.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, type Plugin } from 'vite'
import { afterAll } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')

const FIXTURE = `
import { createElement } from 'react'
const get = (k) => localStorage.getItem(k)
const FACE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0a7f8f"/><circle cx="32" cy="26" r="11" fill="#fff"/><path d="M12 60c2-12 10-18 20-18s18 6 20 18z" fill="#fff"/></svg>')
export const fixture = {
  id: 'fixture',
  useInboxCount: () => Number(get('fixture.needs') || 0),
  useVoiceRoom: ({ channel }) => get('fixture.bubble') === channel.id ? {
    stage: createElement('div', { className: 'fixture-stage' }, 'Assistant room'),
    box: get('fixture.box') ?? undefined,
    bubble: { image: FACE, label: 'Assistant', level: () => window.fixtureLevel ?? 0.5 + 0.5 * Math.sin(performance.now() / 260), ...(get('fixture.around') === '1' && { around: createElement('span', { className: 'fixture-around', style: { position: 'absolute', inset: 0, border: '2px dashed #3ad', borderRadius: '50%' } }) }) },
  } : null,
  renamer: {
    name: 'Assistant',
    suggestName(threadId, signal) {
      window.fixtureAsked = (window.fixtureAsked || 0) + 1
      signal.addEventListener('abort', () => { window.fixtureAborted = (window.fixtureAborted || 0) + 1 })
      const mode = get('fixture.suggest') || 'name:Footbridge survey notes'
      return new Promise((resolve, reject) => {
        if (mode === 'hang') return
        setTimeout(() => {
          if (mode.startsWith('name:')) resolve({ name: mode.slice(5) })
          else if (mode === 'none') resolve({ name: null })
          else if (mode.startsWith('note:')) resolve({ name: null, note: mode.slice(5) })
          else reject(new Error(mode.slice(6)))
        }, Number(get('fixture.suggestMs') || 0))
      })
    },
    ...(get('fixture.apply') === '1' ? { applyName: async (id, name) => { window.fixtureApplied = [id, name] } } : {}),
  },
}
`

const plugin: Plugin = {
  name: 'vocorum-test-fixture',
  enforce: 'pre',
  resolveId: (id) => (id === 'virtual:fixture' ? '\0virtual:fixture' : null),
  load: (id) => (id === '\0virtual:fixture' ? FIXTURE : null),
  transform: (code, id) => (id.endsWith('/web/src/extensions.tsx') ? `${code}\nimport { fixture } from 'virtual:fixture'\nextensions.push(fixture as never)\n` : null),
}

// The fixture app's folder (27 MB) is this test file's own and goes with it: when the file ends, and
// when its process exits or is told to end first. A run that is stopped (its time limit, or by hand)
// gets no such chance: Vitest's watchdog kills its workers outright. So the folder's name carries the
// process that made it, <prefix><pid>-<random>, and the next file to build one sweeps those whose
// process is gone.
const WEB_PREFIX = 'vocorum-fixture-web-'
let made: string | null = null
const remove = () => {
  if (made) fs.rmSync(made, { recursive: true, force: true })
  made = null
}
afterAll(remove)
process.once('exit', remove)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => {
  remove()
  // Ended as it would have been without this listener.
  if (!process.listenerCount(signal)) process.kill(process.pid, signal)
})

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
/** Removes the fixture folders in `tmp` that are nobody's: one whose process (in its name) is gone,
 *  and one named before names carried a process once it is a day old. Returns the names removed. */
export function sweepFixtureWebs(tmp = os.tmpdir(), now = Date.now()): string[] {
  const gone: string[] = []
  for (const name of fs.readdirSync(tmp)) {
    if (!name.startsWith(WEB_PREFIX)) continue
    const dir = path.join(tmp, name)
    try {
      const pid = Number(/^(\d+)-/.exec(name.slice(WEB_PREFIX.length))?.[1])
      if (pid ? alive(pid) : now - fs.statSync(dir).mtimeMs < 86_400_000) continue
      fs.rmSync(dir, { recursive: true, force: true })
      gone.push(name)
    } catch { /* Another run's sweep took it first. */ }
  }
  return gone
}

let built: Promise<string> | null = null
// The fixture app's folder, built once per test file.
export function fixtureWeb(): Promise<string> {
  built ??= (async () => {
    sweepFixtureWebs()
    const outDir = made = fs.mkdtempSync(path.join(os.tmpdir(), `${WEB_PREFIX}${process.pid}-`))
    await build({ configFile: path.join(root, 'web/vite.config.ts'), logLevel: 'error', plugins: [plugin], build: { outDir, emptyOutDir: true } })
    return outDir
  })()
  return built
}

export type Size = { width: number; height: number; phone?: boolean }
export const SIZES = { uhd: { width: 3840, height: 2160 }, laptop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, phone: true } } satisfies Record<string, Size>
export const shotName = (size: Size) => (size.phone ? 'phone' : String(size.width))

const cache = path.join(os.homedir(), '.cache/ms-playwright')
export const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)

// A hub serving `webDir`, the demo bot's workstation, and signed-in windows of the owner.
export async function startScene(webDir: string) {
  const { chromium } = await import('playwright-core')
  const { Hub } = await import('../src/hub.ts')
  const { LOGIN, pairedDevice, startTestHub, vocorumLook } = await import('./helpers.ts')
  const { startDemoBot } = await import('./demo-bot.ts')
  const t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  const owner = await pairedDevice(t.hub)
  const demo = await startDemoBot(t.hub)
  const browser = await chromium.launch({ executablePath: chrome })
  const page = async (size: Size, storage: Record<string, string | null> = {}) => {
    const c = await browser.newContext({ viewport: { width: size.width, height: size.height }, ...(size.phone && { isMobile: true, hasTouch: true }), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
    const k = owner.cookie!.indexOf('=')
    await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    await c.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) if (v !== null) localStorage.setItem(k, v) }, storage)
    // The Vocorum look unless the test names a theme, or gives theme: null for a device with none saved (the default).
    if (!('theme' in storage)) await vocorumLook(c)
    const p = await c.newPage()
    p.setDefaultTimeout(10_000)
    return p
  }
  const go = async (p: Awaited<ReturnType<typeof page>>, hash: string) => {
    await p.goto(`${owner.origin}/${hash}`)
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    await p.evaluate("document.fonts.ready")
  }
  return {
    t, owner, demo, browser, page, go,
    async stop() {
      await browser.close()
      await demo.stop()
      await t.cleanup()
    },
  }
}

// One still of a pair: <shots>/<row>-<size>-<stage>.png.
export async function still(p: { waitForTimeout(ms: number): Promise<void>; screenshot(o: object): Promise<unknown> }, dir: string, row: string, size: Size, stage: string) {
  fs.mkdirSync(dir, { recursive: true })
  await p.waitForTimeout(250)
  await p.screenshot({ path: path.join(dir, `${row}-${shotName(size)}-${stage}.png`), animations: 'disabled', caret: 'hide' })
}
