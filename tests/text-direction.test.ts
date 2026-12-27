// The app is English, the names and words in it are anybody's: the marks over a Thai, an Arabic or a Vietnamese letter stand higher
// than a line of Latin, and others hang lower. Two rules keep them whole, wherever they stand:
// - a line is cut at its end alone: `overflow: clip visible`, never `hidden`, which takes the marks above and below it too;
// - a box cut after some lines gives the marks over its first one their room (--marks).
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const files = fs.readdirSync(dir, { recursive: true }).map(String).sort()
/** Every innermost block of the stylesheets, also one nested in a rule. */
const rules = files.filter((f) => f.endsWith('.css')).flatMap((file) => [...fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{};]*)\{([^{}]*)/g)].map((m) => {
  const says = new Map(m[2]!.split(';').flatMap((one) => { const at = one.indexOf(':'); return at < 0 ? [] : [[one.slice(0, at).trim(), one.slice(at + 1).trim()] as const] }))
  return { name: `${file}: ${m[1]!.trim().replace(/\s+/g, ' ')}`, selector: m[1]!.trim(), says }
}))
const ellipsis = rules.filter((r) => r.says.get('text-overflow') === 'ellipsis')
const clamped = rules.filter((r) => /^\d+$/.test(r.says.get('-webkit-line-clamp') ?? ''))

test('one line is cut at its end and nowhere else', () => {
  // What is typed or shown in a field scrolls in it.
  const cut = ellipsis.filter((r) => !/(input|textarea)(::placeholder)?$/.test(r.selector))
  expect(cut.length).toBeGreaterThan(150)
  expect(cut.filter((r) => !/^clip/.test(r.says.get('overflow') ?? r.says.get('overflow-x') ?? '')).map((r) => r.name)).toEqual([])
})

/** The app's own words, in plain letters. */
const OWN_LINES = ['composer.css: .upload-error > span', 'composer.css: .upload-error > .upload-reason', 'resume.css: .resume-error-text', 'resume.css: .resume-wait-error .resume-error-text']
test('a box cut after some lines leaves room for the marks over the first', () => {
  const bare = clamped.filter((r) => !/var\(--marks\)/.test(r.says.get('padding-top') ?? '') && !/^\d/.test(r.says.get('padding-top') ?? '') && r.says.size > 1).map((r) => r.name)
  expect(bare.filter((name) => !OWN_LINES.includes(name) && !/\.search-panel \.snippet$/.test(name))).toEqual([])
})
