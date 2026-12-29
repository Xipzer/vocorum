// The Mac app on a Mac reached over SSH, beside the person's own: in a folder of its own, with its own profile, asked
// through the files of e2e.rs (a debug build). The hubs' ports are forwarded to the Mac's own loopback.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import readline from 'node:readline'

const host = process.env['VOCORUM_E2E_MAC'] ?? 'mac'
const T = '$HOME/vocorum-staging.noindex/probes/homes'
const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']
const bash = (script: string) => `/bin/bash -c '${`T=${T}; ${script}`.replaceAll("'", `'\\''`)}'`
const ssh = (script: string, input?: string) => execFileSync('ssh', [...options, host, bash(script)], { input, encoding: 'utf8' }).trim()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const RUNS = '[ -f "$T/pid" ] && kill -0 $(cat "$T/pid") 2>/dev/null'

const LISTED = `import CoreGraphics
let pid = Int(CommandLine.arguments[1])!
let all = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
print(all.filter { $0["kCGWindowOwnerPID"] as? Int == pid && $0["kCGWindowLayer"] as? Int == 0 }.count)
`

let forward: ChildProcess | null = null

/// `link` empty: started again on the profile that is there.
export async function launchMac({ app, link, ports }: { app: string; link: string; ports: number[] }) {
  if (link) {
    cleanMac()
    ssh('umask 077; mkdir -p "$T/data" "$T/door"; cat > "$T/link"', link)
    forward = spawn('ssh', [...options, '-o', 'ExitOnForwardFailure=yes', '-N', ...ports.flatMap((p) => ['-R', `127.0.0.1:${p}:127.0.0.1:${p}`]), host], { stdio: 'ignore' })
    await sleep(2500)
    if (forward.exitCode !== null) throw new Error('the SSH forward to the Mac did not start')
  }
  ssh(`cd "$T"; VOCORUM_DATA_DIR="$T/data" VOCORUM_NO_APPROVAL_KEY=1 VOCORUM_E2E_DOOR="$T/door" ${app}/Contents/MacOS/vocorum-app ${link ? '--pair "$(cat link)"' : ''} >> app.log 2>&1 < /dev/null & echo $! > "$T/pid"; sleep 1; rm -f "$T/link"; ${RUNS}`)
  // One connection for all that is asked: a line in, a line out.
  const door = spawn('ssh', [...options, host, bash('cd "$T/door" && while read -r n ask; do rm -f answer-*; echo "$ask" | base64 -D > new && mv new ask-$n.js; i=0; while [ ! -f answer-$n.json ] && [ $i -lt 160 ]; do sleep 0.05; i=$((i+1)); done; echo "$n $(base64 < answer-$n.json 2>/dev/null | tr -d "\\n")"; done')], { stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = new Map<number, (answer: string | null) => void>()
  readline.createInterface({ input: door.stdout! }).on('line', (line) => {
    const [n, answer] = line.split(' ')
    waiting.get(Number(n))?.(answer ? Buffer.from(answer, 'base64').toString('utf8') : null)
  })
  return {
    ask: (n: number, script: string) => new Promise<string | null>((resolve) => {
      waiting.set(n, resolve)
      door.stdin!.write(`${n} ${Buffer.from(script).toString('base64')}\n`)
    }),
    sh: (script: string) => ssh(`cd "$T/data"; ${script}`),
    log: () => ssh('tail -40 "$T/app.log"'),
    /** How many of its windows macOS says are on the screen. */
    listed: (): number | 'locked' => {
      if (/ScreenIsLocked<\/key><true/.test(ssh('ioreg -n Root -d1 -a | tr -d "\\n\\t"'))) return 'locked'
      return Number(ssh('[ -x "$T/listed" ] || { cat > "$T/listed.swift"; xcrun swiftc -suppress-warnings -o "$T/listed" "$T/listed.swift"; }; "$T/listed" $(cat "$T/pid")', LISTED))
    },
    async stop() {
      door.kill()
      ssh(`${RUNS} && kill $(cat "$T/pid"); for i in 1 2 3 4 5 6 7 8 9 10; do ${RUNS} || break; sleep 0.3; done; ${RUNS} && kill -9 $(cat "$T/pid"); rm -f "$T/pid" "$T"/door/*; true`)
    },
  }
}

export function cleanMac() {
  forward?.kill()
  forward = null
  ssh(`${RUNS} && kill -9 $(cat "$T/pid"); ${process.env['VOCORUM_E2E_KEEP'] ? 'cp "$T/app.log" "$T.log" 2>/dev/null; ' : ''}rm -rf "$T"; true`)
}
