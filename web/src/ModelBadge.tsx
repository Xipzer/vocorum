import { createContext, useContext, useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'

// The model and its optional effort travel together. Keep the exact identifier
// available even when the visible model name is easier to read.
type Model = { id: string; effort?: string; source: string; name?: string }

// The chip stands in for the bot's own commands in the chat it is shown in: its model part runs
// /model, its effort part /model-variant (Kimaki's thinking level), each only when the bot has it.
// The chat provides this; without it, or without the command, a part is plain text.
export type ModelChange = { model?: () => Promise<void>; effort?: () => Promise<void> }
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
      <button type="button" className={className} aria-label={label} aria-busy={busy === which} onClick={() => {
        if (busy) return
        setBusy(which)
        void run().finally(() => setBusy(null))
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

// Run footers put the model after elapsed time and optional context usage.
// An agent can follow it. A branch called foo#high is not a model field.
export function footerModel(items: string[]): { at: number; model: Model } | null {
  const elapsed = items.findIndex((v) => /^(?:\d+h\s*)?(?:\d+m\s*)?(?:<?\d+(?:\.\d+)?s)?$/.test(v) && /\d/.test(v))
  if (elapsed < 0) return null
  const at = elapsed + (/^\d+(?:\.\d+)?%$/.test(items[elapsed + 1] ?? '') ? 2 : 1)
  const source = items[at]
  const m = source && /^([\w.\-/:]+)(?:#([\w-]+))?$/.exec(source)
  if (!m || (!m[2] && !/[-.:/\d]/.test(m[1]!))) return null
  return { at, model: { id: m[1]!, effort: m[2], source } }
}

// Kimaki follows a session switch with "-# Switched model to Claude Opus 5.5 (high)".
export function switchedLine(text: string) {
  const m = /^-# Switched model to (.+?)(?: \(([\w-]+)\))?$/.exec(text.trim())
  return m ? { name: m[1]!, effort: m[2] } : null
}

const SCOPES = {
  'Model set for this session:': { lead: 'Switched to', tail: 'this session' },
  'Model preference set for this channel:': { lead: 'New sessions use', tail: 'this channel' },
  'Model preference set for all channels:': { lead: 'New sessions use', tail: 'all channels' },
} as const

function parseReceipt(text: string) {
  const lines = text.trim().split('\n')
  if (lines.length !== 4) return null
  const scope = SCOPES[lines[0] as keyof typeof SCOPES]
  const display = /^\*\*([^*]+)\*\* \/ \*\*([^*]+)\*\*(?: \(([\w-]+)\))?$/.exec(lines[1]!)
  const raw = /^`([^`]+)`$/.exec(lines[2]!)?.[1]
  if (!scope || !display || !raw || !raw.endsWith(`/${display[2]}${display[3] ? ` (${display[3]})` : ''}`) || !lines[3]) return null
  return { scope, id: display[2]!, effort: display[3], raw, note: lines[3], text: lines.join('\n') }
}

// The /model reply that a matching "Switched model to" line can fold into.
export function isModelReceipt(text: string) {
  return parseReceipt(text) !== null
}

// Recognise only a finished /model reply whose display and raw ID agree.
// Unknown formats, errors and intermediate wizard steps keep the bot's words.
// One sentence: what is in use, where, and from when. The friendly name from
// Kimaki's follow-up line replaces the ID when that line was folded in.
export function modelReceipt(text: string, switched?: { name: string; effort?: string } | null) {
  const r = parseReceipt(text)
  if (!r) return null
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
