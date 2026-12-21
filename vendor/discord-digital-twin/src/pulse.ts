// Whether whoever is at the other end of a socket is still there. A phone that goes out of range or
// a laptop that goes to sleep says no goodbye, and the system keeps such a connection for about a
// quarter of an hour: all that time the hub counted it as here, so a chat it had open got no alert,
// and a machine that was gone was shown as online.
//
// Every socket the hub holds is asked every 15 seconds and must have said something (an answer to
// that, or anything else) within 45. That is what the app asks of the hub, too (events.rs).

import type { WebSocket } from 'ws'

const ASK_MS = 15_000
const GONE_MS = 45_000

const heard = new Map<WebSocket, { at: number; ask: () => void }>()
let timer: ReturnType<typeof setInterval> | null = null
let asked = 0
let clock = () => performance.now()

export function keepPulse(ws: WebSocket, ask = () => ws.ping()) {
  const end = { at: clock(), ask }
  const sign = () => { end.at = clock() }
  heard.set(ws, end)
  ws.on('pong', sign).on('ping', sign).on('message', sign)
  ws.once('close', () => {
    heard.delete(ws)
    if (heard.size || !timer) return
    clearInterval(timer)
    timer = null
  })
  if (timer) return
  asked = clock()
  timer = setInterval(askAll, ASK_MS)
  timer.unref()
}

// Closes who has been silent too long, and asks everyone else again.
export function askAll() {
  const now = clock()
  // The hub itself was held up or asleep: what they said meanwhile is not read yet. Ask first.
  const late = now - asked > 2 * ASK_MS
  asked = now
  for (const [ws, end] of [...heard]) {
    if (late) end.at = now
    else if (now - end.at > GONE_MS) {
      ws.terminate()
      continue
    }
    if (ws.readyState === ws.OPEN) end.ask()
  }
}

// A test's clock.
export function usePulseClock(now: () => number) {
  clock = now
}
