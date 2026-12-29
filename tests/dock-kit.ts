// The app's docked chats (apps/desktop/src-tauri/src/dock.rs), standing in for the page: one made-up store the test
// changes, and every command the page gave, in order.

import type { Page } from 'playwright-core'
import type { Dock, List, Said } from '../web/src/dock/shapes.ts'

export type Fake = { open: boolean; made: boolean; unlock: 'open' | 'refused' | 'gone'; list: List; said: Record<string, Said>; invite: { dock: string; link: string; expires: number } }

export const LINK = `vocorum-dock://hub.sam.example:47200/1/${'Qm9v'.repeat(5)}Ag#${'c2Fm'.repeat(10)}abc.${'dG9r'.repeat(10)}xyz`
export const mac = { id: 'mine-mac', me: true, mine: true, name: 'Work laptop', kind: 'mac' as const, missing: 0, since: null, approvedBy: null }
export const samsMac = { id: 'sam-mac', me: false, mine: false, name: 'Travel laptop', kind: 'mac' as const, missing: 0, since: null, approvedBy: null }
export const samsPc = { id: 'sam-pc', me: false, mine: false, name: 'Studio PC', kind: 'windows' as const, missing: 0, since: null, approvedBy: null }
export const dock = (over: Partial<Dock> = {}): Dock => ({
  id: 'dock-sam', own: false, state: 'open', compare: null, compared: true, devices: [mac, samsMac], undelivered: [], stopped: false, behind: false,
  changing: false, fault: null, removed: null, copied: null, label: null, last: null, unread: 0, draft: null, hidden: 0, ...over,
})
export const list = (docks: Dock[] = [], over: Partial<List> = {}): List => ({ me: mac.id, own: { compare: null, job: null, large: [], devices: [], absent: [] }, docks, warnings: null, sameId: false, copied: false, idle: null, invites: [], ...over })
export const fake = (over: Partial<Fake> = {}): Fake => ({ open: true, made: true, unlock: 'open', list: list(), said: {}, invite: { dock: 'dock-new', link: LINK, expires: Date.now() + 86_400_000 }, ...over })

/** Before the page loads. The commands are in `window.dockCalls`; what the app is, in `window.dockFake`. */
export const standIn = (is: Fake) => `(() => {
  const callbacks = new Map(); let next = 1, news = null, n = 0
  const tell = (m) => news !== null && callbacks.get(news)?.({ index: n++, message: m })
  const app = window.dockFake = ${JSON.stringify(is)}
  window.dockCalls = []
  window.dockTell = tell
  const acts = {
    list: () => app.list,
    messages: (w) => {
      const all = app.said[w.dock] ?? { messages: [], lines: [], more: false }
      if (!w.before && !(all.messages.length > w.limit)) return all
      const end = w.before ? all.messages.findIndex((m) => m.id === w.before) : all.messages.length, from = Math.max(0, end - w.limit)
      return { messages: all.messages.slice(from, end), lines: [], more: from > 0 }
    },
    send: (w) => {
      const id = 'sent-' + Date.now() + Math.random()
      ;(app.said[w.dock] ??= { messages: [], lines: [], more: false }).messages.push({ id, device: app.list.me, mine: true, text: w.text, at: Date.now(), copiedFrom: null })
      app.list.docks.find((d) => d.id === w.dock).undelivered.push(id)
      return id
    },
    delete: (w) => { const all = app.said[w.dock]; all.messages = all.messages.filter((m) => m.id !== w.message); return null },
    invite: () => app.invite,
    accept: () => ({ dock: app.invite.dock }),
    read: (w) => { app.list.docks.find((d) => d.id === w.dock).unread = 0; return null },
    rename: (w) => { app.list.docks.find((d) => d.id === w.dock).label = w.label; return null },
  }
  const does = async (cmd, args) => {
    if (cmd === 'dock_watch') { news = args.channel.id; return null }
    if (cmd === 'dock_state') return { open: app.open, store: app.made }
    if (cmd === 'dock_unlock' || cmd === 'dock_start_anew') { window.dockCalls.push([cmd]); app.open = app.unlock === 'open'; return app.unlock }
    if (cmd === 'dock_shut') { app.open = false; tell({ kind: 'shut' }); return null }
    if (cmd !== 'dock_do') return undefined
    if (!app.open) throw { code: 'shut', detail: 'shut' }
    if (args.what === 'delete' && window.dockSlow) { await new Promise((r) => setTimeout(r, window.dockSlow)); if (!app.open) throw { code: 'shut', detail: 'shut' } }
    if (args.what !== 'list' && args.what !== 'messages') window.dockCalls.push([args.what, args.with])
    if (window.dockRefuse && args.what !== 'list' && args.what !== 'messages') throw { code: window.dockRefuse, detail: 'the words of the app' }
    return structuredClone((acts[args.what] ?? (() => null))(args.with))
  }
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      const docked = await does(cmd, args)
      if (docked !== undefined) return docked
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
      }
      if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
      if (cmd === 'dock_answer') { window.dockCalls.push([cmd, args]); if (window.dockRefuse) throw { code: window.dockRefuse, detail: 'the words of the app' } }
      return null
    },
  }
})()`

type Told = { dockFake: Fake; dockCalls: unknown[][]; dockTell: (m: unknown) => void; dockRefuse?: string }
/** The app's store is another one now, and it says so. */
export const change = (page: Page, over: Partial<Fake>) => page.evaluate((over) => {
  const w = globalThis as unknown as Told
  Object.assign(w.dockFake, over)
  w.dockTell({ kind: 'changed' })
}, over)
export const news = (page: Page, m: unknown) => page.evaluate((m) => (globalThis as unknown as Told).dockTell(m), m)
export const refuse = (page: Page, why: string | undefined) => page.evaluate((why) => { (globalThis as unknown as Told).dockRefuse = why }, why)
export const calls = (page: Page) => page.evaluate(() => (globalThis as unknown as Told).dockCalls)
