// Several threads at once: one message to each, or each stopped run goes on. A message goes the way a typed one
// does (outbox.ts), kept until the hub has it and never sent twice. Each thread says for itself what became of it,
// and it goes on when the page that asked is closed.

import { api, type Component } from './api.ts'
import { threadTakesDelivery } from './busy-contract.ts'
import { send } from './outbox.ts'
import { stopped } from './pick-threads.ts'
import { explain, resumeCause, resumeControl, resumeParts } from './resume.ts'
import { heldSpans } from './SecretGuard.tsx'
import { store } from './store.ts'
import { isActiveThread } from './thread-list.ts'
import { failureText } from './failure.ts'

/** `queued`: it is there and waits for the agent's run to end. `why`: it was not taken. */
export type Post = { id: string; state: 'sending' | 'arrived' | 'queued' | 'failed'; why?: string }

/** The word he types himself, for a run that has no Resume button left. */
const CONTINUE = 'Continue'
/** Runs begun together after an outage would all ask the same provider at once. */
const APART_MS = 1000

type Say = (id: string, next: Omit<Post, 'id'>) => void

async function message(id: string, content: string, say: Say): Promise<unknown> {
  const { state, sessions } = store.data
  // Behind the run that is going, never in place of it.
  const queued = isActiveThread(sessions[id]) && threadTakesDelivery(state, sessions[id])
  const sent = send({ channelId: id, content, ...(queued && { delivery: 'queue' as const }) })
  if (!sent.saved) return say(id, { state: 'failed', why: sent.error })
  return sent.answer.then(() => say(id, { state: queued ? 'queued' : 'arrived' }), (e: Error) => { say(id, { state: 'failed', why: failureText(e) }); return e })
}

/** The Resume button of its last failure is pressed: the run goes on where it stopped and nothing is posted. */
async function resume(id: string, say: Say) {
  if (!stopped(id)) return say(id, { state: 'arrived' })
  try {
    const { messages } = await api.newest(id, 10)
    const last = [...messages].sort((a, b) => (a.id.length - b.id.length) || (a.id < b.id ? -1 : 1)).map((m) => ({ id: m.id, controls: resumeParts(m.components)?.controls ?? [] })).filter((m) => m.controls.length).at(-1)
    if (!last) return await message(id, CONTINUE, say)
    const button = last.controls.find((c: Component) => c.type === 2 && !c['disabled'] && resumeControl(c['custom_id'])?.cause === 'network')
    // A login, a limit or a choice of model is his: pressed for him it would only fail again.
    if (!button) return say(id, { state: 'failed', why: explain(resumeCause(last.controls), last.controls[0]?.['label']) })
    const answer = await api.interaction({ type: 'button', customId: button['custom_id'], channelId: id, messageId: last.id })
    if (!answer.acknowledged) return say(id, { state: 'failed', why: "The bot didn't answer. Try again in the thread." })
    // Taken: the bot only says so (6). It writes its line anew when a newer run is going, or when the button is from
    // before it was restarted: with that line changed the thread no longer counts as failed, and nothing goes on.
    const goes = answer.type === 6 || isActiveThread(store.data.sessions[id]) || String(answer.data?.content).includes('A newer run started')
    if (!goes) return await message(id, CONTINUE, say)
    say(id, { state: 'arrived' })
  } catch (e) { say(id, { state: 'failed', why: failureText(e) }) }
}

const later = (ms: number) => new Promise((done) => window.setTimeout(done, ms))

export const sendToMany = (ids: string[], content: string) => toMany(ids, 'send', async (say) => {
  const [first, ...rest] = ids
  if (!first) return
  // Words the hub holds back as a secret go no further than the first.
  const begun = message(first, content, say)
  const refused = await Promise.race([begun, later(3000)])
  if (heldSpans(refused)) for (const id of rest) say(id, { state: 'failed', why: 'Not sent, for the same reason.' })
  else await Promise.all([begun, ...rest.map((id) => message(id, content, say))])
})

export const continueMany = (ids: string[]) => toMany(ids, 'continue', (say) =>
  Promise.all(ids.map((id, i) => later(i * APART_MS).then(() => resume(id, say)))))

function toMany(ids: string[], kind: 'send' | 'continue', go: (say: Say) => Promise<unknown>) {
  let posts: Post[] = ids.map((id) => ({ id, state: 'sending' }))
  const listeners = new Set<() => void>()
  const say: Say = (id, next) => {
    posts = posts.map((p) => (p.id === id ? { id, ...next } : p))
    for (const l of listeners) l()
  }
  void go(say).then(() => {
    if (listeners.size) return
    const lost = posts.filter((p) => p.state === 'failed').length
    if (lost) store.fail(`${kind === 'send' ? 'Not sent to' : 'Not continued:'} ${lost} of ${posts.length} threads. ${posts.find((p) => p.why)!.why}`)
    else store.notice(`${kind === 'send' ? 'Sent to' : 'Continued'} ${posts.length} ${posts.length === 1 ? 'thread' : 'threads'}`)
  })
  return { kind, posts: () => posts, watch: (l: () => void) => { listeners.add(l); return () => void listeners.delete(l) } }
}
