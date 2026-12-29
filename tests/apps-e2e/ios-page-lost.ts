// The page's process ended by the system, and a memory warning, on the iPhone app in the iOS Simulator
// (apps/desktop/src-tauri/src/page.rs, reports.rs, photos/ios/Sources/MemoryWarning.swift). Run by
// ios-ota.ts, which has the Simulator, the app paired with a throwaway hub and a bundle running, so the
// page's own `loaded` reaches the hub too.
//
// The page's process is a process of the Mac under the simulator's own launchd, so it can be ended from
// outside, as iOS does when memory is short. The checks: the page comes back by itself at the address
// it had and the hub hears of it; a page that loses its process again and again as it loads is left
// after two reloads, with no loop; coming back to the app gives it one more try; and a memory warning
// reaches the hub with its two numbers.

type Kept = { status: string; reason: string | null; seq: number | null; at: number }
type Said = { n: number; href?: string; drawn?: number; signedIn?: boolean; error?: string }

export type Sim = {
  /** Runs a bash script on the Mac; its output. */
  ssh: (script: string) => string
  /** Starts the app afresh with a script its page runs each time it loads. */
  launch: (script: string) => void
  /** What the page's script last posted. */
  said: <R>() => R | null
  /** The hub's kept reports, oldest first. */
  reports: () => Kept[]
  check: (name: string, ok: boolean, detail?: string) => void
  sleep: (ms: number) => Promise<unknown>
  udidFile: string
  bundle: string
}

// Each load of the page counts itself (the count outlives the page's process), goes to a channel the
// first time, and says where it is once the app's own tree is there.
const pageScript = (run: string) => `
  const key = 'e2e-loads-${run}'
  const out = { n: Number(localStorage.getItem(key) || 0) + 1 }
  localStorage.setItem(key, String(out.n))
  try {
    for (let i = 0; i < 90; i++) {
      const s = await fetch('/client/auth/status').then((r) => r.json()).catch(() => ({}))
      if (s.signedIn) { out.signedIn = true; break }
      await new Promise((r) => setTimeout(r, 1000))
    }
    if (out.n === 1) {
      const state = await fetch('/client/state').then((r) => r.json())
      location.hash = '#/c/' + state.channels.find((c) => c.type === 0).id
      await new Promise((r) => setTimeout(r, 2000))
    }
    out.href = location.href
    out.drawn = document.getElementById('root')?.childElementCount ?? 0
  } catch (e) {
    out.error = String(e)
  }
  await fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) })
`

