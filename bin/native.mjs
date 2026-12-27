// The database's part in machine code (libsql), which the hub, its agent and every command load. In Windows it is built on
// Microsoft's Visual C++ files, and a Windows from the shop has none. Without packages: it is asked before they can run.

import fs from 'node:fs'
import path from 'node:path'

/** The folders of it in `root` (as pnpm and as npm lay them) that stand without the file it asks for. None where Windows has
 *  its own, as most do: nothing is fetched there, and no start waits for a line that is down. */
export function bareNative(root, windows = process.env.SystemRoot) {
  if (windows && fs.existsSync(path.join(windows, 'System32', 'vcruntime140.dll'))) return []
  const modules = path.join(root, 'node_modules'), read = (dir) => { try { return fs.readdirSync(dir) } catch { return [] } }
  return [modules, ...read(path.join(modules, '.pnpm')).filter((n) => n.startsWith('@libsql+win32-')).map((n) => path.join(modules, '.pnpm', n, 'node_modules'))]
    .flatMap((dir) => read(path.join(dir, '@libsql')).filter((n) => n.startsWith('win32-')).map((n) => path.join(dir, '@libsql', n)))
    .filter((dir) => !fs.existsSync(path.join(dir, 'vcruntime140.dll')))
}
