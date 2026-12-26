import { view } from './guests/view.ts'
import { Component, Profiler, StrictMode, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './motion.ts'
import './last-input.ts'
import './stylesheets.ts'
import './own-press.ts'
import './dead-taps.ts'
import { App } from './App.tsx'
import { installAppMenu } from './app-menu.ts'
import { call } from './api.ts'
import { applyDisplay, savedDisplay } from './display.ts'
import { installEmojiCopy } from './emoji.tsx'
import { keepFresh, uiMounted } from './fresh.ts'
import { forgetLastRead } from './last-read.ts'
import { installKeyboardDock, installKeyboardOverlay } from './keyboard.ts'
import { installStatusTap } from './status-tap.ts'
import { hearNoRounds, installStill } from './still.ts'
import { installStraySelection } from './stray-selection.ts'
import { letGoMoved } from './let-go.ts'
import { playFromBlobs } from './linux-media.ts'
import { installAppLock } from './AppLock.tsx'
import { installHubFresh, linuxApp, native } from './native.ts'
import { markDesktop, markLane } from './viewport.ts'
import { installRegionFocus } from './region-focus.ts'
import { installSpelling } from './spelling.ts'
import { rendered } from './perf.ts'
import { store } from './store.ts'
import { fault, installTelemetry } from './telemetry.ts'
import { installUsage } from './usage/state.ts'
import './outbox.ts'
import './uploads.ts'
import { TitleBar } from './TitleBar.tsx'
import { ErrorPills } from './ErrorPill.tsx'
import { UpdateCheck } from './UpdateCheck.tsx'
import { ViewBar } from './guests/ViewBar.tsx'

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
installRegionFocus()
installSpelling()
installEmojiCopy()
if (linuxApp) playFromBlobs()
installTelemetry({
  state: () => store.data.state,
  subscribe: store.subscribe,
  send: (batch, keepalive) => call<{ on: boolean; gen?: number }>('/client/telemetry', { method: 'POST', json: batch, keepalive }),
})
installUsage()
keepFresh((check) => store.onEvent((type) => void ((type === 'RESYNC' || type === 'APP_BUILD') && check())))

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
    return (
      <div className="login">
        <div className="login-card" role="alert">
          <div className="login-head">
            <h1>Something went wrong</h1>
            <p>Reload Vocorum to try opening this view again.</p>
          </div>
          <button type="button" className="button success wide" onClick={() => location.reload()}>Reload</button>
          {this.state.why && (
            <details className="login-why">
              <summary>Details</summary>
              <pre>{this.state.why}</pre>
            </details>
          )}
        </div>
      </div>
    )
  }
}

applyDisplay(savedDisplay())
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TitleBar />
    {view && <ViewBar />}
    <AppBoundary>
      <Profiler id="app" onRender={rendered}>
        <App />
      </Profiler>
      <UpdateCheck />
      <ErrorPills />
      <Mounted />
    </AppBoundary>
  </StrictMode>,
)

if (!view && 'serviceWorker' in navigator && window.isSecureContext && !native) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {})
}
