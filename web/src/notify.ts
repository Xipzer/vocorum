// Presence reporting, notification settings and Web Push on this device.

import { goTo } from './layers.ts'
import { pressedOutside } from './chat-open.ts'
import { useEffect, useRef } from 'react'
import { api, reportFocus, reportHand, type Channel, type HubState, type NotifyLevel } from './api.ts'
import type { SheetAction, SheetAt, SheetSpec } from './Sheet.tsx'
import { sessionActions } from './session-actions.ts'
import { isGuest } from './guests/frames.ts'
import { hubNow } from './hub-clock.ts'
import { byId, dmName, isDm, snowflakeGt, store, THREAD_TYPES } from './store.ts'
import { alertsAway, alertsThere, native, nativeAlertsOn, setNativeAlerts, type AppAlert } from './native.ts'
import { onScreenLock, screenLocked } from './screen-lock.ts'
import { isDesktop } from './viewport.ts'
import { untilTime } from './text.ts'
import { formOf } from '../../src/form-types.ts'
import { openForms } from './open-forms.ts'
import { W } from './menu-words.ts'
import { orNotDone } from './writes.ts'
import { fits } from './window-fits.ts'

// A permission prompt can outlive its viewer. Don't subscribe, unsubscribe or
// publish its answer against the account that happens to be active later.
function pushGuard() {
  const current = store.viewerGuard()
  const version = store.data.viewerVersion
  return () => {
    if (!current() || version !== store.data.viewerVersion) throw new Error('Access changed. Check notification settings again.')
  }
}

// The app shows alerts itself from its own connection; the hub needs no push subscription.
async function nativeAlerts(on: boolean): Promise<string> {
  const check = pushGuard()
  const text = await setNativeAlerts(on)
  // What holds now is the app's to say: turning them on changes nothing while the system refuses them.
  check()
  const allowed = await nativeAlertsOn()
  check()
  store.setPushSubscribed(allowed ?? on)
  return text
}

const IDLE_MS = 5 * 60_000
// One app fills such a screen, and its page may say it has no focus until something in it is tapped.
const touch = () => fits('(pointer: coarse)')

// Tells the hub which channel this window shows and whether anyone is looking:
// hidden, or 5 minutes without input, counts as away (Discord's idle). Beside another program it can
// be seen, but only what has the focus is being read: its chat then alerts like any other. Behind a
// locked screen nobody reads, whatever the window says of itself; `away` tells the hub why.
export function useFocusReporting(channelId: string | null) {
  // One set of ears for all chats: WebKit works the page's styles out anew for one on the window that hears a wheel or a finger,
  // and each chat he pressed took them away and put them there again, before its first picture.
  const at = useRef(channelId), here = useRef(() => {})
  useEffect(() => {
    let idle: ReturnType<typeof setTimeout>
    let away = false
    const send = () => {
      const locked = screenLocked()
      reportFocus({ channel_id: at.current, visible: document.visibilityState === 'visible' && !away, front: !locked && (touch() || document.hasFocus()), away: locked ? 'locked' : undefined })
    }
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
    const input = () => {
      reportHand()
      active()
    }
    // On its way down: a dialog keeps what is done in it from the window. A recording that runs tells of itself (recorder.ts).
    const how = { capture: true, passive: true }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'vocorum:recording'] as const
    for (const e of events) window.addEventListener(e, input, how)
    document.addEventListener('visibilitychange', send)
    window.addEventListener('focus', send)
    window.addEventListener('blur', send)
    // Unlocking is input: a window that was idle behind the lock is in use again.
    const offLock = onScreenLock(() => { if (!screenLocked()) active(); send() })
    here.current = () => {
      away = false
      active()
      send()
    }
    return () => {
      clearTimeout(idle)
      for (const e of events) window.removeEventListener(e, input, how)
      document.removeEventListener('visibilitychange', send)
      window.removeEventListener('focus', send)
      window.removeEventListener('blur', send)
      offLock()
    }
  }, [])
  useEffect(() => {
    at.current = channelId
    here.current()
  }, [channelId])
}

