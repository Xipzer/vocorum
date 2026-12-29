// End-to-end test of a Vocorum app build against a throwaway hub: pairing,
// sending, receiving, a native notification, memory budgets, and (with --from)
// updating an older release to this one. Exits 1 when any check fails.
//
//   node --import tsx tests/apps-e2e/run.ts --platform linux|windows --release <dir> [--from <older AppImage|installer>] [--app <file>] [--report <file.json>] [--only main|update]
//
// On a Windows PC where the person has Vocorum installed, the release's built program
// (VOCORUM_E2E_EXE) runs beside it from the test folder, and installing, updating and
// the notification are reported as skipped: they would replace or speak as their app.
//
// --release is a folder as `apps/desktop/scripts/release.sh`
// writes it (release.json and the files). Linux needs tauri-driver and WebKitWebDriver
// (VOCORUM_E2E_WEBDRIVER); Windows runs from WSL with node on Windows.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { throwawayHub } from './hub.ts'
import { frameProbe, judgeProbe, publishProbe, type ProbeSeen } from './workspace-probe.ts'
import { frameSite, judgeSite, publishSite, type SiteSeen } from './site-probe.ts'
import type { AppRun } from './types.ts'

const { values: args } = parseArgs({
  options: {
    platform: { type: 'string' },
    release: { type: 'string' },
    app: { type: 'string' },
    from: { type: 'string' },
    report: { type: 'string' },
    only: { type: 'string' },
    'budget-open': { type: 'string' },
    'budget-background': { type: 'string' },
  },
})
const platform = args.platform
if (platform !== 'linux' && platform !== 'windows') throw new Error('--platform linux|windows')
if (!args.release) throw new Error('--release <dir>')
const release = JSON.parse(fs.readFileSync(path.join(args.release, 'release.json'), 'utf8')) as { version: string; files: Record<string, { update?: string; install?: string }> }
const key = platform === 'linux' ? 'linux-x86_64-appimage' : 'windows-x86_64'
const candidate = release.files[key]?.update ?? release.files[key]?.install
if (!candidate) throw new Error(`the release has no ${key} build`)
const app = args.app ?? path.join(args.release, candidate)
// Budgets: the system's own memory figure for the app and its webview, idle.
// Linux under WSL renders in software, so its budget is higher.
const budget = {
  open: Number(args['budget-open'] ?? (platform === 'windows' ? 140 : 450)),
  background: Number(args['budget-background'] ?? 70),
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, fn: () => Promise<T>, timeoutMs = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs
  let last: unknown
  for (;;) {
    try {
      const value = await fn()
      if (value) return value as NonNullable<T>
      last = undefined // A successful poll supersedes an earlier connection error during startup.
    } catch (e) {
      last = e
    }
    if (Date.now() > deadline) throw new Error(`${what}: timed out${last ? ` (${last instanceof Error ? last.message : String(last)})` : ''}`)
    await sleep(500)
  }
}

type Result = { check: string; ok: boolean; skipped?: true; ms: number; detail: string }
const results: Result[] = []
// A reading over its budget names the processes that held the memory, so one high run explains itself.
function largest(m: { byProcess?: { name: string; memoryMB: number }[] }) {
  const top = [...(m.byProcess ?? [])].sort((a, b) => b.memoryMB - a.memoryMB).slice(0, 6)
  return top.length ? ` (${m.byProcess!.length} processes: ${top.map((p) => `${p.name} ${p.memoryMB}`).join(', ')})` : ''
}

function skip(name: string, why: string) {
  results.push({ check: name, ok: true, skipped: true, ms: 0, detail: why })
  console.log(`skip  ${name}: ${why}`)
}
async function check(name: string, fn: () => Promise<string | void>) {
  const started = Date.now()
  try {
    const detail = (await fn()) ?? ''
    results.push({ check: name, ok: true, ms: Date.now() - started, detail })
  } catch (e) {
    results.push({ check: name, ok: false, ms: Date.now() - started, detail: e instanceof Error ? e.message : String(e) })
  }
  const r = results.at(-1)!
  console.log(`${r.ok ? 'pass' : 'FAIL'}  ${name}${r.detail ? `: ${r.detail}` : ''}`)
  return r.ok
}

const hub = await throwawayHub()
const win = platform === 'windows' ? await import('./windows.ts') : null
const linux = platform === 'linux' ? await import('./linux.ts') : null
const channel = hub.demo.kimaki
const tag = Date.now().toString(36)
let run: AppRun | null = null

const beside = "the person's own Vocorum is installed on this PC"
// Before the try: a refusal must not reach the cleanup.
if (win) win.prepareWindows()

