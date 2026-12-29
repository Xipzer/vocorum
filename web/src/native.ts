// Inside the Vocorum app (Tauri) the page is the same, but the hub is reached
// from Rust: requests to /client/* and /attachments/* go through the app's own
// origin with a pinned CA and a device key, and the event socket is held by the
// app so alerts arrive with the window closed. In a browser none of this loads.

import { eventSequence } from './event-sequence.ts'
import type { Line } from './api.ts'
import { lets, view } from './guests/view.ts'

type Frame = { t: string; d: any; s?: number }
type Info = { /** With app feature "two-hubs": this page's place among the hubs of this app. `named`: he confirmed its name. */ place?: { id: string; name: string; named: boolean; others: number; new: boolean }; version: string; build?: string; platform: string; paired: boolean; signedOut: boolean; origin: string | null; device: string | null; pendingLink: string | null; /** With app feature "connect-link": a link to connect with someone that he opened, until `connect_taken`. */ connectLink?: string | null; /** A link the app is pairing from now: the hub's short name. */ pairing?: string | null; update?: string | null; features?: string[]; /** What the way out is at that moment, as `vocorum:network` says it. */ network?: string; ui?: { running: number | null; ready: number | null; builtin: number } }

export const native = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

// Reuse the bridge loaded for the socket. A fresh dynamic import can wait behind the
// very touch whose haptic it carries. A failed load must still be retryable.
let bridge: Promise<typeof import('@tauri-apps/api/core')> | undefined
export const core = () => bridge ??= import('@tauri-apps/api/core')
  .then((app) => !view ? app : { ...app, invoke: ((command, ...rest) => lets(command) ? app.invoke(command, ...rest) : Promise.reject(new Error(`${command}: not from a view`))) as typeof app.invoke })
  .catch((error) => { bridge = undefined; throw error })

// WebKitGTK paints in software (the app turns its GPU path off), so looping
// animations step at a few frames a second there instead of sixty.
export const linuxApp = native && /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)
if (linuxApp) document.documentElement.dataset['lowfps'] = ''

export async function invoke<T = void>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await core()
  return invoke<T>(cmd, args)
}
/** Bytes as the call's raw body, and what they are in its headers. */
export async function invokeBytes(cmd: string, bytes: ArrayBuffer, headers: Record<string, string>): Promise<void> {
  const { invoke } = await core()
  return invoke(cmd, new Uint8Array(bytes), { headers })
}
/** A call whose news come as they happen, in order. */
export async function invokeNews<T>(cmd: string, args: Record<string, unknown>, heard: (news: T) => void): Promise<void> {
  const { Channel, invoke } = await core()
  const news = new Channel<T>()
  news.onmessage = heard
  return invoke(cmd, { ...args, news })
}

let info: Info | null = null
export async function appInfo(): Promise<Info> {
  info = (await (await fetch('/app/info', { cache: 'no-store' })).json()) as Info
  return info
}
/** The app's info, once read at startup (null in a browser, or if it could not be read). */
export const appReady: Promise<Info | null> = native ? appInfo().catch(() => null) : Promise.resolve(null)

/** Whether the app around this page can do something an older app could not (see /app/info). */
export const appCan = (feature: string) => Boolean(native && info?.features?.includes(feature))
export const appPlatform = () => info?.platform
export const appVersion = () => info?.version
export const iosApp = () => native && info?.platform === 'ios'

/** The hub's own address. The app's pages have one of theirs on every device, so there it is missing until the app has said it. */
export const hubOrigin = () => (native ? info?.origin : location.origin)
// Links people share point at the hub's own address, not the app's internal one.
export function shareOrigin(): string {
  return hubOrigin() || location.origin
}

/** Whether a name leads to the very computer that asks for it. */
export const ownComputer = (hostname: string) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname)

// As the app hands a page what comes on a channel: in any order, each with its place.
type Told = { index: number; message?: Frame }

