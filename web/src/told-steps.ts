// A finished stretch of an agent's work as its machine tells it, asked for when its steps are opened
// (docs/thread-steps.md): every step, also those without a line in the chat, and each thought with its
// words. Kept in memory for a while, so folding and opening again asks nothing.

import { useEffect, useState } from 'react'
import { api, type ThreadStep } from './api.ts'
import { store } from './store.ts'

const KEPT = 40
// Answers come in parts. A stretch longer than this many is one no one reads to its end.
const PARTS = 10
const kept = new Map<string, ThreadStep[]>()
// Counts each time someone else, or someone with other rights, may be reading here.
let reader = 0
const forget = () => {
  reader++
  kept.clear()
}
store.onViewerChange(forget)
store.onEvent((t) => void ((t === 'ACCESS_CHANGED' || t === 'CHANNEL_PERMISSIONS_UPDATE' || t === 'CHANNEL_DELETE' || t === 'THREAD_DELETE') && forget()))

async function ask(threadId: string, after: string, before: string, wanted: () => boolean) {
  const steps: ThreadStep[] = []
  let next: string | null = null
  for (let part = 0; part < PARTS && (part === 0 || next) && wanted(); part++) {
    const answer = await api.threadSteps(threadId, { after, before, ...(next && { next }) })
    steps.push(...answer.steps)
    next = answer.next
  }
  return steps
}

/** The steps between two messages, once told; null until then, and where nobody can tell them (an older hub or Kimaki, a machine that is off). */
export function useToldSteps(threadId: string, after: string | undefined, before: string | undefined, open: boolean): ThreadStep[] | null {
  const key = after && before ? `${threadId}:${after}:${before}` : ''
  const [, told] = useState(0)
  const steps = key ? kept.get(key) : undefined
  const want = open && !steps && Boolean(store.data.state?.features?.includes('thread-steps'))
  useEffect(() => {
    if (!want || !after || !before) return
    let on = true
    const asked = reader
    void ask(threadId, after, before, () => on).then((all) => {
      if (!on || asked !== reader || !all.length) return
      kept.set(key, all)
      if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
      told((n) => n + 1)
    }, () => {})
    return () => { on = false }
  }, [want, key, threadId, after, before])
  return steps ?? null
}
