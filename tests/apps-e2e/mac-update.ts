// The Mac app updates itself, on a Mac reached over SSH: an older release, signed anew with the hardened
// runtime as max/scripts/build-apps.sh signs it, runs beside the person's own app in a folder of its own,
// finds the newer release on a throwaway hub, installs it and starts again.
//
//   node --import tsx tests/apps-e2e/mac-update.ts --from <older Vocorum_…app.tar.gz> --release <dir> [--host mac] [--as-is]
//
// --as-is: the older release keeps its own signature.
// Both are builds as the hub serves them, with the publisher's signature on the newer one. The hub's ports
// are forwarded to the Mac's loopback. Everything lies in one folder there and goes at the end.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { throwawayHub } from './hub.ts'

const { values: args } = parseArgs({ options: { from: { type: 'string' }, release: { type: 'string' }, host: { type: 'string', default: 'mac' }, 'as-is': { type: 'boolean' } } })
if (!args.from || !args.release) throw new Error('--from <older app.tar.gz> --release <dir>')
const release = JSON.parse(fs.readFileSync(path.join(args.release, 'release.json'), 'utf8')) as { version: string }
const T = '$HOME/vocorum-staging.noindex/probes/mac-update'
const ssh = (script: string, input?: Buffer | string) =>
  execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', args.host!, `/bin/bash -c '${`T=${T}; ${script}`.replaceAll("'", `'\\''`)}'`], { input, encoding: 'utf8', maxBuffer: 1 << 26 }).trim()
const version = () => ssh('/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$T/Vocorum.app/Contents/Info.plist" 2>/dev/null || true')
const pids = () => ssh('pgrep -f "^$T/Vocorum.app/Contents/MacOS/vocorum-app" || true').split('\n').filter(Boolean)
const connected = (pid: string, port: number) => ssh(`/usr/sbin/lsof -nP -a -p ${pid} -iTCP:${port} -sTCP:ESTABLISHED 2>/dev/null | tail -n +2 | wc -l`).trim() !== '0'
async function until<T>(what: string, fn: () => T | Promise<T>, ms: number): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 1000))) {
    const got = await fn()
    if (got) return got as NonNullable<T>
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`)
  }
}

const hub = await throwawayHub()
const { port, httpPort } = hub.hub.privateListener!
const forward = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-R', `${port}:127.0.0.1:${port}`, '-R', `${httpPort}:127.0.0.1:${httpPort}`, args.host!], { stdio: 'ignore' })
let failed = true
// The version the app itself tells the hub.
const says = async () => [...(await hub.hub.store.deviceApps()).values()].at(-1)?.version
try {
  ssh('rm -rf "$T"; mkdir -p "$T/data"; chmod 700 "$T"; tar xzf - -C "$T"', fs.readFileSync(args.from))
  const before = version()
  if (!args['as-is']) ssh('cd "$T"; codesign -d --entitlements e.plist --xml Vocorum.app 2>/dev/null; codesign -f --deep --options runtime -s - --entitlements e.plist Vocorum.app 2>/dev/null')
  const hardened = ssh('codesign -dv "$T/Vocorum.app" 2>&1 | grep -c "flags=.*runtime" || true') === '1'
  if (!args['as-is'] && !hardened) throw new Error('the older app is not hardened')
  hub.publish(args.release)
  // The link goes in by a file: arguments of ssh are seen by others.
  ssh('umask 077; cat > "$T/link"', await hub.pairLink('Mac update test'))
  ssh('cd "$T"; VOCORUM_DATA_DIR="$T/data" VOCORUM_UPDATE_AUTO=1 "$T/Vocorum.app/Contents/MacOS/vocorum-app" --pair "$(cat link)" > app.log 2>&1 < /dev/null & sleep 1; rm -f "$T/link"')
  const first = (await until('the older app to run', pids, 20_000))[0]!
  await until('the older app to connect', () => connected(first, port), 60_000)
  console.log(`${before}${hardened ? ', hardened,' : ''} runs and is connected`)
  await until(`version ${release.version} on the disk`, () => version() === release.version, 180_000)
  const second = await until('the new version to start', () => pids().find((p) => p !== first), 60_000)
  await until('the new version to connect by itself', () => connected(second, port), 60_000)
  await until('the hub to hear the new version', async () => (await says()) === release.version, 60_000)
  ssh('codesign --verify --deep --strict "$T/Vocorum.app"')
  console.log(`updated itself to ${release.version}, started again and told the hub so`)
  failed = false
} catch (error) {
  console.log(`FAIL  ${error instanceof Error ? error.message : String(error)}`)
  console.log(ssh('tail -15 "$T/app.log" "$T/data/config/shell.log" 2>/dev/null || true'))
} finally {
  ssh('pkill -f "^$T/Vocorum.app/Contents/MacOS/vocorum-app"; sleep 1; rm -rf "$T"; true')
  forward.kill()
  await hub.stop()
}
process.exit(failed ? 1 : 0)
