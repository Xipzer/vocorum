// The newest page is fetched while the iPhone app is not used (apps/desktop/src-tauri/src/night.rs, photos/ios/Sources/Night.swift),
// in the iOS Simulator. Run by ios-ota.ts, which has the app paired with a throwaway hub and a bundle running.
//
// iOS wakes no app in the Simulator, so the app's own hook stands for that, some seconds after it was left (VOCORUM_E2E_NIGHT).
// How often iOS does it, and what it does with an app it had ended, only a phone in use can show: it says so to its hub.
//
// The checks: the page comes while the app is away and is the wake's doing; nothing else is asked for, though the line of before
// broke; the hub does not take the app for one somebody looks at; the return moves to the page that is there at once, whatever the
// hub says; what a slow line did not bring in one wake is gone on with in the next; and a page that moved as he left outlives the app's end.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Hub } from '../../src/hub.ts'

type Said = { marker?: string | null; signedIn?: boolean; error?: string; /** Milliseconds from the return to the begin of this page, and to its first picture. */ began?: number; stood?: number }

export type Night = {
  hub: Hub
  owner: string
  publish: (seq: number, marker: string, single?: boolean) => void
  ssh: (script: string) => string
  launch: (script: string, env: string) => void
  said: <R>() => R | null
  check: (name: string, ok: boolean, detail?: string) => void
  sleep: (ms: number) => Promise<unknown>
  udidFile: string
  bundle: string
}

// Seconds. iOS lets an app run for about half a minute after it was left: the wake's 20 s and its word have to be over by then.
const AFTER = 6
type Moves = { ready?: number; applied?: number }
const movesAway = (seq: number) => `
  const says = (what) => fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(what) })
  if (!sessionStorage.moved) {
    let ui = {}
    while (ui.ready !== ${seq}) {
      await new Promise((r) => setTimeout(r, 1000))
      ui = (await fetch('/app/info').then((r) => r.json())).ui
    }
    document.addEventListener('visibilitychange', async () => {
      if (!document.hidden || sessionStorage.moved) return
      sessionStorage.moved = 1
      await window.__TAURI_INTERNALS__.invoke('ui_apply')
      await says({ applied: ${seq} })
      location.reload()
    })
    await says({ ready: ${seq} })
  }
`
const pageScript = `
  const out = {}, back = Number(localStorage.getItem('e2e-back'))
  localStorage.removeItem('e2e-back')
  document.addEventListener('visibilitychange', () => { if (!document.hidden) localStorage.setItem('e2e-back', String(Date.now())) })
  if (back) {
    out.began = Math.round(performance.timeOrigin - back)
    while (!document.getElementById('root')?.childElementCount) await new Promise((r) => setTimeout(r, 20))
    out.stood = Date.now() - back
  }
  try {
    for (let i = 0; i < 90; i++) {
      const s = await fetch('/client/auth/status').then((r) => r.json()).catch(() => ({}))
      if (s.signedIn) { out.signedIn = true; break }
      await new Promise((r) => setTimeout(r, 1000))
    }
    out.marker = document.documentElement.dataset.uiMarker ?? null
  } catch (e) {
    out.error = String(e)
  }
  await fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) })
`

