// What the window is like is asked of one kept list for each question (web/src/window-fits.ts), and is right also where
// the page first hears of its new size, when WebKit has not asked its lists again, and on a page nobody sees, whose lists
// it asks no more.
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { expect, test } from 'vitest'
import { engine, executablePath, ready, webkitRun } from './fold-kit.ts'

test.skipIf(!ready)('a question about the window makes one list, and is answered rightly as its size changes', async () => {
  const { outputFiles } = await build({ entryPoints: ['web/src/window-fits.ts'], bundle: true, write: false, format: 'iife', globalName: 'asks' })
  const browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) as unknown as Browser : await chromium.launch({ executablePath: executablePath! })
  try {
    const p = await browser.newPage({ viewport: { width: 1000, height: 800 } })
    await p.setContent('<p>window</p>')
    await p.evaluate(() => {
      const own = window.matchMedia.bind(window)
      Object.assign(window, { lists: 0, heard: [] })
      window.matchMedia = (q) => { (window as any).lists++; return own(q) }
    })
    await p.addScriptTag({ content: `${outputFiles[0]!.text}; window.fits = asks.fits` })
    await p.evaluate(() => addEventListener('resize', () => (window as any).heard.push([(window as any).fits('(max-width: 600px)'), innerWidth <= 600])))
    expect(await p.evaluate(() => { for (let i = 0; i < 50; i++) (window as any).fits('(max-width: 600px)'); return (window as any).lists })).toBe(1)
    for (const width of [500, 900]) {
      await p.setViewportSize({ width, height: 800 })
      await expect.poll(() => p.evaluate(() => (window as any).heard.length && innerWidth)).toBe(width)
      const heard: Array<[boolean, boolean]> = await p.evaluate(() => (window as any).heard.splice(0))
      for (const [said, is] of heard) expect(said).toBe(is)
      await expect.poll(() => p.evaluate(() => (window as any).fits('(max-width: 600px)'))).toBe(width === 500)
    }

    // A list that keeps the answer it was made with, as one of a hidden page does.
    const hidden = await p.evaluate(() => {
      const w = window as any
      let dark = false, away = false
      w.matchMedia = () => ({ matches: dark })
      Object.defineProperty(document, 'hidden', { get: () => away })
      const turn = (to: boolean) => { away = to; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) }
      const said = [w.fits('(prefers-color-scheme: dark)')]
      turn(true)
      said.push(w.fits('(prefers-color-scheme: dark)'))
      dark = true
      said.push(w.fits('(prefers-color-scheme: dark)'))
      document.addEventListener('visibilitychange', () => said.push(w.fits('(prefers-color-scheme: dark)')))
      turn(false)
      return said
    })
    expect(hidden).toEqual([false, false, true, true])
  } finally { await browser.close() }
}, 60_000)
