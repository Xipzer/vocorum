// The newest page is fetched while the iPhone app is not used (apps/desktop/src-tauri/src/night.rs, photos/ios/Sources/Night.swift),
// in the iOS Simulator. Run by ios-ota.ts, which has the app paired with a throwaway hub and a bundle running.
//
// iOS wakes no app in the Simulator, so the app's own hook stands for that, some seconds after it was left (VOCORUM_E2E_NIGHT).
// How often iOS does it, and what it does with an app it had ended, only a phone in use can show: it says so to its hub.
//
// The checks: the page comes while the app is away and is the wake's doing; nothing else is asked for, though the line of before
// broke; the hub does not take the app for one somebody looks at; and the return moves to the page that is there.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Hub } from '../../src/hub.ts'

type Said = { marker?: string | null; signedIn?: boolean; error?: string }

export type Night = {
  hub: Hub
  owner: string
  publish: (seq: number, marker: string) => void
  ssh: (script: string) => string
  launch: (script: string, env: string) => void
  said: <R>() => R | null
  check: (name: string, ok: boolean, detail?: string) => void
  sleep: (ms: number) => Promise<unknown>
  udidFile: string
  bundle: string
}

const AFTER = 14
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

export async function nightFetch({ hub, owner, publish, ssh, launch, said, check, sleep, udidFile, bundle }: Night, seq: number, marker: string) {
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
  const asked: string[] = []
  let away = false, cut = false, opened = 0
  door.handle = async (req, res) => {
    const path = (req.url ?? '').split('?')[0]!
    if (away) asked.push(path)
    if (away && !cut && path === '/client/ui/manifest') {
      cut = true
      const { sockets } = hub.events as unknown as { sockets: Map<{ terminate: () => void }, unknown> }
      for (const socket of sockets.keys()) socket.terminate()
      await sleep(6000)
      opened = sockets.size
    }
    return handle.call(hub, req, res)
  }
  console.warn = (...words: unknown[]) => { lines.push(words.join(' ')); warn(...words) }
  // The hub announces nothing, so what comes is the wake's doing.
  hub.uiBundles.look = () => {}
  await hub.telemetry.set(true)
  try {
    launch(pageScript, `SIMCTL_CHILD_VOCORUM_E2E_NIGHT=${AFTER}`)
    const seen = () => hub.presence.visibleDevices(owner).size > 0
    check('the app is in front and its page stands', Boolean(await until(() => said<Said>()?.signedIn && seen(), 120_000)), JSON.stringify(said()))
    // The app looks for a newer page by itself 15 s after its start: that is over before it is left.
    await sleep(17_000)
    ssh(`xcrun simctl launch "$(cat ${udidFile})" com.apple.Preferences >/dev/null`)
    check('the hub hears that it was left', Boolean(await until(() => !seen(), 10_000)))
    publish(seq, marker)
    away = true
    let present = 0
    const fetched = await until(() => {
      if (seen()) present++
      return lines.find((line) => line.includes(`: night: fetched ${seq}; had ${seq - 1};`))
    }, (AFTER + 25) * 1000)
    check('it fetches the newest page while it is away, and says so', Boolean(fetched), fetched ?? JSON.stringify(lines.filter((line) => line.includes('night'))))
    check('the hub takes nobody for present meanwhile', present === 0, `${present} times`)
    const more = asked.filter((path) => !path.startsWith('/client/ui/'))
    check('it asks for nothing else, and opens no line', cut && !more.length && opened === 0, `${opened} lines; ${more.join(' ')}`)
    away = false
    check('its page stays the one it was', said<Said>()?.marker !== marker, JSON.stringify(said()))
    ssh(`xcrun simctl launch "$(cat ${udidFile})" ${bundle} >/dev/null`)
    check('the return moves to the page that is there', Boolean(await until(() => said<Said>()?.marker === marker, 30_000)), JSON.stringify(said()))
  } finally {
    door.handle = handle
    console.warn = warn
    hub.uiBundles.look = look
  }
}