// An alert came while the hub was out of reach: the worker kept when (sw.js), and the hub hears it now.
async function sayArrived() {
  if (!('caches' in window) || !(await caches.has('alerts'))) return
  const at = Number(await (await caches.match('/alert-arrived'))?.text())
  if (at) await api.alertArrived(at)
  await caches.delete('alerts')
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
    void sayArrived().catch(() => {})
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; channel_id?: string; message_id?: string | null; url?: string } | null
      if (d?.type === 'notification-click') pressedOutside()
      // An alert with a place of its own: a request, a page to confirm, a form beside its chat.
      if (d?.type === 'notification-click' && d.url?.startsWith('/#/')) goTo(d.url.slice(1))
      else if (d?.type === 'notification-click' && d.channel_id) onOpen(d.channel_id, d.message_id ?? null)
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [])
}

/** An alert that stands on this device: its tag, and what the hub sent with it. */
export type ShownAlert = { tag: string; channel_id?: string; message_id?: string | null; kind?: string }
// A reminder's alert comes a moment before the hub counts it as due, and this device's clock is not the hub's.
const SOON = 5 * 60_000
/** Those that are over: the message was read, here or on another device, the question or the form is answered, the reminder done or put
 *  off, it no longer rings, or it or its chat is one of `gone`. One that names no message
 *  (somebody is connected with him now) is over in the chat he is in, `here`. By what the hub said last, so only while `store.upToDate()`. */
export const alertsOver = <A extends ShownAlert>(shown: A[], d = store.data, gone?: ReadonlySet<string>, here: string | null = null) => shown.filter(({ tag, channel_id: id, message_id: at, kind }) => {
  if (!id) return false
  // What he set a reminder on he has read long ago, and a call rings whatever he has read.
  if (kind === 'reminder') return tag.startsWith('reminder-') && d.inboxReads?.reminders === 'ready' && !d.reminders?.some((r) => tag === `reminder-${r.id}` && (r.due || r.at < hubNow() + SOON))
  if (kind === 'call') return Boolean(d.state && !d.state.dm_calls?.some((c) => c.channel_id === id && c.ringing.includes(d.state!.me.id)))
  if (gone?.has(id) || (at && gone?.has(at))) return true
  const form = formOf(tag)
  if (form) return Boolean(d.state?.forms && !openForms(d.state).some((f) => f.thread_id === form.thread && f.id === form.id))
  if (!at) return kind === 'mention' && id === here
  return Boolean(d.seen[id] && !snowflakeGt(at, d.seen[id])) || (kind === 'needs_you' && d.sessionsRead && d.sessions[id]?.state !== 'waiting')
})

/** The same, with the chats that were deleted or that he may no longer see: the page does not list those, and asks the hub
 *  about each (`asked`), again when his rights change and at a newer alert: he may have been let in again since. */
export function overWithGone() {
  let asked = new Map<string, { of: string; gone: boolean }>(), access: number | undefined
  const deleted = new Set<string>()
  return async <A extends ShownAlert>(shown: A[], here: string | null = null): Promise<A[]> => {
    if (!store.upToDate() || !store.data.state) return []
    // The hub answers no such question of a guest's.
    if (isGuest(store.data.state)) return alertsOver(shown, store.data, undefined, here)
    if (access !== store.data.accessVersion) [asked, access] = [new Map(), store.data.accessVersion]
    const its = asked, unlisted = new Map<string, string>()
    // Each with the newest message an alert names.
    for (const { channel_id: id, message_id: at } of shown) {
      if (!id || !/^\d+$/.test(id) || store.channel(id)) continue
      const newest = unlisted.get(id) ?? '0'
      unlisted.set(id, at && snowflakeGt(at, newest) ? at : newest)
    }
    await Promise.all([...unlisted].filter(([id, of]) => its.get(id)?.of !== of).map(async ([id, of]) => {
      const gone = await store.chatGone(id)
      if (gone === undefined) its.delete(id)
      else its.set(id, { of, gone })
    }))
    // One newer than all there is in a chat he has read to its end was deleted, and nothing he can read would end its alert. Or its
    // news has not come yet (the line looks open for a while after a sleep), so the hub is asked. A question can stand in a
    // message that no list counts (the Workspace's).
    await Promise.all(shown.map(async ({ channel_id: id, message_id: at, kind }) => {
      const end = id && at && (kind === 'mention' || kind === 'message') && !deleted.has(at) && store.last(id)
      if (end && snowflakeGt(at, end) && !snowflakeGt(end, store.data.seen[id]) && (await store.messageGone(id, at))) deleted.add(at)
    }))
    const gone = [...unlisted].filter(([id, of]) => its === asked && its.get(id)?.of === of && its.get(id)?.gone && !store.channel(id))
    return store.upToDate() ? alertsOver(shown, store.data, new Set([...gone.map(([id]) => id), ...deleted]), here) : []
  }
}

