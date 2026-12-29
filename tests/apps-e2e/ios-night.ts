// The newest page is fetched while the iPhone app is not used (apps/desktop/src-tauri/src/night.rs, photos/ios/Sources/Night.swift),
// in the iOS Simulator. Run by ios-ota.ts, which has the app paired with a throwaway hub and a bundle running.
//
// iOS wakes no app in the Simulator, so the app's own hook stands for that, some seconds after it was left (VOCORUM_E2E_NIGHT).
// How often iOS does it, and what it does with an app it had ended, only a phone in use can show: it says so to its hub.
//
// The checks: the page comes while the app is away and is the wake's doing; nothing else is asked for, though the line of before
// broke; the hub does not take the app for one somebody looks at; the return moves to the page that is there; and what a slow line
// did not bring in one wake is gone on with in the next.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Hub } from '../../src/hub.ts'

type Said = { marker?: string | null; signedIn?: boolean; error?: string }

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
  const out = {}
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
  let left = 0, woken = 0, opened = 0, slow = false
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
    }
    if (slow && path.startsWith('/client/ui/bundle/')) throttled(res)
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
    back()
    check('the return moves to the page that is there', Boolean(await until(() => said<Said>()?.marker === 'three', 30_000)), JSON.stringify(said()))

    // A hub that has the archive alone, over a line that does not bring it in one wake.
    slow = true
    publish(4, 'four', false)
    await until(seen, 30_000)
    await leaves('the hub hears that it was left again')
    const first = await night(), size = Number(/(\d+) kB/.exec(first ?? '')?.[1] ?? 0)
    check('a slow line does not bring the archive in one wake', Boolean(first?.includes('not fetched, out of time; has 3;') && size > 1500), first ?? 'no word')
    back()
    await until(seen, 30_000)
    await leaves('and once more')
    const second = await night(), ranges = asked.filter(({ path }) => path.startsWith('/client/ui/bundle/')).map(({ range }) => range)
    check('the next wake goes on from there and has it', Boolean(second?.includes('fetched 4; had 3;')) && ranges.length === 1 && Number(/^bytes=(\d+)-$/.exec(ranges[0] ?? '')?.[1] ?? 0) >= (size - 1000) * 1000, `${second ?? 'no word'}; ${ranges.join(' ')}`)
    back()
    check('the return moves to that one too', Boolean(await until(() => said<Said>()?.marker === 'four', 30_000)), JSON.stringify(said()))

    // A page that moves as he leaves, and iOS ends the app before he is back: the next start has it still.
    slow = false
    launch(movesAway(5), '')
    publish(5, 'five')
    check('the page waits for his leaving with a newer one ready', Boolean(await until(() => { look.call(hub.uiBundles); return said<Moves>()?.ready === 5 && seen() }, 120_000)), JSON.stringify(said()))
    await leaves('the hub hears that he left it')
    const moved = await until(() => said<Moves>()?.applied === 5, 10_000)
    check('it moved as he left', Boolean(moved), JSON.stringify(said()))
    // The app looks each second whether he can see it.
    await sleep(4000)
    left = 0
    launch(pageScript, '')
    await until(() => said<Said>()?.signedIn, 120_000)
    check('ended behind, the app starts with the page it had moved to', said<Said>()?.marker === 'five', JSON.stringify(said()))
  } finally {
    door.handle = handle
    console.warn = warn
    hub.uiBundles.look = look
  }
}

// So that an archive of six MB takes about 25 s.
const RATE = 250_000
function throttled(res: ServerResponse) {
  const write = res.write.bind(res) as (part: Buffer) => boolean
  res.write = ((part: Buffer) => {
    setTimeout(() => { if (write(part)) res.emit('drain') }, part.length / RATE * 1000)
    return false
  }) as typeof res.write
}
