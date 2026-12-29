// What the page sends to the hub goes through the app in the desktop, iPhone and iPad apps, and the app drops every
// header it does not know (protocol.rs). A dropped one fails without a word: files in parts did when they first came,
// and each start of an app read the whole state again.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const rust = read('apps/desktop/src-tauri/src/protocol.rs')
const list = (name: string) => [...new RegExp(`const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`).exec(rust)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
const own = /const OWN: &str = "([^"]+)"/.exec(rust)![1]!
const passes = (name: string) => name !== own && (list('FORWARD').includes(name) || list('FORWARD_FAMILIES').some((family) => name.startsWith(family)))

test('the app hands on every header the page sends', () => {
  const root = new URL('../web/src/', import.meta.url).pathname
  const named = new Map<string, string>()
  for (const file of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue
    // A header read from an answer (`.get('x-name')`) is not sent.
    // Those beside bytes for a command of the app itself (invokeBytes) never go to the hub, nor those of an
    // answer the page makes itself, for its own cache.
    for (const [, before, name] of fs.readFileSync(path.join(root, file), 'utf8').replaceAll(/\b(?:invokeBytes|new Response)\([^\n]*/g, '').matchAll(/(\.get\()?['"`](x-[a-z0-9-]+)['"`]/g)) if (!before) named.set(name!, file)
  }
  expect([...named.keys()]).toEqual(expect.arrayContaining(['x-filename', 'x-upload-key', 'x-size', 'x-vocorum-state', 'x-vocorum-input', 'x-queue-revision']))
  expect([...named].filter(([name]) => !passes(name))).toEqual([])
})

test('the app hands back every header the page reads', () => {
  const root = new URL('../web/src/', import.meta.url).pathname, given = [...rust.match(/^const RETURN: [^;]*;[^\]]*\] = \[[^;]*\];/m)![0].matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
  const read = new Set(fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) => [...fs.readFileSync(path.join(root, file), 'utf8').matchAll(/headers\.get\('([a-z-]+)'\)/g)].map((m) => m[1]!)))
  expect([...read]).toEqual(expect.arrayContaining(['etag', 'content-type']))
  // Said by the app itself, and by the page's own cache of what was shared to it.
  expect([...read].filter((name) => !given.includes(name) && ![own, 'x-vocorum-why', 'x-name'].includes(name))).toEqual([])
})

test('nothing that says who he is goes from the page through the app', () => {
  expect(['cookie', 'authorization', 'tailscale-user-login', 'x-forwarded-for', own].filter(passes)).toEqual([])
})
