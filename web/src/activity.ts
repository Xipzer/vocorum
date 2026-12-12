import type { SessionState, SessionSummary } from './api.ts'

// The execution owner can explicitly say that work ended. Late progress or a
// typing pulse must not resurrect it. Older hubs have only the local evidence.
export function isWorking(session: SessionSummary | undefined, evidence = false) {
  if (session?.activity && session.activity.source !== 'signals') return session.activity.working
  return (session?.state === 'busy' && session.activity?.working === true) || evidence
}

export function activityState(state: SessionState | undefined, working: boolean): SessionState {
  if (state === 'waiting') return 'waiting'
  return working ? 'busy' : state === 'busy' ? 'idle' : state ?? 'idle'
}

// Project once on entry so filters, counts and cards read the same value as
// individual rows, including when a hub guesses busy for an unanswered prompt.
export function activitySummary(session: SessionSummary): SessionSummary {
  if (!session.activity) return session
  const state = activityState(session.state, isWorking(session))
  return state === session.state ? session : { ...session, state }
}
