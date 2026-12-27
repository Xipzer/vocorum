// Nothing is stuck to a foot (`position: sticky` with a `bottom`). WebKit measures a stuck foot in the size
// it is drawn at, so in a card that steps back under another (layers.ts) it stood 56pt too high, and
// jumped as the card came forward. A bar at a card's foot is the sheet's own (Sheet.tsx `foot`); one in
// something that is never scaled says so here.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const src = path.resolve(import.meta.dirname, '../web/src')
const NEVER_SCALED: Record<string, string> = {
  'first/first.css: .first[data-page] .first-foot': 'a page that is the window: nothing it steps back under',
}

test('no bar is stuck to the foot of something that can be scaled', () => {
  const stuck = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')).flatMap((file) =>
    [...fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /position:\s*sticky/.test(body!) && /(^|[\s;])(bottom|inset|inset-block|inset-block-end):/.test(body!))
      .map(([, selector]) => `${file}: ${selector!.trim()}`))
  expect(stuck.filter((s) => !(s in NEVER_SCALED))).toEqual([])
})
