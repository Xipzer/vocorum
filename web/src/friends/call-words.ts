// What a call's line in the chat says of it.

/** How long a call was, in Discord's words. */
export function lasted(from: string, to: string) {
  const s = (new Date(to).getTime() - new Date(from).getTime()) / 1000
  if (s < 45) return 'a few seconds'
  const minutes = Math.max(1, Math.round(s / 60))
  if (minutes < 60) return minutes === 1 ? 'a minute' : `${minutes} minutes`
  const hours = Math.round(minutes / 60)
  return hours === 1 ? 'an hour' : `${hours} hours`
}

/** Over, and he was never in it. */
export const missed = (call: { participants: string[]; ended_timestamp?: string | null } | undefined, me: string | undefined) => Boolean(call?.ended_timestamp && me && !call.participants.includes(me))
