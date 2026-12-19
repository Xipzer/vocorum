// own-press.ts alone in a fresh document (Chromium, its keys the keyboard's own). A held Enter is one
// press on every control: a Board's danger choice (the real BoardBlock) is armed and not then confirmed,
// a button, a link and a row that acts as a button take no repeat, and no handler hears one. What it
// leaves alone: a field's typing, and a control that says it steps while held (data-key-repeat). The
// sheets' cases are in costly-actions.browser.test.ts, the app's in held-key-anywhere.browser.test.ts.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const url = 'http://127.0.0.1:9878/'
let browser: Browser, script: string, css: string, p: Page, errors: string[]

beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  const assets = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'local-only', setup(b) {
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, args => args.kind === 'url-token' ? { path: args.path, external: true } : undefined)
    } }],
    stdin: { resolveDir, loader: 'tsx', contents: `
      import './stylesheets.ts'
      import { strayPress } from './own-press.ts'
      import { createRoot } from 'react-dom/client'
      import { BoardBlock } from './BoardBlocks.tsx'
      window.log = []
      const block = { kind: 'actions', id: 'ask', prompt: 'Ship it?', options: [
        { id: 'ship', label: 'Ship', send: 'Ship it.', style: 'primary' },
        { id: 'drop', label: 'Drop it', send: 'Drop the branch.', style: 'danger' },
      ] }
      // The agent never says who chose: the choices stay to be pressed again, as after an answer that changes nothing.
      const ctx = { md: { userName: () => null, channelName: () => null }, file: () => undefined, showDiff: () => {}, choices: {}, choose: async (_block, option) => { window.log.push(option) } }
      const say = (what) => () => window.log.push(what)
      createRoot(document.querySelector('#root')).render(<>
        <BoardBlock block={block} ctx={ctx} />
        <button className="plain" onClick={say('plain')}>Plain</button>
        <a className="link" href="#there" onClick={say('link')}>Link</a>
        <div className="row" role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') say('row')() }}>Row</div>
        <span role="group" data-key-repeat=""><button className="step" onClick={say('step')}>Next</button></span>
        <div role="button" tabIndex={0}><input className="field" defaultValue="a" /></div>
        <textarea className="lines" defaultValue="a" />
        {/* A key-down that moves the focus: to a button with no rule of its own, and to one that asks strayPress. */}
        <button className="to-bare" onKeyDown={(e) => { if (e.key === 'Enter') document.querySelector('.bare').focus() }}>To bare</button>
        <button className="bare" onClick={say('bare')}>Bare</button>
        <button className="to-own" onKeyDown={(e) => { if (e.key === 'Enter') document.querySelector('.own').focus() }}>To own</button>
        <button className="own" onClick={(e) => { if (!strayPress(e)) say('own')() }}>Own</button>
      </>)
    ` },
  })
  script = assets.outputFiles.find(f => f.path.endsWith('.js'))!.text
  css = assets.outputFiles.find(f => f.path.endsWith('.css'))!.text
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close() })
afterEach(async () => { await p?.context().close(); expect(errors).toEqual([]) })

async function launch() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', colorScheme: 'dark' })
  errors = []
  p = await ctx.newPage()
  p.on('pageerror', e => errors.push(e.stack?.slice(0, 500) ?? e.message))
  p.setDefaultTimeout(2800)
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', r => r.request().url() === url
    ? r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><style>${css}</style><div id="root"></div><script>${script}</script>` })
    : r.fulfill({ status: 404, body: '' }))
  await p.goto(url)
}
const log = () => p.evaluate(() => (window as unknown as { log: string[] }).log)
// Enter held: its first down is the press, the rest are the repeats a held key sends.
async function holdEnter() {
  await p.keyboard.down('Enter')
  for (let i = 0; i < 6; i++) { await p.keyboard.down('Enter'); await p.waitForTimeout(40) }
  await p.keyboard.up('Enter')
}

check('a Board danger choice: a held Enter arms it and does not confirm it; a second press does', async () => {
  await launch()
  await p.getByRole('button', { name: 'Drop it', exact: true }).focus()
  await holdEnter()
  await p.getByRole('button', { name: 'Confirm: Drop it', exact: true }).waitFor()
  expect(await log()).toEqual([])
  await p.keyboard.press('Enter')
  await expect.poll(log).toEqual(['drop'])
  // Space, held, is one press too (its click comes as the key goes up).
  await p.getByRole('button', { name: 'Drop it', exact: true }).focus()
  await p.keyboard.down(' ')
  for (let i = 0; i < 4; i++) await p.keyboard.down(' ')
  await p.keyboard.up(' ')
  await p.getByRole('button', { name: 'Confirm: Drop it', exact: true }).waitFor()
  expect(await log()).toEqual(['drop'])
})

check('a held Enter presses a button, a link and a row once, and no handler hears its repeats; Space too', async () => {
  await launch()
  for (const [name, key] of [['plain', 'Enter'], ['link', 'Enter'], ['row', 'Enter'], ['row', ' '], ['plain', ' ']] as const) {
    await p.evaluate(() => { (window as unknown as { log: string[] }).log.length = 0 })
    await p.locator(`.${name}`).focus()
    await p.keyboard.down(key)
    for (let i = 0; i < 5; i++) await p.keyboard.down(key)
    await p.keyboard.up(key)
    expect([name, key, await log()]).toEqual([name, key, [name]])
  }
})

check('a held key still types in a field, and still steps a control that says it repeats', async () => {
  await launch()
  await p.locator('.field').focus()
  await p.keyboard.press('End')
  await p.keyboard.down(' ')
  for (let i = 0; i < 3; i++) await p.keyboard.down(' ')
  await p.keyboard.up(' ')
  expect(await p.locator('.field').inputValue()).toBe('a    ')
  await p.locator('.lines').focus()
  await p.keyboard.press('End')
  await p.keyboard.down('Enter')
  for (let i = 0; i < 3; i++) await p.keyboard.down('Enter')
  await p.keyboard.up('Enter')
  expect(await p.locator('.lines').inputValue()).toBe('a\n\n\n\n')
  await p.locator('.step').focus()
  await p.keyboard.down('Enter')
  for (let i = 0; i < 3; i++) await p.keyboard.down('Enter')
  await p.keyboard.up('Enter')
  expect(await log()).toEqual(['step', 'step', 'step', 'step'])
})

check('strayPress: the Enter whose key-down moved the focus onto a control does not press it; a press older than a second stops counting', async () => {
  await launch()
  // Why the rule is there: the browser sends an Enter's click to what has the focus after its key-down.
  await p.locator('.to-bare').focus()
  await p.keyboard.press('Enter')
  expect(await log()).toEqual(['bare'])
  await p.evaluate(() => { (window as unknown as { log: string[] }).log.length = 0 })
  await p.locator('.to-own').focus()
  await p.keyboard.press('Enter')
  expect(await log()).toEqual([])
  // Pressed there, it is its own.
  await p.keyboard.press('Enter')
  expect(await log()).toEqual(['own'])
  // A key-down whose key-up never comes: for a second a click with no key is still that key's, then it is not.
  await p.evaluate(() => { (window as unknown as { log: string[] }).log.length = 0 })
  await p.locator('.to-own').evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  await p.locator('.own').evaluate((el) => (el as HTMLElement).click())
  expect(await log()).toEqual([])
  await p.waitForTimeout(1100)
  await p.locator('.own').evaluate((el) => (el as HTMLElement).click())
  expect(await log()).toEqual(['own'])
})
