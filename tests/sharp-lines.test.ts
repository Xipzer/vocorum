// A screen at 125 or 150 % and a page made larger have no whole number of dots for a pixel of ours. A border is one line of them
// everywhere; a surface one pixel high is rounded where it stands: one line here, two there, and none on a page made smaller.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../web/src')
// Out of sight, for a reader alone; and the mark under a tab, which is as wide as its tab.
const HIDDEN = /clip-path: inset\(50%\)|opacity: 0|calc\(100% \+ 1px\)/, WIDE = /scaleX\(/

test('a line is a border, not a surface one pixel high', () => {
  const found = (fs.readdirSync(root, { recursive: true }) as string[]).filter((name) => name.endsWith('.css')).flatMap((name) =>
    [...fs.readFileSync(path.join(root, name), 'utf8').matchAll(/([^{};]*)\{([^{}]*)\}/g)]
      .filter(([, , rule]) => (/(?<![-\w])(?:height|width): 1px/.test(rule!) || /gradient\([^;]*(?<!-)\b1px no-repeat/.test(rule!)) && !HIDDEN.test(rule!) && !WIDE.test(rule!))
      .map(([, where]) => `${name}: ${where!.trim().split('\n').at(-1)}`))
  // The line under a tablet's tabs of a search stands inside its box, on a screen with two whole dots for a pixel.
  expect(found).toEqual(['styles/62-search-page.css: .search-tabs'])
})
