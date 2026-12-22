// The desktop app's window, driven for a film the way scripts/gif-kit.ts drives a Playwright page:
// the published AppImage under tauri-driver (tests/apps-e2e/linux.ts), paired to the demo hub,
// with WebDriver actions for the pointer and keys and the window's own screenshots as frames.
// The window has no system frame: its title bar is the app's page, so a screenshot is all of it.
// Only the parts of Playwright's Page that the journeys use are here.

import fs from 'node:fs'
import { launchLinux } from '../tests/apps-e2e/linux.ts'
import type { AppRun } from '../tests/apps-e2e/types.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Step =
  | { css: string; hasText?: string }
  | { role: string; name?: string | RegExp; exact?: boolean }
  | { text: string | RegExp; exact?: boolean }
  | { placeholder: string | RegExp }
  | { label: string | RegExp }
  | { first: true }
  | { last: true }
type Wire = Record<string, unknown>
const wire = (steps: Step[]): Wire[] =>
  steps.map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v instanceof RegExp ? { re: v.source, flags: v.flags } : v])))

// Runs in the app's page: the visible elements the steps lead to, in document order.
const RESOLVE = `(steps) => {
  const match = (want, text, exact) => want && typeof want === 'object' ? new RegExp(want.re, want.flags).test(text) : exact ? text === want : text.toLowerCase().includes(String(want).toLowerCase())
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
  const words = (e) => (e.innerText ?? e.textContent ?? '').replace(/\\s+/g, ' ').trim()
  // The accessible name, as far as the app's controls need: a label of its own, a <label>, or its words.
  const name = (e) => e.getAttribute('aria-label') || [...(e.getAttribute('aria-labelledby') ?? '').split(' ')].map((id) => id && document.getElementById(id)?.textContent).filter(Boolean).join(' ') || (e.labels?.[0] && words(e.labels[0])) || e.getAttribute('placeholder') || words(e)
  const implicit = { button: 'button,[role=button]', link: 'a[href],[role=link]', textbox: 'input,textarea,[role=textbox],[contenteditable=true]' }
  let found = [document]
  for (const s of steps) {
    if (s.first) { found = found.slice(0, 1); continue }
    if (s.last) { found = found.slice(-1); continue }
    const next = []
    for (const root of found) {
      let all = []
      if (s.css) all = [...root.querySelectorAll(s.css)].filter((e) => !s.hasText || words(e).toLowerCase().includes(s.hasText.toLowerCase()))
      else if (s.role) all = [...root.querySelectorAll(implicit[s.role] ?? '[role="' + s.role + '"]')].filter((e) => s.name == null || match(s.name, name(e).trim(), s.exact))
      else if (s.placeholder) all = [...root.querySelectorAll('[placeholder],[aria-placeholder],[data-placeholder]')].filter((e) => match(s.placeholder, e.getAttribute('placeholder') ?? e.getAttribute('aria-placeholder') ?? e.getAttribute('data-placeholder') ?? ''))
      else if (s.label) all = [...root.querySelectorAll('[aria-label]')].filter((e) => match(s.label, e.getAttribute('aria-label')))
      else if (s.text != null) {
        // The innermost elements whose own words match, as getByText finds them.
        all = [...root.querySelectorAll('*')].filter((e) => match(s.text, words(e), s.exact) && ![...e.children].some((c) => match(s.text, words(c), s.exact)))
      }
      for (const e of all) if (shown(e) && !next.includes(e)) next.push(e)
    }
    found = next
  }
  return found.filter((e) => e !== document)
}`

export class AppLocator {
  constructor(readonly window: AppWindow, readonly steps: Step[]) {}
  private then_(step: Step) { return new AppLocator(this.window, [...this.steps, step]) }
  locator(css: string, options: { hasText?: string } = {}) { return this.then_({ css, ...options }) }
  getByRole(role: string, options: { name?: string | RegExp; exact?: boolean } = {}) { return this.then_({ role, ...options }) }
  getByText(text: string | RegExp, options: { exact?: boolean } = {}) { return this.then_({ text, ...options }) }
  getByPlaceholder(placeholder: string | RegExp) { return this.then_({ placeholder }) }
  getByLabel(label: string | RegExp) { return this.then_({ label }) }
  first() { return this.then_({ first: true }) }
  last() { return this.then_({ last: true }) }
  /** A plain click in its middle, with no glide (for setting a scene, not for a film). */
  async click() {
    await this.waitFor()
    const box = (await this.boundingBox())!
    await this.window.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await this.window.mouse.down()
    await this.window.mouse.up()
  }
  /** Clicks into the field, empties it and types `text`. */
  async fill(text: string) {
    await this.click()
    await this.window.keyboard.selectAll()
    await this.window.keyboard.press('Backspace')
    await this.window.keyboard.type(text)
  }
  async boundingBox() {
    return this.window.run.eval<{ x: number; y: number; width: number; height: number } | null>(
      `((r) => r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null)((${RESOLVE})(${JSON.stringify(wire(this.steps))})[0]?.getBoundingClientRect())`,
    )
  }
  async count() { return this.window.run.eval<number>(`(${RESOLVE})(${JSON.stringify(wire(this.steps))}).length`) }
  /** Waits until it shows (the only state the journeys wait on). */
  async waitFor({ timeout = this.window.timeout } = {}) {
    const until = performance.now() + timeout
    while (performance.now() < until) {
      if ((await this.count()) > 0) return
      await sleep(50)
    }
    throw new Error(`Never showed: ${JSON.stringify(wire(this.steps))}`)
  }
}

