// Many rows at once: a selection in a list and the actions that act on all of it. As Discord's
// and every desktop list: Ctrl or Cmd and a click adds or removes a row, Shift and a click adds
// the rows between the last one picked and this one, Escape or the bar's close ends it. On a
// phone "Select" in a row's menu starts it, then a tap adds or removes. A list names its kind
// and registers its actions; the bar and the menus show the ones that apply.

import { useSyncExternalStore } from 'react'
import type { IconName } from './icons.tsx'
import type { SheetAt } from './Sheet.tsx'

export type BulkKind = 'threads'
export type BulkAction = {
  id: string
  label: string
  icon: IconName
  /** In the bar itself (the rest are under More). */
  primary?: boolean
  red?: boolean
  /** Offered for these ids (all must allow it). */
  when?: (ids: string[]) => boolean
  run: (ids: string[], at: SheetAt) => void
}

type State = { kind: BulkKind | null; ids: string[]; anchor: string | null; touch: boolean }
let state: State = { kind: null, ids: [], anchor: null, touch: false }
const listeners = new Set<() => void>()
const actions = new Map<BulkKind, BulkAction[]>()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  if (!state.ids.length && !state.touch) state = { kind: null, ids: [], anchor: null, touch: false }
  for (const l of listeners) l()
}

export const selection = {
  get: () => state,
  has: (id: string) => state.ids.includes(id),
  /** Started from a row's menu (a phone): taps add and remove until it ends. */
  start(kind: BulkKind, id: string) {
    set({ kind, ids: [id], anchor: id, touch: true })
  },
  /** Ctrl or Cmd and a click. */
  toggle(kind: BulkKind, id: string) {
    const ids = state.kind === kind ? state.ids : []
    set({ kind, ids: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id], anchor: id })
  },
  /** Shift and a click: every row from the anchor to this one, in the order shown. */
  range(kind: BulkKind, id: string, order: string[], from?: string | null) {
    const anchor = state.kind === kind && state.anchor && order.includes(state.anchor) ? state.anchor : from && order.includes(from) ? from : null
    if (!anchor) return selection.toggle(kind, id)
    const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y)
    set({ kind, ids: [...new Set([...(state.kind === kind ? state.ids : []), ...order.slice(a, b! + 1)])], anchor })
  },
  /** Rows that left the list (archived, deleted) leave the selection. */
  keep(ids: Set<string>) {
    if (state.ids.some((id) => !ids.has(id))) set({ ids: state.ids.filter((id) => ids.has(id)) })
  },
  clear() {
    if (state.kind) set({ kind: null, ids: [], anchor: null, touch: false })
  },
}

/** A click on a row: true when it picked (modifier keys, or a selection begun by touch) rather than opened. */
// `from`: the open row, where Shift starts when nothing is picked yet (as a list's focus would).
export function pickClick(kind: BulkKind, id: string, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, order: () => string[], from?: string | null) {
  if (e.shiftKey) {
    selection.range(kind, id, order(), from)
    return true
  }
  if (e.ctrlKey || e.metaKey || (state.kind === kind && state.touch)) {
    selection.toggle(kind, id)
    return true
  }
  return false
}

export function useSelection() {
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => state)
}

export function registerBulk(kind: BulkKind, list: BulkAction[]) {
  actions.set(kind, list)
}

export function bulkActions(kind: BulkKind, ids: string[]) {
  return (actions.get(kind) ?? []).filter((a) => !a.when || a.when(ids))
}
