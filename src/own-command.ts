// The `vocorum` command, for the usual folder (~/.vocorum) only: a bare `vocorum` always means that one.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HubPaths } from './config.ts'
import { cmdPath, WINDOWS } from './platform.ts'
import { writeWhole } from './whole-file.ts'

const found = (cmd: string, args: string[]) => new Promise<string | undefined>((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 15_000 }, (error, stdout) => resolve(error ? undefined : stdout.trim().split('\n')[0]!.trim())))

export async function ownCommand(paths: HubPaths, repo: string): Promise<{ status: 'done' | 'already' | 'skipped'; detail: string; fix?: string }> {
  if (path.resolve(paths.root) !== path.join(os.homedir(), '.vocorum')) return { status: 'skipped', detail: `this hub is not in ~/.vocorum, so run it as: VOCORUM_DIR=${paths.root} ${process.execPath} ${path.join(repo, 'bin', 'vocorum.js')}` }
  const onPath = await (WINDOWS ? found('where.exe', ['vocorum']) : found('sh', ['-c', 'command -v vocorum']))
  if (onPath) return { status: 'already', detail: onPath }
  if (WINDOWS) {
    // WindowsApps is on every user's PATH; a .cmd there needs no administrator.
    const dir = path.join(process.env['LOCALAPPDATA'] ?? path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps')
    const shim = path.join(dir, 'vocorum.cmd')
    if (!fs.existsSync(dir)) return { status: 'skipped', detail: `run it as: node ${path.join(repo, 'bin', 'vocorum.js')}` }
    fs.writeFileSync(shim, `@"${cmdPath(process.execPath)}" "${cmdPath(path.join(repo, 'bin', 'vocorum.js'))}" %*\r\n`)
    return { status: 'done', detail: shim }
  }
  const dir = path.join(os.homedir(), '.local/bin')
  fs.mkdirSync(dir, { recursive: true })
  const link = path.join(dir, 'vocorum')
  // This Node by its path, as on Windows: one the install script fetched is on no PATH.
  // Ours to replace: an earlier one of these, or the symlink setup used to make.
  const ours = (() => {
    try {
      return fs.lstatSync(link).isSymbolicLink() ? fs.readlinkSync(link).endsWith('vocorum.js') : fs.readFileSync(link, 'utf8').includes('# Written by vocorum setup.')
    } catch {
      return true
    }
  })()
  if (ours) {
    fs.rmSync(link, { force: true })
    writeWhole(link, `#!/bin/sh\n# Written by vocorum setup.\nnode='${process.execPath.replaceAll("'", "'\\''")}'\n[ -x "$node" ] || node=node\nexec "$node" '${path.join(repo, 'bin/vocorum.js').replaceAll("'", "'\\''")}' "$@"\n`)
    fs.chmodSync(link, 0o755)
  }
  const inPath = (process.env['PATH'] ?? '').split(':').includes(dir)
  return { status: ours ? 'done' : 'skipped', detail: ours ? `${link}${inPath ? '' : ', not on your PATH'}` : `${link} is someone else's, left as it is`, ...(ours && !inPath && { fix: `add ${dir} to your PATH` }) }
}
