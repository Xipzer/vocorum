// A message or edit held back, by the box at Send or by the hub, because it looks like it holds a key or password
// (docs/secrets-vault.md): a bar over the box says so and offers Move to vault (each secret saved
// by name for the chosen machines, and the message sent with `[secret: NAME]` in its place), Send
// anyway (as it is, secret_ok) and Cancel (the words stay in the box). The value itself is never
// shown: only its name and a masked form.

import { useRef, useState } from 'react'
import { api, ApiError } from './api.ts'
import { Icon } from './icons.tsx'
import { machineOf, store, useMachineName, useStore } from './store.ts'
import { ErrorNote } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { Waits } from './WaitRing.tsx'

export type SecretSpan = { kind: string; start: number; end: number }

/** The hub's answer when it held a message back, with where the secrets are. */
export const heldSpans = (e: unknown): SecretSpan[] | null => {
  if (!(e instanceof ApiError) || e.status !== 409 || e.reason !== 'looks_secret') return null
  const spans = (e.body as { spans?: unknown })?.spans
  return Array.isArray(spans) ? spans.filter((s): s is SecretSpan => typeof s?.start === 'number' && typeof s?.end === 'number' && typeof s?.kind === 'string') : []
}

const snake = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()
const KIND_NAME: Record<string, string> = { discord_token: 'DISCORD_TOKEN', github_token: 'GITHUB_TOKEN', aws_key: 'AWS_ACCESS_KEY', google_key: 'GOOGLE_API_KEY', slack_token: 'SLACK_TOKEN', telegram_bot_token: 'TELEGRAM_BOT_TOKEN', private_key_block: 'PRIVATE_KEY', jwt: 'JWT' }

export type Found = { start: number; end: number; value: string; name: string }

/** Each secret in the text: where its value is, and a name for it guessed from the text just
 *  before it ("ANTHROPIC_KEY=" names it) or else from its kind. A NAME=value line keeps its name
 *  in the message; a token inside such a line is one secret, not two. */
export function findSecrets(text: string, spans: SecretSpan[]): Found[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: Found[] = []
  for (const s of sorted) {
    let { start } = s
    const { end } = s
    if (s.kind === 'env_secret') {
      // A more specific token inside this line is the secret; the line only names it.
      if (sorted.some((o) => o !== s && o.start >= s.start && o.end <= s.end)) continue
      const eq = text.indexOf('=', start)
      if (eq < 0 || eq >= end) continue
      start = eq + 1
      while (start < end && /\s/.test(text[start]!)) start++
    }
    if (out.some((o) => start < o.end && end > o.start)) continue
    const value = text.slice(start, end)
    const before = /([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*["']?$/.exec(text.slice(Math.max(0, start - 80), start))?.[1]
    const kindName = s.kind === 'openai_or_anthropic_key' ? (value.startsWith('sk-ant-') ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY') : (KIND_NAME[s.kind] ?? snake(s.kind))
    let name = before ? snake(before) : kindName
    for (let n = 2; out.some((o) => o.name === name); n++) name = `${before ? snake(before) : kindName}_${n}`
    out.push({ start, end, value, name })
  }
  return out
}

/** The text with each secret's value in place of its name. */
export function withNames(text: string, found: Array<Found & { name: string }>) {
  let out = text
  for (const f of [...found].sort((a, b) => b.start - a.start)) out = `${out.slice(0, f.start)}[secret: ${f.name}]${out.slice(f.end)}`
  return out
}

export const masked = (v: string) => (v.length > 12 ? `${v.slice(0, 4)}…${v.slice(-4)}` : '••••••')

export function SecretGuard({ text, spans, channelId, editing, onSend, onCancel }: { text: string; spans: SecretSpan[]; channelId: string; editing?: boolean; onSend: (content: string, secretOk: boolean) => Promise<void>; onCancel: () => void }) {
  const state = useStore((d) => d.state)
  const [found] = useState(() => findSecrets(text, spans))
  const [form, setForm] = useState(false)
  const [names, setNames] = useState(() => found.map((f) => f.name))
  const here = machineOf(state, store.channel(channelId))
  const machines = state?.machines ?? []
  const machineName = useMachineName()
  const [chosen, setChosen] = useState<string[]>(() => (here && machines.includes(here) ? [here] : machines.slice(0, 1)))
  const [busy, setBusy] = useState(false)
  // Saved at an earlier press, whose send then failed or whose next name was taken: not saved again.
  const saved = useRef(new Set<string>())
  const [error, setError] = useState<string | null>(null)
  const what = found.length > 1 ? 'These look like keys or passwords' : 'This looks like a key or password'
  const run = async (job: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await job()
    } catch (e) {
      setError(failureText(e))
    } finally {
      setBusy(false)
    }
  }
  const move = () =>
    run(async () => {
      const named = found.map((f, i) => ({ ...f, name: snake(names[i] ?? '') || f.name }))
      for (const f of named) {
        const one = JSON.stringify([f.name, f.value])
        if (saved.current.has(one)) continue
        try {
          await api.addSecret({ name: f.name, value: f.value, machines: chosen })
          saved.current.add(one)
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) throw new Error(`A secret named ${f.name} already exists. Pick another name.`)
          throw e
        }
      }
      // Every flagged value is now a name; "NAME=[secret: NAME]" would still read as a key to the
      // hub's check, so it goes as checked.
      await onSend(withNames(text, named), true)
    })
  return (
    <section className="secret-bar" data-row-action="" role="alert" aria-label={what}>
      <header className="secret-head">
        <Icon name="key" size={18} />
        <span className="secret-title">{what}</span>
        {!form && (
          <span className="secret-actions">
            <button type="button" className="button success" disabled={busy} onClick={() => setForm(true)}>
              Move to vault
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void run(() => onSend(text, true))}>
              <Waits on={busy && !form} failed={!!error}>{editing ? 'Save anyway' : 'Send anyway'}</Waits>
            </button>
            <button type="button" className="button" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          </span>
        )}
      </header>
      {form && (
        <form
          className="secret-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (chosen.length) void move()
          }}
        >
          {found.map((f, i) => (
            <label key={f.start} className="secret-field">
              <span className="secret-label">{found.length > 1 ? `Name ${i + 1}` : 'Name'}</span>
              <input dir="auto" autoFocus={i === 0} value={names[i] ?? ''} onChange={(e) => setNames((list) => list.map((n, j) => (j === i ? e.target.value : n)))} spellCheck={false} aria-label={found.length > 1 ? `Name ${i + 1}` : 'Name'} />
              <span className="secret-mask num" title="The value, masked">{masked(f.value)}</span>
            </label>
          ))}
          {machines.length > 0 && (
            <fieldset className="secret-machines">
              <legend className="secret-label">Agents on</legend>
              {machines.map((m) => (
                <label key={m} className="secret-machine">
                  <input type="checkbox" checked={chosen.includes(m)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, m] : c.filter((x) => x !== m)))} />
                  {machineName(m)}
                </label>
              ))}
            </fieldset>
          )}
          <span className="secret-actions">
            <button type="submit" className="button success" disabled={busy || !chosen.length || names.some((n) => !snake(n))}>
              <Waits on={busy} failed={!!error}>{editing ? 'Save to vault and edit' : 'Save to vault and send'}</Waits>
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setForm(false)}>
              Back
            </button>
          </span>
        </form>
      )}
      {error && <ErrorNote className="in-full">{error}</ErrorNote>}
    </section>
  )
}
