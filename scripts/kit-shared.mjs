// Writes the picture viewer into the kit (v2 on): web/src/pinch.ts and web/src/kit-viewer.ts with
// their types taken out, as /kit/v<N>/pinch.js and /kit/v<N>/viewer.js, so pages zoom pictures with
// the same gestures as the app's own viewer. Run it after changing either file;
// tests/kit-shared.test.ts fails while they differ.
//   node scripts/kit-shared.mjs
import fs from 'node:fs'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const SOURCES = { 'pinch.js': 'web/src/pinch.ts', 'viewer.js': 'web/src/kit-viewer.ts' }
// v2 on: v1 is served immutable and stays as it was (web/workspace-kit/README.md, Versions).
export const KIT_VERSIONS = ['v2', 'v3']

export function kitShared() {
  const out = {}
  for (const [name, from] of Object.entries(SOURCES)) {
    const source = fs.readFileSync(path.join(root, from), 'utf8')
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
