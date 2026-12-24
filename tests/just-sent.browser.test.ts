// WebKit says that localStorage has something half a second before the device does. A message sent, and the app ended in
// that time: it had left the box, and was nowhere when the app was opened again. The real processes are ended, in a
// profile on disk.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserContext, Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, signedContext, startFold, type Fold } from './fold-kit.ts'
import { LOGIN, pairedDevice } from './helpers.ts'

const executablePath = path.join(os.homedir(), '.cache/ms-playwright/webkit-2248/pw_run.sh')
const ready = behaviour && fs.existsSync(executablePath)
let f: Fold, profile: string
beforeAll(async () => {
  if (!ready) return
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'just-sent-'))
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 120_000)
afterAll(async () => { if (ready) { await f.stop(); fs.rmSync(profile, { recursive: true, force: true }) } })

/** Everything this browser runs, its storage's process too, gone from one moment to the next. */
function end() {
  const all = execFileSync('ps', ['-eo', 'pid,ppid,args'], { encoding: 'utf8' }).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null)
  const gone = all.filter((m) => m[3]!.includes(`--user-data-dir=${profile}`)).map((m) => m[1]!)
  for (const pid of gone) for (const m of all) if (m[2] === pid && !gone.includes(m[1]!)) gone.push(m[1]!)
  execFileSync('kill', ['-9', ...gone])
}

/** Opens the app on `thread`, in the profile that lasts; nothing he sends gets through until `line` is good. */
async function device(name: string) {
  const { cookie } = await pairedDevice(f.hub, 'ended'), origin = `http://localhost:${f.hub.port}`
  const thread = await f.demo.kimaki.threads.create({ name }), old = await thread.send('from before')
  const line = { good: false }
  return {
    line,
    async open() {
      const context = await webkit.launchPersistentContext(profile, { executablePath, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } }) as unknown as BrowserContext
      await signedContext(context, cookie!, origin, undefined, 'webkit')
      await context.route('**/client/**', (r) => (line.good || r.request().method() === 'GET' ? r.fallback() : r.abort()))
      const page: Page = context.pages()[0] ?? await context.newPage()
      await page.goto(`${origin}/#/c/${thread.id}`)
      await page.locator(`#m-${old.id}`).waitFor()
      return page
    },
    atHub: async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: thread.id }, orderBy: { id: 'asc' } })).map((m) => m.content).slice(1),
  }
}
const box = (p: Page) => p.locator('.composer textarea'), WORDS = 'kept for some time and more'
const row = (p: Page) => p.locator('.messages .message', { hasText: WORDS })
/** Typed over some seconds, as by hand: most of it is on the device before it is sent. */
async function send(p: Page) {
  await box(p).pressSequentially('kept for some time ')
  await p.waitForTimeout(2_000)
  await box(p).pressSequentially('and more')
  await box(p).press('Enter')
  await expect.poll(() => box(p).inputValue()).toBe('')
}

test.skipIf(!ready)('sent with no line, and the app ended at once: it stands there at the next start, and goes once', async () => {
  const app = await device('Ended at once')
  let p = await app.open()
  await send(p)
  // A read waits for the write before it: from here on the device has the message, which a slow disk may take a while for.
  await expect.poll(() => p.evaluate(() => new Promise<number>((done) => {
    const open = indexedDB.open('vocorum-just-sent')
    open.onsuccess = () => { const all = open.result.transaction('sent').objectStore('sent').count(); all.onsuccess = () => { open.result.close(); done(all.result) } }
  }))).toBe(1)
  end()

  p = await app.open()
  try {
    await row(p).waitFor()
    await expect.poll(() => box(p).inputValue()).toBe('')
    expect(await app.atHub()).toEqual([])
    app.line.good = true
    await expect.poll(app.atHub, { timeout: 40_000 }).toEqual([WORDS])
    await expect.poll(() => p.locator('.messages .message.sending').count()).toBe(0)
    await p.waitForTimeout(1_500)
    await p.reload()
    await row(p).waitFor()
    await p.waitForTimeout(1_500)
    expect(await app.atHub()).toEqual([WORDS])
    expect(await row(p).count()).toBe(1)
    expect(await box(p).inputValue()).toBe('')
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('the app ended before the device had it: the words are in the chat or in the box, never nowhere', async () => {
  const app = await device('Ended sooner still')
  let p = await app.open()
  await send(p)
  end()

  p = await app.open()
  try {
    // What was typed in the last half second may be gone with it.
    const places = async () => [...(await row(p).count() ? ['chat'] : []), ...((await box(p).inputValue()).startsWith('kept for some time') ? ['box'] : [])]
    await expect.poll(async () => (await places()).length, { timeout: 15_000 }).toBeGreaterThan(0)
    await p.waitForTimeout(1_500)
    expect(await places()).toHaveLength(1)
  } finally { await p.context().close() }
}, 120_000)