try {
  if (win?.occupied) skip('installs', beside)
  else if (win) await check('installs', async () => `version ${win.installWindows(app)}`)
  const link = await hub.pairLink(`e2e ${platform}`)
  if (win) await win.waitForEnrolment(link, hub.hub.privateListener!.files.cert)
  const paired = args.only !== 'update' && await check('pairs and signs in', async () => {
    run = linux ? await linux.launchLinux({ app, link }) : await win!.launchWindows({ link })
    await until('the channel list', () => run!.eval<boolean>(`Boolean(document.querySelector('.sidebar .channel'))`), 90_000)
  })
  if (paired && run) {
    const page: AppRun = run
    // At each start, and beside the page: a fault there ended 0.2.100 a second after it had opened.
    if (win) await check('his icon is on the shortcut that starts the app, and the app goes on', async () => {
      await until('the icon', async () => /taskbar-[^\\]+\.ico/.test(win.shortcutIcon(page.profile!)), 20_000)
      if (!await page.eval<boolean>(`Boolean(document.querySelector('.sidebar'))`)) throw new Error('the page is gone')
      return path.win32.basename(win.shortcutIcon(page.profile!))
    })
    await page.eval(`location.hash = '#/c/${channel.id}'`)
    await check('sends a message', async () => {
      const text = `e2e sent ${tag}`
      // Until the new chat is drawn, the box on screen is the last chat's, and what is sent from it goes there.
      await until('the message box', () => page.eval<boolean>(`document.querySelector('.chat .composer textarea')?.placeholder === ${JSON.stringify(`Message #${channel.name}`)}`))
      await page.eval(`(() => {
        const box = document.querySelector('.chat .composer textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(text)})
        box.dispatchEvent(new Event('input', { bubbles: true }))
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
      })()`)
      await until('the hub to get it', async () => (await channel.messages.fetch({ limit: 10 })).some((m) => m.content === text))
    })
    await check('receives a message', async () => {
      const text = `e2e received ${tag}`
      await channel.send(text)
      await until('the message on screen', () => page.eval<boolean>(`document.querySelector('.messages')?.innerText.includes(${JSON.stringify(text)}) ?? false`))
      // An event over 8 KB reaches the page by another path inside the app.
      const long = `e2e long ${tag}`
      await channel.send({ content: long, embeds: [{ description: 'é'.repeat(4000) }] })
      await until('the long message on screen', () => page.eval<boolean>(`document.querySelector('.messages')?.innerText.includes(${JSON.stringify(long)}) ?? false`))
    })
    // The app hands on the page's own words to the hub (protocol.rs `passes`); one it drops fails without a word.
    await check('the hub gets what the page asks with', async () => {
      await page.eval(`(async () => {
        const state = async (since) => { const text = await (await fetch('/client/state', { headers: { 'x-vocorum-state': since } })).text(); return { size: text.length, checkpoint: JSON.parse(text).checkpoint } }
        const whole = await state('v2'), later = await state(whole.checkpoint?.id ?? 'v2')
        const parts = await fetch('/client/uploads/parts', { method: 'POST', headers: { 'x-upload-key': 'ab'.repeat(32), 'x-size': '300000', 'x-filename': 'a.bin' } })
        const other = await fetch('/client/read-state', { method: 'POST', headers: { 'x-vocorum-input': 'somebody else', 'content-type': 'application/json' }, body: '{}' })
        window.__asked = { whole: whole.size, later: later.size, kept: Boolean(whole.checkpoint) && later.checkpoint?.base === whole.checkpoint.id, parts: parts.status, other: other.status }
      })().catch((e) => { window.__asked = { error: String(e) } }), 1`)
      const seen = await until('the answers', () => page.eval<{ whole: number; later: number; kept: boolean; parts: number; other: number; error?: string }>('window.__asked'))
      if (!seen.kept || seen.later >= seen.whole || seen.parts !== 200 || seen.other !== 409) throw new Error(JSON.stringify(seen))
      return `a state asked again is ${seen.later} of ${seen.whole} characters`
    })
    // The hub ends an app's session after 12 h, and may at any time. The update check goes out by the
    // updater's own request, which does not repeat one the hub answers 401: before the app proved its
    // token first, a check right after the end failed and waited for the next hour.
    await check('an ended session: the update check signs in again', async () => {
      const live = () => hub.hub.events.connections().filter((c) => c.kind === 'app')
      const old = new Set(live().map((c) => c.session?.token))
      await hub.hub.store.db.execute("DELETE FROM sessions WHERE kind = 'bearer'")
      const answer = await page.eval<string>(`window.__TAURI_INTERNALS__.invoke('check_app_update').then(() => 'checked', (e) => String(e))`)
      if (answer !== 'checked') throw new Error(answer)
      // The live connection is still the ended session's, which gets no alerts: the hub closes it at its
      // next look (every half minute, so perhaps already), and the app is back with its new session.
      await hub.hub.events.endExpired()
      await until('the app on its new session', async () => live().some((c) => c.session && !old.has(c.session.token))).catch((e) => {
        throw new Error(`${(e as Error).message}; its connections: ${live().map((c) => (old.has(c.session?.token) ? 'the ended session' : 'no session')).join(', ') || 'none'}`)
      })
    })
    if (win?.occupied) skip('shows a native notification', beside)
    else await check('shows a native notification', async () => {
      // Hide through the page: its delayed focus report after navigation can overwrite a
      // direct set_focus call. Wait for the hub to see this app hidden, not disconnected.
      await page.eval(`(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
      })()`)
      try {
        await until('the app in the background', async () =>
          hub.hub.events.connections().some((c) => c.kind === 'app' && c.userId === hub.ownerId && c.channelId === channel.id && !c.visible) &&
          hub.hub.presence.visibleDevices(hub.ownerId).size === 0)
        const text = `e2e alert ${tag}`
        await channel.send(`<@${hub.ownerId}> ${text}`)
        await until('the notification', () => page.notified(text), 20_000).catch((e) => {
          const apps = hub.hub.events.connections().filter((c) => c.kind === 'app')
          throw new Error(`${(e as Error).message}; the app is ${apps.map((c) => (c.visible ? 'in front' : 'at the back') + (c.channelId === channel.id ? ', in the chat' : ', elsewhere')).join(' and ') || 'not connected'}`)
        })
        // A second one stands beside it (the hub lets a chat buzz again after 3 s).
        await sleep(3500)
        await channel.send(`<@${hub.ownerId}> ${text}, the second`)
        await until('the second notification', () => page.notified(`${text}, the second`), 20_000)
        if (!(await page.notified(`${text}<`)) && platform === 'windows') throw new Error('the second alert took the place of the first')
      } finally {
        await page.eval(`(() => {
          delete document.visibilityState
          document.dispatchEvent(new Event('visibilitychange'))
        })()`)
      }
    })
    await check(`memory with the window open stays under ${budget.open} MB`, async () => {
      await page.eval(`location.hash = '#/c/${channel.id}'`)
      await sleep(15_000)
      const m = await page.measure(30)
      if (m.memoryMB > budget.open) throw new Error(`${m.memoryMB} MB, ${m.cpuPercent}% CPU${largest(m)}`)
      return `${m.memoryMB} MB, ${m.cpuPercent}% CPU`
    })
    if (win) {
      await check(`memory minimised stays under ${budget.background} MB`, async () => {
        await page.eval(`window.__TAURI_INTERNALS__.invoke('window_control', { action: 'minimize' })`)
        await sleep(40_000)
        const m = await page.measure(20)
        if (m.memoryMB > budget.background) throw new Error(`${m.memoryMB} MB${largest(m)}`)
        return `${m.memoryMB} MB`
      })
    }
    // After the memory checks too: a page that has played a sound holds about 13 MB more.
    // Neither needs a microphone or a speaker, only the engine's own sound parts (the Linux app once shipped with none).
    await check('reads a sound file', () => page.eval<string>(`(async () => {
      const rate = 8000, n = rate, b = new DataView(new ArrayBuffer(44 + n * 2)), text = (at, s) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)))
      text(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true)
      b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); text(36, 'data'); b.setUint32(40, n * 2, true)
      for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.sin(i / 3) * 8000, true)
      const audio = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })))
      await new Promise((ok, no) => { audio.oncanplay = ok; audio.onerror = () => no(new Error('error ' + audio.error?.code)); setTimeout(() => no(new Error('nothing in 10 s')), 10000); audio.load() })
      if (Math.abs(audio.duration - 1) > 0.1) throw new Error('its length is ' + audio.duration)
      return audio.duration.toFixed(2) + ' s'
    })()`))
    if (linux) await check('records a sound', () => page.eval<string>(`(async () => {
      const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), tone = ctx.createOscillator()
      tone.connect(out); tone.start(); await ctx.resume()
      const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) // as recorder.ts chooses
      if (!type) throw new Error('no kind of recording')
      const rec = new MediaRecorder(out.stream, { mimeType: type }), parts = []
      rec.ondataavailable = (e) => parts.push(e.data)
      rec.start(); await new Promise((r) => setTimeout(r, 2000))
      await new Promise((ok) => { rec.onstop = ok; rec.stop() })
      const size = new Blob(parts).size
      if (size < 2000) throw new Error('only ' + size + ' bytes of ' + rec.mimeType)
      return size + ' bytes of ' + rec.mimeType
    })()`))
    // The player's own buffer lost its place in any video over 2 MB after a jump (web/src/linux-media.ts).
    // VP8 and Opus: no build of the app is without them. `-b:v` with noise makes 5 s about 5 MB.
    if (linux) await check('a video goes on after a jump, there and back', async () => {
      const file = path.join(run!.dir, `jump ${tag}.webm`)
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=8,noise=alls=40:allf=t', '-f', 'lavfi', '-i', 'sine=440:d=8', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '8M', '-g', '60', '-c:a', 'libopus', file])
      if (fs.statSync(file).size < 3 << 20) throw new Error('the film is too small to show it')
      await channel.send({ content: `e2e film ${tag}`, files: [file] })
      await until('the film in the chat', () => page.eval<boolean>(`Boolean(document.querySelector('.messages .video-attachment video'))`))
      const went = await page.eval<number[]>(`(async () => {
        const film = [...document.querySelectorAll('.messages .video-attachment video')].at(-1), wait = (ms) => new Promise((r) => setTimeout(r, ms)), went = []
        film.muted = true; await film.play()
        for (const to of [5, 0.1, 3]) { film.currentTime = to; await wait(2500); went.push(film.currentTime - to) }
        film.pause(); return went
      })()`)
      if (went.some((s) => s < 0.5 || s > 3)) throw new Error(`2.5 s after a jump to 5, 0.1 and 3 s it had gone on ${went.map((s) => s.toFixed(1)).join(', ')} s`)
    })
    // After the memory checks: 40 MB pass through the page here.
    await check('sends a 40 MB file to the hub in pieces', async () => {
      const result = await page.eval<{ status: number; body: string; kept: boolean }>(`(async () => {
        const info = await fetch('/app/info').then((r) => r.json())
        if (!(info.features ?? []).includes('upload-pieces')) return { status: 0, body: 'this app does not say it takes pieces', kept: false }
        const begin = await fetch('/app/upload', { method: 'POST', headers: { 'content-type': 'video/mp4', 'x-filename': encodeURIComponent('app test ${tag}.mp4') } }).then((r) => r.json())
        if (!begin.id) return { status: 0, body: 'not begun: ' + JSON.stringify(begin), kept: false }
        const piece = new Uint8Array(8 * 1024 * 1024)
        for (let n = 0; n < 5; n++) {
          piece[0] = n + 1
          const r = await fetch('/app/upload/' + begin.id, { method: 'PUT', body: piece.buffer.slice(0) })
          if (r.status !== 204) return { status: r.status, body: await r.text(), kept: false }
        }
        const done = await fetch('/app/upload/' + begin.id + '/done', { method: 'POST' })
        const body = await done.text()
        if (!done.ok) return { status: done.status, body, kept: false }
        // The last piece's first byte, read back from the hub.
        const back = await fetch(JSON.parse(body).url, { headers: { range: 'bytes=' + 4 * 8 * 1024 * 1024 + '-' + 4 * 8 * 1024 * 1024 } })
        return { status: done.status, body, kept: new Uint8Array(await back.arrayBuffer())[0] === 5 }
      })()`)
      if (result.status !== 200) throw new Error(`the hub answered ${result.status}: ${result.body.slice(0, 200)}`)
      const file = JSON.parse(result.body) as { size: number; filename: string }
      if (file.size !== 40 * 1024 * 1024 || file.filename !== `app test ${tag}.mp4` || !result.kept) throw new Error(`stored ${file.size} bytes as ${file.filename}, last piece ${result.kept ? 'right' : 'wrong'}`)
    })
    await check("an agent's Workspace page loads in a frame and cannot use the app", async () => {
      // The page tries to switch "Update automatically" off (workspace-probe.ts).
      const page_url = await publishProbe(hub, 'auto_update', { enabled: false })
      const seen = await page.eval<ProbeSeen & { still: boolean }>(`(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke
        await invoke('auto_update', { enabled: true })
        const seen = await ${frameProbe(page_url)}
        return { ...seen, still: await invoke('auto_update') }
      })()`)
      return judgeProbe(seen, seen.still ? null : 'switched "Update automatically" off', Boolean(win))
    })
    await check("an agent's running web app shows in a frame of its own, socket included", async () => {
      const site = await publishSite(hub)
      try {
        return judgeSite({ ...(await page.eval<SiteSeen>(frameSite(site.url))), relayed: site.relayed })
      } finally {
        site.stop()
      }
    })
    // After the memory checks: a call leaves the webview's audio process running.
    // WebKitGTK under WSL has no audio device, and opening the microphone hangs its page there.
    if (linux) skip('joins a voice channel (the app holds the voice socket)', 'no audio device in the Linux test (WSL)')
    else await check('joins a voice channel (the app holds the voice socket)', async () => {
      const room = await channel.guild.channels.create({ name: `e2e voice ${tag}`, type: 2 })
      const inRoom = () => hub.hub.twin.voiceStates().some((v) => v.channel_id === room.id && v.user_id === hub.ownerId)
      await page.eval(`location.hash = '#/c/${room.id}'`)
      await until('the Join Voice button', () => page.eval<boolean>(`Boolean(document.querySelector('.voice-join'))`))
      await page.eval(`document.querySelector('.voice-join').click()`)
      await until('the hub to see him in the call', async () => inRoom())
      await page.eval(`document.querySelector('[aria-label="Leave voice"]').click()`)
      await until('the hub to see him leave', async () => !inRoom())
      await page.eval(`location.hash = '#/c/${channel.id}'`)
    })
    // Last: the browser it opens can count as the app's own process in the memory checks.
    if (win) await check('a click on a link opens it in the browser', async () => {
      // A page only the browser will ask for: the click must leave the app.
      const asked: string[] = []
      const probe = http.createServer((req, res) => (asked.push(req.url ?? ''), res.end('Vocorum app test: you can close this tab.')))
      await new Promise<void>((resolve) => probe.listen(0, '0.0.0.0', resolve))
      try {
        const url = `http://127.0.0.1:${(probe.address() as AddressInfo).port}/link-${tag}`
        await page.eval(`(() => { const a = Object.assign(document.createElement('a'), { href: ${JSON.stringify(url)}, target: '_blank', rel: 'noreferrer', textContent: 'link' }); document.body.append(a); a.click(); a.remove() })()`)
        await until('the browser to open the link', async () => asked.includes(`/link-${tag}`), 20_000)
      } finally {
        probe.close()
      }
    })
    // After everything else: the driver loses its page with it.
    if (page.losePage) await check('the page comes back when its process ends', async () => {
      const said = () => hub.hub.uiBundles.kept().map((r) => r.status)
      const before = said().length
      await page.losePage!()
      await until('the page to be back', async () => said().slice(before).includes('page-recovered'), 40_000).catch((e) => {
        throw new Error(`${(e as Error).message}; the hub heard ${said().slice(before).join(', ') || 'nothing'}`)
      })
    })
    await page.stop()
    run = null
  }
  if (linux && args.only !== 'update') {
    const { badLine } = await import('./bad-line.ts')
    await check('a line that carries nothing: it comes back by itself', () => badLine(hub, app))
    const { twoHubs } = await import('./two-hubs.ts')
    await check('the hub on another computer: it goes there and back by itself', () => twoHubs(app))
  }
  if (args.from && args.only !== 'main' && win?.occupied) skip(`updates itself from ${path.basename(args.from)} to ${release.version}`, beside)
  else if (args.from && args.only !== 'main') {
    hub.publish(args.release)
    await check(`updates itself from ${path.basename(args.from)} to ${release.version}`, async () => {
      const link = await hub.pairLink(`e2e ${platform} update`)
      if (linux) {
        const r = await linux.updateLinux({ from: args.from!, to: path.join(args.release!, candidate), link })
        if (!r.replaced) throw new Error('the AppImage was not replaced')
        if (!r.running) throw new Error('replaced, but the app did not start again')
        return 'replaced and restarted'
      }
      const r = await win!.updateWindows({ from: args.from!, version: release.version, link })
      if (r.after !== release.version) throw new Error(`still ${r.after}`)
      if (!r.running) throw new Error('updated, but the app did not start again')
      return `${r.before} to ${r.after}, restarted`
    })
  }
} finally {
  await (run as AppRun | null)?.stop().catch(() => {})
  if (win) win.cleanWindows()
  await hub.stop()
}

const failed = results.filter((r) => !r.ok)
const skipped = results.filter((r) => r.skipped)
console.log(`\n${platform} ${release.version}: ${results.length - failed.length - skipped.length} of ${results.length - skipped.length} checks passed${skipped.length ? `, ${skipped.length} skipped` : ''}`)
if (args.report) fs.writeFileSync(args.report, JSON.stringify({ platform, version: release.version, results }, null, 2))
process.exit(failed.length ? 1 : 0)