const inBrowser = async () => ((await navigator.serviceWorker.getRegistration().then((reg) => reg?.getNotifications()).catch(() => null)) ?? [])
  .map((alert) => ({ ...(alert.data as object), tag: alert.tag, close: () => alert.close() }))

// Such an alert goes: a browser's by itself, an app's by the app (feature "alerts-over").
export function useAlertsOver(channelId: string | null) {
  const at = useRef(channelId), moved = useRef(() => {})
  useEffect(() => {
    at.current = channelId
    moved.current()
  }, [channelId])
  useEffect(() => {
    if (!native && !('serviceWorker' in navigator)) return
    let timer = 0, was: unknown[] = []
    const over = overWithGone(), ended = <A extends ShownAlert>(shown: A[]) => over(shown, document.visibilityState === 'visible' ? at.current : null)
    // What the app said last holds until it shows another (vocorum:alert), or he comes back: while it slept, Apple may have.
    let there: AppAlert[] | null = null, news = 0
    const look = async () => {
      timer = 0
      if (!store.upToDate() || (there && !(await ended(there)).length)) return
      if (!native) {
        const shown = await inBrowser()
        for (const alert of await ended(shown)) alert.close()
        return
      }
      const asked = news, now = await alertsThere()
      const past = now ? await ended(now) : []
      if (past.length) await alertsAway(past.map((alert) => alert.id))
      if (asked === news) there = now && now.filter((alert) => !past.includes(alert))
    }
    const soon = () => { timer ||= window.setTimeout(() => void look(), 1000) }
    const changed = () => {
      const d = store.data, now = [d.seen, d.sessions, d.reminders, d.state?.dm_calls, d.accessVersion, d.goneGuild, store.marks, store.upToDate()]
      if (now.every((one, i) => one === was[i]) && was.length) return
      was = now
      soon()
    }
    const another = () => { news++; there = null; soon() }
    const back = () => { if (document.visibilityState === 'visible') another() }
    moved.current = soon
    changed()
    const off = store.subscribe(changed)
    window.addEventListener('vocorum:alert', another)
    // Only an app can ask first whether the hub answers. A browser's line can look open for a while after a sleep, and what the
    // page knows is then older than an alert that came meanwhile: there the first change that comes is waited for.
    if (native) document.addEventListener('visibilitychange', back)
    return () => {
      off()
      window.clearTimeout(timer)
      window.removeEventListener('vocorum:alert', another)
      document.removeEventListener('visibilitychange', back)
    }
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
  const now = hubNow()
  const muted = scopes.map((id) => n?.settings[id]?.muted_until ?? null).filter((t): t is number => t !== null && t > now)
  return { level, inherited: !own?.level, mutedUntil: muted.length ? Math.max(...muted) : null }
}

// A mute ends by itself, with no word of the hub: one timer, for the soonest of them.
let timed: Record<string, { muted_until: number | null }> | undefined, ending: ReturnType<typeof setTimeout> | undefined
store.subscribe(() => {
  const settings = store.data.state?.notifications?.settings
  if (settings === timed) return
  timed = settings
  clearTimeout(ending)
  const now = hubNow(), soonest = Object.values(settings ?? {}).reduce((at, s) => (s.muted_until && s.muted_until > now ? Math.min(at, s.muted_until) : at), Infinity)
  if (Number.isFinite(soonest)) ending = setTimeout(() => store.muteEnded(), Math.min(2_147_483_647, soonest - now + 1))
})
/** Whether a chat has something new for him: not one he muted, itself or with what it stands in, nor a thread he left. What
 *  mentions him counts beside that. Whatever marks, lists or counts unread chats asks here, so they agree. */
export const hasNews = (state: HubState, c: Channel) =>
  snowflakeGt(store.lasts[c.id], store.data.seen[c.id]) && effective(state, c).mutedUntil === null && !state.left_threads?.includes(c.id)

/** What stands over this place and is muted, in words; null where only its own mute counts. */
export function mutedAbove(state: HubState, channel: Channel) {
  const above = chain(state, channel).find((id) => id !== channel.id && (state.notifications?.settings[id]?.muted_until ?? 0) > hubNow())
  const scope = above && byId(state.channels, above)
  return above ? (scope ? (scope.type === 4 ? 'Category muted' : 'Channel muted') : 'Server muted') : null
}

export const pushSupported = () => native || ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext)

const keyBytes = (b64: string) => {
  const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0))
}

