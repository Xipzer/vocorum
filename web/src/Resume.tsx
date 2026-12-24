// A run that died on an error, with Kimaki's Resume controls on its line: one failure row with
// the error, what the controls will do for that cause, and the controls themselves.

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Component, Message } from './api.ts'
import { Button, Select, type Interact } from './components.tsx'
import { inline, Markdown, type MarkdownContext } from './markdown.tsx'
import { Icon } from './icons.tsx'
import { ModelChangeContext } from './ModelBadge.tsx'
import { errorText, explain, isWaiting, resumeCause, resumeControl, retryReason, rowMore, waitFor, waitLine, type WaitLine } from './resume.ts'
import { dayTime } from './text.ts'
import { unfold } from './unfold.ts'

export function ResumeRow({ content, controls, ctx, interact }: { content: string; controls: Component[]; ctx: MarkdownContext; interact: Interact }) {
  const wait = isWaiting(controls) ? waitLine(content.split('\n')[0] ?? '') : null
  if (wait) return <WaitRow wait={wait} content={content} controls={controls} ctx={ctx} interact={interact} />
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
      <span className="resume-why resume-act">{explain(cause, label)}</span>
      <Controls controls={controls} interact={interact} />
      {more && <Markdown text={more} ctx={ctx} />}
    </div>
  )
}

/** The bot's /login, run from here as if typed; absent where he may not run it. */
export const LoginContext = createContext<(() => void) | undefined>(undefined)

/** The free model takes no more, or his provider refused the key: why, and the way on. A bot that takes a sign-in goes on with the model this chat had, so that is changed here too. */
export function SignInRow({ refused }: { /** What the provider said, for a refused key. */ refused?: string }) {
  const login = useContext(LoginContext)
  const { model } = useContext(ModelChangeContext)
  // A sign-in carries a token, not a key he typed.
  const signIn = /bearer token/i.test(refused ?? '')
  return (
    <div className="resume-row">
      <div className="resume-error">
        <Icon name="error" size={16} />
        {refused ? <span title={refused}>The AI provider did not accept your {signIn ? 'sign-in' : 'key'}.</span> : <span>The free model has reached its limit for now.</span>}
      </div>
      <span className="resume-why resume-act">{!login ? 'The owner can sign in to an AI plan, then ask again.' : refused ? `${signIn ? 'Sign in once more' : 'Enter the key again'}, then ask again.` : model ? 'Sign in to your own AI plan, switch this chat to its model, then ask again.' : 'Sign in to your own AI plan, then ask again.'}</span>
      {login && <div className="resume-actions"><div className="resume-buttons"><button type="button" className="button primary" onClick={login}>Sign in to your AI plan</button>{model && <button type="button" className="button" onClick={(e) => void model(e.currentTarget)}>Switch model</button>}</div></div>}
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
      <button className={`steps retries${open || holdsPick ? ' open' : ''}`} disabled={holdsPick} onClick={(e) => unfold(e.currentTarget, () => setOpen(!open))} aria-expanded={open || holdsPick}>
        <Icon name="chevron" size={14} />
        <b>Retried {lines.length} times</b>
        {reason && <span className="what">{reason}</span>}
      </button>
      {(open || holdsPick) && (picked ? messages.map((m) => render(m, true)) : (
        <div className="unfolds"><div className="steps-list">
          {lines.some((l) => waitLine(l)) ? lines.map((l, i) => (waitLine(l) ? <SettledWait key={i} wait={waitLine(l)!} ctx={ctx} /> : <Markdown key={i} text={l.startsWith('-# ') ? l : `-# ${l}`} ctx={ctx} />)) : <Markdown text={lines.map((l) => (l.startsWith('-# ') ? l : `-# ${l}`)).join('\n')} ctx={ctx} />}
        </div></div>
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
      <span ref={text} className={`resume-error-text${open ? ' open' : ''}`} title={open ? undefined : error}>{inline(error, ctx, 'e')}</span>
      {(long || open) && <button type="button" className="link-button resume-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button>}
    </div>
  )
}

/** The row's controls: its buttons side by side on one line (stacked at full width on a phone),
 *  and a select on its own line under them. `lead`: the one green (go) button; others are grey. */
export function Controls({ controls, interact, lead }: { controls: Component[]; interact: Interact; lead?: Component }) {
  const buttons = controls.filter((c) => c.type === 2)
  const selects = controls.filter((c) => c.type !== 2)
  return (
    <div className="resume-actions">
      {buttons.length > 0 && (
        <div className="resume-buttons">
          {buttons.map((c, i) => <Button key={`${c['custom_id']}-${i}`} c={{ ...c, style: !lead || c === lead ? 3 : 2 }} interact={interact} disabled={false} first={i === 0} />)}
        </div>
      )}
      {selects.map((c, i) => <div key={`${c['custom_id']}-${i}`} className="resume-select"><Select c={c} interact={interact} disabled={false} /></div>)}
    </div>
  )
}

// "in 58h" kept current, and "Fri 4 Dec 12:05" in the reader's time zone; a time the bot wrote
// as text is shown as written.
function useWhen(wait: WaitLine) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (wait.at === null) return
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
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
      <Controls controls={controls} interact={interact} lead={lead} />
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
      {wait.error && <> · {inline(wait.error, ctx, 's')}</>}
    </div>
  )
}
