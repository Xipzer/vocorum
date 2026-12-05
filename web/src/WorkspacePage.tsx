// A page an agent wrote, live in the Workspace. The hub serves it with no origin (a sandbox
// policy in the response, and on the frame): it has no cookies, no storage and no network, and
// cannot reach the app around it. What it may ask of the Workspace goes over postMessage, a
// subset of MCP Apps (JSON-RPC 2.0, web/workspace-kit): put words in his message box for him to
// send, open a link after he agrees, learn the theme and the size it is shown at, and ask the
// agent that published it for something by name (the hub hands that to the agent's machine alone).

import { useEffect, useRef, useState } from 'react'
import { ApiError, call } from './api.ts'
import { Dialog } from './Dialog.tsx'
import { highlight } from './highlight.tsx'
import { Icon } from './icons.tsx'
import { typeIntoBox } from './message-box.ts'
import { appCan, appReady, native } from './native.ts'
import { isPhone } from './viewport.ts'
import { useText } from './Workspace.tsx'
import { pageLink, pageSrc, type ItemVersion, type WorkspaceItem } from './workspace-items.ts'

const PROTOCOL = '2026-01-26'
const SANDBOX = 'allow-scripts allow-forms allow-modals'
// What a page may put in the message box at once, and how often.
const MESSAGE_MAX = 4000
const MESSAGE_EVERY_MS = 1000
const ACTION_EVERY_MS = 1000

type Display = 'inline' | 'fullscreen'
type Rpc = { jsonrpc: '2.0'; id?: string | number; method?: string; params?: unknown }

const theme = () => (document.documentElement.dataset['theme'] === 'og' ? 'og' : 'dark')
const hostContext = (frame: HTMLIFrameElement, display: Display) => ({
  theme: theme(),
  displayMode: display,
  availableDisplayModes: ['inline', 'fullscreen'],
  containerDimensions: { width: Math.round(frame.clientWidth), height: Math.round(frame.clientHeight) },
  locale: navigator.language,
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  platform: isPhone() ? 'mobile' : native ? 'desktop' : 'web',
})