// He turned them off here himself: they are not offered again (Extras.tsx).
const UNWANTED = 'alertsOff'
export const alertsUnwanted = () => { try { return localStorage.getItem(UNWANTED) !== null } catch { return false } }
const unwanted = (off: boolean) => { try { if (off) localStorage.setItem(UNWANTED, 'on'); else localStorage.removeItem(UNWANTED) } catch { /* Then it is offered. */ } }

// Must run from a tap: iPhone only asks for permission in response to one.
export async function enablePush(): Promise<string> {
  unwanted(false)
  if (native) return nativeAlerts(true)
  const key = store.data.state?.notifications?.vapid_public_key
  if (!pushSupported() || !key) return 'This browser can’t receive notifications. On iPhone, add Vocorum to the Home Screen first.'
  const check = pushGuard()
  const permission = await Notification.requestPermission()
  check()
  if (permission !== 'granted') return 'Blocked. Allow them in the browser’s site settings, then try again.'
  const reg = await navigator.serviceWorker.ready
  let existing = await reg.pushManager.getSubscription()
  // One made for another key of the hub's (its own was lost) hears nothing.
  const its = existing?.options.applicationServerKey
  if (existing && its && String(new Uint8Array(its)) !== String(keyBytes(key))) {
    await existing.unsubscribe()
    existing = null
  }
  check()
  // What the browser says of it is meant for programmers.
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }).catch((error: Error) => {
    console.warn('push', error)
    throw new Error('This browser could not set up alerts. Try again, or use another browser.')
  }))
  check()
  await api.pushSubscribe(sub.toJSON())
  check()
  store.setPushSubscribed(true)
  return 'Notifications are on for this device.'
}

export async function disablePush(): Promise<string> {
  unwanted(true)
  if (native) return nativeAlerts(false)
  const check = pushGuard()
  if (pushSupported()) {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription()
    check()
    await sub?.unsubscribe()
  }
  check()
  await api.pushUnsubscribe()
  check()
  store.setPushSubscribed(false)
  return 'Notifications are off for this device.'
}

export const LEVEL_TEXT: Record<NotifyLevel, string> = { all: 'All Messages', mentions: 'Only @mentions', nothing: 'Nothing' }
const HOUR = 3_600_000
// How long a mute can last. "Until I turn it back on" is a time far away, told apart by being over a year off.
export const MUTE_FOR = { '15 Minutes': 15 * 60_000, '1 Hour': HOUR, '3 Hours': 3 * HOUR, '8 Hours': 8 * HOUR, '24 Hours': 24 * HOUR }
export const FOREVER = 100 * 365 * 24 * HOUR
export const forever = (until: number) => until > hubNow() + 365 * 24 * HOUR
const mutedUntil = (t: number) => `Muted ${forever(t) ? 'until you turn it back on' : `until ${untilTime(t)}`}`

