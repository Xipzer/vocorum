// A run that died on an error, with Kimaki's Resume controls on its line: one failure row with
// the error, what the controls will do for that cause, and the controls themselves.

import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { displayText } from '../../src/hidden-words.ts'
import { tryWords } from '../../src/run-words.ts'
import type { Component, Message } from './api.ts'
import { Button, Select, type Interact } from './components.tsx'
import { drawnWords, TextRow } from './copy-menu.tsx'
import { hubNow } from './hub-clock.ts'
import { inline, Markdown, type MarkdownContext } from './markdown.tsx'
import { Icon } from './icons.tsx'
import { LoginContext } from './login.tsx'
import { ModelChangeContext } from './ModelBadge.tsx'
import { errorText, explain, isWaiting, resumeCause, resumeControl, retryReason, rowMore, waitFor, waitLine, type PlanCause, type WaitLine } from './resume.ts'
import { useStore } from './store.ts'
import { dayTime } from './text.ts'
import { unfold } from './unfold.ts'
import { every } from './seconds.ts'

/** Without the agent's button that only says how to sign in: here the sign-in itself is one press. */
const withoutHow = (controls: Component[]) => controls.filter((c) => resumeControl(c['custom_id'])?.cause !== 'login')

export function ResumeRow({ content, controls, ctx, interact }: { content: string; controls: Component[]; ctx: MarkdownContext; interact: Interact }) {
  const wait = isWaiting(controls) ? waitLine(content.split('\n')[0] ?? '') : null
  if (wait) return <WaitRow wait={wait} content={content} controls={controls} ctx={ctx} interact={interact} />
  const { error } = errorText(content)
  const more = rowMore(errorText(content).more)
  const cause = resumeCause(controls)
  const label = controls.find((c) => c.type === 2)?.['label']
  const signIn = useContext(LoginContext), login = cause === 'login' ? signIn : undefined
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
        <span ref={text} className={`resume-error-text${open ? ' open' : ''}`} title={open ? undefined : displayText(error)}>{inline(displayText(error), ctx, 'e')}</span>
        {(long || open) && <button type="button" className="link-button resume-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button>}
      </div>
      <span className="resume-why resume-act">{explain(cause, label)}</span>
      <Controls controls={login ? withoutHow(controls) : controls} interact={interact} signIn={login} />
      {more && <Markdown text={more} ctx={ctx} />}
    </div>
  )
}

const PLAN: Record<PlanCause, { what: string; way: string }> = {
  free: { what: 'The free model has reached its limit for now.', way: 'Sign in to your own AI plan, switch this chat to its model, then ask again.' },
  key: { what: 'The AI provider did not accept your key.', way: 'Enter the key again, then ask again.' },
  signin: { what: 'The AI provider did not accept your sign-in.', way: 'Sign in once more, then ask again.' },
  model: { what: 'This model is not available.', way: 'Sign in or switch to another model, then ask again.' },
}

/** Said by an agent that, after a sign-in, moves its chats off the free model and asks the question the limit stopped again. */
const GOES_ON = 'first-plan-goes-on'

/** What of his AI plan ended the run, and the way on. An agent without controls of its own goes on with the model this chat had, so that is changed here too. */
export function PlanRow({ cause, said, went, machine, controls = [], interact }: { cause: PlanCause; said: string; went: string | null; machine?: string | null; controls?: Component[]; interact: Interact }) {
  const login = useContext(LoginContext)
  const { model } = useContext(ModelChangeContext)
  const { what, way: ways } = PLAN[cause]
  const goesOn = useStore((d) => cause === 'free' && d.machines.some((m) => m.name === machine && m.features?.includes(GOES_ON)))
  const way = goesOn ? 'Sign in to your own AI plan. Your question is then asked again.' : ways
  return (
    <div className="resume-row">
      <div className="resume-error">
        <Icon name="error" size={16} />
        <span title={said}>{what}</span>
      </div>
      <span className="resume-why resume-act">{went ?? (login ? way : 'The owner can sign in to an AI plan, then ask again.')}</span>
      {!went && (login || controls.length > 0) && (
        <Controls controls={controls} interact={interact} signIn={login}>
          {login && model && !controls.length && <button type="button" className="button" onClick={(e) => void model(e.currentTarget)}>Switch model</button>}
        </Controls>
      )}
    </div>
  )
}

// The retries right before a failure, folded into one line: "Retried 10 times  ECONNREFUSED: …". `trying`: the run is
// still at it, and the line says why in plain words; each new try only takes the place of the last one.
// `head`: the retries start their author's group and carry its head.
export function Retries({ messages, ctx, render, picked, head, trying }: { messages: Message[]; ctx: MarkdownContext; render: (m: Message, compact: boolean) => React.ReactNode; picked: Set<string> | null; head?: React.ReactNode; trying?: boolean }) {
  const [open, setOpen] = useState(false)
  const holdsPick = messages.some((m) => picked?.has(m.id))
  const lines = messages.flatMap((m) => m.content.split('\n').filter((l) => l.trim()))
  const words = trying ? tryWords(lines.at(-1)!) : null, reason = words ? null : retryReason(lines.at(-1)!)
  return (
    <div className={head ? 'message' : 'message compact'}>
      {head}
      <button className={`steps retries${open || holdsPick ? ' open' : ''}`} disabled={holdsPick} onClick={(e) => unfold(e.currentTarget, () => setOpen(!open))} aria-expanded={open || holdsPick}>
        <Icon name="chevron" size={14} />
        <b>{words ?? (lines.length === 1 ? 'Retried once' : `Retried ${lines.length} times`)}</b>
        {reason && <span className="what">{reason}</span>}
      </button>
      {(open || holdsPick) && (picked ? messages.map((m) => render(m, true)) : (
        <div className="unfolds"><TextRow says={drawnWords} className="steps-list" data-card="">
          {lines.some((l) => waitLine(l)) ? lines.map((l, i) => (waitLine(l) ? <SettledWait key={i} wait={waitLine(l)!} ctx={ctx} /> : <Markdown key={i} text={l.startsWith('-# ') ? l : `-# ${l}`} ctx={ctx} />)) : <Markdown text={lines.map((l) => (l.startsWith('-# ') ? l : `-# ${l}`)).join('\n')} ctx={ctx} />}
        </TextRow></div>
      ))}
    </div>
  )
}

