// The app's own connection to a test hub, as its native half holds it: signed in with a bearer. It
// answers pings as every app does, or, asleep, is there and says nothing, as a sleeping phone's is.
import { WebSocket } from 'ws'
import type { Hub } from '../src/hub.ts'
import type { PushPayload } from '../src/notifications.ts'
import { LOGIN, waitFor } from './helpers.ts'

export type AppSocket = { ws: WebSocket; alerts: PushPayload[]; /** The red numbers it was told. */ numbers: number[]; pings: string[]; say(op: string, d: unknown): void; focus(channel?: string | null, visible?: boolean, waits?: { id: string; beside: number; threads: string[] }): void; end(): Promise<void> }

export async function appSocket(hub: Hub, device: string, { asleep = false } = {}): Promise<AppSocket> {
  const { token } = await hub.store.createSession(device, 30 * 60_000, 'bearer')
  const ws = new WebSocket(`ws://127.0.0.1:${hub.port}/client/events`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': LOGIN }, autoPong: !asleep })
  const app: AppSocket = {
    ws, alerts: [], numbers: [], pings: [],
    say: (op, d) => ws.send(JSON.stringify({ op, d })),
    focus: (channel = null, visible = false, waits) => app.say('focus', { channel_id: channel, visible, waits }),
    end: async () => { ws.terminate(); await waitFor(() => !hub.events.connections().some((c) => c.session?.token === token)) },
  }
  ws.on('message', (raw) => { const { t: type, d } = JSON.parse(String(raw)); if (type === 'NOTIFY') app.alerts.push(d); if (type === 'BADGE') app.numbers.push(d.count) })
  ws.on('ping', (data) => { if (String(data)) app.pings.push(String(data)) })
  await new Promise((resolve) => ws.once('open', resolve))
  return app
}