// A place people set notifications for, in the word the menus use.
// A direct message is a conversation, in Discord's words (Mute Conversation); its menus' casing too.
const kindOf = (c: Channel) => (c.type === -1 ? 'Server' : c.type === 4 ? 'Category' : THREAD_TYPES.has(c.type) ? 'Thread' : c.type === 1 || c.type === 3 ? 'Conversation' : 'Channel')
const MUTES: Array<[string, number]> = [...Object.entries(MUTE_FOR).map(([d, ms]): [string, number] => [`For ${d}`, ms]), ['Until I turn it back on', FOREVER]]

type Setter = (body: { level?: NotifyLevel | null; muted_until?: number | null }) => void
const setter = (id: string): Setter => (body) => void store.setNotification(id, body).catch((e) => store.fail(e, { chat: id }))
const durations = (set: Setter): SheetAction[] => MUTES.map(([label, ms]) => ({ label, run: () => set({ muted_until: hubNow() + ms }) }))

// Discord's Mute item: a submenu of how long, or Unmute while it is muted.
function muteAction(place: Channel, muted: number | null, at: SheetAt, open: (spec: SheetSpec) => void, set: Setter): SheetAction {
  const kind = kindOf(place)
  if (muted && muted > hubNow()) return { label: W.unmute(kind), icon: 'bell', sub: mutedUntil(muted), run: () => set({ muted_until: null }) }
  const menu = (): SheetSpec => ({ at, plain: true, title: W.mute(kind), groups: [durations(set)] })
  const above = place.type !== -1 && store.data.state ? mutedAbove(store.data.state, place) : null
  return { label: W.mute(kind), icon: 'silent', ...(above && { sub: above }), run: () => open(menu()), more: menu }
}

// The rail targets the clicked server, which need not be the current one.
export function serverMuteAction(state: HubState, id: string, at: SheetAt, open: (spec: SheetSpec) => void): SheetAction {
  return muteAction({ id, type: -1 } as Channel, state.notifications?.settings[id]?.muted_until ?? null, at, open, setter(id))
}

// The levels a place can take. A channel or category can also follow what is above it, as on
// Discord ("Use Category Default"); a thread's menu offers the three levels alone.
function levelActions(state: HubState, place: Channel, set: Setter, withDefault: boolean): SheetAction[] {
  const own = state.notifications?.settings[place.id]?.level ?? null
  const chosen = withDefault ? own : effective(state, place).level
  const above = THREAD_TYPES.has(place.type) ? 'Channel' : place.type !== 4 && place.type !== -1 && byId(state.channels, place.parent_id ?? '')?.type === 4 ? 'Category' : 'Server'
  return [
    ...(withDefault ? [{ label: place.type === -1 ? 'Use the Default' : `Use ${above} Default`, sub: LEVEL_TEXT[effective(state, { ...place, id: '__none__' } as Channel).level], radio: true, checked: own === null, run: () => set({ level: null }) }] : []),
    ...(Object.entries(LEVEL_TEXT) as Array<[NotifyLevel, string]>).map(([l, label]) => ({ label, radio: true, checked: chosen === l, run: () => set({ level: l }) })),
  ]
}

// Blocked by the browser, or not possible on this device, it answers with why.
const switchPush = (on: boolean) => (on ? enablePush() : disablePush()).then((text) => { if (Boolean(store.data.state?.notifications?.push_subscribed) === on) store.notice(text); else store.fail(text) }, store.failed)

