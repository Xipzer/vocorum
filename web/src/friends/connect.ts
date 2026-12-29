// Connect (docs/connect.md): friends with a Vocorum of their own. What the hub says of them, and asking it. For the hub's
// owner alone, and only where his hub offers it.

import { CONNECT_START } from '../../../src/connect-words.ts'
import { call } from '../api.ts'
import type { Taken } from '../OneOff.tsx'
import { store } from '../store.ts'
import type { Work } from './work.ts'

/** `on`: connected; `off`: he disconnected; `left`: they did. `waiting`: his messages that are not over there yet. `never`: those the end of a connection kept here. */
export type Friend = { user_id: string; name: string; channel_id: string; state: 'on' | 'off' | 'left'; since: number; waiting: string[]; never?: string[]; /** Whether they can be called: `away`, their computer can't be reached now; `old`, their Vocorum knows no calls. */ call?: 'yes' | 'away' | 'old'; /** Agents of both on each other’s computers; absent where the hub has none of it. */ work?: Work }

/** One he made, as the hub knows it afterwards: without the link itself, of which it keeps only a hash. */
export type FriendLink = Taken & { id: string }

const ONE = new RegExp(`^\\s*(?:${CONNECT_START.source})([A-Za-z0-9_-]{90,800})\\s*$`, 'i')
/** The link in a scanned code. The app hands over whatever the camera read. */
export const connectLinkOf = (text: string) => { const letters = ONE.exec(text)?.[1]; return letters ? `vocorum://connect/${letters}` : null }

const post = <T>(path: string, json: unknown, signal?: AbortSignal) => call<T>(path, { method: 'POST', json, ...(signal && { signal }) })
export const connectApi = {
  /** For so many people, each once. */
  link: (places: number) => post<FriendLink & { link: string }>('/client/friends/link', { places }),
  endLink: (id: string) => call<{ links: FriendLink[] }>(`/client/friends/link/${id}`, { method: 'DELETE' }),
  look: (link: string, signal: AbortSignal) => post<{ name: string; until: number }>('/client/friends/look', { link }, signal),
  yes: (link: string) => post<Friend>('/client/friends', { link }),
  end: (id: string) => call<Friend>(`/client/friends/${id}`, { method: 'DELETE' }),
}

export const mayConnect = () => store.data.state?.hub_owner === true && store.data.state.features?.includes('connect-v1') === true

const NOBODY: Friend[] = []
export const friendsOf = (friends: Friend[] | undefined) => friends ?? NOBODY
export const friendIn = (channelId: string) => store.data.friends?.find((f) => f.channel_id === channelId)
export const friendBy = (userId: string) => store.data.friends?.find((f) => f.user_id === userId)
/** One friend as the hub has just said them. */
export const keepFriend = (one: Friend) => store.setFriends([...friendsOf(store.data.friends).filter((f) => f.user_id !== one.user_id), one])

// Read once the hub's state is in, and again when it says that they changed.
// What they are told while such an answer is under way is newer than the answer: it is asked for once more.
let askedFor: number | undefined, asks = 0, answered = 0
function read() {
  const mine = ++asks
  if (!mayConnect()) { askedFor = undefined; if (store.data.friends) { store.setFriends(undefined); store.setFriendLinks(undefined) } return }
  askedFor = store.snapshot
  void call<{ friends: Friend[] }>('/client/friends').then(({ friends }) => { if (mine === asks) { answered = mine; store.setFriends(friends) } }, () => { if (mine === asks) { answered = mine; askedFor = undefined } })
  void call<{ links: FriendLink[] }>('/client/friends/link').then(({ links }) => { if (mine === asks) store.setFriendLinks(links) }, () => {})
}
export function watchFriends() {
  const watch = () => { if (mayConnect() ? askedFor !== store.snapshot : askedFor !== undefined) read() }
  const ends = [store.subscribe(watch), store.onEvent((type) => { if (type === 'FRIENDS_CHANGED' || (type === 'FRIEND_WAITING' && answered !== asks)) read() })]
  watch()
  return () => ends.forEach((end) => end())
}

type Host = { connect: () => void; agents: (friendId: string) => void }
let host: Host | null = null
export const connectHost = (now: Host | null) => { host = now }
export const openConnect = () => host?.connect()
/** What a friend's agents may do here (FriendAgents.tsx). */
export const openAgents = (friendId: string) => host?.agents(friendId)
