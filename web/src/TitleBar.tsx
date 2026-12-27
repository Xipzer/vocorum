// The desktop app's own title bar, as in Discord's app: one 32px strip across the window
// with where you are in the middle. On macOS the system's traffic lights sit in it on the
// left; on Windows our minimise, maximise and close sit on the right, drawn and sized like
// the system's own. On Linux, and in a browser, the window keeps its usual frame.

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'
import { invoke, native, whenStill } from './native.ts'
import { UpdateReadyButton } from './UpdateCheck.tsx'
import { HistoryButtons } from './HistoryButtons.tsx'
import { usePicture } from './picture.ts'

// An iPhone calls itself "like Mac OS X" and a large iPad "Macintosh": they are told apart by
// touch, and get no title bar (a phone has no window to drag, and the bar pushed the page down).
const ua = navigator.userAgent
const handheld = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
export const chrome: 'mac' | 'windows' | 'linux' | null = !native || handheld ? null : /Mac OS X|Macintosh/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : /Linux/.test(ua) && !/Android/.test(ua) ? 'linux' : null
if (chrome) document.documentElement.dataset['chrome'] = chrome

function ServerMark({ image, initials }: { image: string | null; initials: string }) {
  const [src, failed] = usePicture(image)
  return src ? <img className="titlebar-mark" src={src} alt="" onError={failed} /> : <i className="titlebar-mark" dir="auto">{initials}</i>
}
// Where you are (the server, Direct messages, a page), set by the app as you move, with its
// mark beside it as Discord shows the server's icon: a glyph, the server's image or its initials.
// None before the app is there: nor is there a way back or on. That is also while a first screen lies over it.
export type PlaceMark = { glyph: IconName } | { image: string | null; initials: string }
type Place = { text: string; mark: PlaceMark | null }
let place: Place | null = null, covered = 0
const listeners = new Set<() => void>()
const tell = () => { for (const f of listeners) f() }
export function setPlace(next: Place | null) {
  if (JSON.stringify(next) === JSON.stringify(place)) return
  place = next
  tell()
}
/** A first screen lies over the app. Returns the way to say that it goes. */
export function coverPlace() {
  covered++
  tell()
  return () => { covered--; tell() }
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}

type Action = 'minimize' | 'toggle_maximize' | 'close' | 'drag' | 'menu'
const act = (action: Action) => invoke('window_control', { action }).catch(() => {})

// The app window's own title follows the page's, for the taskbar and Alt+Tab.
if (native) {
  let last = ''
  const sync = () => {
    if (document.title === last) return
    last = document.title
    whenStill('title', () => void invoke('window_title', { title: last }).catch(() => {}))
  }
  const watch = () => {
    sync()
    new MutationObserver(sync).observe(document.head, { subtree: true, childList: true, characterData: true })
  }
  if (document.head) watch()
  else document.addEventListener('DOMContentLoaded', watch, { once: true })
}

let alertsTarget: HTMLDivElement | null = null
const targetListeners = new Set<() => void>()
function setAlertsTarget(el: HTMLDivElement | null) {
  alertsTarget = el
  for (const listener of targetListeners) listener()
}
function subscribeTarget(listener: () => void) {
  targetListeners.add(listener)
  return () => void targetListeners.delete(listener)
}
export function useAlertsTarget() {
  return useSyncExternalStore(subscribeTarget, () => alertsTarget)
}

export function TitleBar() {
  const at = useSyncExternalStore(subscribe, () => (covered ? null : place))
  if (!chrome) return null
  return (
    <WindowFrame className="titlebar">
      <HistoryButtons mac={chrome === 'mac'} shown={at !== null} />
      {at && <span className="titlebar-place">
        {at.mark && ('glyph' in at.mark ? <Icon name={at.mark.glyph} size={16} /> : <ServerMark {...at.mark} />)}
        <span dir="auto">{at.text}</span>
      </span>}
      <div className="window-tools"><UpdateReadyButton /><div id="desktop-alerts" ref={setAlertsTarget} hidden={!at} /></div>
    </WindowFrame>
  )
}

// A full-screen modal makes the app behind it inert. The active surface owns
// window dragging and controls, independently of the app's title and tools.
export function WindowFrame({ className, children }: { className: string; children?: ReactNode }) {
  const [maximized, setMaximized] = useState(false)
  const [focused, setFocused] = useState(() => document.hasFocus())
  useEffect(() => {
    if (!chrome) return
    const sync = () => void invoke<boolean>('window_maximized').then(setMaximized, () => {})
    const focus = () => setFocused(true)
    const blur = () => setFocused(false)
    sync()
    window.addEventListener('resize', sync)
    window.addEventListener('focus', focus)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('resize', sync)
      window.removeEventListener('focus', focus)
      window.removeEventListener('blur', blur)
    }
  }, [])
  if (!chrome) return null
  return (
    <div
      className={`${className}${focused ? '' : ' blurred'}`}
      onMouseDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
        // A double click maximises (Windows) or zooms (macOS), as on the system's own bar.
        if (e.detail === 2) void act('toggle_maximize')
        else void act('drag')
      }}
      onContextMenu={(e) => {
        // The window's own menu, as on the system's bar, its three buttons included.
        if (chrome !== 'windows' || (e.target as HTMLElement).closest('.window-tools, .history-buttons')) return
        e.preventDefault()
        void act('menu')
      }}
    >
      {children}
      {chrome === 'windows' && (
        <div className="titlebar-controls">
          <button onClick={() => void act('minimize')} aria-label="Minimise" tabIndex={-1}>
            <svg viewBox="0 0 10 10" aria-hidden>
              <path d="M0 5.5h10" />
            </svg>
          </button>
          <button onClick={() => void act('toggle_maximize')} aria-label={maximized ? 'Restore' : 'Maximise'} tabIndex={-1}>
            <svg viewBox="0 0 10 10" aria-hidden>
              {maximized ? <path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /> : <path d="M.5.5h9v9h-9z" />}
            </svg>
          </button>
          <button className="close" onClick={() => void act('close')} aria-label="Close" tabIndex={-1}>
            <svg viewBox="0 0 10 10" aria-hidden>
              <path d="m0 0 10 10M10 0 0 10" />
            </svg>
          </button>
        </div>
      )}
    </div>
  )
}