// Banner holds and menu actions open settings. Only a touch header bell leads with durations.
export function bellSheet(state: HubState, channel: Channel, at: SheetAt, open: (spec: SheetSpec) => void, entry: 'settings' | 'header' = 'settings'): SheetSpec {
  const now = effective(state, channel)
  const set = setter(channel.id)
  const subscribed = state.notifications?.push_subscribed
  // Every message of a direct chat is to him: it can be muted, and there is no level to choose, as on Discord.
  const direct = isDm(channel)
  const mentions: SheetAction[] = channel.type !== -1 && !direct && !isGuest(state) ? [{ label: 'Mentions in This Chat', icon: 'at', run: () => sessionActions.mentions?.(channel.id) }] : []
  const levels = levelActions(state, channel, set, true)
  const device: SheetAction[] = subscribed
    ? [
        { label: 'Send a Test Notification', icon: 'send', run: () => void orNotDone(api.pushTest(), 'The test was not sent.').then((r) => { if (r.sent) store.notice('Test sent to this device.'); else store.fail('The test could not be delivered.') }, store.failed) },
        { label: 'Turn Off Notifications on This Device', icon: 'silent', red: true, run: () => void switchPush(false) },
      ]
    : [{ label: 'Turn On Notifications on This Device', icon: 'bell', run: () => void switchPush(true) }]
  // Unmute only clears this place. A parent mute must not turn the local
  // action into an Unmute that does nothing, even when both places are muted.
  const until = state.notifications?.settings[channel.id]?.muted_until ?? null
  const inheritedMute = mutedAbove(state, channel)
  const subtitle = direct ? undefined : [inheritedMute, `${LEVEL_TEXT[now.level]}${now.inherited ? ' (default)' : ''}`].filter(Boolean).join(' · ')
  const mute = muteAction(channel, until, at, open, set)
  // Rows of one kind share a card, as Discord's sheets: this chat's (its mentions, its mute), the
  // levels, this device's.
  if (entry !== 'header' || isDesktop() || channel.type === -1) return { at, title: 'Notifications', subtitle, groups: direct ? [[mute], device] : [[...mentions, mute], levels, device] }
  // Reached from the mute choices, as Discord's Notification Settings: the levels first.
  const settings: SheetSpec = { at, title: 'Notification Settings', subtitle, groups: [levels, [...mentions, ...device]], tablet: true }
  // Touch opens the durations immediately. Only a local mute can be undone here.
  const muted = !!until && until > hubNow()
  const kind = kindOf(channel)
  return {
    at, tablet: true, title: `${muted ? 'Unmute' : 'Mute'} this ${kind.toLowerCase()}`,
    subtitle: direct ? dmName(channel, state.me.id) : channel.name ? `“${channel.name}”` : undefined,
    groups: [
      muted ? [mute] : durations(set),
      direct ? device : [{ label: W.notificationSettings, sub: settings.subtitle, chevron: true, run: () => open(settings), more: () => settings }],
    ],
  }
}

// Discord's two notification items in a place's own menu: Mute (a submenu of how long) and
// Notification settings (a submenu of levels).
export function alertActions(state: HubState, place: Channel, at: SheetAt, open: (spec: SheetSpec) => void): SheetAction[] {
  const set = setter(place.id)
  const levels = (): SheetSpec => ({ at, plain: true, title: 'Notification Settings', groups: [levelActions(state, place, set, !THREAD_TYPES.has(place.type))] })
  return [
    muteAction(place, state.notifications?.settings[place.id]?.muted_until ?? null, at, open, set),
    { label: W.notificationSettings, icon: 'bell', sub: LEVEL_TEXT[effective(state, place).level], run: () => open(levels()), more: levels },
  ]
}

// A thread's menu items as Discord's: Mute Thread and Notification Settings, then Leave
// Thread, or Join Thread for one the person left.
export function threadActions(state: HubState, thread: Channel, at: SheetAt, open: (spec: SheetSpec) => void): SheetAction[][] {
  const left = Boolean(state.left_threads?.includes(thread.id))
  const member = (on: boolean) => void store.setThreadMember(thread.id, on).then(() => { if (!on && !store.channel(thread.id)?.thread_metadata?.archived) store.offerBack('You left the thread', () => store.setThreadMember(thread.id, true), 'You are not back in the thread.') }).catch((e) => store.fail(e, { chat: thread.id }))
  return [
    alertActions(state, thread, at, open),
    isGuest(state) ? [] : !left ? [{ label: W.leaveThread, icon: 'leave', red: true, run: () => member(false) }] : thread.thread_metadata?.archived ? [] : [{ label: W.joinThread, icon: 'join', run: () => member(true) }],
  ]
}
