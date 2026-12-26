// A write that fails where nobody had words for it says what was not done (web/src/not-done.ts), never "That didn’t work."
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { failureText } from '../web/src/failure.ts'
import { NOT_DONE, notDone } from '../web/src/not-done.ts'

const web = path.resolve(import.meta.dirname, '../web/src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [])
// A path as it is written, with something in the place of each name in it.
const sample = (written: string) => written.replace(/\$\{[^{}]*\? '([^']*)' : '[^']*'\}/g, '$1').replace(/\$\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, 'x1').split('?')[0]!.replace(/\/$/, '/x1')

function writes() {
  const found: Array<{ method: string; at: string; where: string }> = []
  for (const file of files(web)) {
    const text = fs.readFileSync(file, 'utf8')
    for (const m of text.matchAll(/\b(call|repeated|attempted|sentOnce|post)(?:<[^()]*?>)?\(\s*(`\/client\/[^`]*`|'\/client\/[^']*')/g)) {
      const rest = text.slice(m.index + m[0].length).split('\n')[0]!, before = rest.split(/\b(?:call|repeated|attempted|sentOnce)(?:<|\()/)[0]!
      const methods = m[1] === 'attempted' || m[1] === 'post' ? ['POST'] : [...before.matchAll(/method: (?:\w+ \? )?'(\w+)'(?: : '(\w+)')?/g)].flatMap((x) => [x[1]!, x[2]]).filter((x): x is string => Boolean(x))
      for (const method of methods) if (method !== 'GET') found.push({ method, at: sample(m[2]!.slice(1, -1)), where: `${path.relative(web, file)}: ${method} ${m[2]}` })
    }
  }
  return found
}

test('every write of the app has its words, or is one it does for itself', () => {
  const all = writes()
  expect(all.length).toBeGreaterThan(110)
  const unnamed = all.filter(({ method, at }) => !NOT_DONE.some(([by, where]) => new RegExp(`^${by}$`).test(method) && where.test(at))).map((w) => w.where)
  expect(unnamed).toEqual([])
})

test('the words are one short sentence each', () => {
  for (const [, , words] of NOT_DONE) if (words !== null) expect(words, words).toMatch(/^[A-Z][^.!?/_{}]{4,50}\.$/)
})

test('they are said where the page has none, and not over what is his to read', () => {
  const failed = (status: number, message: string, what = notDone('PUT', '/client/channels/1/messages/2/reactions/x')) => Object.assign(new Error(message), { status, notDone: what })
  expect(failureText(failed(500, "ENOENT: no such file or directory, open '/srv/hub.db'"))).toBe('The reaction was not added.')
  expect(failureText(failed(500, 'x'), 'The thread was not created.')).toBe('The thread was not created.')
  expect(failureText(failed(404, 'Unknown Message'))).toBe('The reaction was not added. It is no longer there.')
  expect(failureText(failed(404, 'Unknown Message'), 'The thread was not renamed.')).toBe('The thread was not renamed. It is no longer there.')
  expect(failureText(failed(400, 'You can keep 500 bookmarks. Remove one to save another.'))).toBe('You can keep 500 bookmarks. Remove one to save another.')
  expect(notDone('POST', '/client/telemetry')).toBeUndefined()
})
