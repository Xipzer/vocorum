// A viewer without a primary guild can still own schedules. Render the actual
// Scheduled panel independently of the server picker and the rest of the shell.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const apple = process.env['FOLD_ENGINE'] === 'webkit'
const executablePath = apple ? webkit.executablePath() : process.env['PLAYWRIGHT_CHROMIUM'] ??
  (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const check = test.runIf(!!executablePath && fs.existsSync(executablePath))
const origin = 'http://127.0.0.1:9876/'
let browser: Browser, p: Page, script: string
const errors: string[] = []
beforeAll(async () => {
  if (!executablePath || !fs.existsSync(executablePath)) return
  const result = await build({ bundle: true, write: false, jsx: 'automatic', minify: true, loader: { '.css': 'empty' },
    plugins: [{ name: 'fixture', setup(b) {
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
    } }],
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import { api } from './api.ts'
      import { store } from './store.ts'
      import { EmbeddedPanels, ScheduledPanel } from './Panels.tsx'
      const peer = { id: '4', username: 'Writer' }
      const dm = { id: '12', type: 1, recipients: [peer] }
      const root = createRoot(document.querySelector('main'))
      const row = { id: '701', status: 'pending', kind: 'message', next_at: Date.now() + 3600000, created_at: Date.now(),
        channel_id: '11', content: 'My draft', message_id: null, cron: null, last_run_at: null }
      const reminder = { ...row, id: '702', channel_id: dm.id, kind: 'reminder', content: 'My reminder' }
      api.schedules = async () => ({ schedules: [{ ...row }, reminder] })
      window.start = kind => {
        if (kind !== 'missing') row.channel_id = dm.id
        store.data.state = { guild: null, guilds: [], me: { id: '2' }, bot: { id: '3' }, device: { id: '7' },
          channels: [kind === 'mapped' ? { ...dm, guild_id: '@me' } : dm], users: [peer], threads: [], features: [] }
        store.apply('SCHEDULE_UPDATE', reminder)
        try { store.upsertScheduled({ ...row }) }
        catch (error) { throw new Error('Schedule insertion failed: ' + error.message) }
        flushSync(() => root.render(<EmbeddedPanels value><ScheduledPanel onJump={() => {}} onOpen={() => {}} onClose={() => {}} /></EmbeddedPanels>))
        return store.guildOf(row.channel_id) ?? null
      }
      window.replaceRow = () => flushSync(() => store.apply('SCHEDULE_UPDATE', { ...row }))
    ` },
  })
  script = result.outputFiles[0]!.text
  browser = apple ? await webkit.launch({ executablePath }) as unknown as Browser : await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })
afterEach(async () => { await p?.context().close(); expect(errors.splice(0)).toEqual([]) })

type Host = typeof window & { start: (kind: string) => string | null; replaceRow: () => void }
for (const kind of ['missing', 'dm', 'mapped']) check(`scheduled without primary: ${kind} replacement, cancellation and reminder`, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const writes: string[] = []
  await ctx.routeWebSocket('**/*', ws => { errors.push('unexpected socket'); return ws.close() })
  await ctx.route('**/*', r => {
    const req = r.request()
    if (req.method() === 'GET' && req.url() === origin) return r.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' })
    if (req.method() === 'DELETE' && req.url() === origin + 'client/schedules/701') {
      writes.push('701')
      return r.fulfill({ json: { cancelled: '701' } })
    }
    errors.push(req.method() + ' ' + new URL(req.url()).pathname)
    return r.abort()
  })
  p = await ctx.newPage()
  p.setDefaultTimeout(2500)
  p.on('pageerror', e => errors.push(e.message))
  await p.goto(origin)
  await p.addScriptTag({ content: script })
  expect(await p.evaluate(k => (window as Host).start(k), kind)).toBe(kind === 'missing' ? null : '@me')
  const row = p.locator('.reminder-row.scheduled')
  const reminder = p.locator('.reminder-row', { hasText: 'My reminder' })
  const trigger = row.locator('[data-action=cancel]')
  const confirm = p.getByRole('alertdialog').getByRole('button', { name: 'Cancel Message' })
  expect(await row.locator('.reminder-main').isDisabled()).toBe(kind === 'missing')
  expect(await row.locator('.reminder-where').innerText()).toBe(kind === 'missing' ? 'a channel you can no longer see' : '@Writer')
  const sibling = await reminder.elementHandle()
  await trigger.tap()
  const old = await confirm.elementHandle()
  await p.evaluate(() => (window as Host).replaceRow())
  expect(await old.evaluate(el => el.isConnected)).toBe(false)
  await old.evaluate(el => (el as HTMLButtonElement).click())
  expect(await confirm.count()).toBe(0)
  expect(writes).toEqual([])
  await trigger.tap()
  await confirm.tap()
  await row.waitFor({ state: 'detached' })
  expect(await sibling.evaluate(el => el.isConnected)).toBe(true)
  await reminder.locator('[data-action=cancel]').tap()
  await p.getByRole('alertdialog').getByRole('button', { name: 'Cancel Reminder' }).waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  expect(await reminder.count()).toBe(1)
  expect(writes).toEqual(['701'])
}, 12000)
