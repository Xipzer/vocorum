// Bundles the hub (and the twin's TypeScript source) into dist/hub.mjs so
// the service runs on plain node: no tsx transpiler resident in memory.
// Its npm packages are in it too: looked up and read one by one, their files were half of the time a start took to load.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const twin = path.resolve(root, 'vendor/discord-digital-twin')

const options = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
  // The twin's packages too (prisma, libsql).
  nodePaths: [path.join(twin, 'node_modules')],
}
// What is not in the hub's own file, and why.
const beside = {
  name: 'beside',
  setup(b) {
    // Draws pages, of which the hub has none.
    b.onResolve({ filter: /^react-dom(\/|$)/ }, ({ path: name }) => ({ path: name, external: true }))
    // Machine code of their own, found beside their files, and loaded when something is first made of them: a voice, a database
    // some commands open (the hub's own are src/sqlite.ts).
    b.onResolve({ filter: /^(libsql|opusscript)$/ }, ({ path: name }) => ({ path: name, namespace: 'late' }))
    b.onLoad({ filter: /.*/, namespace: 'late' }, ({ path: name }) => ({
      contents: `import { createRequire } from 'node:module'
let real
const load = () => (real ??= ${name === 'libsql' ? "createRequire(createRequire(import.meta.url).resolve('@libsql/client'))" : 'createRequire(import.meta.url)'}('${name}'))
export default new Proxy(function () {}, { construct: (_, args) => new (load())(...args), get: (_, key) => load()[key] })`,
    }))
    // Prisma's compiler as the bytes it is, read once and let go: as a text of 4.6 MB it stayed in memory.
    b.onLoad({ filter: /query_compiler_fast_bg\.sqlite\.wasm-base64\.mjs$/ }, async ({ path: file }) => {
      fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(root, 'dist/query-compiler.wasm'), Buffer.from((await import(pathToFileURL(file).href)).wasm, 'base64'))
      return { contents: `import { readFile } from 'node:fs/promises'\nexport const wasm = () => readFile(new URL('./query-compiler.wasm', import.meta.url))` }
    })
  },
}
await build({
  ...options, plugins: [beside], entryPoints: [path.join(root, 'src/cli.ts')], outfile: path.join(root, 'dist/hub.mjs'), sourcemap: true,
  // For the packages that are CommonJS.
  banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" },
})
fs.copyFileSync(path.join(twin, 'src/schema.sql'), path.join(root, 'dist/schema.sql'))
// What Talk is made of: after an update a running one begins anew only where this is another (talk-run.ts). By its own words
// alone: a package that is another version is none of them.
const packages = { name: 'packages', setup: (b) => b.onResolve({ filter: /^[^./]/ }, ({ path: name }) => (name.startsWith('discord-digital-twin') || path.isAbsolute(name) ? undefined : { path: name, external: true })) }
const { outputFiles } = await build({ ...options, plugins: [packages], entryPoints: [path.join(root, 'src/talk-run.ts')], minify: true, write: false })
const talk = crypto.createHash('sha256').update(outputFiles[0].contents)
const programs = path.join(root, 'src/talk-programs')
for (const file of fs.readdirSync(programs).sort()) talk.update(`\0${file}\0`).update(fs.readFileSync(path.join(programs, file)))
fs.writeFileSync(path.join(root, 'dist/talk-version'), `${talk.digest('hex')}\n`)
console.log('built dist/hub.mjs')
