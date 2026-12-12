// Presence reporting, notification settings and Web Push on this device.

import { useEffect } from 'react'
import { api, reportFocus, type Channel, type HubState, type NotifyLevel } from './api.ts'
import { sessionActions, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { byId, store, THREAD_TYPES } from './store.ts'
import { native, nativeAlertsOn, setNativeAlerts } from './native.ts'

// The app shows alerts itself from its own connection; the hub needs no push subscription.
async function nativeAlerts(on: boolean): Promise<string> {
  const text = await setNativeAlerts(on)
  // What holds now is the app's to say: turning them on changes nothing while the system refuses them.
  store.setPushSubscribed((await nativeAlertsOn()) ?? on)
  return text
}

const IDLE_MS = 5 * 60_000

// Tells the hub which channel this window shows and whether anyone is looking:
// hidden, or 5 minutes without input, counts as away (Discord's idle).
export function useFocusReporting(channelId: string | null) {
  useEffect(() => {
    let idle: ReturnType<typeof setTimeout>
    let away = false
    const send = () => reportFocus({ channel_id: channelId, visible: document.visibilityState === 'visible' && !away })
    const active = () => {
      clearTimeout(idle)
      if (away) {
        away = false
        send()
      }
      idle = setTimeout(() => {
        away = true
        send()
      }, IDLE_MS)
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const e of events) window.addEventListener(e, active, { passive: true })
    document.addEventListener('visibilitychange', send)
    active()
    send()
    return () => {
      clearTimeout(idle)
      for (const e of events) window.removeEventListener(e, active)
      document.removeEventListener('visibilitychange', send)
    }
  }, [channelId])
}

// A notification tapped while the app is open: go to its message.
export function useNotificationClicks(onOpen: (channelId: string, messageId: string | null) => void) {
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const channel = params.get('channel')
    if (channel) {
      history.replaceState(null, '', location.pathname + location.hash)
      onOpen(channel, params.get('message'))
    }
    if (!('serviceWorker' in navigator)) return
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; channel_id?: string; message_id?: string | null } | null
      if (d?.type === 'notification-click' && d.channel_id) onOpen(d.channel_id, d.message_id ?? null)
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [])
}

// The scopes a channel inherits from, nearest first: thread, channel, category, server.
// Parents are channels and categories, never threads.
function chain(state: HubState, channel: Channel): string[] {
  const out: string[] = []
  for (let c: Channel | undefined = channel; c; c = c.parent_id ? byId(state.channels, c.parent_id) : undefined) out.push(c.id)
  out.push(channel.guild_id ?? state.guild.id)
  return out
}

export function effective(state: HubState, channel: Channel): { level: NotifyLevel; inherited: boolean; mutedUntil: number | null } {
  const n = state.notifications
  const scopes = chain(state, channel)
  const own = n?.settings[channel.id]
  const level = scopes.map((id) => n?.settings[id]?.level).find(Boolean) ?? n?.default_level ?? 'mentions'
  const now = Date.now()
  const muted = scopes.map((id) => n?.settings[id]?.muted_until ?? null).filter((t): t is number => t !== null && t > now)
  return { level, inherited: !own?.level, mutedUntil: muted.length ? Math.max(...muted) : null }
}

export const pushSupported = () => native || ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext)

const keyBytes = (b64: string) => {
  const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0))
}

// Must run from a tap: iPhone only asks for permission in response to one.
export async function enablePush(): Promise<string> {
  if (native) return nativeAlerts(true)
  const key = store.data.state?.notifications?.vapid_public_key
  if (!pushSupported() || !key) return 'This browser can’t receive notifications. On iPhone, add Vocorum to the Home Screen first.'
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return 'Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.'
  const reg = await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }))
  await api.pushSubscribe(sub.toJSON())
  store.setPushSubscribed(true)
  return 'Notifications are on for this device.'
}

export async function disablePush(): Promise<string> {
  if (native) return nativeAlerts(false)
  if (pushSupported()) await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe()
  await api.pushUnsubscribe()
  store.setPushSubscribed(false)
  return 'Notifications are off for this device.'
}

