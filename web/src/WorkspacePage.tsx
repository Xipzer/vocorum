// A page an agent wrote, live in the Workspace. The hub serves it with no origin (a sandbox
// policy in the response, and on the frame): it has no cookies, no storage and no network, and
// cannot reach the app around it. What it may ask of the Workspace goes over postMessage, a
// subset of MCP Apps (JSON-RPC 2.0, web/workspace-kit): put words in his message box for him to
// send, open a link after he agrees, learn the theme and the size it is shown at, and ask the
// agent that published it for something by name (the hub hands that to the agent's machine alone).
// A Briefing in a page (docs/briefing.md) keeps its draft here, since the page has no
// storage, and its Send is checked and worded here with the model the kit draws it with.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ApiError, call } from './api.ts'
import { store, useStore } from './store.ts'
import { tipDue, type Tip } from '../../src/tips.ts'
import { failureText } from './failure.ts'
import { navigationViewer } from './navigation-viewer.ts'
import { can, P } from './perms.ts'
import { refusesMessage } from './takes-message.ts'
import { answersOf, answersText, carryPicks, checkBriefing, checkPicks, NEWEST_ONLY, type Picks, type Sent } from '../../src/briefing.ts'
import { Dialog } from './Dialog.tsx'
import { LitIcon } from './Empty.tsx'
import { Icon } from './icons.tsx'
import { W } from './menu-words.ts'
import { typeIntoBox } from './message-box.ts'
import { appCan, appReady, native } from './native.ts'
import { timeZone } from './time-format.ts'
import { isPhone } from './viewport.ts'
import { Coming, PageWaits } from './LoadingRows.tsx'
import type { ItemPlace } from './item-places.ts'
import { usePageArrival, wordsOf } from './page-arrival.ts'
import { SourceText, TextWait, useText } from './Workspace.tsx'
import { VersionStep, WorkspaceLink } from './WorkspaceAction.tsx'
import { Frame } from './Frame.tsx'
import { answerTargetReady, pageLink, pageSrc, type ItemVersion, type WorkspaceItem } from './workspace-items.ts'
import { openOutside } from './outside.ts'
import { inSentence } from './direction.ts'

const PROTOCOL = '2026-01-26'
const SANDBOX = 'allow-scripts allow-forms allow-modals'
// What a page may put in the message box at once, and how often.
const MESSAGE_MAX = 4000
const MESSAGE_EVERY_MS = 1000
const ACTION_EVERY_MS = 1000
const REFRESHING = 'Workspace is refreshing. Try again in a moment.'

type Display = 'inline' | 'fullscreen'
type Rpc = { jsonrpc: '2.0'; id?: string | number; method?: string; params?: unknown }

// The app's theme as the page's kit names it. Kit v2 and later take the app's own ids (vocorum,
// light, ash, dark, onyx). Kit v1, and a page that is not the kit's, keep v1's words, which are
// served immutable: 'og' is Discord's dark look and 'dark' is ours; Discord's dark themes draw as
// its og there, Light (no v1 sheet) as ours. The kit names its version in ui/initialize.
const appTheme = () => document.documentElement.dataset['theme'] || 'vocorum'
const V1_THEME: Record<string, string> = { dark: 'og', og: 'og', ash: 'og', onyx: 'og' }
export const kitTheme = (kit: number, theme = appTheme()) => (kit >= 2 ? (theme === 'og' ? 'dark' : theme) : (V1_THEME[theme] ?? 'dark'))
const kitOf = (params: unknown) => Number(/^vocorum-kit-v(\d+)$/.exec(String((params as { appInfo?: { version?: unknown } } | null)?.appInfo?.version ?? ''))?.[1] ?? 1)
// Tips the kit draws itself, as the page cannot know what he was told: those still due go with the theme.
const PAGE_TIPS: readonly Tip[] = ['viewer-zoom']
// `workspace`: the version shown and the newest, so a page can say an earlier one cannot answer.
const hostContext = (frame: HTMLIFrameElement, display: Display, shown: { v: number; newest: number }, kit: number) => ({
  theme: kitTheme(kit),
  tips: PAGE_TIPS.filter((id) => tipDue(store.data.state?.tips, id)),
  workspace: shown,
  displayMode: display,
  availableDisplayModes: ['inline', 'fullscreen'],
  containerDimensions: { width: Math.round(frame.clientWidth), height: Math.round(frame.clientHeight) },
  locale: navigator.language,
  timeZone: timeZone(),
  platform: isPhone() ? 'mobile' : native ? 'desktop' : 'web',
})