// The app has one receiver for each hub's page, and a goodbye ends whichever line stands there, unless the app knows the line it names.
// It takes the calls of a page in no set order, so the next join waits for the goodbye before it, but not for one without an answer:
// less than the 2 s after which a call that broke is sent again (calls.rs), which a join since then prevents.
const GOODBYE = 1000
let leaving: Promise<unknown> | undefined

export function connectNativeEvents(onEvent: (t: string, d: any) => void, onOpen: (focus?: boolean, line?: Line) => void, onStatus: (online: boolean) => void): () => void {
  let closed = false, line: number | undefined
  void core().then(async ({ Channel, invoke }) => {
    if (leaving) await leaving
    if (closed) return
    const channel = new Channel<Frame>()
    const accept = eventSequence(onOpen)
    // On Windows a large frame comes as its text in pieces (events.rs says why), in order; the last one completes it.
    const parts = new Map<number, string[]>()
    channel.onmessage = (frame) => {
      if (closed) return
      if (frame.t === '__PART') {
        const { id, i, n, s } = frame.d as { id: number; i: number; n: number; s: string }
        const list = parts.get(id) ?? []
        list[i] = s
        if (i < n - 1) return void parts.set(id, list)
        parts.delete(id)
        frame = JSON.parse(list.join('')) as Frame
      }
      if (frame.t === 'HELLO' || frame.t === 'CLOSED') parts.clear()
      if (!accept(frame)) return
      const { t, d } = frame
      if (t === 'HELLO') {
        onStatus(true)
        // The hub's own greeting (numbered): the shell sent this page's focus on the new connection.
        // A page joining an open socket gets the shell's unnumbered one, and no focus reply.
        onOpen(frame.s === 0, { id: d?.line, held: d?.held ?? 0, last: accept.last, whole: accept.whole })
      } else if (t === 'CLOSED') onStatus(false)
      else onEvent(t, d)
    }
    // The small script in the head joined the line before this one was read (public/theme.js), and has what came since.
    const joined = (globalThis as { lineAhead?: { id: number; heard: Told[]; take?: (raw: Told) => void } }).lineAhead
    if (!joined || joined.take) {
      line = channel.id
      return void invoke('events_subscribe', { channel, pieces: /Windows/.test(navigator.userAgent) })
    }
    line = joined.id
    let next = 0
    const early = new Map<number, Frame>()
    joined.take = ({ index, message }) => {
      if (message) early.set(index, message)
      for (let frame = early.get(next); frame; frame = early.get(next)) { early.delete(next++); channel.onmessage(frame) }
    }
    for (const raw of joined.heard.splice(0)) joined.take(raw)
  })
  return () => {
    closed = true
    // Closed before it joined: what stands there is the head script's line, which the next one takes and does not ask for again.
    if (line === undefined) return
    leaving = Promise.race([invoke('events_unsubscribe', { line }).catch(() => {}), new Promise((goes) => setTimeout(goes, GOODBYE))])
  }
}

// What the app is told on every navigation (which chat is in front, the window's title) waits for
// the page to stand still: on an iPhone the answers to these calls landed inside the move's worst
// frame (the rail's pip, a chat pushed over another). Checked every 100 ms, never more than a second
// late; only the last word of each kind is sent.
const waiting = new Map<string, () => void>()
let watching = 0
const moving = () => document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
export function whenStill(kind: string, send: () => void) {
  if (typeof document === 'undefined') return send()
  waiting.set(kind, send)
  if (watching) return
  const since = performance.now()
  const look = () => {
    if (moving() && performance.now() - since < 1000) return void (watching = window.setTimeout(look, 100))
    watching = 0
    const all = [...waiting.values()]
    waiting.clear()
    for (const f of all) f()
  }
  watching = window.setTimeout(look, 0)
}

/** Before a page that says nothing of itself (guests/view.ts): the shell keeps the last word, and the hub would hold back
 *  the alerts of the chat he left open here. */
export const looksAway = async () => { if (native) await invoke('set_focus', { focus: { channel_id: null, visible: false } }).catch(() => {}) }

