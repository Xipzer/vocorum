// By itself, and without the hub: the app takes the words of a list's line from preview-text.ts, which needs this.

/** `machine`: the computer whose agent wrote it; left out for a reader who does not know that computer. `thread`: its thread. */
export type Writer = { machine?: string; thread?: string
  /** A friend's agent on another Vocorum, and which of its jobs (connect-jobs.ts). */
  friend?: { id: string; name: string; job: string } }

/** A friend's agent wrote it (connect-jobs.ts). Its words say nothing of this chat's own agent: no end of a run, no failure, no question. */
export const fromFriend = (extra: string | null | undefined) => Boolean(writerIn(extra)?.friend)
/** How the nonce of such a message begins: a bot on the gateway is told nothing else of who wrote it. */
export const FRIEND_NONCE = 'friend-'

/** Who wrote a stored message, when it is not its chat's own agent. Every list that names an author has it from here. */
export function writerIn(extra: string | null | undefined): Writer | undefined {
  return extra?.includes('"writer"') ? (JSON.parse(extra) as { writer?: Writer }).writer : undefined
}
