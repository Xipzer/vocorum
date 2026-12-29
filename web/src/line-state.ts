// What the line over the message box says, and when it may say the next thing. What is true changes at any moment, several
// things at once and in any order: the run ends, how it ended is known a moment later, the agent sleeps already, the next
// run begins. Drawn as it came, one took the other's place from one frame to the next and a tick was hardly ever seen (two
// of three runs on his hub end with the agent asleep). So the line goes through one place, here:
//   work     the agent works
//   ending   it has stopped; how it ended is not known yet, and the next run may begin at once (an interrupt)
//   done, failed   its mark, for a time that can be seen, whatever comes next
//   unheard  it worked, and nobody can say whether it still does (unheard.ts): the line to the hub is gone, or its computer is
//   lost     who would have to answer is on a computer that is away
//   unsent   a message he scheduled here did not go: that is a loss, and it stands until he has done something about it
//   typing, background, sleep, scheduled, nobody, null   what is true beside a run. Work that goes on says more than a sleep: it uses
//   the machine now and can be looked into; when the agent wakes stands in the same line
// How one thing turns into the next is drawn in one place too (LineParts.tsx).

/** `unmarked`: known to have ended with nothing to show for it, he stopped it or it asks him something. undefined: not known. */
export type RunEnd = 'done' | 'failed' | 'unmarked' | undefined
export type Rest = 'typing' | 'unsent' | 'unheard' | 'lost' | 'background' | 'sleep' | 'scheduled' | 'nobody' | null
export type Says = 'work' | 'ending' | 'done' | 'failed' | Rest

/** `at`: since when. `wait`: look again after that many ms, with nothing new told. */
export type LineState = { says: Says; at: number; wait?: number }
export type Now = { work: boolean; end: RunEnd; rest: Rest; hidden?: boolean }

const HOW = { finished: 'done', failed: 'failed', stopped: 'unmarked', waiting: 'unmarked' } as const

/** How the last run ended: what its own machine says, in the very event that ends it; else what the agent's last message tells. */
export function runEnd(summary: { state: string; activity?: { outOfReach?: true; ended?: { how: keyof typeof HOW } } } | undefined): RunEnd {
  // Not ended, as far as anybody knows.
  if (summary?.activity?.outOfReach) return 'unmarked'
  const told = summary?.activity?.ended && HOW[summary.activity.ended.how]
  if (told) return told
  const state = summary?.state
  return state === 'waiting' ? 'unmarked' : state === 'done' || state === 'failed' ? state : undefined
}

// Where its machine does not say it, how it ended comes with the agent's last message: half of them within 160 ms of the end, 97 of 100 within 600.
export const ENDING_MS = 700
export const MARK_MS = 1100
// The next run waits for no more than this of the mark.
export const MARK_LEAST_MS = 600

export const isMark = (says: Says): says is 'done' | 'failed' => says === 'done' || says === 'failed'

export function nextLine(was: LineState, { work, end, rest, hidden }: Now, now: number): LineState {
  const is = (says: Says, wait?: number): LineState => ({ says, at: was.says === says ? was.at : now, ...(wait !== undefined && { wait }) })
  const stood = now - was.at
  // Nobody sees it: it says what is true.
  if (hidden) return is(work ? 'work' : rest)
  if (isMark(was.says)) {
    const least = work ? MARK_LEAST_MS : MARK_MS
    if (stood < least) return is(was.says, least - stood)
    return is(work ? 'work' : rest)
  }
  if (work) return is('work')
  if (was.says !== 'work' && was.says !== 'ending') return is(rest)
  // No end that anybody knows of, and nothing to wait for.
  if (rest === 'unheard') return is(rest)
  // Its work goes on without it: that is no end, and a tick would say so.
  if (rest === 'background' && end !== 'failed') return is(rest)
  if (end === 'done' || end === 'failed') return is(end, MARK_MS)
  if (end === 'unmarked') return is(rest)
  const left = ENDING_MS - (was.says === 'ending' ? stood : 0)
  return left > 0 ? is('ending', left) : is(rest)
}
