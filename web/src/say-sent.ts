// A message sent from another place than its chat (a card, a menu): what became of it, said where he is, once it is known.
// Said as he pressed, "Sent to …" stood there also while the hub was away, and before a refusal that said the opposite.

import { because } from './failure.ts'
import { unreached } from './outbox.ts'
import { store } from './store.ts'

// Most are there before the first; one that takes longer than the second meets no hub.
const SLOW_MS = 600, LATE_MS = 5000

type Open = { label: string; run: () => void }

export const sentTo = (name: string, queue: boolean | undefined, open: Open) => void store.notice(queue ? `${name} gets it after its current run.` : `Sent to ${name}.`, open)

/** `answer`: the outbox's own, which comes once the hub has it or refuses it. Until then it goes again by itself, and stands in its chat. */
export function saySent(answer: Promise<unknown>, name: string, queue: boolean | undefined, open: Open) {
  const slow = window.setTimeout(() => store.notice(`Sending to ${name}`, undefined, { pill: true, going: true }), SLOW_MS)
  const late = window.setTimeout(() => store.notice(`Waiting to send to ${name}.`, open), LATE_MS)
  answer.finally(() => { window.clearTimeout(slow); window.clearTimeout(late) })
    .then(() => sentTo(name, queue, open), (e: Error) => { if (!unreached(e)) store.fail(because(`Not sent to ${name}.`, e), { action: open }) })
}
