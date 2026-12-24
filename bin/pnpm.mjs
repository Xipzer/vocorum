// How this machine runs pnpm: one on the PATH or beside node, corepack (Node shipped it up
// to version 24), or npx fetching the version package.json names. Plain JavaScript, because
// bin/vocorum.js needs it before any package is installed; src/updates.ts builds with it too.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// A PATH on which `pnpm` runs, for everything a build starts (package scripts call pnpm
// again by name), or null when this machine has no way to run it.
export function pnpmPath(root) {
  const win = process.platform === 'win32'
  Object.assign(process.env, downloads(root, process.execPath))
  const base = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`
  const runs = (cmd, args, PATH) => spawnSync([cmd, ...args, '--version'].join(' '), { cwd: root, shell: true, stdio: 'ignore', timeout: 300_000, env: { ...process.env, PATH, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } }).status === 0
  if (runs('pnpm', [], base)) return base
  const wanted = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).packageManager ?? 'pnpm'
  for (const via of [['corepack', 'pnpm'], ['npx', '--yes', wanted]]) {
    if (!runs(via[0], via.slice(1), base)) continue
    // A launcher called pnpm, first on the PATH. Inside node_modules: git ignores it.
    const dir = path.join(root, 'node_modules', '.cache', 'vocorum-bin')
    fs.mkdirSync(dir, { recursive: true })
    if (win) fs.writeFileSync(path.join(dir, 'pnpm.cmd'), `@${via.join(' ')} %*\r\n`)
    else fs.writeFileSync(path.join(dir, 'pnpm'), `#!/bin/sh\nexec ${via.join(' ')} "$@"\n`, { mode: 0o755 })
    return `${dir}${path.delimiter}${base}`
  }
  return null
}

/** On the install script's own Node.js all that pnpm fetches (290 MB) stays in that folder, which uninstall deletes. Packages
 *  that already came from another store keep it: pnpm refuses to mix two. */
export function downloads(root, node) {
  const own = /^(.*[\\/]\.?vocorum-node)[\\/]/.exec(node)?.[1]
  if (!own) return {}
  const store = path.join(own, 'pnpm-store')
  let from
  try { from = /^storeDir: *['"]?(.*?)['"]?$/m.exec(fs.readFileSync(path.join(root, 'node_modules', '.modules.yaml'), 'utf8'))?.[1] } catch {}
  return { COREPACK_HOME: path.join(own, 'corepack'), ...((!from || from.startsWith(store)) && { npm_config_store_dir: store }) }
}
