// What the red number counts: the one rule for the hub (its counts, its alerts and the number of a device whose window is
// closed) and for the page. As on Discord:
// - a message that mentions him counts wherever it is: its chat or server may be muted or set to Nothing, it may be sent
//   silent or while he does not want to be disturbed. Those decide what makes a sound, never what waits for him;
// - every message of a direct chat counts, unless that chat is muted;
// - his own messages never do, nor a call he was in.

import { componentText } from './message-words.ts'

export type Counted = {
  type?: number
  author?: { id: string }
  content?: string | null
  components?: unknown
  mentions?: Array<{ id: string }>
  mention_everyone?: boolean
  mention_roles?: string[]
  board_carrier?: boolean
  call?: { participants: string[] }
}

const NAMES = /<@!?(\d{5,20})>/g

/** Whom a message names: in its text, in the words inside its components, or in its list, where the person a reply pings is. */
export const named = (m: Pick<Counted, 'content' | 'components' | 'mentions'>) =>
  new Set([...`${m.content ?? ''}\n${componentText(m.components)}`.matchAll(NAMES)].map((found) => found[1]!).concat((m.mentions ?? []).map((u) => u.id)))

/** Whether it mentions this person, by name, by a role of theirs or with everyone. The carrier of a board is no message. */
export function mentionsUser(m: Counted, me: string, roles: readonly string[] = []) {
  if (m.board_carrier || m.author?.id === me) return false
  const says = (text: string) => text.includes(`<@${me}>`) || text.includes(`<@!${me}>`)
  return Boolean(m.mention_everyone) || Boolean(m.mention_roles?.some((id) => roles.includes(id))) || Boolean(m.mentions?.some((u) => u.id === me)) || says(m.content ?? '')
    || (Array.isArray(m.components) && m.components.length > 0 && says(componentText(m.components)))
}

/** Whether it raises the red number. `direct`: it stands in a direct chat, and whether he muted that one; null anywhere else. */
export function counts(m: Counted, me: string, roles: readonly string[], direct: { muted: boolean } | null) {
  if (!direct) return mentionsUser(m, me, roles)
  return !direct.muted && !m.board_carrier && m.author?.id !== me && !m.call?.participants.includes(me)
}

export const mutedNow = (setting: { muted_until?: number | null } | undefined, now = Date.now()) => (setting?.muted_until ?? 0) > now
