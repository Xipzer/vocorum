// The threads something is done to together, picked for him: those whose run stopped on an error, those
// nobody has written in for a while, or all. When somebody last wrote in a thread is the hub's to say
// (api.threadsTouched), as a bot's own status lines make an old one look new.

import type { Channel } from './api.ts'
import { queuedOf, sleepOf, threadTakesDelivery } from './busy-contract.ts'
import { placedAs } from './background.ts'
import { can, P } from './perms.ts'
import { snowflakeGt, store } from './store.ts'
import { isActiveThread, snowflakeTime } from './thread-list.ts'

export const MANY = 'Manage Threads'
/** An older hub cannot say when a thread was last touched. */
export const canManageMany = () => store.data.state?.features?.includes('threads-touched') === true

export type Scope = { guildId: string; channelId?: string }
export type Touched = Record<string, string | null>
/** `why`: what the row says beside its channel and age. */
export type Picked = { thread: Channel; at: number; why?: string }

/** A thread's place in the lists, or none: closed ones, and those outside `scope`. Newest first. */
function threadsIn({ guildId, channelId }: Scope, touched: Touched): Picked[] {
  const { state } = store.data
  return (state?.threads ?? []).filter((t) => t.id in touched && !t.thread_metadata?.archived && (t.guild_id ?? state!.guild.id) === guildId && (!channelId || t.parent_id === channelId))
    .map((thread) => ({ thread, at: snowflakeTime(touched[thread.id] ?? thread.id) })).sort((a, b) => b.at - a.at)
}

/** A run that stopped and will not go on by itself. */
export const stopped = (id: string) => { const s = store.data.sessions[id]; return s?.state === 'failed' && !s.retrying && !isActiveThread(s) }
export const stoppedThreads = (scope: Scope, touched: Touched): Picked[] =>
  threadsIn(scope, touched).filter((t) => stopped(t.thread.id)).map((t) => ({ ...t, why: store.data.sessions[t.thread.id]?.error }))

/** Nobody wrote in them since `before`. Left out by themselves: an agent works (in the background too), waits or sleeps there, he has
 *  not read it, it is a favourite, he has it open, or it is not his to close. */
export const quietThreads = (scope: Scope, touched: Touched, before: number, open: string | null): Picked[] =>
  threadsIn(scope, touched).filter(({ thread, at }) => {
    const { state, sessions, favourites, seen } = store.data, session = sessions[thread.id]
    return at < before && thread.id !== open && (can(P.MANAGE_THREADS, thread) || thread.owner_id === state?.me.id)
      && ['idle', 'done', 'failed'].includes(placedAs(session, thread.id)) && !session?.retrying && !sleepOf(session) && !queuedOf(session)
      && !favourites.includes(thread.id) && !snowflakeGt(touched[thread.id], seen[thread.id])
  })

export const allThreads = threadsIn

/** Whether a message can go there now without stopping the agent's run. Where its bot keeps a queue it waits in it. */
export const takesMessage = (id: string) => {
  const { state, sessions } = store.data, thread = state?.threads.find((t) => t.id === id)
  return Boolean(thread && can(P.SEND_MESSAGES_IN_THREADS, thread)) && (!isActiveThread(sessions[id]) || threadTakesDelivery(state, sessions[id]))
}
