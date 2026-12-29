import { useEffect, useMemo, useState } from 'react'
import { call, type InboxAlerts, type SessionSummary } from './api.ts'
import { extensions as installed, type ClientExtension } from './extensions.tsx'
import { hubNow } from './hub-clock.ts'
import type { IconName } from './icons.tsx'
import type { OpenForm } from '../../src/form-types.ts'
import { useOpenForms } from './open-forms.ts'
import { moment } from './plans.ts'
import { sessionActions } from './session-actions.ts'
import { machineName, runRead, sessionCounts, store, useStore } from './store.ts'

// The base client and extended installations share this optional projection.
type InboxSource = ClientExtension & {
  useInboxAlerts?: () => { occurrence: string; title: string; text: string; failed: boolean; at?: number; /** For a sentence of its own: who, what of it, and where. */ says?: { who: string; did: string; where: string; icon?: IconName }; /** Where it opens, if not at the page of its source. */ open?: () => void }[]
}
// A login that ended, or ends within a day, with none to go on with (src/login-news.ts): the hub says which. Each of the two
// is an occurrence of its own: who has dismissed that it will end is told that it has.
const NO_NEWS: never[] = []
const logins: InboxSource = { id: 'usage', title: 'Usage', useInboxAlerts: () => useStore((d) => d.state?.login_news ?? NO_NEWS).map((n) => {
  const did = n.ends_at ? `ends ${n.ends_about ? 'within a day' : moment(n.ends_at, hubNow())}` : 'has ended', where = n.machines.map(machineName).join(', ')
  return { occurrence: `${n.id} ${n.at}${n.ends_at ? ' ends' : ''}`, title: `${n.name} ${did}`, text: n.stays ? `Sign in, or choose another login, on ${where}` : `No other ${n.provider} login on ${where}`, failed: !n.ends_at, at: n.at, says: { who: n.name, did: `${did} on`, where } }
}) }
// A message he scheduled that could not be sent: he counts on it, and nothing else tells him.
const unsent: InboxSource = { id: 'scheduled', title: 'Scheduled Messages', useInboxAlerts: () => {
  const all = useStore((d) => d.scheduled)
  return useMemo(() => all.filter((s) => s.kind === 'message' && s.status === 'failed').map((s) => {
    const where = store.channel(s.channel_id)?.name ?? 'a conversation'
    return { occurrence: `${s.id} ${s.last_run_at}`, title: `Your message in ${where} was not sent`, text: s.content ?? '', failed: true, ...(s.last_run_at && { at: s.last_run_at }), open: () => sessionActions.scheduled?.(s.channel_id), says: { who: 'Your scheduled message', did: 'was not sent in', where, icon: 'calendar' as const } }
  }), [all])
} }
// Asked for once they are used: a page that begins with one of them reads this file before their list is there.
let known: readonly InboxSource[] | undefined
const sources = (): readonly InboxSource[] => (known ??= [logins, unsent, ...installed])

/** One thing that waits for him: an agent that asks or failed, or a form he has not sent. Agents and the Inbox both draw
 *  this list, and each names every kind: one added here does not compile until both have a row for it. */
export type Need = { kind: 'session'; session: SessionSummary } | { kind: 'form'; form: OpenForm }

// Receipt identity is independent of sorting, age, machine status and thread
// renames. An edited question, another failed run or a form's next version is a new occurrence.
function occurrence(need: Need): string {
  if (need.kind === 'form') return JSON.stringify(['form', need.form.thread_id, need.form.id, need.form.v, need.form.unsure])
  const s = need.session
  return JSON.stringify(['session', s.id, s.state, s.since, s.ask?.messageId ?? s.lastMessageId,
    s.ask?.text, s.ask?.choices?.map(c => [c.customId, c.label]), s.error])
}

// Keep question text out of storage, events and the acknowledgement request.
async function digest(value: string) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(data), b => b.toString(16).padStart(2, '0')).join('')
}

// Worked out once for the app, so what the bell has already counted is in the Inbox's first frame.
let digested = new Map<string, string>()

const waiting = new WeakMap<Record<string, SessionSummary>, SessionSummary[]>()
function inboxSessions(sessions: Record<string, SessionSummary>) {
  let rows = waiting.get(sessions)
  if (!rows) {
    rows = Array.from(sessionCounts(sessions).needs, id => sessions[id]!).sort((a, b) => String(b.since).localeCompare(String(a.since)))
    waiting.set(sessions, rows)
  }
  return rows
}

// The sessions that wait or failed, and then the forms, oldest first; drawn again only when one of those changes.
export function useNeeds(): Need[] {
  const sessions = useStore(d => inboxSessions(d.sessions), (a, b) => a.length === b.length && a.every((s, i) => s === b[i]))
  const forms = useOpenForms()
  return useMemo(() => [...sessions.map((session): Need => ({ kind: 'session', session })), ...forms.map((form): Need => ({ kind: 'form', form }))], [sessions, forms])
}
export const needAt = (need: Need) => String(need.kind === 'form' ? need.form.at : need.session.since)

