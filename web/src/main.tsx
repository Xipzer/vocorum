import { Profiler, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './motion.ts'
import './stylesheets.ts'
import { App } from './App.tsx'
import './display.ts'
import { installEmojiCopy } from './emoji.tsx'
import { keepFresh } from './fresh.ts'
import { installKeyboardDock, installKeyboardOverlay } from './keyboard.ts'
import { installStatusTap } from './status-tap.ts'
import { installStill } from './still.ts'
import { installHubFresh, native } from './native.ts'
import { markDesktop } from './viewport.ts'
import { markNavScroll } from './nav-scroll.ts'
import { rendered } from './perf.ts'
import { store } from './store.ts'
import './outbox.ts'
import { TitleBar } from './TitleBar.tsx'
import { UpdateCheck } from './UpdateCheck.tsx'

installKeyboardDock()
installKeyboardOverlay()
installStatusTap()
installStill()
installHubFresh()
markDesktop()
markNavScroll()
installEmojiCopy()
keepFresh((check) => store.onEvent((type) => void (type === 'RESYNC' && check())))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TitleBar />
    <Profiler id="app" onRender={rendered}>
      <App />
    </Profiler>
    <UpdateCheck />
  </StrictMode>,
)

if ('serviceWorker' in navigator && window.isSecureContext && !native) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {})
}
