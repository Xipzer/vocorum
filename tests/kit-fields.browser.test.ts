// A page's fields have what their own rule says: words in a text area stand clear of its edge, and a long choice ends
// before the arrow of its list. The plain look for every field won over both. On a phone no field has words under 16 px,
// for which an iPhone zooms the page as it is tapped.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { engine, executablePath, webkitRun } from './fold-kit.ts'

const css = fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit/v3/kit.css'), 'utf8')
let browser: Browser
beforeAll(async () => { if (executablePath) browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser })
afterAll(async () => { await browser?.close() })

for (const [name, width] of [['a computer', 900], ['a phone', 390]] as const)
  test.skipIf(!executablePath)(`${name}: a page's fields keep the room their own rule gives them, by class or as they are`, async () => {
    const p = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: width < 600 })
    try {
      await p.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>${css}</style><body class="vk"><textarea></textarea><textarea class="vk-textarea"></textarea><select><option>One</select><select class="vk-select"><option>One</select><input><input class="vk-input">`)
      const seen = await p.locator('textarea, select, input').evaluateAll((all) => all.map((el) => { const s = getComputedStyle(el); return { is: el.localName, top: parseFloat(s.paddingTop), end: parseFloat(s.paddingRight), words: parseFloat(s.fontSize) } }))
      expect(seen).toHaveLength(6)
      for (const { is, top, end, words } of seen) {
        if (is === 'textarea') expect(top).toBeGreaterThanOrEqual(6)
        if (is === 'select') expect(end).toBeGreaterThanOrEqual(30)
        if (width < 600) expect(words, is).toBeGreaterThanOrEqual(16)
      }
    } finally { await p.close() }
  })
