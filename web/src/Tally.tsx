// A count and a time as they stand beside something, a sign and its figures: no place writes its own. What is seen is too
// short to be heard, so the words are there for a screen reader, and for a pointer that rests on it (Tooltip.tsx).
import type { ComponentProps, ReactNode } from 'react'
import type { SessionSummary } from './api.ts'
import { backgroundOf } from './background.ts'
import type { Sleep } from './busy-contract.ts'
import { Icon } from './icons.tsx'
import { useRan } from './message-age.ts'
import { sampledEnds } from './run-clock.ts'
import { untilTime } from './time-format.ts'

function Short({ sign, words, children, ...more }: { sign: ReactNode; words: string; children: ReactNode } & ComponentProps<'span'>) {
  return <span className="tally num" data-tip={words} {...more}>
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

/** What an agent left running: how much, and how far what ends last of it is, where that is known. */
export function Beside({ session }: { session: SessionSummary }) {
  const ends = sampledEnds(session)
  return <span className="tallies"><Tally of="running" n={backgroundOf(session)} />{ends && <RunTime {...ends} />}</span>
}

/** When an agent that sleeps wakes. `why`: what it waits for stands with it as far as there is room, else only its tip says it. */
export function Wakes({ sleep: { until, reason }, why, ...more }: { sleep: Sleep; why?: boolean } & ComponentProps<'span'>) {
  const at = untilTime(until), waits = reason && ` · ${reason}`
  return <Short sign={<Icon name="moon" size={14} />} words={`Asleep until ${at}${waits}`} data-tip-wide="" {...more}>{at}{why && waits && <span className="tally-why">{waits}</span>}</Short>
}
