// What a thread's own menu has of its agent, on a computer and beside its channel on an iPad: its model and reasoning, how full
// its context is, and to wake it while it sleeps. The first tab of the thread's page (AgentCards.tsx) has the same from here.

import { footerRun } from '../../src/thread-model.ts'
import { api, botAnswered, type Message } from './api.ts'
import { isGuest } from './guests/frames.ts'
import { modelActions } from './ModelMenus.tsx'
import { send, unreached } from './outbox.ts'
import { canSend } from './perms.ts'
import { sleepNow } from './SendWay.tsx'
import type { SheetAction, SheetSpec } from './Sheet.tsx'
import { store } from './store.ts'
import { UsageRing } from './UsageBar.tsx'
import { orNotDone } from './writes.ts'

/** What the newest run footer in sight says: how long the run took and when it ended. */
export function lastFooter(list: Message[] | undefined): { took?: string; ended?: number } {
  for (let i = (list?.length ?? 0) - 1; i >= 0; i--) {
    const m = list![i]!, run = m.author.bot ? footerRun(m.content) : null
    if (run) return { took: run.took, ended: Date.parse(m.timestamp) }
  }
  return {}
}

/** How full its context is, where that is known, and the question before it is compacted, where its bot can. */
export function contextAction(id: string, openSheet: (spec: SheetSpec) => void): SheetAction[] {
  const used = store.data.sessions[id]?.context
  if (used === undefined) return []
  const row = { label: 'Context', value: used === 'compacted' ? 'Compacted' : <>{used}% used</>, art: <UsageRing value={used === 'compacted' ? 0 : used} measure="context" /> }
  if (!store.commandsFor(id).some((c) => c.name === 'compact')) return [{ ...row, disabled: true, run: () => {} }]
  const ask = (): SheetSpec => ({
    title: 'Compact the context?', confirm: true,
    subtitle: 'The agent goes on with a summary of this thread in place of all of it.',
    groups: [[{ label: 'Compact', icon: 'shrink', costly: true, run: () => void orNotDone(botAnswered(api.command(id, 'compact', [])), 'The context was not compacted.').catch((error) => store.fail(error)) }]],
  })
  return [{ ...row, more: ask, run: () => openSheet(ask()) }]
}

/** Whether he can write to the thread's agent, which is how it is woken. */
export function canWake(id: string) {
  const { state } = store.data, thread = state?.threads.find((t) => t.id === id)
  return Boolean(thread && canSend(thread) && !isGuest(state))
}
export function wake(id: string) {
  const sent = send({ channelId: id, content: 'Wake up and go on.' })
  if (!sent.saved) return void store.fail(sent.error)
  sent.answer.catch((e: Error) => { if (!unreached(e)) store.fail(e) })
}

/** The first group of the menu: what each is set to stands at its end. */
export const agentActions = (id: string, openSheet: (spec: SheetSpec) => void): SheetAction[] => [
  ...modelActions(id, store.data.sessions[id]?.model, openSheet).map(({ sub, ...row }) => ({ ...row, value: sub })),
  ...contextAction(id, openSheet),
  ...(sleepNow(id) && canWake(id) ? [{ label: 'Wake', icon: 'moon' as const, still: () => Boolean(sleepNow(id)), run: () => wake(id) }] : []),
]
