// The card of an agent that waits for him, or whose run failed: who, since when and where, what it asks, its answers, and the X.
// One for every list of such cards (Agents and the Inbox) on every screen: what he can do in one he can do in the other.

import { memo, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { OpenForm } from '../../src/form-types.ts'
import { say } from './aloud.ts'
import type { SessionSummary } from './api.ts'
import { AnswersAway } from './AnswersAway.tsx'
import { leaveForm } from './asked-form.ts'
import { shownState } from './background.ts'
import { justText, TextRow, wordsIn, type Says } from './copy-menu.tsx'
import { directionOf, sideBySide } from './direction.ts'
import { extensions } from './extensions.tsx'
import { failureText } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { HoldRow } from './HoldRow.tsx'
import { Icon } from './icons.tsx'
import { NO_FORMS, type Wait } from './inbox-alerts.ts'
import { useMessageAge } from './message-age.ts'
import type { OpenModal } from './Modal.tsx'
import { formAsks, formThread } from './open-forms.ts'
import { answersLeft, strayAnswer } from './own-press.ts'
import { drawn } from './perf.ts'
import { pressControl } from './press.ts'
import { failureLine } from './retrying.ts'
import { useAwayMachine, useMachineName, useStore } from './store.ts'
import { ageIn, ASKS_BARE, askWords } from './text.ts'
import { StateDot } from './Unheard.tsx'
import { useDesktop } from './viewport.ts'
import { ANSWER_AFTER, Waits } from './WaitRing.tsx'
import { PressesWaiting } from './Waits.tsx'

const STYLE: Record<number, string> = { 1: ' primary', 3: ' success', 4: ' danger' }

/** A question's answers, pressed in a list: the one on its way has its ring, and what went wrong stands under them. */
export function useAnswers(session: SessionSummary, onOpen: (id: string, at?: string) => void, onAnswered: (label: string) => void, row = 'action-row') {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [pressed, setPressed] = useState<string | null>(null)
  const { ask } = session, away = useAwayMachine(session.id)
  const choose = async (customId: string, label: string) => {
    if (busy || !ask) return
    setBusy(true)
    setPressed(customId)
    setFailed(null)
    try {
      const result = await pressControl({ type: 'button', customId, channelId: session.id, messageId: ask.messageId })
      if (result.type === 9 && result.data) {
        onOpen(session.id, ask.messageId)
        leaveForm({ channelId: session.id, messageId: ask.messageId, data: result.data as OpenModal['data'] })
      }
      else if (!result.acknowledged) setFailed("The bot didn't answer. Try again, or type your reply.")
      else {
        say(`Chosen: ${label}`)
        onAnswered(label)
      }
    } catch (e) {
      setFailed(failureText(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, answers: ask?.choices && (
    <>
      <div className={row}>
        {ask.choices.map((c) => (
          <button key={c.customId} className={`button${STYLE[c.style] ?? ''}`} disabled={busy || away !== null} onClick={(e) => { if (!strayAnswer(e)) void choose(c.customId, c.label) }}>
            <Waits on={busy && pressed === c.customId} failed={!!failed} after={ANSWER_AFTER}>{c.label}</Waits>
          </button>
        ))}
      </div>
      <PressesWaiting channelId={session.id} messageId={ask.messageId} />
      {away ? <AnswersAway machine={away} /> : failed && <div className="ov-line error">{failed}</div>}
    </>
  ) }
}

type Off = { /** The list the X takes it off, where that is not all there is of it; and whether it can now. */ from?: string; off?: boolean }
/** The card itself, for all that waits for him: the dot, who, since when, where, its words and the X. What he can do about it
 *  stands under them. */
export function WaitingCard({ dot, title, at, where, line, children, says, chat, opens, onOpen, away, from, off, busy, held, arriving }: Off & {
  dot: ReactNode; title: string; /** Since when: its age stands after the title. */ at?: number | string; where?: string; line?: string; children?: ReactNode; says: Says
  chat?: string; opens?: string; onOpen: () => void; away?: (() => void) | false
  /** An answer is on its way: a finger's X is not there then. */
  busy?: boolean; /** What it asks: another question is another card under a finger. */ held?: string; arriving?: boolean
}) {
  const desktop = useDesktop()
  const ago = useMessageAge(at, t => ageIn(hubNow() - t))
  useLayoutEffect(() => answersLeft, [held])
  const body = (
    <>
      <button className="ov-main" data-opens={opens} data-chat-of={chat} onClick={onOpen}>
        {dot}
        <span className="ov-title" dir={directionOf(title)}>{title}</span>
        {ago && <span className="ov-age num">{ago}</span>}
        {where && <span className="ov-where">{where}</span>}
        {!desktop && line && <span className="ov-line" dir={directionOf(line)}>{line}</span>}
      </button>
      {desktop && away && <button className="icon-button ov-dismiss" disabled={off} onClick={away} aria-label={from ? `Dismiss ${title} from ${from}` : 'Dismiss'} title={from ? `Dismiss from ${from}` : 'Dismiss'}>
        <Icon name="close" />
      </button>}
      {/* Under a finger its words are the button's. A mouse can select them, and a press that selects nothing opens it too. */}
      {desktop && line && <div className="ov-line" dir={directionOf(line)} onClick={() => { if (window.getSelection()?.isCollapsed !== false) onOpen() }}>{line}</div>}
      {children}
    </>
  )
  return <TextRow says={says} className={`ov-item need-card${arriving ? ' arriving' : ''}`} data-row-action="">
    {desktop ? body : <HoldRow key={held} card className="ov-hold" label={title} title={title} actions={!busy && away && [{ id: 'dismiss', label: 'Dismiss', icon: 'close', tone: 'destructive', quick: true, disabled: off, run: away }]}>{body}</HoldRow>}
  </TextRow>
}

/** What it asks, or where it says that it failed: a card leads there, as an alert does. */
export const needsAt = (s: SessionSummary) => (s.state === 'waiting' ? s.ask?.messageId : s.state === 'failed' ? s.lastMessageId : undefined) ?? undefined

export type NeedCardProps = Off & {
  session: SessionSummary; forms?: OpenForm[]; formsOnly?: boolean; names: (text: string) => string; arriving?: boolean
  /** `at`: the message it is about. */
  onOpen: (id: string, at?: string) => void; onForm: (form: OpenForm) => void
  /** `undo`: his own X, which takes the card's forms with it. Without it he answered here. */
  onDismiss?: (session: SessionSummary, undo?: boolean, forms?: OpenForm[], formsOnly?: boolean) => void
}
export const NeedCard = memo(function NeedCard({ session, forms = NO_FORMS, formsOnly = false, names, arriving, onOpen, onForm, onDismiss, from, off }: NeedCardProps) {
  drawn('overview-row')
  // Fixed when the card is made: it fades in once, and a later redraw does not cut that short.
  const [fading] = useState(arriving === true)
  const machineName = useMachineName()
  const waits = session.state === 'waiting'
  const { busy, answers } = useAnswers(session, onOpen, () => onDismiss?.(session), 'action-row ov-choices')
  const raw = waits ? session.ask?.text || session.ask?.before || (session.ask?.choices || formsOnly ? undefined : ASKS_BARE) : failureLine(session, session.error)
  const opens = formsOnly ? undefined : session.id, open = () => onOpen(session.id, needsAt(session))
  return (
    <WaitingCard dot={<StateDot state={shownState(session)} session={session} />} title={names(session.title)} at={session.since} where={sideBySide([session.project, session.machine && machineName(session.machine)])} line={raw && names(raw)}
      says={() => formsOnly ? justText(forms.map((form) => `${form.title} · ${formAsks(form)}`).join('\n')) : wordsIn(askWords(session.ask) || failureLine(session, session.error))}
      chat={session.id} opens={opens} onOpen={() => (formsOnly ? onForm(forms[0]!) : open())}
      away={onDismiss && (() => onDismiss(session, true, forms, formsOnly))} from={from} off={off} busy={busy} held={`${session.since}:${session.ask?.messageId ?? ''}`} arriving={fading}>
      {extensions.map((e) => e.OverviewNote && <e.OverviewNote key={e.id} session={session} />)}
      {waits && !formsOnly && (answers || (
        <>
          <button className="ov-open" data-opens={opens} onClick={open}>
            Open to answer <Icon name="chevron" size={14} />
          </button>
          {session.ask && <PressesWaiting channelId={session.id} messageId={session.ask.messageId} />}
        </>
      ))}
      {forms.map((form) => (
        <button key={form.id} className="ov-form" onClick={() => onForm(form)}>
          <span dir="auto">{form.title}</span> <small>{formAsks(form)}</small> <Icon name="chevron" size={14} />
        </button>
      ))}
    </WaitingCard>
  )
})

/** A thread that waits only with forms: the card is the thread's, whatever its agent does meanwhile. */
export const FormCard = memo(function FormCard({ wait, ...card }: { wait: Wait } & Omit<NeedCardProps, 'session' | 'forms' | 'formsOnly'>) {
  const title = useStore(d => formThread(d, wait.forms[0]!))
  const project = useStore(d => d.sessions[wait.id]?.project ?? null)
  const { machine } = wait.forms[0]!
  const session = useMemo((): SessionSummary => ({ id: wait.id, title, state: 'waiting', since: wait.at, machine, projectId: null, lastMessageId: null, project }), [wait.id, wait.at, title, machine, project])
  return <NeedCard {...card} session={session} forms={wait.forms} formsOnly />
})
