import { view } from './guests/view.ts'
import { Component, Profiler, StrictMode, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './motion.ts'
import './last-input.ts'
import './stylesheets.ts'
import './own-press.ts'
import './dead-taps.ts'
import { installAloud } from './aloud.ts'
import { App } from './App.tsx'
import { installAppMenu } from './app-menu.ts'
import { call } from './api.ts'
import { applyDisplay, savedDisplay } from './display.ts'
import { First, Head } from './first/First.tsx'
import { Icon } from './icons.tsx'
import { Questions } from './Confirm.tsx'
import { installCopy } from './copy-selection.ts'
import { keepFresh, uiMounted } from './fresh.ts'
import { forgetLastRead } from './last-read.ts'
import { programRan } from './chat-open.ts'
import { installKeyboardDock, installKeyboardOverlay } from './keyboard.ts'
import { installStatusTap } from './status-tap.ts'
import { hearNoRounds, installStill } from './still.ts'
import { installStraySelection } from './stray-selection.ts'
import { letGoMoved } from './let-go.ts'
import { playFromBlobs } from './linux-media.ts'
import { installAppLock } from './AppLock.tsx'
import { installHubFresh, linuxApp, native } from './native.ts'
import { markDesktop, markLane } from './viewport.ts'
import { SYSTEM_GLIDE } from './follow.ts'
import { installRegionFocus } from './region-focus.ts'
import { installSpelling } from './spelling.ts'
import { useBare } from './bare.ts'
import { rendered } from './perf.ts'
import { store } from './store.ts'
import { fault, installTelemetry } from './telemetry.ts'
import { installUsage } from './usage/state.ts'
import './outbox.ts'
import './uploads.ts'
import { TitleBar } from './TitleBar.tsx'
import { ErrorPills } from './ErrorPill.tsx'
import { UpdateCheck } from './UpdateCheck.tsx'
import { bringParts, onceThere } from './later.tsx'
import { ViewBar } from './guests/ViewBar.tsx'

programRan()
letGoMoved()
installKeyboardDock()
installKeyboardOverlay()
installStatusTap()
hearNoRounds()
installStill()
installStraySelection()
installAppMenu()
installHubFresh()
installAppLock()
markDesktop()
markLane()
// What the system springs by itself (69-gives.css).
document.documentElement.toggleAttribute('data-gives', SYSTEM_GLIDE)
installRegionFocus()
installAloud()
installSpelling()
installCopy()
if (linuxApp) playFromBlobs()
installTelemetry({
  state: () => store.data.state,
  subscribe: store.subscribe,
  send: (batch, keepalive) => call<{ on: boolean; gen?: number }>('/client/telemetry', { method: 'POST', json: batch, keepalive }),
})
installUsage()
keepFresh((check) => store.onEvent((type) => void ((type === 'RESYNC' || type === 'GREETED' || type === 'APP_BUILD') && check())))

// Committed with the rest of the tree, or not at all: the desktop and phone apps keep an interface
// update only once it has said this (fresh.ts).
function Mounted() {
  useEffect(uiMounted, [])
  return null
}

// A rendering failure must not leave a blank window or promote a failed
// interface. Reload is deliberate; never start an automatic reload loop.
class AppBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false, why: '' }
  static getDerivedStateFromError() { return { failed: true } }
  private caught = false
  // Several parts can fail in one go: the first is the cause to tell.
  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (this.caught) return
    this.caught = true
    forgetLastRead()
    this.setState({ why: fault('app', error, info.componentStack) })
  }
  render() {
    if (!this.state.failed) return this.props.children
    const words = (
      <>
        <Head title="Something went wrong"><p>Reload Vocorum to try again.</p></Head>
        <button type="button" className="button success wide" onClick={() => location.reload()}>Reload</button>
        {this.state.why && (
          <details className="first-rows first-why">
            <summary className="first-row"><i className="first-sign"><Icon name="info" size={18} /></i><span>Details</span><Icon name="chevron" size={18} /></summary>
            <pre>{this.state.why}</pre>
          </details>
        )}
      </>
    )
    return (
      <Without words={words}>
        <First state="failed" role="alert"><Bare />{words}</First>
      </Without>
    )
  }
}
// Nothing of the app stands (fresh.ts).
function Bare() {
  useBare()
  return null
}
// What broke the app can break the picture over its words too: they stand without it then.
class Without extends Component<{ words: ReactNode; children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? <div className="login"><div className="login-card" role="alert">{this.props.words}</div></div> : this.props.children
  }
}

bringParts()
applyDisplay(savedDisplay())
onceThere(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TitleBar />
    {view && <ViewBar />}
    <AppBoundary>
      <Profiler id="app" onRender={rendered}>
        <App />
      </Profiler>
      <Questions />
      <UpdateCheck />
      <ErrorPills />
      <Mounted />
    </AppBoundary>
  </StrictMode>,
))

if (!view && 'serviceWorker' in navigator && window.isSecureContext && !native) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {})
}
