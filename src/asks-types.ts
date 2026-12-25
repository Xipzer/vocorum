// What a person asked of the agents and what became of it (asks.ts), for the hub and the app.

export const ASK_STATES = ['open', 'queued', 'doing', 'waiting-you', 'waiting-agent', 'done', 'not-doing'] as const
export type AskState = (typeof ASK_STATES)[number]
export type Ask = {
  /** The machine's own name for it, and that machine. */
  id: string
  machine: string
  thread: string
  title: string
  message_id?: string
  /** What was asked, its first words; none where the message was a picture or a file alone. */
  words: string
  state: AskState
  /** What proves it, what it waits for, or why not, as the agent said. */
  note?: string
  at: number
  changed: number
}
export type AsksReply = { asks: Ask[]; /** Machines that did not answer, or not in full: something of theirs is missing. */ missing: string[]; /** There are more than are told. */ more?: true }