export class AppWindow extends AppLocator {
  timeout = 15_000
  private constructor(readonly run: AppRun, readonly size: { width: number; height: number }) {
    super(undefined as never, [])
    ;(this as { window: AppWindow }).window = this
  }

  /** Starts the AppImage `app` on a profile of its own, paired with `link`, at `size`, and waits for its sidebar.
   * `scale` 2 draws it at twice the pixels, as on a high-density screen (GTK's own scale, under X11). */
  static async open(app: string, link: string, size = { width: 1280, height: 800 }, { scale = 1 } = {}) {
    const run = await launchLinux({ app, link, env: scale === 1 ? {} : { GDK_BACKEND: 'x11', GDK_SCALE: String(scale) } })
    const window = new AppWindow(run, size)
    await window.run.screenshot!(size)
    await window.locator('.sidebar').waitFor({ timeout: 60_000 })
    return window
  }

  viewportSize() { return this.size }
  waitForTimeout(ms: number) { return sleep(ms) }
  evaluate<T>(expression: string) { return this.run.eval<T>(expression) }
  /** Opens a route of the app (a hash such as `#/c/<id>`) the way its links do. */
  async goto(hash: string) { await this.run.eval(`(location.hash = ${JSON.stringify(hash)}, 1)`) }
  /** The device's own settings a demo shows (its theme, a 24-hour clock) and the person's display name, then a fresh load. */
  async present({ theme = 'dark', name = 'Sam' } = {}) {
    await this.run.eval(`(localStorage.setItem('theme', ${JSON.stringify(theme)}), localStorage.setItem('timeFormat', '24'), localStorage.setItem('voice:mute', '0'), fetch('/client/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ global_name: ${JSON.stringify(name)} }) }))`)
    await this.reload()
  }
  /** Loads the app's page again and waits for its sidebar. */
  async reload() {
    await this.run.eval('(setTimeout(() => location.reload(), 50), 1)')
    await sleep(1500)
    await this.locator('.sidebar').waitFor({ timeout: 30_000 })
    // No window manager gives the filmed window its focus, and a window that is not in use reads nothing: what
    // comes into the chat on screen would stand there as new.
    await this.run.eval('(document.hasFocus = () => true, dispatchEvent(new Event("focus")), 1)')
  }
  screenshot() { return this.run.screenshot!() }
  /** The middle of what `css` leads to (the one whose words hold `text`) in the page framed by `frame`, in the window's own coordinates. */
  async inFrame(frame: string, css: string, text = '') {
    const until = performance.now() + this.timeout
    while (performance.now() < until) {
      const outer = await this.locator(frame).boundingBox()
      const inner = outer && await this.run.evalIn!<{ x: number; y: number } | null>(frame, `((e) => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null })([...document.querySelectorAll(${JSON.stringify(css)})].find((e) => e.textContent.includes(${JSON.stringify(text)})))`).catch(() => null)
      if (inner) return { x: outer!.x + inner.x, y: outer!.y + inner.y }
      await sleep(50)
    }
    throw new Error(`Never showed in ${frame}: ${css} ${text}`)
  }

  private pointer(actions: unknown[]) { return this.run.actions!([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }]) }
  private keys(actions: unknown[]) { return this.run.actions!([{ type: 'key', id: 'keys', actions }]) }
  private at = { x: 0, y: 0 }
  mouse = {
    move: async (x: number, y: number) => {
      this.at = { x: Math.round(x), y: Math.round(y) }
      await this.pointer([{ type: 'pointerMove', duration: 0, ...this.at }])
    },
    down: ({ button = 'left' }: { button?: 'left' | 'right' } = {}) => (button === 'right' ? this.right('down') : this.pointer([{ type: 'pointerDown', button: 0 }])),
    up: ({ button = 'left' }: { button?: 'left' | 'right' } = {}) => (button === 'right' ? this.right('up') : this.pointer([{ type: 'pointerUp', button: 0 }])),
  }
  // WebKitWebDriver's right button never comes back up: after it, WebKit gives every move buttons 2, as a
  // drag, and nothing that waits for a still hover (the session card) opens again. So the right button's
  // events are sent by the page itself, in the order WebKit on Linux sends them; the pointer stays the driver's.
  private right(phase: 'down' | 'up') {
    const events = phase === 'down' ? "[['pointerdown', 2], ['mousedown', 2], ['contextmenu', 2]]" : "[['pointerup', 0], ['mouseup', 0]]"
    return this.run.eval(`((x, y) => {
      const at = document.elementFromPoint(x, y)
      for (const [type, buttons] of ${events}) {
        const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 2, buttons, view: window }
        at?.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerType: 'mouse', pointerId: 1, isPrimary: true }) : new MouseEvent(type, init))
      }
      return 1
    })(${this.at.x}, ${this.at.y})`)
  }
  keyboard = {
    type: async (text: string) => { for (const ch of text) await this.keys([{ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch }]) },
    press: (key: 'Enter' | 'Escape' | 'Backspace') => {
      const value = { Enter: '\uE007', Escape: '\uE00C', Backspace: '\uE003' }[key]
      return this.keys([{ type: 'keyDown', value }, { type: 'keyUp', value }])
    },
    selectAll: () => this.keys([{ type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: 'a' }, { type: 'keyUp', value: 'a' }, { type: 'keyUp', value: '\uE009' }]),
  }

  async close() {
    await this.run.stop()
    fs.rmSync(this.run.dir, { recursive: true, force: true })
  }
}
