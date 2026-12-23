// What a card on which an agent asks for keys says (secret-asks.ts): names, never a value. Read by the hub and the app.
export type SavedSecret = { asked: string | null; name: string }
export type SecretAsk = {
  id: string
  machine: string
  names: string[]
  why: string | null
  /** Whom the agent works for here: who wrote to it last. He may answer, and the hub's owner. */
  user_id: string | null
  /** replaced: its agent asked again further down. */
  state: 'open' | 'saved' | 'dismissed' | 'replaced'
  /** Under which names, and what was asked under each. */
  saved?: SavedSecret[]
}
