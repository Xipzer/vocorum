// Windows ends the hub with everything it started, and a detached process still counts as its child: an update from the
// app ended together with the hub it was to start again. One whose parent has gone does not.
const APART = `const [log, file, ...args] = process.argv.slice(1), out = require('fs').openSync(log, 'a')
const child = require('child_process').spawn(file, args, { detached: true, windowsHide: true, stdio: ['ignore', out, out] })
child.on('error', (error) => { console.error(error.message); process.exit(1) })
child.on('spawn', () => { child.unref(); console.log(child.pid) })`
export async function startApart(file: string, args: string[], log: string, env: NodeJS.ProcessEnv = process.env, cwd?: string): Promise<number> {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  return Number((await promisify(execFile)(process.execPath, ['-e', APART, log, file, ...args], { env, cwd, windowsHide: true, timeout: 30_000 })).stdout)
}
