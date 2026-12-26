// Bundles the hub (and the twin's TypeScript source) into dist/hub.mjs so
// the service runs on plain node: no tsx transpiler resident in memory.
// npm dependencies stay external and load from node_modules.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const twin = path.resolve(root, 'vendor/discord-digital-twin')

const options = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
  plugins: [
    {
      name: 'external-packages',
      setup(b) {
        // Bundle the workspace twin (TypeScript source); every other package stays external.
        // Bare package names only: a Windows path (C:\\...) starts with a letter too.
        b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith('discord-digital-twin') || path.isAbsolute(args.path) ? undefined : { path: args.path, external: true }))
      },
    },
  ],
  // External packages resolve from the twin's node_modules too (prisma, libsql).
  nodePaths: [path.join(twin, 'node_modules')],
}
await build({ ...options, entryPoints: [path.join(root, 'src/cli.ts')], outfile: path.join(root, 'dist/hub.mjs'), sourcemap: true })
fs.copyFileSync(path.join(twin, 'src/schema.sql'), path.join(root, 'dist/schema.sql'))
// What Talk is made of: after an update a running one begins anew only where this is another (talk-run.ts).
const { outputFiles } = await build({ ...options, entryPoints: [path.join(root, 'src/talk-run.ts')], minify: true, write: false })
const talk = crypto.createHash('sha256').update(outputFiles[0].contents)
const beside = path.join(root, 'src/talk-programs')
for (const file of fs.readdirSync(beside).sort()) talk.update(`\0${file}\0`).update(fs.readFileSync(path.join(beside, file)))
fs.writeFileSync(path.join(root, 'dist/talk-version'), `${talk.digest('hex')}\n`)
console.log('built dist/hub.mjs')
