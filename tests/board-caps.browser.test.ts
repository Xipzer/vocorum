// A board at the caps: 1 MiB with 200 typed blocks publishes, opens quickly and draws every
// block; the 201st stays text. Needs `pnpm build:web` and a Playwright Chromium.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { BOARD_BLOCKS, BOARD_BYTES } from '../src/board-blocks.ts'
import { Hub } from '../src/hub.ts'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, visit, waitFor, type TestDevice } from './helpers.ts'
import type { BoardPage } from '../web/src/board-document.ts'

// The Workspace popover (phase 0) hides the old board panel and its typed blocks; phase 3 deletes them and these tests.
const OLD_BOARD_HIDDEN = true

const dist = process.env['VOCORUM_BOARD_WEB'] || path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(dist, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub(); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await t.hub.start()
  demo = await startDemoBot(t.hub); owner = await pairedDevice(t.hub)
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => { if (ready) { await browser.close(); await demo.stop(); await t.cleanup() } })

const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => ['build', 'parser', 'route', 'cache', 'token count', 'layout'][(i + seed) % 6]).join(' ')

// Block n of a full board: every kind that carries text, each near its own item caps.
function block(n: number): string {
  switch (n % 8) {
    case 0: return fence('diff', { id: `d${n}`, path: `src/area-${n}/file-${n}.ts`, patch: `@@ -1,60 +1,60 @@\n` + Array.from({ length: 120 }, (_, i) => `${i % 2 ? '+' : '-'}  const value${i} = compute(${n}, ${i}) // ${words(4, i)}`).join('\n') })
    case 1: return fence('log', { id: `l${n}`, lines: Array.from({ length: 120 }, (_, i) => `2026-12-02T10:00:${String(i % 60).padStart(2, '0')}Z worker-${i % 7} ${words(6, i)} in ${i}ms`), total: 500 })
    case 2: return fence('table', { id: `t${n}`, columns: ['Step', 'Result', 'Time', 'Note'], rows: Array.from({ length: 60 }, (_, i) => [`step ${i}`, i % 5 ? 'passed' : 'failed', i * 7, words(5, i)]) })
    case 3: return fence('steps', { id: `s${n}`, items: Array.from({ length: 40 }, (_, i) => ({ label: `${words(5, i)} ${i}`, tool: 'bash', outcome: i % 9 ? 'done' : 'failed' })) })
    case 4: return fence('files', { id: `f${n}`, items: Array.from({ length: 60 }, (_, i) => ({ path: `src/area-${n}/module-${i}/file-${i}.ts`, change: 'M', add: i, del: i % 4 })) })
    case 5: return fence('status', { id: `st${n}`, items: Array.from({ length: 12 }, (_, i) => ({ label: `Item ${i}`, value: words(8, i), tone: 'ok' })) })
    case 6: return fence('tests', { id: `ts${n}`, passed: 400, failed: 20, failures: Array.from({ length: 20 }, (_, i) => ({ name: `case ${i}`, message: words(30, i) })) })
    default: return fence('chart', { id: `c${n}`, type: 'line', labels: Array.from({ length: 60 }, (_, i) => `d${i}`), series: [{ name: 'ms', values: Array.from({ length: 60 }, (_, i) => (i * n) % 97) }] })
  }
}

// 200 blocks with a heading and a line of text each, then one block too many, padded with text to 1 MiB.
function fullBoard() {
  const header = '---\npanel: board\ntitle: A board at the caps\nv: 1\n---\n'
  const parts = Array.from({ length: BOARD_BLOCKS }, (_, n) => `## Part ${n}\nThe ${words(6, n)} went as planned.\n${block(n)}`)
  const extra = `## One more\n${fence('status', { id: 'extra', items: [{ label: 'Over', value: 'the count' }] })}`
  let text = `${header}${parts.join('\n')}\n${extra}\n`
  const pad = `\n## Notes\n${'The pass over the routes kept the cache warm and the layout stable. '.repeat(20000)}`
  text += pad.slice(0, BOARD_BYTES - Buffer.byteLength(text) - 1) + '\n'
  return text
}

test.skipIf(OLD_BOARD_HIDDEN || !ready)('a 1 MiB board of 200 typed blocks publishes and opens drawn in a reasonable time; the 201st block stays text', async () => {
  const text = fullBoard()
  expect(Buffer.byteLength(text)).toBe(BOARD_BYTES)
  const route = `/client/threads/${demo.thread.id}/panels`
  const sent = Date.now()
  await demo.thread.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: Buffer.from(text) }] })
  await waitFor(async () => (await owner.json<BoardPage>(route)).board?.versions.at(-1)?.v === 1, { timeout: 30_000 })
  const published = Date.now() - sent

  const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const k = owner.cookie!.indexOf('='); await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage(); p.setDefaultTimeout(30_000)
  try {
    await visit(p, `${owner.origin}/#/c/${demo.website.id}`)
    await p.locator('.sidebar .channel').first().waitFor()
    // How fast this page runs right now: a fixed piece of work, timed (about 30 ms on an idle desktop).
    // The bounds below grow with it, so a loaded machine, which slows the work and the board alike, passes
    // and a board that draws slowly on its own account still fails.
    const pace = () => p.evaluate(() => { const start = performance.now(); let x = 0; for (let i = 0; i < 3e7; i++) x += Math.sqrt(i); return performance.now() - start + (x ? 0 : 1) })
    const paces = [await pace(), await pace(), await pace()]
    const opened = await p.evaluate(async (hash) => {
      const start = performance.now()
      location.hash = hash
      while (document.querySelectorAll('[aria-label="Agent board"] .board-block').length < 200 && performance.now() - start < 30_000) await new Promise((r) => setTimeout(r, 5))
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
      return performance.now() - start
    }, `#/c/${demo.thread.id}?p=board`)
    const board = p.getByRole('region', { name: 'Agent board' })
    expect(await board.locator('.board-block').count()).toBe(BOARD_BLOCKS)
    await board.getByText(`Only ${BOARD_BLOCKS} blocks are drawn per board`).first().waitFor({ state: 'attached' })
    // Scrolling to the end of the board stays responsive.
    const scrolled = await board.evaluate(async (el) => {
      const pane = [el, ...el.querySelectorAll('*')].find((n) => n.scrollHeight > n.clientHeight + 10 && getComputedStyle(n).overflowY !== 'visible') ?? el
      const start = performance.now()
      for (let i = 0; i < 20; i++) { pane.scrollTop = (pane.scrollHeight * (i + 1)) / 20; await new Promise((r) => requestAnimationFrame(r)) }
      return performance.now() - start
    })
    paces.push(await pace(), await pace(), await pace())
    // Measured on an idle desktop: published in 0.3 s, opened drawn in 0.4 s, scrolled through in 0.3 s.
    // 5 s at that machine's pace, and as much longer as the page's own pace says it is being held up.
    const allowed = Math.max(5000, (5000 / 30) * paces.sort((x, y) => x - y)[3]!)
    expect(published).toBeLessThan(20_000)
    expect(opened, `at a pace of ${paces.map(Math.round).join(', ')} ms`).toBeLessThan(allowed)
    expect(scrolled, `at a pace of ${paces.map(Math.round).join(', ')} ms`).toBeLessThan(allowed)
  } finally {
    await c.close()
  }
}, 180_000)
