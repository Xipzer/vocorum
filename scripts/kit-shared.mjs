// Writes the picture viewer into the kit (v2 on): web/src/pinch.ts and web/src/kit-viewer.ts with
// their types taken out, as /kit/v<N>/pinch.js and /kit/v<N>/viewer.js, so pages zoom pictures with
// the same gestures as the app's own viewer. Run it after changing either file;
// tests/kit-viewer.browser.test.ts fails while they differ.
//   node scripts/kit-shared.mjs
import fs from 'node:fs'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const SOURCES = { 'pinch.js': 'web/src/pinch.ts', 'viewer.js': 'web/src/kit-viewer.ts' }
// Written into the newest version only. Every published version is served immutable and stays
// byte for byte as it was (web/workspace-kit/README.md, Versions); FROZEN pins the generated files
// of the older ones, so a change to pinch.ts or kit-viewer.ts can never rewrite them. A change that
// could alter how a page already published draws goes into a new version folder, added here.
// What pinch.ts imports is written into pinch.js itself: a device can hold kit files of different age, and an import that
// is not there stops the whole page.
const INSIDE = { "import { fingerSpeed } from './finger-speed.ts'\n": 'web/src/finger-speed.ts' }
export const KIT_VERSIONS = ['v3']
export const FROZEN = {
  'v2/pinch.js': '65b97ca4b5135e5b3133959d02d03710c996c9d45dab7e5e1e4887504c1ae6ff',
  'v2/viewer.js': 'c380d94d7533e73dd35f48c83e0edb3cfe3545dad8c68b81958cbc24651de2a9',
}

export function kitShared() {
  const out = {}
  for (const [name, from] of Object.entries(SOURCES)) {
    let source = fs.readFileSync(path.join(root, from), 'utf8')
    for (const [line, file] of Object.entries(INSIDE)) source = source.replace(line, () => fs.readFileSync(path.join(root, file), 'utf8').replace(/^export /gm, ''))
    const js = stripTypeScriptTypes(source, { mode: 'strip' }).replace("from './pinch.ts'", "from './pinch.js'")
    const text = `// Generated from ${from} by scripts/kit-shared.mjs. Do not edit.\n${js.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n')}`
    for (const v of KIT_VERSIONS) out[path.join(root, 'web/workspace-kit', v, name)] = text
  }
  return out
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [file, text] of Object.entries(kitShared())) {
    fs.writeFileSync(file, text)
    console.log(`wrote ${path.relative(root, file)}`)
  }
}