export const LEVEL_TEXT: Record<NotifyLevel, string> = { all: 'All messages', mentions: 'Only @mentions', nothing: 'Nothing' }
const HOUR = 3_600_000
// How long a mute can last. "Until I turn it back on" is a time far away, told apart by being over a year off.
export const MUTE_FOR = { '15 minutes': 15 * 60_000, '1 hour': HOUR, '3 hours': 3 * HOUR, '8 hours': 8 * HOUR, '24 hours': 24 * HOUR }
export const FOREVER = 100 * 365 * 24 * HOUR
export const forever = (until: number) => until > Date.now() + 365 * 24 * HOUR
const mutedUntil = (t: number) => `Muted ${forever(t) ? 'until you turn it back on' : `until ${new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`}`

// A place people set notifications for, in the word the menus use.
// A direct message is a conversation, in Discord's words (Mute Conversation).
const kindOf = (c: Channel) => (c.type === -1 ? 'server' : c.type === 4 ? 'category' : THREAD_TYPES.has(c.type) ? 'thread' : c.type === 1 || c.type === 3 ? 'conversation' : 'channel')
const MUTES: Array<[string, number]> = [...Object.entries(MUTE_FOR).map(([d, ms]): [string, number] => [`For ${d}`, ms]), ['Until I turn it back on', FOREVER]]

type Setter = (body: { level?: NotifyLevel | null; muted_until?: number | null }) => void
const setter = (id: string, onDone: (text: string) => void): Setter => (body) => void store.setNotification(id, body).catch((e: Error) => onDone(e.message))

// Discord's Mute item: a submenu of how long, or Unmute while it is muted.
function muteAction(place: Channel, muted: number | null, at: SheetAt, open: (spec: SheetSpec) => void, set: Setter): SheetAction {
  const kind = kindOf(place)
  if (muted && muted > Date.now()) return { label: `Unmute ${kind}`, icon: 'bell', sub: mutedUntil(muted), run: () => set({ muted_until: null }) }
  const menu = (): SheetSpec => ({ at, plain: true, title: `Mute ${kind}`, groups: [MUTES.map(([label, ms]) => ({ label, run: () => set({ muted_until: Date.now() + ms }) }))] })
  return { label: `Mute ${kind}`, icon: 'silent', run: () => open(menu()), more: menu }
}

// The levels a place can take. A channel or category can also follow what is above it, as on
// Discord ("Use Category Default"); a thread's menu offers the three levels alone.
function levelActions(state: HubState, place: Channel, set: Setter, withDefault: boolean): SheetAction[] {
  const own = state.notifications?.settings[place.id]?.level ?? null
  const chosen = withDefault ? own : effective(state, place).level
  const above = THREAD_TYPES.has(place.type) ? 'channel' : place.type !== 4 && place.type !== -1 && byId(state.channels, place.parent_id ?? '')?.type === 4 ? 'category' : 'server'
  return [
    ...(withDefault ? [{ label: place.type === -1 ? 'Use the default' : `Use ${above} default`, sub: LEVEL_TEXT[effective(state, { ...place, id: '__none__' } as Channel).level], radio: true, checked: own === null, run: () => set({ level: null }) }] : []),
    ...(Object.entries(LEVEL_TEXT) as Array<[NotifyLevel, string]>).map(([l, label]) => ({ label, radio: true, checked: chosen === l, run: () => set({ level: l }) })),
  ]
}

// The bell: this channel's mute and level, as Discord's, and push for this device.
export function bellSheet(state: HubState, channel: Channel, at: SheetAt, onDone: (text: string) => void, open: (spec: SheetSpec) => void): SheetSpec {
  const now = effective(state, channel)
  const set = setter(channel.id, onDone)
  const subscribed = state.notifications?.push_subscribed
  return {
    at,
    title: 'Notifications',
    subtitle: `${LEVEL_TEXT[now.level]}${now.inherited ? ' (default)' : ''}`,
    groups: [
      ...(channel.type !== -1 ? [[{ label: 'Mentions in this chat', icon: 'at' as const, run: () => sessionActions.mentions?.(channel.id) }]] : []),
      [muteAction(channel, now.mutedUntil, at, open, set)],
      levelActions(state, channel, set, true),
      subscribed
        ? [
            { label: 'Send a test notification', run: () => void api.pushTest().then((r) => onDone(r.sent ? 'Test sent to this device.' : 'The test could not be delivered.'), (e: Error) => onDone(e.message)) },
            { label: 'Turn off notifications on this device', red: true, run: () => void disablePush().then(onDone, (e: Error) => onDone(e.message)) },
          ]
        : [{ label: 'Turn on notifications on this device', run: () => void enablePush().then(onDone, (e: Error) => onDone(e.message)) }],
    ],
  }
}

// Discord's two notification items in a place's own menu: Mute (a submenu of how long) and
// Notification settings (a submenu of levels).
export function alertActions(state: HubState, place: Channel, at: SheetAt, open: (spec: SheetSpec) => void, onDone: (text: string) => void): SheetAction[] {
  const set = setter(place.id, onDone)
  const levels = (): SheetSpec => ({ at, plain: true, title: 'Notification settings', groups: [levelActions(state, place, set, !THREAD_TYPES.has(place.type))] })
  return [
    muteAction(place, state.notifications?.settings[place.id]?.muted_until ?? null, at, open, set),
    { label: 'Notification settings', icon: 'bell', sub: LEVEL_TEXT[effective(state, place).level], run: () => open(levels()), more: levels },
  ]
}

// A thread's menu items as Discord's: Mute thread and Notification settings, then Leave
// thread, or Join thread for one the person left.
export function threadActions(state: HubState, thread: Channel, at: SheetAt, open: (spec: SheetSpec) => void, onDone: (text: string) => void): SheetAction[][] {
  const left = Boolean(state.left_threads?.includes(thread.id))
  const member = (on: boolean) => void store.setThreadMember(thread.id, on).catch((e: Error) => onDone(e.message))
  return [
    alertActions(state, thread, at, open, onDone),
    !left ? [{ label: 'Leave thread', icon: 'leave', red: true, run: () => member(false) }] : thread.thread_metadata?.archived ? [] : [{ label: 'Join thread', icon: 'join', run: () => member(true) }],
  ]
}
