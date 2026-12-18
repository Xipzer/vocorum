import path from 'node:path'
import { buildSync } from 'esbuild'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

// The real Sheet and history stack, with a local host that can change the
// subject between a trusted touch down and lift. No write reaches a server.
const enabled = ready && engine === 'chromium'
let f: Fold, script: string
beforeAll(async () => {
  if (!enabled) return
  script = buildSync({ bundle: true, write: false, jsx: 'automatic', outdir: 'fixture', stdin: {
    resolveDir: path.resolve(import.meta.dirname, '../web/src'), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { useMemo, useState } from 'react'
      import { Sheet } from './Sheet.tsx'
      const record = target => document.querySelector('output').textContent += target + ';'
      function Host() {
        const [pane, setPane] = useState('First')
        const [viewer, setViewer] = useState(0)
        window.replacePane = kind => {
          if (kind === 'viewer') setViewer(v => v + 1)
          setPane('Current')
        }
        const spec = useMemo(() => ({ title: pane, tablet: true, confirm: true,
          groups: [[{ label: pane === 'First' ? 'Continue' : 'Apply', run: () => {
            if (pane === 'First') setPane('Second')
            else record(pane)
          } }]] }), [pane])
        return <><textarea aria-label="Answer" defaultValue="Unsent review" />
          <button id="under" onClick={() => record('under')}>Under</button>
          {pane && <Sheet key={viewer} spec={spec} onClose={() => setPane('')} />}</>
      }
      createRoot(document.querySelector('main')).render(<Host />)`
  } }).outputFiles.find(o => o.path.endsWith('.js'))!.text
  f = await startFold()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function point(item: Locator) {
  const box = (await item.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

for (const motion of ['no-preference', 'reduce'] as const) {
  for (const change of ['overlap', 'pane', 'viewer', 'viewport']) {
    test.skipIf(!enabled)(`sheet handover: ${change}, ${motion}`, async () => {
      const p = await f.page('phone')
      const errors: string[] = []
      p.on('pageerror', e => errors.push(e.message))
      try {
        await p.emulateMedia({ reducedMotion: motion })
        // Matching button rectangles expose an accidental click even if the
        // browser targets the same physical point on the next surface.
        await p.route('**/*', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html>
          <meta name="viewport" content="width=device-width"><style>
            .sheet-layer{position:fixed;inset:0;transition:opacity 800ms}
            .sheet-layer[data-leaving]{pointer-events:none;opacity:0}
            .sheet{position:absolute;left:0;bottom:0;background:white;width:100%}
            #under,.sheet-item{height:60px;width:100%;display:block}
            #under{position:fixed;left:0;bottom:0}
          </style><main></main><output></output>` }))
        await p.goto(`${f.origin}/handover`)
        await p.addScriptTag({ content: script })
        const apply = p.getByRole('menuitem', { name: 'Apply' })
        const calls = () => p.locator('output').textContent()
        await expect.poll(async () => errors.length ? errors : p.getByText('Continue').count()).toBe(1)
        await settle(p)
        await p.getByText('Continue').tap()
        await apply.waitFor({ timeout: 2000 })
        await settle(p)
        if (motion === 'no-preference') expect(await p.locator('.sheet-layer[data-leaving]').count()).toBe(1)
        if (change !== 'overlap') {
          const c = await p.context().newCDPSession(p)
          await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(apply)] })
          if (change === 'viewport') await p.setViewportSize({ width: 820, height: 844 })
          else await p.evaluate(k => (window as any).replacePane(k), change)
          await settle(p)
          await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await settle(p)
          expect(await calls()).toBe('')
        }
        await apply.tap({ timeout: 1500 })
        await settle(p)
        expect(await calls()).toBe(change === 'pane' || change === 'viewer' ? 'Current;' : 'Second;')
        await p.locator('.sheet-layer').first().waitFor({ state: 'detached' })
        expect(await p.getByLabel('Answer').inputValue()).toBe('Unsent review')
        expect(errors).toEqual([])
      } finally { await p.context().close() }
    }, 15_000)
  }

  test.skipIf(!enabled)(`panel handover: replacement during a held tab, ${motion}`, async () => {
    const p = await f.page('phone', { theme: motion === 'reduce' ? 'dark' : 'vocorum' }, { ios: true })
    try {
      await p.emulateMedia({ reducedMotion: motion })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep this answer')
      await p.locator('.chat-header .menu').tap()
      await p.locator('.sidebar.open').waitFor()
      const agents = p.locator('.user-panel .agents-button'), machines = p.locator('.user-panel .machines-button')
      await agents.tap()
      const drawer = p.locator('.agents-panel')
      await drawer.waitFor()
      await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => {}))
      const { x, y } = await point(p.locator('.sidebar .side-title-pill'))
      await p.touchscreen.tap(x, y)
      await machines.evaluate(el => (el as HTMLElement).click())
      const panel = p.locator('.machines-panel')
      await panel.waitFor()
      await panel.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => {}))
      const c = await p.context().newCDPSession(p)
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(panel.getByRole('tab', { name: 'Services' }))] })
      await agents.evaluate(el => (el as HTMLElement).click())
      await drawer.waitFor()
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await settle(p)
      expect(await p.locator('.sheet-layer').count()).toBe(0)
      expect(await drawer.count()).toBe(1)
      const scheduled = drawer.getByRole('tab', { name: 'Scheduled' })
      expect(await scheduled.getAttribute('aria-selected')).toBe('false')
      await scheduled.tap()
      expect(await scheduled.getAttribute('aria-selected')).toBe('true')
      expect(await draft.inputValue()).toBe('Keep this answer')
    } finally { await p.context().close() }
  }, 30_000)
}