// The words of a `ui/message`: one text item, or a list of them.
function messageText(params: unknown): string {
  const content = (params as { content?: unknown } | null)?.content
  const items = Array.isArray(content) ? content : content ? [content] : []
  return items.map((c) => ((c as { type?: string; text?: unknown })?.type === 'text' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).filter(Boolean).join('\n').trim()
}

const outside = (value: unknown) => {
  const url = typeof value === 'string' ? URL.parse(value) : null
  return url && /^https?:$/.test(url.protocol) ? url : null
}

/** The header tools and the body for one version of a page. `onCompose`: words went into the message box. */
export function usePage({ thread, item, v, display, onV, onCompose }: { thread: string; item: WorkspaceItem; v: number; display: Display; onV: (v: number) => void; onCompose: () => void }) {
  const version: ItemVersion = item.versions[Math.min(v, item.versions.length - 1)]!
  const src = pageSrc(version)
  const link = pageLink(version)
  // An app from before it could frame pages (its policy allows no frame at all) offers the download.
  const [frames, setFrames] = useState(() => !native || appCan('workspace'))
  useEffect(() => {
    if (native) void appReady.then(() => setFrames(appCan('workspace')))
  }, [])
  const [source, setSource] = useState(false)
  const [reloads, setReloads] = useState(0)
  const [asked, setAsked] = useState<{ url: URL; settle: (open: boolean) => void } | null>(null)
  const text = useText(source ? version.url : null)
  const frame = useRef<HTMLIFrameElement>(null)
  const live = useRef({ display, onCompose, thread, item: item.id, title: item.title, v: version.v, newest: item.v, asking: false, last: 0, acted: 0 })
  Object.assign(live.current, { display, onCompose, thread, item: item.id, title: item.title, v: version.v, newest: item.v })

  // The bridge: only this frame's own window is heard, and every request is answered.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const el = frame.current
      const page = el?.contentWindow
      if (!el || !page || e.source !== page) return
      const m = e.data as Rpc | null
      if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string' || m.id === undefined) return
      const reply = (result: object) => page.postMessage({ jsonrpc: '2.0', id: m.id, result }, '*')
      const refuse = (message: string, code = -32000) => page.postMessage({ jsonrpc: '2.0', id: m.id, error: { code, message } }, '*')
      const state = live.current
      if (m.method === 'ui/initialize') return reply({ protocolVersion: PROTOCOL, hostInfo: { name: 'Vocorum', version: '1' }, hostCapabilities: { openLinks: {}, message: { text: {} } }, hostContext: hostContext(el, state.display) })
      if (m.method === 'ping') return reply({})
      if (m.method === 'ui/message') {
        const words = messageText(m.params)
        if (!words) return refuse('The message is empty.')
        if (words.length > MESSAGE_MAX) return refuse(`The message is over ${MESSAGE_MAX} characters.`)
        if (Date.now() - state.last < MESSAGE_EVERY_MS) return refuse('Too soon after the last message.')
        // Into his message box, under the page's name; he reads it and presses Send.
        if (!typeIntoBox(`[${state.title}] ${words}`)) return refuse('There is no message box to write in here.')
        state.last = Date.now()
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
          settle: (open) => {
            state.asking = false
            setAsked(null)
            if (!open) return refuse('The link was not opened.')
            window.open(url.href, '_blank', 'noopener')
            reply({})
          },
        })
      }
      if (m.method === 'vocorum/action') {
        const { name, data } = (m.params ?? {}) as { name?: unknown; data?: unknown }
        if (typeof name !== 'string' || !name) return refuse('An action needs a name.')
        if (state.v !== state.newest) return refuse('Only the newest version of a page can ask its agent.')
        if (Date.now() - state.acted < ACTION_EVERY_MS) return refuse('Too soon after the last action.')
        state.acted = Date.now()
        // The hub hands it to the machine that published the page, and says whether its agent took it.
        return void call<{ result: 'done' | 'unanswered' }>(`/client/threads/${state.thread}/workspace/${state.item}/actions`, { method: 'POST', json: { v: state.v, name, data: data ?? null } }).then(
          (answer) => (answer.result === 'done' ? reply({}) : refuse('The agent did not answer.')),
          (error: unknown) => refuse(error instanceof ApiError && error.status === 404 ? 'This hub does not take actions from pages yet.' : error instanceof Error ? error.message : 'The action could not be sent.'),
        )
      }
      refuse('Method not found', -32601)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // The page hears when the size it is shown at, its display mode or the app's theme changes.
  useEffect(() => {
    const el = frame.current
    if (!el || source) return
    let timer = 0
    const tell = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => el.contentWindow?.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: hostContext(el, live.current.display) }, '*'), 120)
    }
    const size = new ResizeObserver(tell)
    size.observe(el)
    const look = new MutationObserver(tell)
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      window.clearTimeout(timer)
      size.disconnect()
      look.disconnect()
    }
  }, [source, display, version.v, reloads])

  const n = item.versions.length
  const tools = (
    <>
      {n > 1 && (
        <span className="look-versions" role="group" aria-label="Versions">
          <button className="icon-button" disabled={v === 0} onClick={() => onV(v - 1)} aria-label="Older version" title="Older version">
            <Icon name="chevron" size={16} className="flip" />
          </button>
          <span className="num">
            v{v + 1}/{n}
          </span>
          <button className="icon-button" disabled={v === n - 1} onClick={() => onV(v + 1)} aria-label="Newer version" title="Newer version">
            <Icon name="chevron" size={16} />
          </button>
        </span>
      )}
      <button className="icon-button" aria-pressed={source} onClick={() => setSource(!source)} aria-label={source ? 'Show the page' : "Show the page's source"} title={source ? 'Preview' : 'Source'}>
        <Icon name="code" size={20} />
      </button>
      {!source && frames && (
        <button className="icon-button" onClick={() => setReloads((r) => r + 1)} aria-label="Reload the page" title="Reload">
          <Icon name="retry" size={20} />
        </button>
      )}
      {link && (
        <a className="icon-button" href={link} target="_blank" rel="noopener noreferrer" aria-label="Open in the browser" title="Open in the browser">
          <Icon name="external" size={20} />
        </a>
      )}
      <a className="icon-button" href={version.url} download={version.filename} aria-label="Download" title="Download">
        <Icon name="download" size={20} />
      </a>
    </>
  )
  const body = (
    <>
      {source ? (
        <div className="look-body">
          {text === null ? (
            <div className="ws-meta ws-pad">…</div>
          ) : (
            <pre className="look-code">
              <code>{highlight('html', text)}</code>
            </pre>
          )}
        </div>
      ) : !frames ? (
        <div className="wsp-empty">
          <Icon name="download" size={28} />
          <p>This version of the app cannot show pages.</p>
          <p className="ws-meta">Update the app to see it here, or download the page and open it in a browser.</p>
          <a className="button medium primary wsp-download" href={version.url} download={version.filename}>
            Download {version.filename}
          </a>
        </div>
      ) : src ? (
        <iframe key={`${version.v}:${reloads}`} ref={frame} className="wsp-frame" src={src} sandbox={SANDBOX} referrerPolicy="no-referrer" title={item.title} />
      ) : (
        <div className="wsp-empty">
          <Icon name="file" size={28} />
          <p>This version has no page to show.</p>
        </div>
      )}
      {asked && (
        <Dialog
          title="Open this link?"
          onClose={() => asked.settle(false)}
          onSubmit={() => asked.settle(true)}
          footer={
            <>
              <button type="button" className="button medium" onClick={() => asked.settle(false)}>
                Cancel
              </button>
              <button type="submit" className="button medium primary">
                Open link
              </button>
            </>
          }
        >
          <p className="wsp-link-ask">
            The page <b>{item.title}</b> wants to open
          </p>
          <p className="wsp-link-url">{asked.url.href}</p>
        </Dialog>
      )}
    </>
  )
  return { version, tools, body }
}
