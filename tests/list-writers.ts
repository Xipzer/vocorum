// Every write of a chat list's position that does not come from follow.ts, in the running page. The keyboard of the
// iPhone app is watched in phone-keyboard-overlay.browser.test.ts, the rest in one-writer.browser.test.ts.
import type { Page } from 'playwright-core'

type Write = { how: string; file: string; line: number; at: number; stack: string }
export const watchWriters = (p: Page) => p.addInitScript(() => {
  const w = window as unknown as { __writers: Write[] }
  w.__writers = []
  const list = (el: Element) => el.closest?.('.chat-history')
  const seen = (how: string) => {
    const stack = new Error().stack ?? ''
    // Past this watch and the app's own (strokes.ts), who wrote: not the app, then it is the test's own hand.
    const by = stack.split('\n').find((l) => /@| at /.test(l) && !/\b(?:seen|set|value)\b/.test(l))
    const place = by && /(https?:[^\s()]*\/assets\/[^\s():]+):(\d+):(\d+)/.exec(by)
    if (place) w.__writers.push({ how, file: place[1]!, line: Number(place[2]), at: Number(place[3]), stack: stack.split('\n').slice(1, 7).join('\n') })
  }
  const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  Object.defineProperty(Element.prototype, 'scrollTop', { ...top, set(this: Element, v: number) { if (this.matches('.chat-history')) seen('scrollTop'); top.set!.call(this, v) } })
  // Bringing into view and focus count only where they do move the list.
  const wrap = (proto: object, name: string, on: (el: Element, args: unknown[]) => boolean) => {
    const real = (proto as Record<string, (...a: unknown[]) => unknown>)[name]!
    Object.defineProperty(proto, name, { configurable: true, writable: true, value(this: Element, ...args: unknown[]) {
      const pane = on(this, args) ? list(this) : null, was = pane ? top.get!.call(pane) : 0
      const out = real.apply(this, args)
      if (pane && (/^scroll(To|By|$)/.test(name) || top.get!.call(pane) !== was)) seen(name)
      return out
    } })
  }
  for (const name of ['scrollTo', 'scrollBy', 'scroll']) wrap(Element.prototype, name, (el) => el.matches('.chat-history'))
  wrap(Element.prototype, 'scrollIntoView', () => true)
  wrap(HTMLElement.prototype, 'focus', (_el, args) => !(args[0] as FocusOptions | undefined)?.preventScroll)
})

// Known by what stands in the built app where the write is: WebKit gives a stack no name for the one it comes from.
const OURS = /(?:\bscroll=\(\w+,\w+\)=>|\bbring\(\w+,\w+\))\{[^}]*$/
export async function otherWriters(p: Page) {
  const writes = await p.evaluate(() => (window as unknown as { __writers: Write[] }).__writers)
  const files = new Map<string, string[]>()
  for (const { file } of writes) if (!files.has(file)) files.set(file, (await p.evaluate((url) => fetch(url).then((r) => r.text()), file)).split('\n'))
  const others = writes.filter(({ file, line, at }) => !OURS.test(files.get(file)![line - 1]!.slice(Math.max(0, at - 400), at - 1)))
  return { others: [...new Set(others.map(({ how, stack }) => `${how}\n${stack}`))], all: writes.length }
}