export async function nightFetch({ hub, owner, publish, ssh, launch, said, check, sleep, udidFile, bundle }: Night) {
  const until = async <T>(what: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms: number): Promise<T | null> => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      const got = await what()
      if (got) return got
    }
    return null
  }
  const lines: string[] = [], warn = console.warn, look = hub.uiBundles.look
  // Every request of the app passes here. As it asks for the version its line breaks, as iOS has cut it by the time of a real wake,
  // and it gets its answer when it has had the time to open another.
  type Door = { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> }
  const door = hub as unknown as Door, { handle } = door
  let left = 0, woken = 0, opened = 0, slow = false, crawls = false
  // How the hub answers the app's question for a newer page while he is there.
  let says: 'nothing' | 'late' | 'what it has' = 'what it has'
  let letGo = () => {}
  // What was asked for since he left: when, and whether the wake had begun by then.
  let asked: Array<{ path: string; at: number; wake: boolean; range?: string }> = []
  door.handle = async (req, res) => {
    const path = (req.url ?? '').split('?')[0]!
    if (left) {
      if (path === '/client/ui/manifest' && !woken) {
        woken = Date.now()
        asked.push({ path, at: woken - left, wake: true })
        const { sockets } = hub.events as unknown as { sockets: Map<{ terminate: () => void }, unknown> }
        for (const socket of sockets.keys()) socket.terminate()
        await sleep(6000)
        opened = sockets.size
        return handle.call(hub, req, res)
      }
      asked.push({ path, at: Date.now() - left, wake: woken > 0, range: req.headers.range })
    } else if (slow && path === '/client/ui/manifest') {
      // While he is there nothing is offered: what comes is the wake's doing.
      return void res.writeHead(503).end()
    } else if (path === '/client/ui/manifest' && says === 'nothing') {
      await new Promise<void>((resolve) => { letGo = resolve })
      return void res.destroy()
    } else if (path === '/client/ui/manifest' && says === 'late') await sleep(5000)
    if (crawls && path.startsWith('/client/ui/bundle/')) throttled(res)
    return handle.call(hub, req, res)
  }
  console.warn = (...words: unknown[]) => { lines.push(words.join(' ')); warn(...words) }
  // The hub announces nothing, so what comes is the wake's doing.
  hub.uiBundles.look = () => {}
  await hub.telemetry.set(true)
  const seen = () => hub.presence.visibleDevices(owner).size > 0
  const leaves = async (name: string) => {
    ssh(`xcrun simctl launch "$(cat ${udidFile})" com.apple.Preferences >/dev/null`)
    check(name, Boolean(await until(() => !seen(), 10_000)))
    ;[left, woken, asked] = [Date.now(), 0, []]
    letGo()
  }
  // What the wake says of itself, once it is over.
  const night = () => until(() => {
    const at = lines.findIndex((line) => line.includes(': night: '))
    return at < 0 ? null : lines.splice(at, 1)[0]
  }, (AFTER + 35) * 1000)
  const back = () => {
    left = 0
    ssh(`xcrun simctl launch "$(cat ${udidFile})" ${bundle} >/dev/null`)
  }
  try {
    launch(pageScript, `SIMCTL_CHILD_VOCORUM_E2E_NIGHT=${AFTER}`)
    check('the app is in front and its page stands', Boolean(await until(() => said<Said>()?.signedIn && seen(), 120_000)), JSON.stringify(said()))
    // The app looks for a newer page by itself 15 s after its start: that is over before it is left.
    await sleep(17_000)
    await leaves('the hub hears that it was left')
    publish(3, 'three')
    let present = 0
    const watch = setInterval(() => { if (seen()) present++ }, 250)
    const fetched = await night()
    clearInterval(watch)
    check('it fetches the newest page while it is away, and says so', Boolean(fetched?.includes('fetched 3; had 2;')), fetched ?? 'no word')
    check('of a page that is nearly the same it fetches what is new, not the archive', !asked.some(({ path }) => path.startsWith('/client/ui/bundle/')) && Number(/(\d+) kB/.exec(fetched ?? '')?.[1] ?? Infinity) < 1000)
    check('the hub takes nobody for present meanwhile', present === 0, `${present} times`)
    // The page's own records go out as he leaves (telemetry.ts, perf.ts): that is not the wake.
    const others = asked.filter(({ path }) => !path.startsWith('/client/ui/'))
    const said3 = others.map(({ path, at, wake }) => `${path} ${at} ms after he left${wake ? ', in the wake' : ''}`).join('; ')
    check('the wake asks for nothing else, and opens no line', woken > 0 && !others.some(({ wake }) => wake) && opened === 0, `the wake ${woken - left} ms after he left; ${opened} lines; ${said3}`)
    check('its page stays the one it was', said<Said>()?.marker !== 'three', JSON.stringify(said()))
    // He is back after hours, and is moved to it at once, whatever the hub says and when.
    const stands = async (marker: string, how: string) => {
      back()
      await until(() => said<Said>()?.marker === marker, 30_000)
      const now = said<Said>()
      check(`the return moves to the page that is there at once, ${how}`, now?.marker === marker && (now.began ?? Infinity) < 600, now?.marker === marker ? `it began after ${now.began} ms and stood after ${now.stood} ms` : JSON.stringify(now))
    }
    says = 'nothing'
    await stands('three', 'where the hub says nothing')
    await leaves('the hub hears that he left again')
    publish(4, 'four')
    await night()
    says = 'late'
    await stands('four', 'where the hub answers after 5 s')
    await leaves('and once more')
    publish(5, 'five')
    await night()
    // Over a slow line, and of the archive alone.
    says = 'what it has'
    publish(6, 'six', false)
    crawls = true
    await stands('five', 'where the hub has a newer one still')

    // A hub that has the archive alone, over a line that does not bring it in one wake, nor in two.
    slow = true
    const kept: number[] = []
    let word: string | null | undefined, on = true, wakes = 0
    while (wakes < 6) {
      wakes++
      await until(seen, 30_000)
      await leaves(`the hub hears that it was left, for wake ${wakes} on a slow line`)
      word = await night()
      const ranges = asked.filter(({ path }) => path.startsWith('/client/ui/bundle/')).map(({ range }) => Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? 0))
      const came = Number(/(\d+) kB/.exec(word ?? '')?.[1] ?? 0) * 1000, from = kept.at(-1) ?? 0
      // Each goes on where the one before was cut: what that said it brought, but for its question to the hub.
      on &&= ranges.length === 1 && came > 0 && (wakes === 1 || Math.abs(ranges[0]! - from) < 10_000)
      console.log(`      wake ${wakes}: from byte ${ranges.join(' ') || '?'}; ${word?.replace(/^.*: night: /, '') ?? 'no word'}`)
      if (!word?.includes('not fetched, out of time; has 5;')) break
      kept.push((ranges[0] ?? 0) + came)
      back()
    }
    check('a slow line brings the archive in several wakes, each from where the last was cut', on && wakes > 1 && Boolean(word?.includes('fetched 6; had 5;')), `${wakes} wakes`)
    back()
    check('the return moves to that one too', Boolean(await until(() => said<Said>()?.marker === 'six', 30_000)), JSON.stringify(said()))

    // A page that moves as he leaves, and iOS ends the app before he is back: the next start has it still.
    slow = crawls = false
    launch(movesAway(7), '')
    publish(7, 'seven')
    check('the page waits for his leaving with a newer one ready', Boolean(await until(() => { look.call(hub.uiBundles); return said<Moves>()?.ready === 7 && seen() }, 120_000)), JSON.stringify(said()))
    await leaves('the hub hears that he left it')
    const moved = await until(() => said<Moves>()?.applied === 7, 10_000)
    check('it moved as he left', Boolean(moved), JSON.stringify(said()))
    // The app looks each second whether he can see it.
    await sleep(4000)
    left = 0
    launch(pageScript, '')
    await until(() => said<Said>()?.signedIn, 120_000)
    check('ended behind, the app starts with the page it had moved to', said<Said>()?.marker === 'seven', JSON.stringify(said()))
  } finally {
    door.handle = handle
    console.warn = warn
    hub.uiBundles.look = look
  }
}

// So that an archive of six MB takes about 25 s.
const RATE = 250_000
function throttled(res: ServerResponse) {
  const write = res.write.bind(res) as (part: Buffer) => boolean, end = res.end.bind(res) as () => void
  // One part after another, and the end after the last: closed before that, the answer lacks its last part each time.
  let sent = Promise.resolve()
  res.write = ((part: Buffer) => {
    sent = sent.then(async () => {
      await new Promise((resolve) => setTimeout(resolve, part.length / RATE * 1000))
      if (write(part)) res.emit('drain')
    })
    return false
  }) as typeof res.write
  res.end = (() => {
    void sent.then(end)
    return res
  }) as typeof res.end
}
