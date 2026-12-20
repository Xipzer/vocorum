import { createContext, useContext, useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'
import { footerItems, parseReceipt, switchedLine } from '../../src/thread-model.ts'

// The model and its optional effort travel together. Keep the exact identifier
// available even when the visible model name is easier to read.
type Model = { id: string; effort?: string; source: string; name?: string }

// The chip changes the model of the thread it is shown in: its model part opens the thread's Model
// sheet, its effort part its Reasoning sheet, as a hold on the thread's row does; with a bot that
// takes no model by name, they run its /model and /model-variant (Kimaki's thinking level), each
// only when the bot has it. The chat provides this; without it a part is plain text.
export type ModelChange = { model?: (from: Element) => Promise<void> | void; effort?: (from: Element) => Promise<void> | void }
export const ModelChangeContext = createContext<ModelChange>({})

export function ModelBadge({ id, effort, source, name: shown }: Model) {
  const change = useContext(ModelChangeContext)
  const [busy, setBusy] = useState<'model' | 'effort' | null>(null)
  const gpt = /^gpt-(\d+(?:\.\d+)*)(?:-([a-z][a-z\d-]*))?$/i.exec(id)
  const name = shown ?? (gpt ? `GPT-${gpt[1]}${gpt[2] ? ' ' + gpt[2].split('-').map((s) => s[0]!.toUpperCase() + s.slice(1)).join(' ') : ''}` : id)
  const part = (which: 'model' | 'effort', className: string, text: ReactNode, label: string) => {
    const run = change[which]
    if (!run) return <span className={className}>{text}</span>
    return (
      <button type="button" className={className} aria-label={label} aria-busy={busy === which} onClick={(e) => {
        if (busy) return
        setBusy(which)
        void Promise.resolve(run(e.currentTarget)).finally(() => setBusy(null))
      }}>{text}</button>
    )
  }
  return (
    <span className="model-badge" title={source}>
      {part('model', 'model-name', name, `Change model, now ${name}`)}
      {effort && <> {part('effort', 'model-effort', effort, `Change reasoning, now ${effort}`)}</>}
    </span>
  )
}

// Run footers put the model after elapsed time and optional context usage; Kimaki's model lines
// are read in one place, shared with the hub (src/thread-model.ts).
export function footerModel(items: string[]): { at: number; model: Model } | null {
  const found = footerItems(items)
  return found && { at: found.at, model: { id: found.id, effort: found.effort, source: found.source } }
}
export { switchedLine }

const SCOPES = {
  session: { lead: 'Switched to', tail: 'this session' },
  channel: { lead: 'New sessions use', tail: 'this channel' },
  global: { lead: 'New sessions use', tail: 'all channels' },
} as const

// The /model reply that a matching "Switched model to" line can fold into.
export function isModelReceipt(text: string) {
  return parseReceipt(text) !== null
}

// Recognise only a finished /model reply whose display and raw ID agree.
// Unknown formats, errors and intermediate wizard steps keep the bot's words.
// One sentence: what is in use, where, and from when. The friendly name from
// Kimaki's follow-up line replaces the ID when that line was folded in.
export function modelReceipt(text: string, switched?: { name: string; effort?: string } | null) {
  const parsed = parseReceipt(text)
  if (!parsed) return null
  const r = { ...parsed, scope: SCOPES[parsed.scope] }
  const name = switched && switched.effort === r.effort ? switched.name : undefined
  return (
    <div className="model-receipt model-conclusion" title={`${r.text.replace(/\*\*|`/g, '')}${switched ? `\nSwitched model to ${switched.name}${switched.effort ? ` (${switched.effort})` : ''}` : ''}`}>
      <Icon name="check" size={16} className="model-conclusion-mark" />
      <span>{r.scope.lead}</span>
      <ModelBadge id={r.id} effort={r.effort} source={r.raw} name={name} />
      <span className="model-conclusion-tail">· {r.scope.tail}</span>
    </div>
  )
}