/** One card of what waits: a chat, with its agent's question (or what failed), the forms he has not sent, or both. */
export type Wait = { id: string; at: string; session?: SessionSummary; forms: OpenForm[] }
export const NO_FORMS: OpenForm[] = []
/** The cards, each where the first of its parts stood: a chat is one card in every list, and counted once. */
export function byChat<T extends Need>(needs: T[]): Array<Wait & { parts: T[] }> {
  const cards = new Map<string, Wait & { parts: T[] }>()
  for (const need of needs) {
    const id = need.kind === 'form' ? need.form.thread_id : need.session.id, at = needAt(need)
    const card = cards.get(id) ?? { id, at, forms: NO_FORMS, parts: [] }
    cards.set(id, { ...card, ...(need.kind === 'form' ? { forms: [...card.forms, need.form] } : { session: need.session }), at: card.at < at ? card.at : at, parts: [...card.parts, need] })
  }
  return [...cards.values()]
}

// The bell, phone back badge and panel must all use the same filtered rows.
// Agent state, Agents and unresolved requests still describe live work.
export function useInboxAlerts() {
  const all = useNeeds()
  const snapshot = useStore(d => d.state?.inbox_alerts)
  const viewer = useStore(d => d.state ? `${d.state.bot.id}:${d.state.me.id}` : '')
  // A run that failed calls him until he has read how it ended. It stays under Failed in Agents.
  const read = useStore(d => inboxSessions(d.sessions).filter(s => s.state === 'failed' && runRead(s, d.seen)).map(s => s.id).join())
  const needs = useMemo(() => {
    const over = new Set(read.split(','))
    return all.filter(need => need.kind === 'form' || !over.has(need.session.id)).map(need => ({ ...need, identity: occurrence(need) })).sort((a, b) => needAt(b).localeCompare(needAt(a)))
  }, [all, read])
  const extra = sources().map(e => ({ id: e.id, title: e.title, rows: (e.useInboxAlerts?.() ?? []).map(item => ({
    ...item, identity: JSON.stringify(['extension', e.id, item.occurrence]),
  })) }))
  const identities = [...needs, ...extra.flatMap(e => e.rows)].map(r => r.identity)
  const [digests, setDigests] = useState(digested)
  const [failed, setFailed] = useState(false)
  const batch = snapshot ? JSON.stringify(identities) : ''
  useEffect(() => {
    if (!batch) { setDigests(new Map()); return }
    let active = true
    const ids: string[] = JSON.parse(batch)
    void Promise.all(ids.map(async id => [id, digests.get(id) ?? await digest(id)] as const)).then(entries => {
      if (!active) return
      if (entries.length !== digested.size || entries.some(([id, d]) => digested.get(id) !== d)) digested = new Map(entries)
      setDigests(digested)
      setFailed(false)
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [batch])
  // On reopen do not flash previously dismissed rows while deriving their IDs.
  const hidden = useMemo(() => new Set(snapshot?.keys), [snapshot])
  const visible = (row: { identity: string }) => !hidden.size || failed || (digests.has(row.identity) && !hidden.has(digests.get(row.identity)!))
  const alerts = needs.filter(visible)
  const sections = extra.map(e => ({ ...e, rows: e.rows.filter(visible) }))
  const keys = [...alerts, ...sections.flatMap(e => e.rows)].map(row => row.identity)
  const other = sources().reduce((sum, e) => sum + (e.useInboxAlerts ? 0 : e.useInboxCount?.() ?? 0), 0)
  // Of those, the agents waiting on him (a question, an approval, a form): the robot's to count, not the bell's.
  const waits = alerts.filter(a => a.kind !== 'session' || a.session.state === 'waiting').length
  return { needs: alerts, sections, keys, count: keys.length + other, waits, viewer, digests, supported: !!snapshot && !failed,
    loading: !failed && hidden.size > 0 && identities.some(key => !digests.has(key)), failed }
}

// Acknowledge the displayed occurrences only. Wait for the scoped hub receipt
// before removing anything. Undo refers to that specific write, even if a
// second window has since restored and dismissed the same occurrence again.
export async function acknowledge(viewer: string, keys: string[], undo?: number) {
  const { state, pendingAccess } = store.data
  const current = store.viewerGuard()
  if (!keys.length || !state?.inbox_alerts || pendingAccess || viewer !== `${state.bot.id}:${state.me.id}`) return
  const revision = state.inbox_alerts.revision
  const valid = () => current() && !store.data.pendingAccess
  try {
    const receipt = await call<InboxAlerts & { viewer: string }>('/client/inbox/alerts', { method: 'POST', json: { viewer, keys, revision, undo } })
    if (!valid()) return
    if (receipt.viewer !== viewer || receipt.revision !== revision + 1 || !Array.isArray(receipt.keys) ||
      keys.some(key => receipt.keys.includes(key) !== (undo === undefined))) throw new Error('Invalid Inbox receipt')
    store.receiveInboxAlerts(receipt)
    if (store.data.state?.inbox_alerts?.revision === receipt.revision) return { revision: receipt.revision }
  } catch {
    if (valid()) return { error: keys.length > 1 ? undo ? 'The alerts did not come back.' : 'The alerts were not dismissed.' : undo ? 'The alert did not come back.' : 'The alert was not dismissed.' }
  }
}
