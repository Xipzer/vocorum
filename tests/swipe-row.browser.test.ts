// The same component with synthetic host controls, including the controls
// which don't exist in the Prompt Queue protocol. No API or device required.
import { buildSync } from 'esbuild'
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)

test.skipIf(!executablePath)('row gesture leaves edge, scrolling, tap, edit, reorder and confirmation to their owners', async () => {
  const files = buildSync({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', stdin: {
    resolveDir: path.resolve(import.meta.dirname, '../web/src'), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { SwipeRow } from './SwipeRow.tsx'
      import './swipe-row.css'
      const record = name => document.body.dataset[name] = 'yes'
      document.addEventListener('touchstart', e => { if (e.touches[0].clientX < 24) record('edge') })
      function Fixture() {
        const [edit, setEdit] = useState(false)
        const [confirm, setConfirm] = useState(false)
        return <SwipeRow label="example" disabled={edit} actions={edit
          ? <button onClick={() => setEdit(false)}>Save</button>
          : <><button onClick={() => setEdit(true)}>Edit</button>
            <button onClick={() => confirm ? record('remove') : setConfirm(true)}>{confirm ? 'Confirm' : 'Remove'}</button></>}>
          <button data-drag-handle onPointerMove={() => record('reorder')} style={{touchAction:'none'}}>Drag</button>
          <button onClick={() => record('visit')}>Visit</button>
          <input aria-label="draft" />
        </SwipeRow>
      }
      createRoot(document.querySelector('main')).render(<Fixture />)`
  } }).outputFiles
  const browser = await chromium.launch({ executablePath })
  try {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    p.setDefaultTimeout(4000)
    const errors: string[] = []
    p.on('pageerror', e => errors.push(e.message))
    await p.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><style>body{margin:0;padding-top:180px;height:2000px}button,input{width:90px;height:54px}</style><main></main>' }))
    await p.goto('http://localhost/swipe')
    await p.addStyleTag({ content: files.find(f => f.path.endsWith('.css'))!.text })
    await p.addScriptTag({ content: files.find(f => f.path.endsWith('.js'))!.text })
    const button = (name: string) => p.getByRole('button', { name, exact: true })
    const toggle = button('Actions for example')
    const data = () => p.evaluate(() => ({ ...document.body.dataset }))
    const c = await p.context().newCDPSession(p)
    const swipe = async (x: number, dx: number, dy = 0) => {
      const b = (await p.locator('.swipe-row').boundingBox())!
      const y = b.y + b.height / 2
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x,y}] })
      for (const d of [0.25, 0.5, 0.75, 1]) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{x: x + d * dx, y: y + d * dy}] })
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await expect.poll(async () => errors.length ? errors : toggle.count()).toBe(1)
    await swipe(6, 80)
    await swipe(70, -55)
    await p.getByLabel('draft').fill('unsaved')
    await swipe(260, -66)
    expect(await data()).toEqual({ edge: 'yes', reorder: 'yes' })
    expect(await toggle.getAttribute('aria-expanded')).toBe('false')
    await swipe(152, -104)
    expect((await data()).visit).toBeUndefined()
    await button('Edit').tap()
    await swipe(152, -104)
    expect(await toggle.count()).toBe(0)
    expect(await p.getByLabel('draft').inputValue()).toBe('unsaved')
    await button('Save').tap()
    await button('Visit').tap()
    expect((await data()).visit).toBe('yes')
    await toggle.tap()
    await button('Remove').tap()
    await button('Confirm').waitFor()
    expect((await data()).remove).toBeUndefined()
    await swipe(290, 80)
    expect(await toggle.getAttribute('aria-expanded')).toBe('false')
    expect((await data()).remove).toBeUndefined()
    await swipe(150, -10, -102)
    await expect.poll(() => p.evaluate(() => scrollY)).toBeGreaterThan(0)
    expect(await toggle.getAttribute('aria-expanded')).toBe('false')
  } finally { await browser.close() }
})
