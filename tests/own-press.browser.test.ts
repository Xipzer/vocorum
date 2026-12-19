// own-press.ts on a control outside a sheet: a Board's choices, alone in a fresh document (the real
// BoardBlock in Chromium, its keys the keyboard's own). A held Enter is one press: it arms a danger
// choice and does not then confirm it. The sheets' cases are in costly-actions.browser.test.ts.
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
      import { createRoot } from 'react-dom/client'
      import { BoardBlock } from './BoardBlocks.tsx'
      window.log = []
      const block = { kind: 'actions', id: 'ask', prompt: 'Ship it?', options: [
        { id: 'ship', label: 'Ship', send: 'Ship it.', style: 'primary' },
        { id: 'drop', label: 'Drop it', send: 'Drop the branch.', style: 'danger' },
      ] }
      // The agent never says who chose: the choices stay to be pressed again, as after an answer that changes nothing.
      const ctx = { md: { userName: () => null, channelName: () => null }, file: () => undefined, showDiff: () => {}, choices: {}, choose: async (_block, option) => { window.log.push(option) } }
      createRoot(document.querySelector('#root')).render(<BoardBlock block={block} ctx={ctx} />)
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
