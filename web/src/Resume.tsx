// A run that died on an error, with Kimaki's Resume controls on its line: one failure row with
// the error, what the controls will do for that cause, and the controls themselves.

import { useLayoutEffect, useRef, useState } from 'react'
import type { Component, Message } from './api.ts'
import { Button, Select, type Interact } from './components.tsx'
import { inline, Markdown, type MarkdownContext } from './markdown.tsx'
import { Icon } from './icons.tsx'
import { errorText, explain, resumeCause, retryReason, rowMore } from './resume.ts'

export function ResumeRow({ content, controls, ctx, interact }: { content: string; controls: Component[]; ctx: MarkdownContext; interact: Interact }) {
  const { error } = errorText(content)
  const more = rowMore(errorText(content).more)
  const cause = resumeCause(controls)
  const label = controls.find((c) => c.type === 2)?.['label']
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  const text = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = text.current
    if (!el || open) return
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [open, error])
  return (
    <div className="resume-row" data-cause={cause}>
      <div className="resume-error">
        <Icon name="error" size={16} />
        <span ref={text} className={`resume-error-text${open ? ' open' : ''}`} title={open ? undefined : error}>{inline(error, ctx, 'e')}</span>
        {(long || open) && <button type="button" className="link-button resume-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button>}
      </div>
      <div className="resume-act">
        <span className="resume-why">{explain(cause, label)}</span>
        <span className="resume-controls">
          {controls.map((c, i) => (c.type === 2 ? <Button key={c['custom_id'] ?? i} c={{ ...c, style: 1 }} interact={interact} disabled={false} first={i === 0} /> : <Select key={c['custom_id'] ?? i} c={c} interact={interact} disabled={false} />))}
        </span>
      </div>
      {more && <Markdown text={more} ctx={ctx} />}
    </div>
  )
}

// The retries right before a failure, folded into one line: "Retried 10 times  ECONNREFUSED: …".
// `head`: the retries start their author's group and carry its head.
export function Retries({ messages, ctx, render, picked, head }: { messages: Message[]; ctx: MarkdownContext; render: (m: Message, compact: boolean) => React.ReactNode; picked: Set<string> | null; head?: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const holdsPick = messages.some((m) => picked?.has(m.id))
  const lines = messages.flatMap((m) => m.content.split('\n').filter((l) => l.trim()))
  const reason = retryReason(lines.at(-1)!)
  return (
    <div className={head ? 'message' : 'message compact'}>
      {head}
      <button className={`steps retries${open || holdsPick ? ' open' : ''}`} disabled={holdsPick} onClick={() => setOpen(!open)} aria-expanded={open || holdsPick}>
        <Icon name="chevron" size={14} />
        <b>Retried {lines.length} times</b>
        {reason && <span className="what">{reason}</span>}
      </button>
      {(open || holdsPick) && (picked ? messages.map((m) => render(m, true)) : (
        <div className="steps-list">
          <Markdown text={lines.map((l) => (l.startsWith('-# ') ? l : `-# ${l}`)).join('\n')} ctx={ctx} />
        </div>
      ))}
    </div>
  )
}
