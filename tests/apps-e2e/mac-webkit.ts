// The message box's inset (item 41) in the Mac's own web view, the engine the Mac app draws with:
// the same scene and measure as tests/composer-inset.browser.test.ts (Chromium), run on the Mac in an
// offscreen WKWebView (mac/wkprobe.swift) against a throwaway hub on this computer. The hub is
// reached through an SSH forward to the Mac's own loopback; nothing is opened to the network.
// Pictures of each state in both themes go to --out. Exits 1 when a gap is not the same all round.
//
//   node --import tsx tests/apps-e2e/mac-webkit.ts --dist <built web app> --out <folder> [--host mac]

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { COMPOSER_INSETS, composerScene, even, type Insets } from '../composer-insets.ts'

const { values: args } = parseArgs({ options: { dist: { type: 'string' }, out: { type: 'string' }, host: { type: 'string', default: 'mac' } } })
if (!args.dist || !args.out) throw new Error('--dist <built web app> --out <folder> [--host mac]')
const host = args.host!
const out = path.resolve(args.out)
fs.mkdirSync(out, { recursive: true })
// Never a blocking call while the probe runs: the hub it loads from lives in this process.
const ssh = (command: string, input = '') =>
  new Promise<string>((resolve, reject) => {
    const child = spawn('ssh', [host, command], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`ssh ${host} exited ${code}: ${stdout.trim().slice(-400)} ${stderr.trim().slice(-400)}`))))
    child.stdin.end(input)
  })

// The probe, compiled on the Mac once per version of its source.
const source = fs.readFileSync(path.join(import.meta.dirname, 'mac/wkprobe.swift'))
const tag = crypto.createHash('sha256').update(source).digest('hex').slice(0, 12)
const dir = 'vocorum-staging.noindex/wkprobe'
const probe = `${dir}/wkprobe-${tag}`
await ssh(`mkdir -p ${dir} && { [ -x ${probe} ] || { cat > ${dir}/wkprobe.swift && swiftc -O ${dir}/wkprobe.swift -o ${probe}; }; }`, source.toString())

const scene = await composerScene(args.dist, { open: true })
const port = scene.hub.port
const forward = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-R', `127.0.0.1:${port}:127.0.0.1:${port}`, host], { stdio: 'ignore' })
await new Promise((r) => setTimeout(r, 3000))
if (forward.exitCode !== null) throw new Error('the SSH forward to the Mac did not start')

const textarea = `document.querySelector('.composer textarea')`
const type = (text: string) => `(() => { const t = ${textarea}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`
// A freshly signed-in page may take itself to the Overview once its sessions load (tests/helpers.ts visit).
const reach = (channel: string) => [
  { until: `${textarea} || location.hash === '#/overview'`, wait: 500 },
  { js: `location.hash === '#/overview' ? (location.hash = '#/c/${channel}', 'moved') : 'there'` },
  { until: textarea, wait: 800 },
]

type Step = { js?: string; wait?: number; shot?: string; until?: string }
async function probeRun(channel: string, steps: Step[]): Promise<unknown[]> {
  const url = `http://localhost:${port}/#/c/${channel}`
  const lines = (await ssh(`cd ${dir} && ./wkprobe-${tag} '${url}' 1440 900 --fake-mic`, JSON.stringify(steps))).trim().split('\n')
  return lines.filter(Boolean).map((l) => (JSON.parse(l) as { v: unknown }).v)
}

// The pictures come back over the same SSH (the Mac may have no file transfer service on).
const fetchShots = (theme: string) =>
  new Promise<void>((resolve, reject) => {
    const from = spawn('ssh', [host, `cd ${dir} && tar -cf - ${theme}-*.png`], { stdio: ['ignore', 'pipe', 'ignore'] })
    const to = spawn('tar', ['-xmf', '-', '-C', out], { stdio: ['pipe', 'ignore', 'inherit'] })
    from.stdout.pipe(to.stdin)
    to.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`the pictures did not come back (tar ${code})`))))
  })

const seen: Record<string, Insets> = {}
let failed = 0
try {
  for (const theme of ['vocorum', 'dark']) {
    const setTheme = { js: theme === 'vocorum' ? `(delete document.documentElement.dataset.theme, 'vocorum')` : `(document.documentElement.dataset.theme = 'dark')`, wait: 300 }
    const shot = (name: string) => `${theme}-${name}.png`
    const plain = await probeRun(scene.plain, [
      ...reach(scene.plain),
      setTheme,
      { shot: shot('empty'), js: COMPOSER_INSETS },
      { js: type('Next step'), wait: 300 },
      { shot: shot('text'), js: COMPOSER_INSETS },
      { js: type(''), wait: 300 },
      { js: `(document.querySelector('button[aria-label="Record a voice message"]').click(), true)` },
      { until: `document.querySelector('.recording-label')`, wait: 500 },
      { shot: shot('recording'), js: COMPOSER_INSETS },
    ])
    const busy = await probeRun(scene.busy, [
      ...reach(scene.busy),
      setTheme,
      { until: `document.querySelector('.composer .inline-ways')`, wait: 500 },
      { shot: shot('busy'), js: COMPOSER_INSETS },
      { js: type('Queue it'), wait: 300 },
      { shot: shot('busy-text'), js: COMPOSER_INSETS },
    ])
    const values = [...plain, ...busy].filter((v): v is Insets => typeof v === 'object' && v !== null && 'left' in v)
    const errors = [...plain, ...busy].filter((v) => typeof v === 'object' && v !== null && 'error' in v)
    if (errors.length) throw new Error(`the probe failed: ${JSON.stringify(errors)}`)
    ;['empty', 'text', 'recording', 'busy', 'busy with text'].forEach((state, i) => (seen[`${theme}, ${state}`] = values[i]!))
    await fetchShots(theme)
  }
} finally {
  forward.kill()
  await scene.stop()
}

for (const [state, g] of Object.entries(seen)) {
  const all = even(g)
  const ok = all.every((n) => n === all[0])
  if (!ok) failed = 1
  console.log(`${ok ? 'pass' : 'FAIL'}  ${state}: left ${g.left}, right ${g.right}, top ${g.firstTop}/${g.lastTop}, bottom ${g.firstBottom}/${g.lastBottom} (last: ${g.last})`)
}
fs.writeFileSync(path.join(out, 'insets.json'), JSON.stringify(seen, null, 2))
console.log(failed ? 'Mac web view: a gap is uneven' : 'Mac web view: every gap is the same all round')
process.exit(failed)
