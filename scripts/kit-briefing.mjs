// Writes web/workspace-kit/v2/briefing.js: src/briefing.ts with its types taken out, so the kit
// draws Briefings with the same model the hub and the app check them with. Run it after
// changing src/briefing.ts; tests/briefing.test.ts fails while the two differ.
//   node scripts/kit-briefing.mjs
import fs from 'node:fs'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
export const KIT_BRIEFING = path.join(root, 'web/workspace-kit/v2/briefing.js')

export function kitBriefing() {
  const source = fs.readFileSync(path.join(root, 'src/briefing.ts'), 'utf8')
  const js = stripTypeScriptTypes(source, { mode: 'strip' })
  // Blank lines where types were, collapsed; the file is served as it is written.
  return `// Generated from src/briefing.ts by scripts/kit-briefing.mjs. Do not edit.\n${js.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n')}`
}

if (import.meta.url === `file://${process.argv[1]}`) {
  fs.writeFileSync(KIT_BRIEFING, kitBriefing())
  console.log(`wrote ${path.relative(root, KIT_BRIEFING)}`)
}
