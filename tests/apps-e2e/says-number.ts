// The hub's red number for an app (BADGE), said by the test itself: what the hub would say of its own does not go out meanwhile.
import WebSocket from 'ws'
import type { Hub } from '../../src/hub.ts'
import type { DeviceConnection } from '../../src/events.ts'

export function saysNumber(hub: Hub, heard: () => void = () => {}) {
  const sockets = (hub.events as unknown as { sockets: Map<WebSocket, DeviceConnection> }).sockets, send = WebSocket.prototype.send
  const apps = () => [...sockets].filter(([, c]) => c.kind === 'app').map(([ws]) => ws)
  const asked = new Set<DeviceConnection>(), notifications = hub.notifications, fromApp = notifications.fromApp
  notifications.fromApp = function (c, op, d) {
    if (op === 'alerts.hello' && (d as { badge?: unknown } | null)?.badge === 1) { asked.add(c); queueMicrotask(heard) }
    return fromApp.call(this, c, op, d)
  }
  WebSocket.prototype.send = function (this: WebSocket, data: never, ...rest: never[]) {
    if (typeof data === 'string' && /"t":"BADGE"/.test(data) && sockets.has(this)) return
    return (send as (...a: never[]) => void).call(this, data, ...rest)
  } as typeof send
  const now = () => apps().some((ws) => asked.has(sockets.get(ws)!)), ends = () => { for (const ws of apps()) ws.terminate() }
  // One that was there before: it says so on its next line.
  ends()
  return {
    asked: now,
    says: (count: number) => { for (const ws of apps()) (send as (this: WebSocket, data: string) => void).call(ws, JSON.stringify({ t: 'BADGE', d: { count } })) },
    async again() {
      asked.clear(); ends()
      while (!now()) await new Promise((r) => setTimeout(r, 100))
    },
    end() { WebSocket.prototype.send = send; notifications.fromApp = fromApp; ends() },
  }
}
