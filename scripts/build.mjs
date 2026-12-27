// Bundles the hub (and the twin's TypeScript source) into dist/hub.mjs so
// the service runs on plain node: no tsx transpiler resident in memory.
// Its npm packages are in it too: looked up and read one by one, their files were half of the time a start took to load.

import crypto from 'node:crypto'
import fs from 'node:fs'
import { isBuiltin } from 'node:module'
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
// The folder of the package a file is in, and that package's name.
const packageOf = (file) => {
  const [dir, name] = /^.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(path.resolve(root, file)) ?? []
  return dir && { dir, name: name.replace('\\', '/') }
}
// Machine code, its own or in a part of it for each kind of computer: it looks for that beside its files, so from inside the
// hub's file it fails, and only once it is used.
const known = new Map()
const hasMachineCode = ({ dir }) => {
  if (!known.has(dir)) {
    const { os, cpu, gypfile, optionalDependencies = {} } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const kinds = Object.keys(optionalDependencies).some((name) => /(darwin|linux|win32)-(arm64|x64)/.test(name))
    known.set(dir, Boolean(os || cpu || gypfile || kinds) || fs.readdirSync(dir, { recursive: true }).some((file) => file.endsWith('.node')))
  }
  return known.get(dir)
}
// Where the program finds a package from a folder, as Node looks for it, but without NODE_PATH, which only this build may have.
const standsBeside = (folder, name) => {
  for (let at = folder; ; at = path.dirname(at)) {
    const dir = path.join(at, 'node_modules', name)
    if (fs.existsSync(dir)) return fs.realpathSync(dir)
    if (at === path.dirname(at)) return null
  }
}
// What is not in the hub's own file, and why.
const beside = {
  name: 'beside',
  setup(b) {
    // Draws pages, of which the hub has none.
    b.onResolve({ filter: /^react-dom(\/|$)/ }, ({ path: name }) => ({ path: name, external: true }))
    // What has machine code, and the voice codec, whose WebAssembly is a file beside its own: loaded from beside the program,
    // through the package that asks for it, when something is first made of it (the hub's own are src/sqlite.ts).
    b.onResolve({ filter: /^[^./]/ }, async ({ path: name, importer, resolveDir, kind, pluginData }) => {
      if (pluginData === 'asked' || path.isAbsolute(name) || isBuiltin(name)) return
      const found = await b.resolve(name, { importer, resolveDir, kind, pluginData: 'asked' }), own = found.path && packageOf(found.path)
      if (!own || (own.name !== 'opusscript' && !hasMachineCode(own))) return
      if (kind === 'require-call') return { errors: [{ text: `${own.name} has machine code and is asked for with require, which the hub's file cannot do later` }] }
      const by = packageOf(importer)?.name ?? ''
      const from = by ? standsBeside(path.join(root, 'dist'), by) : path.join(root, 'dist')
      if (!from || !standsBeside(from, own.name)) return { errors: [{ text: `${own.name} has machine code, and the program does not find it${by && ` through ${by}`}: give it to the package.json beside src` }] }
      return { path: `${by}>${name}`, namespace: 'late', pluginData: { by, name } }
    })
    b.onLoad({ filter: /.*/, namespace: 'late' }, ({ pluginData: { by, name } }) => ({
      contents: `import { createRequire } from 'node:module'
let real
const load = () => (real ??= ${by ? `createRequire(createRequire(import.meta.url).resolve('${by}'))` : 'createRequire(import.meta.url)'}('${name}'))
export default new Proxy(function () {}, { apply: (_, self, args) => load()(...args), construct: (_, args) => new (load())(...args), get: (_, key) => load()[key] })`,
    }))
    // Prisma's compiler as the bytes it is, read once and let go: as a text of 4.6 MB it stayed in memory.
    b.onLoad({ filter: /query_compiler_fast_bg\.sqlite\.wasm-base64\.mjs$/ }, async ({ path: file }) => {
      fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(root, 'dist/query-compiler.wasm'), Buffer.from((await import(pathToFileURL(file).href)).wasm, 'base64'))
      return { contents: `import { readFile } from 'node:fs/promises'\nexport const wasm = () => readFile(new URL('./query-compiler.wasm', import.meta.url))` }
    })
  },
}
const { metafile } = await build({
  ...options, metafile: true, plugins: [beside], entryPoints: [path.join(root, 'src/cli.ts')], outfile: path.join(root, 'dist/hub.mjs'), sourcemap: true,
  // For the packages that are CommonJS.
  banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" },
})
const inside = new Set(Object.keys(metafile.inputs).map(packageOf).filter((own) => own && hasMachineCode(own)).map(({ name }) => name))
if (inside.size) {
  fs.rmSync(path.join(root, 'dist/hub.mjs'))
  throw new Error(`In dist/hub.mjs, where its machine code is not found: ${[...inside].join(', ')}`)
}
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
