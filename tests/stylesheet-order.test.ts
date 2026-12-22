// A component's stylesheet comes after the base sheets in the built app (web/src/stylesheets.ts), so
// between two rules of equal weight on one element the component's wins. Needs `pnpm build:web`.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const assets = path.resolve(import.meta.dirname, '../web/dist/assets')
const built = fs.existsSync(assets) ? fs.readdirSync(assets).find((name) => /^index-.*\.css$/.test(name)) : undefined

test.skipIf(!built)('base sheets, then components', () => {
  const css = fs.readFileSync(path.join(assets, built!), 'utf8')
  const at = ['.ws-table-wrap{', '.queue-note'].map((rule) => css.indexOf(rule))
  expect(Math.min(...at)).toBeGreaterThan(0)
  expect(at).toEqual([...at].sort((a, b) => a - b))
})