export function sendNativeFocus(focus: { channel_id: string | null; visible: boolean }) {
  whenStill('focus', () => void invoke('set_focus', { focus }).catch(() => {}))
}

export const setNativeAlerts = (on: boolean) => invoke<string>('set_alerts', { on })
/** Whether this device shows alerts, as the app keeps it (app feature "alerts"); undefined from an app that cannot say. */
export const nativeAlertsOn = (): Promise<boolean | undefined> => appReady.then(() => (appCan('alerts') ? invoke<boolean>('alerts_on').catch(() => undefined) : undefined))
/** An alert that stands on this device, by the hub's id: a chat's alerts share their tag. */
export type AppAlert = { id: string; tag: string; channel_id?: string; message_id?: string | null; kind?: string }
/** Those of this hub (app feature "alerts-over"). Null while the hub does not answer: what the page knows may then be older than one of them. */
export const alertsThere = (): Promise<AppAlert[] | null> => appReady.then(() => (appCan('alerts-over') ? invoke<AppAlert[] | null>('alerts_there').catch(() => null) : []))
export const alertsAway = (ids: string[]) => invoke('alerts_over', { ids }).catch(() => {})
export const pairApp = (link: string) => invoke('pair', { link })
/** Why the link the app paired from by itself came to nothing, said once. Null when there is nothing to say, and from an app that does not keep it. */
export const linkFailure = () => invoke<string | null>('link_failed').catch(() => null)
/** He answered what was asked about a link, with yes or no: the app need not keep it. */
export const linkAnswered = (link: string) => invoke('link_answered', { link }).catch(() => {})
// A code typed from another device's screen (app feature "pair-code"). hub: the name shown under the
// code, when the app found no hub by itself (its error then starts with NO_HUB). Errors start with a
// fixed word: NO_HUB, BAD_CODE, NO_NETWORK.
export const pairAppByCode = (code: string, hub: string | null) => invoke<{ hub: string }>('pair_by_code', { code, hub })
// Advanced setup (app feature "pair-advanced"): everything by hand. Either a pairing link, or the
// hub's address, ports (null: the usual ones), its certificate fingerprint (null: trust what the hub shows, as a typed
// code does) and a code; name: what this device is called (null: its own name).
export type AdvancedPairing = { link: string; name: string | null } | { address: string; port: number | null; httpPort: number | null; fingerprint: string | null; code: string; name: string | null }
export const pairAppAdvanced = (pairing: AdvancedPairing) =>
  appCan('pair-advanced') ? invoke<{ hub: string }>('pair_advanced', { pairing }) : 'link' in pairing ? pairApp(pairing.link) : Promise.reject(new Error('Update the app for Advanced setup, or paste the link from Add a device.'))
// The camera, for the QR code another device shows (app feature "scan-qr"). The text it read, or null
// when cancelled; NO_CAMERA where there is none.
export const canScan = () => appCan('scan') || appCan('scan-qr')
/** `what`: whose code it is, for the words over the camera (an app that does not know it says those for a device). */
export const scanQr = (what?: 'connect') => invoke<string | null>('scan_qr', what && { what })
export const signInApp = () => invoke('sign_in')
export const approveInApp = (id: string) => invoke('approve_request', { id })
// Seeing or changing a vault secret, confirmed with the app's approval key (Face ID, Touch ID, Windows Hello).
export const confirmSecretInApp = (name: string, action: 'reveal' | 'change', body: Record<string, unknown>) => invoke('confirm_secret', { name, action, body })