// The words of a `ui/message`: one text item, or a list of them.
function messageText(params: unknown): string {
  const content = (params as { content?: unknown } | null)?.content
  const items = Array.isArray(content) ? content : content ? [content] : []
  return items.map((c) => ((c as { type?: string; text?: unknown })?.type === 'text' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).filter(Boolean).join('\n').trim()
}

// A Briefing's draft on this device, by thread, page and Briefing: kept as he answers, gone once
// it is sent. The page itself has no storage.
const fileId = (version: ItemVersion) => /\/attachments\/(\d+)\//.exec(version.url)?.[1]
// An item can close and come back as v1. Namespace by the immutable first
// file, not the expiring signature. A tab's own edits outrank another's.
function reader(thread: string) {
  const channel = store.channel(thread)
  return channel?.permissions != null && can(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY, channel) ? navigationViewer(store.data.state) : undefined
}
function sendRefusal(thread: string, item: WorkspaceItem) {
  const channel = store.channel(thread)
  const closed = channel && refusesMessage(channel)
  if (closed && closed.by !== 'rights') return `${closed.words}.`
  if (!channel || closed || channel.thread_metadata?.archived) return 'You cannot send answers here.'
  return answerTargetReady(thread, item) ? null : REFRESHING
}
function draftKey(viewer: string, thread: string, item: WorkspaceItem, id: string, v: number) {
  const first = item.versions.find(x => x.v === 1)
  const generation = first && fileId(first)
  if (!generation) throw Error('Missing original page')
  return `ws-private:${viewer}:${thread}:${item.id}:${generation}:${id}:${v}`
}
function saveDraft(key: string, picks: object) {
  const value = JSON.stringify(picks)
  sessionStorage.setItem(key, value)
  localStorage.setItem(key, value)
  return value
}
function validDraft(value: unknown): value is Picks {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every(p => p && typeof p === 'object' && !Array.isArray(p) &&
    Object.keys(p).length > 0 && Object.entries(p).every(([k,v]) =>
      k === 'skip' ? v === true && Object.keys(p).length === 1 :
      k === 'ticked' ? Array.isArray(v) && v.every(x => typeof x === 'string') :
      (k === 'choice' || k === 'text') && typeof v === 'string'))
}
function readDraft(viewer: string, thread: string, item: WorkspaceItem, id: string, sent: Sent | null): Picks | null {
  if (sent?.v === item.v) return null
  // Unscoped legacy records have no evidence of authorship. Leave them in place.
  for (const {v} of [...item.versions].reverse()) {
    if (v < (sent?.v ?? 1) || v > item.v) continue
    for (const area of ['sessionStorage', 'localStorage'] as const) {
      try {
        const raw = window[area].getItem(draftKey(viewer, thread, item, id, v))
        if (raw === null) continue
        const parsed: unknown = JSON.parse(raw)
        if (validDraft(parsed)) return parsed
      } catch { /* Try the other copy, then the previous version. */ }
    }
  }
  return null
}
/** By what a page's words are asked for (page-arrival.ts). */
export const pageFile = (version: ItemVersion): [string, string] => [fileId(version) ?? version.at, wordsOf(version.url)]
/** How many of a form's questions he has picked on this device and not sent. */
export function pickedHere(thread: string, item: WorkspaceItem, form: string): number {
  const viewer = reader(thread)
  if (!viewer || !item.versions.some((x) => x.v === 1 && fileId(x))) return 0
  return Object.keys(readDraft(viewer, thread, item, form, lastSent(item, form, item.v, store.data.state?.me.id ?? '')) ?? {}).length
}
// What was last sent from this Briefing, from this version or an earlier one.
function lastSent(item: WorkspaceItem, id: string, upTo: number, viewer: string): Sent | null {
  const sent = (item.answers ?? []).filter((a) => a.user_id === viewer && a.briefing === id && a.v <= upTo).at(-1)
  return sent ? { v: sent.v, at: sent.at, picks: sent.picks, user: sent.user_id } : null
}
const BRIEFING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/

const outside = (value: unknown) => {
  const url = typeof value === 'string' ? URL.parse(value) : null
  return url && /^https?:$/.test(url.protocol) ? url : null
}

/** The header tools and the body for one version of a page. `onCompose`: words went into the message box. */
export function usePage({ thread, item, place, onBusy, v, display, onV, onCompose }: { thread: string; item: WorkspaceItem; place: ItemPlace; /** He types in it, or a film plays. */ onBusy: (busy: boolean) => void; v: number; display: Display; onV: (v: number) => void; onCompose: () => void }) {
  const version: ItemVersion = item.versions[Math.min(v, item.versions.length - 1)]!
  const link = pageLink(version)
  // An app from before it could frame pages (its policy allows no frame at all) offers the download.
  const [frames, setFrames] = useState(() => !native || appCan('workspace'))
  useEffect(() => {
    if (native) void appReady.then(() => setFrames(appCan('workspace')))
  }, [])
  const [source, setSource] = useState(false)
  const [reloads, setReloads] = useState(0)
  // A version's address is fixed when it is first shown: the hub signs a fresh link on every read
  // of the list (any item's change, an answer kept), and a new address would reload the page and
  // lose what he was doing in it. The first link stays valid for as long as the page is open.
  const viewer = useStore(() => reader(thread))
  const tips = useStore(() => PAGE_TIPS.filter((id) => tipDue(store.data.state?.tips, id)).join())
  const attachment = fileId(version)
  const identity = `${viewer ?? 'hidden'}:${thread}:${item.id}:${version.v}:${attachment ?? version.at}:${reloads}`
  const src = useMemo(() => pageSrc(version), [identity]) // eslint-disable-line react-hooks/exhaustive-deps
  const [asked, setAsked] = useState<{ url: URL; identity: string; settle: (open: boolean) => void } | null>(null)
  // A request belongs to the page that made it. Another version, a replacement or a reload is a
  // different page: the request is refused for the one that went, never answered for the new one.
  const gone = asked && asked.identity !== identity ? asked : null
  useLayoutEffect(() => {
    if (!gone) return
    gone.settle(false)
    // Its opener was the page that went: keep the keyboard in the Workspace.
    if (document.activeElement === document.body) frame.current?.closest<HTMLElement>('.workspace-pop')?.focus({ preventScroll: true })
  }, [gone])
  const reading = useText(source ? version.url : null)
  const { text } = reading
  const frame = useRef<HTMLIFrameElement>(null)
  // Bind both kinds of answer to the displayed file. The list can have holes.
  const view = { display, onCompose, onV, thread, item: item.id, hub: item, title: item.title, v: version.v, attachment, newest: item.v, last: item.versions.length - 1, identity }
  // A replacement page is a new action target, even under the same item ID.
  const lastAction = useRef<{ attachment?: string; at: number } | null>(null)
  // Times on the steady clock: a time sync stepping the wall clock must not open or shut these.
  const live = useRef({ ...view, asking: false, said: -Infinity, kit: 1 })
  Object.assign(live.current, view)

  // The bridge: only this frame's own window is heard, and every request is answered.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const el = frame.current
      const shown = el?.contentWindow
      if (!el || !shown || e.source !== shown) return
      const m = e.data as Rpc | null
      if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string' || m.id === undefined) return
      const reply = (result: object) => shown.postMessage({ jsonrpc: '2.0', id: m.id, result }, '*')
      const refuse = (message: string, code = -32000) => shown.postMessage({ jsonrpc: '2.0', id: m.id, error: { code, message } }, '*')
      const state = live.current
      if (m.method === 'ui/initialize') {
        state.kit = kitOf(m.params)
        return reply({ protocolVersion: PROTOCOL, hostInfo: { name: 'Vocorum', version: '1' }, hostCapabilities: { openLinks: {}, message: { text: {} } }, hostContext: hostContext(el, state.display, { v: state.v, newest: state.newest }, state.kit) })
      }
      if (m.method === 'ping') return reply({})
      // What it asks for after it was put as he left it, and before he presses something himself, he asked for long ago.
      if (page.current.returns() && /^(ui\/(message|open-link)|vocorum\/(action|briefing\/send))$/.test(m.method)) { page.current.tell('asked'); return refuse('Not now.') }
      if (/^(ui\/(message|open-link)|vocorum\/action)$/.test(m.method)) page.current.tell('asked')
      if (m.method === 'vocorum/briefing/state') page.current.tell('answers')
      if (m.method === 'vocorum/tip') {
        const told = (m.params ?? {}) as { id?: unknown; done?: unknown }
        const id = PAGE_TIPS.find((one) => one === told.id)
        if (!id) return refuse('No such tip.')
        store.countTip(id, told.done === true)
        return reply({})
      }
      if (m.method === 'ui/message') {
        const words = messageText(m.params)
        if (!words) return refuse('The message is empty.')
        if (words.length > MESSAGE_MAX) return refuse(`The message is over ${MESSAGE_MAX} characters.`)
        if (performance.now() - state.said < MESSAGE_EVERY_MS) return refuse('Too soon after the last message.')
        // Into his message box, under the page's name; he reads it and presses Send.
        if (!typeIntoBox(`[${state.title}] ${words}`)) return refuse('There is no message box to write in here.')
        page.current.tell('sent')
        state.said = performance.now()
        state.onCompose()
        return reply({})
      }
      if (m.method === 'ui/open-link') {
        const url = outside((m.params as { url?: unknown } | null)?.url)
        if (!url) return refuse('Only http and https links can be opened.')
        if (state.asking) return refuse('Another link is waiting for an answer.')
        state.asking = true
        return setAsked({
          url,
          identity: state.identity,
          settle: (open) => {
            state.asking = false
            setAsked(null)
            if (!open) return refuse('The link was not opened.')
            openOutside(url.href)
            reply({})
          },
        })
      }
      if (m.method === 'vocorum/action' || m.method === 'vocorum/briefing/send') {
        if (state.v !== state.newest) return refuse(`${NEWEST_ONLY}.`)
        if (!state.attachment) return refuse('This page cannot send answers.')
      }
      const repeated = () => lastAction.current && lastAction.current.attachment === state.attachment && performance.now() - lastAction.current.at < ACTION_EVERY_MS
      if (m.method === 'vocorum/action') {
        const { name, data } = (m.params ?? {}) as { name?: unknown; data?: unknown }
        if (typeof name !== 'string' || !name) return refuse('An action needs a name.')
        const refusal = sendRefusal(state.thread, state.hub)
        if (refusal) return refuse(refusal)
        if (repeated()) return refuse('Too soon after the last action.')
        lastAction.current = { attachment: state.attachment, at: performance.now() }
        // The hub hands it to the machine that published the page, and says whether its agent took it.
        return void call<{ result: 'done' | 'unanswered' }>(`/client/threads/${state.thread}/workspace/${state.item}/actions`, { method: 'POST', json: { v: state.v, attachment: state.attachment, name, data: data ?? null } }).then(
          (answer) => {
            if (answer.result !== 'done') return refuse('The agent did not answer.')
            if (frame.current === el) page.current.tell('sent')
            reply({})
          },
          (error: unknown) => refuse(error instanceof ApiError && error.status === 404 ? 'This hub does not take actions from pages yet.' : failureText(error, 'The action could not be sent.')),
        )
      }
      if (m.method === 'vocorum/open-newest') {
        state.onV(state.last)
        return reply({})
      }
      const params = (m.params ?? {}) as { id?: unknown; picks?: unknown; briefing?: unknown }
      const id = typeof params.id === 'string' && BRIEFING_ID.test(params.id) ? params.id : null
      if (m.method.startsWith('vocorum/briefing/') && !id) return refuse('A Briefing needs its id.')
      // What he had picked before (this device), and what was sent from this page already.
      // Sent answers belong to the account. Unsent edits belong to this hub, device and account.
      const owner = reader(state.thread)
      const user = store.data.state?.me.id
      if (!owner || !user || !state.hub.versions.some(x => x.v === 1 && fileId(x))) return refuse('This page cannot access answers.')
      if (m.method === 'vocorum/briefing/state') {
        const sent = lastSent(state.hub, id!, state.v, user)
        return reply({ draft: state.v === state.newest ? readDraft(owner, state.thread, state.hub, id!, sent) : null, sent })
      }
      if (m.method === 'vocorum/briefing/draft') {
        if (state.v !== state.newest) return refuse(`${NEWEST_ONLY}.`)
        const picks = params.picks && typeof params.picks === 'object' && !Array.isArray(params.picks) ? params.picks : {}
        try {
          if (!validDraft(picks)) return refuse('Invalid draft.')
          saveDraft(draftKey(owner, state.thread, state.hub, id!, state.v), picks)
        } catch {
          return refuse('The draft could not be kept on this device.')
        }
        return reply({})
      }
      // One Send: checked against the page's Briefing, worded once (a line per item and the skill's
      // answers), and handed to the agent as one action; the hub keeps it once the agent took it.
      if (m.method === 'vocorum/briefing/send') {
        const checked = checkBriefing(params.briefing)
        if ('invalid' in checked) return refuse(checked.invalid)
        if (checked.briefing.id !== id) return refuse('The Briefing and its id differ.')
        const picks = checkPicks(checked.briefing, params.picks)
        if ('invalid' in picks) return refuse(picks.invalid)
        const before = lastSent(state.hub, id!, state.v - 1, user)
        const text = answersText(checked.briefing, picks.picks, before ? carryPicks(checked.briefing, before.picks) : undefined)
        const data = { briefing: id, picks: picks.picks, answers: answersOf(checked.briefing, picks.picks), text }
        // Both immutable kits cancel their delayed save on Send. Persist the
        // exact validated submission here before handing anything to the hub.
        const key = draftKey(owner, state.thread, state.hub, id!, state.v)
        const submittedVersion = state.v
        let saved: string
        try { saved = saveDraft(key, picks.picks) }
        catch { return refuse('The draft could not be kept on this device.') }
        // Send cancels the kit's delayed save even if posting was just revoked.
        // Keep the validated edit for its reader before checking write access.
        const refusal = sendRefusal(state.thread, state.hub)
        if (refusal) return refuse(refusal)
        if (repeated()) return refuse('Too soon after the last send.')
        lastAction.current = { attachment: state.attachment, at: performance.now() }
        return void call<{ result: 'done' | 'unanswered'; sent?: { v: number; at: string; picks: Picks; user_id: string } }>(`/client/threads/${state.thread}/workspace/${state.item}/actions`, { method: 'POST', json: { v: state.v, attachment: state.attachment, name: 'briefing', data } }).then(
          (answer) => {
            if (answer.result !== 'done' || !answer.sent) return refuse('The agent did not answer. Your answers are kept: send again.')
            if (answer.sent.v !== submittedVersion || answer.sent.user_id !== user || reader(thread) !== owner || frame.current !== el) return refuse('The reply was for another viewer or version.')
            try {
              if (sessionStorage.getItem(key) === saved) sessionStorage.removeItem(key)
              if (localStorage.getItem(key) === saved) localStorage.removeItem(key)
            } catch { /* The stored reply is authoritative. */ }
            reply({ sent: { v: answer.sent.v, at: answer.sent.at, picks: answer.sent.picks, user: answer.sent.user_id } })
          },
          (error: unknown) => refuse(error instanceof ApiError && error.status === 404 ? 'This hub does not take answers from pages yet.' : failureText(error, 'The answers could not be sent.')),
        )
      }
      refuse('Method not found', -32601)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const arrival = usePageArrival(frame, { key: identity, thread, id: attachment ?? version.at, url: version.url, src, on: Boolean(src) && frames && !source, place, onBusy })
  const page = useRef(arrival)
  page.current = arrival

  // The page hears when the size it is shown at, its display mode or the app's theme changes.
  useEffect(() => {
    const el = frame.current
    if (!el || source) return
    let timer = 0
    const tell = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => el.contentWindow?.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: hostContext(el, live.current.display, { v: live.current.v, newest: live.current.newest }, live.current.kit) }, '*'), 120)
    }
    const size = new ResizeObserver(tell)
    size.observe(el)
    const look = new MutationObserver(tell)
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    // A newer version arrived while this one is shown: the page hears it is now an earlier one.
    tell()
    return () => {
      window.clearTimeout(timer)
      size.disconnect()
      look.disconnect()
    }
  }, [source, display, identity, arrival.src, item.v, tips])

  // Loaded anew it is as its agent made it, with the words he typed in it.
  const again = () => {
    const left = place.read<{ steps?: unknown[][] }>('page')
    if (left?.steps) place.write('page', { ...left, steps: left.steps.filter((step) => step[1] !== 'press') })
    setReloads((r) => r + 1)
  }
  const n = item.versions.length
  const target = (at: number) => {
    const file = item.versions[at]
    return file && JSON.stringify([item.machine, item.id, file.v, fileId(file) ?? file.at])
  }
  const from = target(v)!
  const tools = (
    <>
      {n > 1 && (
        <span className="look-versions" role="group" aria-label="Versions" data-key-repeat="">
          <VersionStep from={from} to={target(v - 1)} className="icon-button" disabled={v === 0} onClick={() => onV(v - 1)} aria-label="Older version" title="Older version">
            <Icon name="chevron" className="flip" />
          </VersionStep>
          <span className="num">
            v{version.v}/{item.v}
          </span>
          <VersionStep from={from} to={target(v + 1)} className="icon-button" disabled={v === n - 1} onClick={() => onV(v + 1)} aria-label="Newer version" title="Newer version">
            <Icon name="chevron" />
          </VersionStep>
        </span>
      )}
      <button className="icon-button" aria-pressed={source} onClick={() => setSource(!source)} aria-label={source ? 'Show the page' : "Show the page's source"} title={source ? 'Preview' : 'Source'}>
        <Icon name="code" />
      </button>
      {frames && (
        <button className="icon-button" disabled={source} onClick={again} aria-label="Reload the page" title="Reload">
          <Icon name="retry" />
        </button>
      )}
      {link && (
        <WorkspaceLink file={from} className="icon-button" href={link} target="_blank" rel="noopener noreferrer" aria-label="Open in the browser" title="Open in the browser">
          <Icon name="external" />
        </WorkspaceLink>
      )}
      <WorkspaceLink file={from} className="icon-button" href={version.url} download={version.filename} aria-label="Download" title="Download">
        <Icon name="download" />
      </WorkspaceLink>
    </>
  )
  // An earlier version of a page: its buttons cannot reach the agent, so it says so, with the way
  // to the newest. Drawn by the Workspace for every page, whatever the page itself does.
  const earlier = version.v !== item.v && !source && frames && src
  const body = (
    <>
      {earlier && (
        <div className="wsp-older" role="status">
          <Icon name="clock" size={16} />
          <span>
            An earlier version (v{version.v} of {item.v}). {NEWEST_ONLY}.
          </span>
          <VersionStep from={from} to={target(n - 1)} className="button" disabled={item.versions.at(-1)?.v !== item.v} onClick={() => onV(n - 1)}>
            Open the newest
          </VersionStep>
        </div>
      )}
      {source ? (
        <div className="look-body">
          {text === null ? (
            <TextWait {...reading} />
          ) : (
            <SourceText lang="html" text={text} />
          )}
        </div>
      ) : !frames ? (
        <div className="wsp-empty">
          <LitIcon icon="download" />
          <p>This version of the app cannot show pages.</p>
          <p className="ws-meta">Update the app, or download the page and open it in a browser.</p>
          <WorkspaceLink file={from} className="button success wsp-download" href={version.url} download={version.filename}>
            Download {inSentence(version.filename)}
          </WorkspaceLink>
        </div>
      ) : src ? (
        <div className="wsp-arriving" data-waiting={arrival.here ? undefined : ''}>
          {arrival.problem ? <TextWait problem={arrival.problem} retry={arrival.retry} /> : (
            <>
              <Frame key={identity} ref={frame} className="wsp-frame" src={arrival.src!} sandbox={SANDBOX} referrerPolicy="no-referrer" title={item.title} onLoad={arrival.onLoad} />
              {!arrival.here && <PageWaits label="Loading the page" />}
              {arrival.coming && <Coming {...arrival.coming} what={arrival.here ? arrival.coming.what : undefined} />}
            </>
          )}
        </div>
      ) : (
        <div className="wsp-empty">
          <LitIcon icon="file" />
          <p>This version has no page to show.</p>
        </div>
      )}
      {asked && !gone && (
        <Dialog
          title="Open this link?"
          onClose={() => asked.settle(false)}
          onSubmit={() => asked.settle(true)}
          footer={
            <>
              <button type="button" className="button" onClick={() => asked.settle(false)}>
                Cancel
              </button>
              <button type="submit" className="button success">
                {W.openLink}
              </button>
            </>
          }
        >
          <p className="wsp-link-ask">
            The page <b dir="auto">{item.title}</b> wants to open
          </p>
          <p className="wsp-link-url">{asked.url.href}</p>
        </Dialog>
      )}
    </>
  )
  return { version, tools, body, earlier: Boolean(earlier) }
}
