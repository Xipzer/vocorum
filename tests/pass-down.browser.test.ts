// A property registered with `inherits: false` and taken by name (`--x: inherit`) by a few parts
// is not styled again on those parts in WebKit when it changes on their parent: on the iPhone the
// + drawer's dock stayed where the drawer stood at half height once it was drawn up. passDown()
// (web/src/pass-down.ts) writes the value on the parts as well. Checked here in WebKit itself, and
// the list of who takes what is held in step with the stylesheets.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildSync } from 'esbuild'
import { webkit } from 'playwright-webkit'
import { expect, test } from 'vitest'

const src = path.resolve(import.meta.dirname, '../web/src')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const webkitPath = process.env['PLAYWRIGHT_WEBKIT'] ?? (fs.existsSync(path.join(cache, 'webkit-2248/pw_run.sh')) ? path.join(cache, 'webkit-2248/pw_run.sh') : undefined)

test('every part that takes a registered property by name in the stylesheets is in passDown\'s list', () => {
  const css = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? css(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : []))
  const all = css(src).map((f) => fs.readFileSync(f, 'utf8')).join('\n').replace(/\/\*[^]*?\*\//g, '')
  const registered = new Set([...all.matchAll(/@property (--[a-z0-9-]+) \{[^}]*inherits: false/g)].map((m) => m[1]!))
  const by = (name: string, parts: string, all: Record<string, string[]>) => { all[name] = [...new Set([...all[name] ?? [], ...parts.match(/\.[a-z][\w-]*/g) ?? []])].sort() }
  // Who takes it is the last part of a selector, by its classes: `.menu > :is(.head, .foot)` is the head and the foot.
  const taken: Record<string, string[]> = {}, listed: Record<string, string[]> = {}
  for (const [, selectors, body] of all.matchAll(/([^{};]+)\{([^{}]*)\}/g)) for (const [, name] of body!.matchAll(/(?<![\w-])(--[a-z0-9-]+):\s*inherit;/g)) {
    if (registered.has(name!)) for (const one of selectors!.split(/,(?![^(]*\))/)) by(name!, /(?:[^\s>()]|\([^()]*\))+$/.exec(one.trim())![0], taken)
  }
  const list = /const TAKERS[^{]*\{([^}]*)\}/s.exec(fs.readFileSync(path.join(src, 'pass-down.ts'), 'utf8'))![1]!
  for (const [, name, parts] of list.matchAll(/'(--[a-z0-9-]+)'\s*:\s*'([^']*)'/g)) by(name!, parts!, listed)
  expect(Object.keys(taken).length).toBeGreaterThan(5)
  expect(listed).toEqual(taken)
})

test.skipIf(!webkitPath)('WebKit: a dock that takes --attach-down by name follows the drawer when it is passed down, and stays behind when it is not', async () => {
  const helper = buildSync({ entryPoints: [path.join(src, 'pass-down.ts')], bundle: true, format: 'iife', globalName: 'pd', write: false }).outputFiles[0]!.text
  const browser = await webkit.launch({ executablePath: webkitPath })
  try {
    const page = await (await browser.newContext({ viewport: { width: 440, height: 956 } })).newPage()
    const html = `<style>
      @property --attach-down { syntax: '<length>'; inherits: false; initial-value: 0px; }
      .attach-sheet { position: fixed; left: 0; right: 0; bottom: 0; height: 800px; transform: translateY(var(--attach-down)); }
      .attach-bar { position: absolute; left: 0; bottom: 0; width: 100px; height: 68px; --attach-down: inherit; translate: 0 calc(-1 * min(var(--attach-down), 491px)); }
    </style><div class="attach-sheet" style="--attach-down: 491px"><div class="attach-bar"></div></div><script>${helper}</script>`
    const dock = async (write: string) => {
      await page.setContent(html)
      await page.evaluate(write)
      return page.evaluate('Math.round(document.querySelector(".attach-bar").getBoundingClientRect().bottom)')
    }
    // Drawn up: the drawer stands at 0 and its dock at the foot of the screen.
    expect(await dock(`document.querySelector('.attach-sheet').style.setProperty('--attach-down', '0px')`)).not.toBe(956)
    expect(await dock(`pd.passDown(document.querySelector('.attach-sheet'), '--attach-down', '0px')`)).toBe(956)
  } finally {
    await browser.close()
  }
}, 60_000)