// The hub's voice socket, held by the app (voice.rs): the page's origin is the app's own, so a
// WebSocket from the page cannot reach the hub or carry its token. This object behaves as the
// small part of WebSocket that voice.ts uses. Frames to the hub go one at a time, in order; if more
// than half a second of audio is waiting (a stalled link), the oldest audio is dropped; not with `keepsAll`, where each
// frame counts (voice-line.ts).
// The app's own late-audio notice ({__voice: 'late', user_id, dropped, kept}) is handed on as
// text, as hub text frames are; voice.ts counts it.
let closing: Promise<unknown> = Promise.resolve()
export function nativeVoiceSocket(query: string, { leaveOther = false, keepsAll = false } = {}): WebSocket {
  type Sent = string | ArrayBuffer | ArrayBufferView
  const socket = {
    readyState: 0 as number,
    binaryType: 'arraybuffer',
    onopen: null as null | (() => void),
    onclose: null as null | ((e: { code: number; reason: string }) => void),
    onmessage: null as null | ((e: { data: string | ArrayBuffer }) => void),
    send(data: Sent) {
      if (socket.readyState !== 1) return
      queue.push(data)
      while (!keepsAll && queue.length > 25 && typeof queue[0] !== 'string') queue.shift()
      drained = drain()
    },
    close() {
      if (socket.readyState >= 2) return
      socket.readyState = 3
      // What it said last goes first, and the next one is not opened before: the app would close that.
      const last = queue.filter((data) => typeof data === 'string')
      closing = drained.then(async () => {
        for (const text of last) await invoke('voice_send', { text }).catch(() => {})
        await invoke('voice_close').catch(() => {})
      })
    },
  }
  const queue: Sent[] = []
  let sending: Promise<void> | null = null, drained: Promise<void> = Promise.resolve()
  const drain = () => (sending ??= (async () => {
    while (queue.length && socket.readyState === 1) {
      const data = queue.shift()!
      const body = typeof data === 'string' ? { text: data } : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      await invoke('voice_send', body as Record<string, unknown>).catch(() => {})
    }
    sending = null
  })())
  void Promise.all([core(), closing]).then(([{ Channel, invoke }]) => {
    if (socket.readyState === 3) return
    const channel = new Channel<unknown>()
    channel.onmessage = (frame) => {
      if (socket.readyState === 3) return
      if (frame instanceof ArrayBuffer) return socket.onmessage?.({ data: frame })
      const control = (frame as { __voice?: string; code?: number; reason?: string }).__voice
      if (control === 'open') {
        socket.readyState = 1
        socket.onopen?.()
      } else if (control === 'close') {
        socket.readyState = 3
        socket.onclose?.({ code: (frame as { code: number }).code, reason: (frame as { reason?: string }).reason ?? '' })
      } else socket.onmessage?.({ data: JSON.stringify(frame) })
    }
    return invoke('voice_open', { query, channel, ...(leaveOther && { leaveOther }) })
  }).catch(() => {
    socket.readyState = 3
    socket.onclose?.({ code: 1006, reason: 'Could not start voice in the app. Join again to retry.' })
  })
  return socket as unknown as WebSocket
}