// The error on one line (two on a phone), opened in full on a click.
function ErrorLine({ error, ctx, className }: { error: string; ctx: MarkdownContext; className: string }) {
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
    <div className={className}>
      <span ref={text} className={`resume-error-text${open ? ' open' : ''}`} title={open ? undefined : displayText(error)}>{inline(displayText(error), ctx, 'e')}</span>
      {(long || open) && <button type="button" className="link-button resume-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button>}
    </div>
  )
}

/** The row's controls: its buttons side by side on one line (stacked at full width on a phone),
 *  and a select on its own line under them. `lead`: the one green (go) button; others are grey.
 *  `signIn`: his AI plan is what is missing, so that comes first and is the green one. */
export function Controls({ controls, interact, lead, signIn, children }: { controls: Component[]; interact: Interact; lead?: Component; signIn?: (() => void) | undefined; children?: React.ReactNode }) {
  const buttons = controls.filter((c) => c.type === 2)
  const selects = controls.filter((c) => c.type !== 2)
  return (
    <div className="resume-actions">
      {(buttons.length > 0 || signIn || children) && (
        <div className="resume-buttons">
          {signIn && <button type="button" className="button success" onClick={signIn}>Sign in to your AI plan</button>}
          {buttons.map((c, i) => <Button key={`${c['custom_id']}-${i}`} c={{ ...c, style: !signIn && (!lead || c === lead) ? 3 : 2 }} interact={interact} disabled={false} first={i === 0 && !signIn} />)}
          {children}
        </div>
      )}
      {selects.map((c, i) => <div key={`${c['custom_id']}-${i}`} className="resume-select"><Select c={c} interact={interact} disabled={false} /></div>)}
    </div>
  )
}

// "in 58h" kept current, and "Fri 4 Dec 12:05" in the reader's time zone; a time the bot wrote
// as text is shown as written.
function useWhen(wait: WaitLine) {
  const [now, setNow] = useState(hubNow)
  useEffect(() => {
    if (wait.at === null) return
    return every(30_000, () => setNow(hubNow()))
  }, [wait.at])
  if (wait.at === null) return { relative: wait.relative, when: wait.when }
  return { relative: waitFor(wait.at - now), when: dayTime(new Date(wait.at)) }
}

/** The facts of a wait as compact badges: how long, when, which attempt (and a login cause). */
export function WaitBadges({ relative, when, at, attempt, login }: { relative?: string; when: string; at: number | null; attempt: number; login?: boolean }) {
  return (
    <span className="wait-badges">
      {relative && <span className="wait-badge strong">{relative}</span>}
      {when && <time className="wait-badge" dateTime={at === null ? undefined : new Date(at).toISOString()}>{when}</time>}
      <span className="wait-badge quiet">attempt {attempt}</span>
      {login && <span className="wait-badge strong">login expired</span>}
    </span>
  )
}

// A run that stopped and waits a minute or more to retry. It does no work until then, so it reads
// as a failure (red), with when it retries as badges, the error under it, and its controls.
function WaitRow({ wait, content, controls, ctx, interact }: { wait: WaitLine; content: string; controls: Component[]; ctx: MarkdownContext; interact: Interact }) {
  const { relative, when } = useWhen(wait)
  const more = rowMore(content.split('\n').slice(1).join('\n'))
  const cause = resumeCause(controls)
  const signIn = useContext(LoginContext), login = cause === 'login' ? signIn : undefined
  const lead = controls.find((c) => c.type === 2 && resumeControl(c['custom_id'])?.cause === cause)
  return (
    <div className="resume-row resume-wait" data-cause="wait">
      <div className="resume-when">
        <Icon name="clock" size={16} />
        <span className="resume-when-label">Retrying</span>
        <WaitBadges relative={relative} when={when} at={wait.at} attempt={wait.attempt} login={cause === 'login'} />
      </div>
      {wait.error && <ErrorLine error={wait.error} ctx={ctx} className="resume-wait-error" />}
      <span className="resume-why resume-wait-why">{explain(cause, undefined, true)}</span>
      <Controls controls={login ? withoutHow(controls) : controls} interact={interact} lead={lead} signIn={login} />
      {more && <Markdown text={more} ctx={ctx} />}
    </div>
  )
}

/** A waiting line once its controls are gone (retried now, switched, retried by itself): when the
 *  retry was set for and the attempt as badges, not a time that has since passed ("retrying 3 days ago"). */
export function SettledWait({ wait, ctx }: { wait: WaitLine; ctx: MarkdownContext }) {
  return (
    <div className="subtext settled-wait">
      Retry set for <WaitBadges when={wait.at === null ? wait.when : dayTime(new Date(wait.at))} at={wait.at} attempt={wait.attempt} />
      {wait.error && <> · {inline(displayText(wait.error), ctx, 's')}</>}
    </div>
  )
}
