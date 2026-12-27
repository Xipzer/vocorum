// The app as it is today, standing in: every page a Fold opens is told it is the app with all it can do, so the rows, buttons
// and lines that a browser has not are there as well (edges-walk.browser.test.ts).
import type { Page } from 'playwright-core'
import { IOS_APP_FEATURES, type Fold } from './fold-kit.ts'

const EVERYWHERE = ['resumed', 'workspace', 'pair-code', 'pair-advanced', 'hub-fresh', 'alerts', 'step-up', 'app-lock', 'add-computer', 'app-icon', 'two-hubs']
const ANSWERS = `(() => {
  const app = window.__TAURI_INTERNALS__, inner = app.invoke
  const said = {
    lock_state: () => ({ minutes: 5, by: 'Windows Hello' }), lock_set: ({ minutes }) => ({ minutes, by: 'Windows Hello' }),
    alerts_on: () => true, auto_update: () => true, check_app_update: () => ({ version: '0.2.98', notes: '- Links open in your browser again.' }),
    app_icons: () => ({ current: 'blurple-satin', choices: ['blurple', 'blurple-satin', 'mercury', 'onyx', 'dusk', 'paper'], scope: /iPhone|iPad|Macintosh/.test(navigator.userAgent) ? 'home' : 'running' }), set_app_icon: ({ id }) => ({ current: id }),
    hubs: () => [{ id: 'a1', name: 'Attic', own: true, here: true, front: true, unread: 0, call: false }, { id: 'b2', name: 'Studio', own: false, here: false, front: false, unread: 3, call: false }],
  }
  app.invoke = async (cmd, args) => (said[cmd] ? said[cmd](args ?? {}) : inner(cmd, args))
})()`

/** From now on `f.page` opens the app; what this returns sets it back. */
export function appDress(f: Fold) {
  const { page } = f
  f.page = async (size, storage, more = {}) => {
    const touch = Boolean(more.ios)
    // A touch screen that is to be a browser stays one.
    if (more.touch && !touch) return page(size, storage, more)
    const p: Page = await page(size, storage, touch ? { ...more, ios: [...IOS_APP_FEATURES] } : { ...more, windows: true })
    await p.addInitScript(ANSWERS)
    const device = typeof size === 'object' && size.width < 768 ? 'phone' : touch ? 'tablet' : 'desktop'
    await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.97', build: '1', platform: touch ? 'ios' : 'windows', paired: true, signedOut: false, origin: f.origin, device, pendingLink: null, update: touch ? null : '0.2.98', ui: { running: 11, ready: null, builtin: 10 }, features: [...EVERYWHERE, ...(touch ? [...IOS_APP_FEATURES, 'scan', 'haptics', 'screen-lock'] : [])], place: { id: 'a1', name: 'Attic', named: true, others: 1, new: false } } }))
    return p
  }
  return () => { f.page = page }
}
