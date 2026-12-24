// Guests (R170): people who begin from nothing and read only what the owner shares with them. What the hub is asked
// and told (char-access/share-contract.md). Everything here is the owner's, and only while his hub has it switched on.

import { useSyncExternalStore } from 'react'
import { call, type SignInCode } from '../api.ts'
import { store } from '../store.ts'
import { GUESTS } from './frames.ts'

export type ShareKind = 'thread' | 'channel' | 'category'
export type ShareTarget = { kind: ShareKind; ids: string[]; /** Its name; of several threads, "3 threads". */ name: string }
export type SharePerson = { id: string; name: string; guest: boolean; /** Can read all of it already. */ sees: boolean }
export type ShareItem = { id: string; name: string; threads: number | null; messages: number; files: number }
export type ShareLook = { people: SharePerson[]; items: ShareItem[]; refused: { id: string; why: 'private' }[] }
/** Counts alone, never what was found. `names`: friends who are named in it. */
export type Found = { id: string; keys: number; places: number; friends: number; names: string[] }
/** `new_name`: a guest made in the same act, so nobody is left without a share. */
export type ShareAsk = ({ user_id: string } | { new_name: string }) & { kind: ShareKind; ids: string[]; category_id?: string; from: 'now' | 'start'; files: boolean }
export type NewGuest = SignInCode & { id: string; name: string }
export type Reader = { user_id: string; name: string; share: string }

const post = <T>(path: string, json: unknown, signal?: AbortSignal) => call<T>(path, { method: 'POST', json, ...(signal && { signal }) })
export const shareApi = {
  look: ({ kind, ids }: ShareTarget, signal: AbortSignal) => post<ShareLook>('/client/shares/look', { kind, ids }, signal),
  found: ({ kind, ids }: ShareTarget, signal: AbortSignal) => post<{ items: Found[] }>('/client/shares/found', { kind, ids }, signal),
  share: (ask: ShareAsk) => post<{ shares: string[]; person?: NewGuest }>('/client/shares', ask),
  readers: () => call<Record<string, Reader[]>>('/client/shares/readers'),
  /** Out of this thread alone, also when more came with it. */
  stop: (share: string, only: string) => call<{ undo: string; undo_ms: number }>(`/client/shares/${share}?only=${only}`, { method: 'DELETE' }),
  undo: (undo: string) => call<void>(`/client/shares/undo/${undo}`, { method: 'POST', json: {} }),
}

export const mayShare = () => store.data.state?.hub_owner === true && store.data.state.features?.includes(GUESTS) === true

let host: ((target: ShareTarget, userId?: string) => void) | null = null
export const shareHost = (open: typeof host) => { host = open }
export const openShare = (target: ShareTarget, userId?: string) => host?.(target, userId)

// Who reads what, for the face in its head: read once the hub's state is in, and again when it says that it changed.
let readers: Readonly<Record<string, Reader[]>> = {}
let askedFor: number | undefined, asks = 0
const lines = new Set<() => void>()
const tell = (next: typeof readers) => { readers = next; for (const line of lines) line() }
function read() {
  const mine = ++asks
  if (!mayShare()) { askedFor = undefined; if (Object.keys(readers).length) tell({}); return }
  askedFor = store.snapshot
  void shareApi.readers().then((now) => { if (mine === asks) tell(now) }, () => { if (mine === asks) askedFor = undefined })
}
store.onEvent((type) => { if (type === 'PERSON_SHARES') read() })
const watch = () => { if (mayShare() ? askedFor !== store.snapshot : askedFor !== undefined) read() }
let stopWatching: (() => void) | undefined
const NOBODY: Reader[] = []
/** The chat open now, if this person reads it. */
export const readsHere = (userId: string) => {
  const id = /^#\/c\/(\d+)/.exec(location.hash)?.[1]
  return id && readers[id]?.some((r) => r.user_id === userId) ? id : null
}
export const useReaders = (id: string) => useSyncExternalStore((line) => {
  lines.add(line)
  if (lines.size === 1) { stopWatching = store.subscribe(watch); watch() }
  return () => { lines.delete(line); if (!lines.size) stopWatching?.() }
}, () => readers[id] ?? NOBODY)