export async function pageLost(sim: Sim) {
  const { check, sleep } = sim
  // The page processes of this simulator alone: children of its own launchd. Process ids only.
  const mac = (body: string) =>
    sim.ssh(`
      udid=$(cat ${sim.udidFile})
      launchd=$(pgrep -f "launchd_sim.*$udid" | head -1)
      [ -n "$launchd" ] || { echo "no launchd for the simulator" >&2; exit 1; }
      web() { pgrep -P "$launchd" -f "com.apple.WebKit.WebContent" || true; }
      ${body}
    `).trim()
  const until = async <T>(what: () => T | null | undefined | false, ms: number): Promise<T | null> => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
      const got = what()
      if (got) return got
    }
    return null
  }
  // The hub keeps the last 20: what is new is told by itself and not by its place.
  const since = (from: Set<Kept>) => sim.reports().filter((r) => !from.has(r))
  const statuses = (from: Set<Kept>) => since(from).map((r) => r.status)
  const shown = (from: Set<Kept>) => JSON.stringify(since(from).map((r) => `${r.status}${r.reason ? `: ${r.reason}` : ''}`))

  sim.launch(pageScript(String(Date.now())))
  const first = await until(() => { const s = sim.said<Said>(); return s && s.n === 1 && s.href ? s : null }, 120_000)
  check('the page is at a channel before its process is ended', Boolean(first?.href?.includes('#/c/') && (first.drawn ?? 0) > 0), JSON.stringify(first))
  if (!first?.href) return
  // The page of this start has told the app it drew (the hub's `loaded` for the running bundle).
  await until(() => sim.reports().at(-1)?.status === 'loaded', 30_000)

  // A memory warning, the way the Simulator's own "Simulate Memory Warning" gives one: CoreSimulator
  // touches a file in the device that every process of the simulator watches. (No Darwin notification
  // does it: UISimulatedMemoryWarningNotification and com.apple.UIKit.SimulatedMemoryWarningNotification
  // posted in the device reach nobody.) The Simulator says 0 MB are available; a phone gives a number.
  let mark = new Set(sim.reports())
  mac('touch "$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/var/run/memory_warning_simulation"')
  const warned = await until(() => since(mark).find((r) => r.status === 'memory-warning'), 20_000)
  const numbers = /^footprint (\d+) MB, available (\d+) MB$/.exec(warned?.reason ?? '')
  check('a memory warning reaches the hub with the footprint and what is available', Boolean(numbers && Number(numbers[1]) > 0), warned?.reason ?? `no report; ${shown(mark)}`)

  // The page's process is ended once: the page comes back by itself where it was.
  mark = new Set(sim.reports())
  const ended = mac(`n=0; for p in $(web); do kill -9 "$p" && n=$((n+1)); done; echo $n`)
  const second = await until(() => { const s = sim.said<Said>(); return s && s.n === 2 && s.href ? s : null }, 60_000)
  check('the page comes back by itself after its process is ended', Boolean(second && (second.drawn ?? 0) > 0), `${ended} process(es) ended; ${JSON.stringify(second)}`)
  check('at the address it had', second?.href === first.href, `${first.href} then ${second?.href}`)
  await until(() => statuses(mark).includes('page-recovered') && statuses(mark).includes('loaded'), 30_000)
  const heard = statuses(mark)
  check('the hub hears page-lost, then that the page is back and loaded', heard[0] === 'page-lost' && heard.indexOf('page-recovered') > 0 && heard.indexOf('loaded') > 0 && !heard.includes('gave-up'), shown(mark))
  check('the loss says which reload it is', since(mark)[0]?.reason === 'content process ended; reload 1', shown(mark))

  // A page that loses its process as it loads, three times running: two reloads, then it is left.
  mark = new Set(sim.reports())
  const rounds = mac(`
    n=0
    for p in $(web); do kill -9 "$p"; done
    for round in 1 2; do
      new=
      for i in $(seq 1 400); do new=$(web); [ -n "$new" ] && break; sleep 0.05; done
      [ -n "$new" ] || break
      for p in $new; do kill -9 "$p" 2>/dev/null || true; done
      n=$((n+1))
    done
    echo $n
  `)
  await until(() => statuses(mark).includes('gave-up'), 30_000)
  check('ended as it loads three times running: two reloads, then the page is left', JSON.stringify(statuses(mark)) === JSON.stringify(['page-lost', 'page-lost', 'gave-up']), `${rounds} later processes ended; ${shown(mark)}`)
  // No loop: nothing more is loaded or reported, and no page process is started again.
  await sleep(10_000)
  const after = mac('web | wc -l').trim()
  const still = sim.said<Said>()
  check('and nothing loads it again by itself', statuses(mark).length === 3 && still?.n === 2 && after === '0', `${shown(mark)}; page loads ${still?.n}; page processes ${after}`)

  // He leaves the app and comes back: the page that was left gets one more try, and draws.
  mark = new Set(sim.reports())
  mac(`xcrun simctl launch "$udid" com.apple.Preferences >/dev/null; sleep 3; xcrun simctl launch "$udid" ${sim.bundle} >/dev/null`)
  const third = await until(() => { const s = sim.said<Said>(); return s && s.n >= 3 && s.href ? s : null }, 60_000)
  await until(() => statuses(mark).includes('page-recovered'), 30_000)
  check('coming back to the app loads the page that was left, at the same address', Boolean(third && (third.drawn ?? 0) > 0 && third.href === first.href) && statuses(mark)[0] === 'page-lost' && statuses(mark).includes('page-recovered'), `${JSON.stringify(third)}; ${shown(mark)}`)

  // The app's own lines are in the device's log (what a phone's sysdiagnose holds): one for each loss.
  const lines = mac(`xcrun simctl spawn "$udid" log show --last 15m --style compact --predicate 'process == "Vocorum" AND eventMessage CONTAINS "the page" AND eventMessage CONTAINS "process is gone"' 2>/dev/null | grep -c "process is gone" || true`)
  check('the app wrote a line for each loss', Number(lines) === 5, `${lines} lines`)
}
