// A count and a time as they stand beside something, a sign and its figures: no place writes its own. What is seen is too
// short to be heard, so the words are there for a screen reader, and for a pointer that rests on it (Tooltip.tsx).
import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'
import { useRan } from './message-age.ts'

function Short({ sign, words, children }: { sign: ReactNode; words: string; children: ReactNode }) {
  return <span className="tally num" data-tip={words}>
    {sign}
    <span aria-hidden="true">{children}</span>
    <span className="visually-hidden">{words}</span>
  </span>
}

const COUNTED = {
  running: { sign: <Icon name="running" size={14} />, says: 'running' },
  queued: { sign: <Icon name="queue" size={14} />, says: 'queued' },
  // For him, never in a queue: the mark such a thread has in every list.
  waiting: { sign: <i className="st waiting" aria-hidden="true" />, says: 'waiting for you' },
  failed: { sign: <Icon name="warn" size={14} />, says: 'failed' },
}
export const Tally = ({ of, n }: { of: keyof typeof COUNTED; n: number }) => <Short sign={COUNTED[of].sign} words={`${n} ${COUNTED[of].says}`}>{n}</Short>

/** "5 / ~8 mins" (expected.ts). `aged`: in a column of ages, where one that does not say when it ends has no clock. */
export function RunTime({ from, to, aged }: { from: number; to?: number; aged?: boolean }) {
  const { text, spoken, expected } = useRan(from, to)
  return <Short sign={(expected || !aged) && <Icon name="clock" size={14} />} words={spoken}>{text}</Short>
}
