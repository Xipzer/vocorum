// The passes this hub's owner made, and the friends' threads he uses by a pass (the hub's docs/passes.md): the hub's list,
// read once it is needed and again whenever something about one changed.
import { useEffect, useSyncExternalStore } from 'react'
import { call } from './api.ts'
import { onCut } from './hub-away.ts'
import { store, useStore } from './store.ts'
import { inSentence } from './direction.ts'

export type PassQuestion = { id: string; text: string; state: 'waits' | 'thinking' | 'working' | 'draft' | 'answered' | 'declined' | 'stopped'; by_itself?: true; answer: string | null; reason?: string; asked_at: number; ended_at: number | null }
export type Pass = { id: string; thread: string; name: string; calls: string | null; from: number | null; made_at: number; unused_until: number; ends_at: number; used_at: number | null; ended_at: number | null; why: string | null; by_itself?: boolean; kind?: 'model'; minutes?: number; used_ms?: number; log: Array<{ at: number; what: string; text?: string }>; questions: PassQuestion[] }
export type FriendPass = { id: string; name: string; owner: string; state: 'reaching' | 'open' | 'ended'; why: string | null; chats: string[]; made_at: number; ends_at: number; ended_at: number | null; open: string | null; kind?: 'model' }
export type PassList = { on: boolean; switched: boolean; able: boolean; why: string | null; answers?: boolean; lends?: { name: string; minutes: number } | null; passes: Pass[]; friends: FriendPass[] }

/** `passes-v1`: they can be made and used now. `passes-off`: they could, and he has switched them off.
 *  `passes-refused`: this computer cannot lock the small program in. */
export const passesOn = () => Boolean(store.data.state?.features?.includes('passes-v1'))
export const passesHere = () => passesOn() || Boolean(store.data.state?.features?.some((f) => f === 'passes-off' || f === 'passes-refused'))

let list: PassList | null = null, failed = false, wanted = 0, turn = 0
const listeners = new Set<() => void>()
const tell = () => { for (const listener of listeners) listener() }

export function loadPasses() {
  const mine = ++turn
  return call<PassList>('/client/passes').then((now) => {
    if (mine !== turn) return
    list = now
    failed = false
    tell()
  }, () => {
    // Where nothing says so, the next word of it, or the next connection, reads it again.
    if (mine !== turn) return
    failed = true
    tell()
  })
}
store.onEvent((type) => {
  if ((type === 'PASSES_CHANGED' || type === 'RESYNC') && passesHere() && (wanted || type === 'PASSES_CHANGED')) void loadPasses()
})
onCut(() => { if (wanted && passesHere()) void loadPasses() })
store.onViewerChange(() => { turn++; list = null; failed = false; tell() })

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export function usePasses(): PassList | null {
  const here = useStore(passesHere)
  useEffect(() => {
    if (!here) return
    if (!list) void loadPasses()
    wanted++
    return () => { wanted-- }
  }, [here])
  return useSyncExternalStore(subscribe, () => (here ? list : null))
}

/** There is no list, for it could not be read. */
export const usePassesFailed = () => useSyncExternalStore(subscribe, () => !list && failed)

/** A model is set that may answer a friend by itself. */
export const answersHere = () => list?.answers === true

export const passNow = (id: string) => list?.passes.find((p) => p.id === id)

/** How a friend's thread is called in a message that names it, or null: no pass of his. */
export function friendName(id: string): string | null {
  const known = list?.friends.find((f) => f.id === id) ?? store.data.state?.passes?.[id]
  return known ? `${known.name}${known.owner ? `, at ${inSentence(known.owner)}’s` : ''}` : null
}