// Any of the hub's client sockets, held by the app (feature `hub-socket`, apps/desktop sockets.rs),
// for the same reason as voice above: the page cannot reach the hub itself. The app opens only the
// paths on its own list. Behaves as the part of WebSocket its callers use; frames go one at a time,
// in order. Incoming: bytes as ArrayBuffer; a hub text frame arrives parsed, and is handed on as
// text; the app's own {__socket: 'open'} / {__socket: 'close', code, reason} drive the state.
export function nativeHubSocket(path: string, query: string): WebSocket {
  type Sent = string | ArrayBuffer | ArrayBufferView
  let id: number | null = null
  const socket = {
    readyState: 0 as number,
    binaryType: 'arraybuffer',
    onopen: null as null | (() => void),
    onclose: null as null | ((e: { code: number; reason: string }) => void),
    onmessage: null as null | ((e: { data: string | ArrayBuffer }) => void),
    send(data: Sent) {
      if (socket.readyState !== 1) return
      queue.push(data)
      void drain()
    },
    close() {
      if (socket.readyState >= 2) return
      socket.readyState = 3
      if (id !== null) void invoke('hub_socket_close', { id }).catch(() => {})
    },
  }
  const queue: Sent[] = []
  let sending = false
  const drain = async () => {
    if (sending || id === null) return
    sending = true
    const { invoke: raw } = await core()
    while (queue.length && socket.readyState === 1) {
      const data = queue.shift()!
      // Text as {id, text}; bytes as the raw body with the socket's id in a header.
      if (typeof data === 'string') await raw('hub_socket_send', { id, text: data }).catch(() => {})
      else await raw('hub_socket_send', data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength), { headers: { 'socket-id': String(id) } }).catch(() => {})
    }
    sending = false
  }
  void core()
    .then(async ({ Channel, invoke }) => {
      const channel = new Channel<unknown>()
      channel.onmessage = (frame) => {
        if (socket.readyState === 3) return
        if (frame instanceof ArrayBuffer) return socket.onmessage?.({ data: frame })
        if (typeof frame === 'string') return socket.onmessage?.({ data: frame })
        const control = (frame as { __socket?: string; code?: number; reason?: string }).__socket
        if (control === 'open') {
          socket.readyState = 1
          socket.onopen?.()
          void drain()
        } else if (control === 'close') {
          socket.readyState = 3
          socket.onclose?.({ code: (frame as { code?: number }).code ?? 1000, reason: (frame as { reason?: string }).reason ?? '' })
        } else socket.onmessage?.({ data: JSON.stringify(frame) })
      }
      id = await invoke<number>('hub_socket_open', { path, query, channel })
      void drain()
    })
    .catch(() => {
      socket.readyState = 3
      socket.onclose?.({ code: 1006, reason: 'The app could not open the connection.' })
    })
  return socket as unknown as WebSocket
}

/** A hub client socket: the page's own in a browser, the app's inside the app. */
export const hubSocket = (path: string, query: string): WebSocket | null =>
  !native ? new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}?${query}`) : appCan('hub-socket') ? nativeHubSocket(path, query) : null

// Workspace pages (a version's page_url, and the kit) are served by the hub. The app's web view
// cannot load the hub itself (only the app trusts its CA), so inside the app they load through the
// app's second scheme (workspace.rs). Call setWorkspaceOrigin once with workspace_origin from the
// hub's state; frames take their src from workspaceUrl.
export async function setWorkspaceOrigin(origin: string): Promise<void> {
  if (appCan('workspace')) await invoke('workspace_origin', { origin })
}

/** Where a frame loads a Workspace page from: `origin + pageUrl` in a browser, the app's scheme in the app. */
export function workspaceUrl(origin: string, pageUrl: string): string {
  if (!appCan('workspace')) return origin + pageUrl
  return (info?.platform === 'windows' || info?.platform === 'android' ? 'https://hubws.invalid' : 'hubws://localhost') + pageUrl
}

// Workspace sites (an agent's running web app) are served on the hub's private address with its CA, which
// the app's web view does not trust. The app frames each through a proxy of its own on this device's
// loopback (sites.rs); without the feature the page shows Open in browser instead.
/** Where a frame loads a Workspace site from in the app: its proxy on this device, given the item's `url`. */
export async function siteFrame(url: string): Promise<string> {
  return invoke<string>('site_frame', { url })
}

/** The app renews its connections to the hub and tries its events at once (feature hub-fresh); one without it goes on with its
 *  own tries. Then vocorum:hub-fresh tells the page to ask again. */
export const freshHub = () => appReady.then(async () => {
  if (!appCan('hub-fresh')) return
  await invoke('hub_fresh')
  window.dispatchEvent(new Event('vocorum:hub-fresh'))
})

// After a network change (iOS: vocorum:network; any: online), a return to the front after a while or
// Retry on the connection's pill (api.ts): a connection kept from before can be dead with nothing to
// say so for ~25 s.
export function installHubFresh() {
  if (!native) return
  void appReady.then(() => {
    if (!appCan('hub-fresh')) return
    const fresh = () => void freshHub().catch(() => {})
    window.addEventListener('vocorum:network', fresh)
    window.addEventListener('online', fresh)
    window.addEventListener('vocorum:resumed', (e) => void (((e as CustomEvent<{ hiddenMs?: number }>).detail?.hiddenMs ?? 0) > 10_000 && fresh()))
  })
}
