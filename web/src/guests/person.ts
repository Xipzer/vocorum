// Somebody's own page (R170): what is shared with one person, and the presses that end it. The routes stand in
// char-access/share-contract.md, 8. Everything here is the owner's.

import { api, call } from '../api.ts'
import type { ShareKind } from './guests.ts'

/** `from`: ms, null for everything so far. `items`: the threads it still opens, of one that was shared as threads. */
export type PersonShare = { id: string; kind: ShareKind; guild_id: string | null; name: string; in: string | null; count: number | null; of: number | null; from: number | null; files: boolean; items?: { id: string; name: string }[] }
/** New since something was shared, and shut until he says yes. */
export type Later = { id: string; kind: 'channel' | 'thread'; name: string; in: string | null }
export type PersonShares = {
  id: string; name: string; guest: boolean
  devices: unknown[]; last_seen: number | null
  /** While nobody has signed in with it. */
  code?: { expires_at: number }
  shares: PersonShare[]; later: Later[]
}
export type Undoing = { undo: string; undo_ms: number }

export const personApi = {
  shares: (id: string) => call<PersonShares>(`/client/people/${id}/shares`),
  /** `only`: one thread out of several. */
  stop: (share: string, only?: string) => call<Undoing>(`/client/shares/${share}${only ? `?only=${only}` : ''}`, { method: 'DELETE' }),
  undo: (undo: string) => call<void>(`/client/shares/undo/${undo}`, { method: 'POST', json: {} }),
  later: (id: string, answer: { yes: string[]; no: string[] }) => call<unknown>(`/client/people/${id}/later`, { method: 'POST', json: answer }),
  end: api.endAccess,
  /** The code of before is void. Where he is signed in the hub says so (`signed-in`), and `again` signs those devices out. */
  code: api.welcome,
}
