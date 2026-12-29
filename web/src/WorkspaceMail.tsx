// An email an agent is unsure of (src/workspace-mail.ts on the hub): what goes out, word for word, with every address it
// goes to, and the owner's decision under it. Nothing is sent without his press here, and a press is for the very draft
// on screen: its version and its sum go with it.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTyped } from './kept.ts'
import { hubAway } from './writes.ts'
import { MAIL_LATE_MS as LATE, MAIL_OVER_MS as OVER, type ItemMail, type MailDraft, type MailPerson } from '../../src/form-types.ts'
import { ApiError, type Attachment } from './api.ts'
import { FileCard } from './components.tsx'
import { Icon } from './icons.tsx'
import { Attachments } from './Media.tsx'
import { SendButton } from './SendButton.tsx'
import { useLayerPress } from './Sheet.tsx'
import { useStore } from './store.ts'
import { headDay } from './text.ts'
import type { ItemPlace } from './item-places.ts'
import { TextWait, useText } from './Workspace.tsx'
import { useWordsPlace } from './words-place.ts'
import { VersionStep } from './WorkspaceAction.tsx'
import type { ListForm } from './WorkspaceList.tsx'
import { answerTargetReady, decideMail, type MailDecision, type WorkspaceItem } from './workspace-items.ts'
import { WaitLine, Waits } from './WaitRing.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { directionOf, inSentence } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { modOf } from './shortcut-keys.ts'

const nameOf = (mailbox: string) => mailbox.charAt(0).toUpperCase() + mailbox.slice(1)

/** How a draft stands, for the Workspace's list. */
export function mailRow(item: WorkspaceItem): ListForm | undefined {
  const m = item.mail
  if (!m) return
  const row = (state: ListForm['state'], words: string): ListForm => ({ asks: 1, owed: 1, picked: 0, state, words })
  switch (m.state) {
    case 'waiting': return row('waiting', 'Send it?')
    case 'unsure': return row('waiting', 'May have been sent')
    case 'sending': return row('quiet', 'Being sent')
    case 'changing': return row('quiet', 'You asked for a change')
    case 'sent': return row('sent', 'Sent')
    case 'bounced': return row('closed', 'Came back')
    case 'refused': return row('closed', 'Not sent')
    case 'replaced': return row('closed', 'Not sent, being written again')
  }
}

function read(text: string | null): MailDraft | null {
  if (text === null) return null
  try {
    const d = JSON.parse(text) as MailDraft
    return Array.isArray(d.to) && typeof d.text === 'string' ? d : null
  } catch { return null }
}

// Who wrote the mail this answers. A mail can ask for its answers at another address than its own.
const writer = (d: MailDraft) => d.answers && (/<([^<>]+)>\s*$/.exec(d.answers.from)?.[1] ?? d.answers.from).trim().toLowerCase()

function People({ people, wrote }: { people: MailPerson[]; /** Marks those who are not this address, if it is not among them. */ wrote?: string }) {
  const elsewhere = wrote !== undefined && !people.some((p) => p.address.toLowerCase() === wrote)
  return (
    <ul className="wsm-people">
      {people.map((p, i) => (
        <li key={i}>
          <span className="wsm-address">{p.address}</span>
          {p.name && p.name !== p.address && <span className="wsm-name" dir="auto">{p.name}</span>}
          {elsewhere && <span className="wsm-mark">Not the address that wrote to you</span>}
          {p.new && <span className="wsm-mark">New address</span>}
          {/[^\x21-\x7e]/.test(p.address) && <span className="wsm-mark">Unusual letters</span>}
        </li>
      ))}
    </ul>
  )
}

// Its machine should have said by now what became of it: something is wrong, and he is told so.
const late = (m: ItemMail, now: number, after = LATE) => m.state === 'sending' && Boolean(m.pressed_at) && now - Date.parse(m.pressed_at!) > after

// What the line over the draft says of one that is not simply waiting.
function standing(m: ItemMail, mailbox: string, now: number): { words: string; tone?: 'warn' | 'good'; waits?: boolean } | null {
  switch (m.state) {
    case 'waiting': return m.note ? { words: m.note, tone: 'warn' } : null
    case 'sending': return m.pressed_at && late(m, now) ? { words: `Not confirmed yet. Look in Sent in ${mailbox}. ${late(m, now, OVER) ? 'Then say here what you found.' : 'If it is there, say so here.'}`, tone: 'warn' } : { words: 'Being sent', waits: true }
    case 'changing': return { words: `You asked for a change: ${m.words ?? ''}` }
    case 'unsure': return { words: `This may have been sent. Look in Sent in ${mailbox}, then say here what you found.${m.note ? ` ${m.note}` : ''}`, tone: 'warn' }
    case 'sent': return { words: `Handed to ${mailbox}. If it comes back, it says so here.`, tone: 'good' }
    case 'bounced': return { words: `It came back and did not arrive.${m.note ? ` ${m.note}` : ''}`, tone: 'warn' }
    case 'refused': return { words: m.note ?? 'Not sent, as you decided.' }
    case 'replaced': return { words: 'Not sent. Its agent is writing it again.' }
  }
}

export function MailFrame({ thread, item, v, place, onV, head }: { thread: string; place: ItemPlace; item: WorkspaceItem; v: number; onV: (v: number) => void; head: (tools: ReactNode) => ReactNode }) {
  const n = item.versions.length, version = item.versions[v]!, newest = version.v === item.v
  const owner = useStore((d) => d.state?.hub_owner !== false)
  const reading = useText(version.url)
  const draft = useMemo(() => read(reading.text), [reading.text])
  const scroller = useRef<HTMLDivElement>(null)
  useWordsPlace(scroller, place, draft && `${version.v}`)
  const mail = newest && item.mail?.v === version.v ? item.mail : null
  const [asking, setAsking] = useState(false)
  const [words, setWords, asked, sent] = useTyped(`mail:${thread}:${item.id}`, '')
  const [busy, setBusy] = useState<MailDecision | null>(null)
  const [problem, setProblem] = useState('')
  const key = `${version.v}:${mail?.hash ?? ''}`
  useEffect(() => {
    setAsking(false)
    setProblem('')
  }, [key])
  // A new version, or a word of a newer reply, came while he looked: a press meant for what stood there before must not
  // land on it.
  const seen = `${key}:${mail?.note ?? ''}`
  const first = useRef(seen)
  const [settling, setSettling] = useState(false)
  useLayoutEffect(() => {
    if (first.current === seen) return
    first.current = seen
    setSettling(true)
    const timer = window.setTimeout(() => setSettling(false), 1200)
    return () => window.clearTimeout(timer)
  }, [seen])
  const [now, setNow] = useState(hubNow)
  const pressedAt = mail?.state === 'sending' ? mail.pressed_at : undefined
  useEffect(() => {
    setNow(hubNow())
    if (!pressedAt) return
    const timers = [LATE, OVER].map((after) => Date.parse(pressedAt) + after + 500 - hubNow()).filter((left) => left > 0).map((left) => window.setTimeout(() => setNow(hubNow()), left))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [pressedAt])
  const shown = Boolean(owner && draft && mail?.state === 'waiting')
  // Its machine looks for a newer reply while he reads, not first when he presses.
  useEffect(() => { if (shown) void decideMail(thread, item, 'open').catch(() => {}) }, [shown, thread, key]) // eslint-disable-line react-hooks/exhaustive-deps

  const press = useLayerPress(seen)
  const mailbox = draft ? nameOf(draft.mailbox) : ''
  const decide = async (what: MailDecision, said?: string) => {
    if (busy || !mail || settling) return
    if (!answerTargetReady(thread, item)) return setProblem('This draft is being read again. Try once more.')
    setBusy(what)
    setProblem('')
    if (said) sent()
    try {
      const taken = await decideMail(thread, item, what, said)
      if (taken) (setAsking(false), asked())
      else if (what !== 'send') setProblem(`${item.machine} did not answer. Try again later.`)
    } catch (error) {
      // Refused, it asked for nothing: the words are his to change or to leave.
      if (said && !hubAway(error)) setWords((now) => now || said)
      setProblem(error instanceof ApiError ? error.message : 'The hub did not answer. What became of this draft shows here once it does.')
    } finally { setBusy(null) }
  }
  const off = busy !== null || settling
  const button = (what: MailDecision, label: string) => <button key={`${seen}:${what}`} type="button" className="button" disabled={off} onPointerDownCapture={press} onClick={() => void decide(what)}><Waits on={busy === what} failed={!!problem}>{label}</Waits></button>
  const says = mail && standing(mail, mailbox || 'the mailbox', now)
  const files = mail?.files.map((x) => ({ id: /\/attachments\/(\d+)\//.exec(x.url)?.[1] ?? x.url, filename: x.name, url: x.url, size: x.size, content_type: x.content_type }) as Attachment) ?? []
  const pictures = files.filter((a) => a.content_type?.startsWith('image/'))
  const target = (index: number) => item.versions[index] && `${item.id}@${item.versions[index].v}`

  return (
    <>
      {head(n > 1 && (
        <span className="look-versions" role="group" aria-label="Versions" data-key-repeat="">
          <VersionStep from={target(v)!} to={target(v - 1)} className="icon-button" disabled={v === 0} onClick={() => onV(v - 1)} aria-label="Older version" title="Older version"><Icon name="chevron" className="flip" /></VersionStep>
          <span className="num">v{version.v}/{item.v}</span>
          <VersionStep from={target(v)!} to={target(v + 1)} className="icon-button" disabled={v === n - 1} onClick={() => onV(v + 1)} aria-label="Newer version" title="Newer version"><Icon name="chevron" /></VersionStep>
        </span>
      ))}
      <div className="wsp-body wsm">
        {!newest && (
          <div className="wsp-older" role="status">
            <Icon name="clock" size={16} />
            <span>An earlier draft (v{version.v} of {item.v}). Only the newest can be sent.</span>
            <VersionStep from={target(v)!} to={target(n - 1)} className="button" onClick={() => onV(n - 1)}>Open the newest</VersionStep>
          </div>
        )}
        {says && <p className={`wsm-says${says.tone ? ` is-${says.tone}` : ''}`} role="status">{says.waits ? <WaitLine>{says.words}</WaitLine> : says.words}</p>}
        {!draft && reading.text === null ? <TextWait {...reading} /> : !draft ? <NotLoaded>This draft could not be read, so it cannot be sent.</NotLoaded> : (
          <div className="wsm-scroll" ref={scroller} data-keeps-place="" tabIndex={0} role="region" aria-label="The email">
            {draft.why && mail?.state === 'waiting' && <p className="wsm-why"><b>Why it asks:</b> <bdi>{draft.why}</bdi></p>}
            <dl className="wsm-head">
              <dt>To</dt><dd><People people={draft.to} wrote={writer(draft)} /></dd>
              {draft.cc.length > 0 && <><dt>Cc</dt><dd><People people={draft.cc} /></dd></>}
              <dt>From</dt><dd className="wsm-address">{draft.from}</dd>
              {draft.reply_to && draft.reply_to.toLowerCase() !== draft.from.toLowerCase() && <><dt>Replies go to</dt><dd><span className="wsm-address">{draft.reply_to}</span> <span className="wsm-mark">Not the sender</span></dd></>}
              <dt>Subject</dt><dd className="wsm-subject" dir="auto">{draft.subject || 'No subject'}</dd>
              {draft.answers && <><dt>Answers</dt><dd><bdi>{draft.answers.from}</bdi>{Number.isNaN(Date.parse(draft.answers.at)) ? '' : `, ${headDay(draft.answers.at).trim()}`}</dd></>}
            </dl>
            <div className="wsm-text" dir={directionOf(draft.text)}>{draft.text}</div>
            {draft.quote && <p className="wsm-aside">{inSentence(mailbox)} adds the earlier email below this.</p>}
            {draft.files.length > 0 && (
              <section className="wsm-files" aria-label="Attachments">
                <h3>{draft.files.length === 1 ? '1 attachment' : `${draft.files.length} attachments`}</h3>
                {mail ? <>
                  <Attachments attachments={pictures} />
                  {files.filter((a) => !pictures.includes(a)).map((a) => <FileCard key={a.id} url={a.url} name={a.filename} size={a.size} />)}
                  {files.length !== draft.files.length && <p className="wsm-says is-warn">Not every attachment could be shown.</p>}
                </> : draft.files.map((x, i) => <p key={i} className="wsm-aside" dir="auto">{x.name}</p>)}
              </section>
            )}
          </div>
        )}
        {draft && mail && (mail.state === 'waiting' || mail.state === 'changing' || mail.state === 'unsure' || late(mail, now)) && (
          <footer className="wsm-foot">
            {problem && <p className="wsm-problem" role="alert">{problem}</p>}
            {!owner ? <p className="wsm-aside">Only the owner of this hub can decide on this email.</p>
              : asking && mail.state === 'waiting' ? (
                <form className="field" onSubmit={(e) => (e.preventDefault(), words.trim() && void decide('change', words.trim()))}>
                  <textarea dir="auto" rows={3} autoFocus value={words} maxLength={16_000} aria-label="What to change" placeholder="What should be different?" onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => {
                    if (e.key === 'Escape') (e.stopPropagation(), setAsking(false))
                    else if (e.key === 'Enter' && modOf(e) && words.trim()) void decide('change', words.trim())
                  }} />
                  <div className="modal-footer wsm-buttons">
                    <SendButton disabled={off || !words.trim()} on={busy === 'change'} failed={!!problem}>Ask the agent</SendButton>
                    <button type="button" className="button" onClick={() => setAsking(false)}>Back</button>
                  </div>
                </form>
              ) : (
                <div className="modal-footer wsm-buttons">
                  {mail.state === 'sending' || mail.state === 'unsure' ? <>{button('was-sent', 'It was sent')}{(mail.state === 'unsure' || late(mail, now, OVER)) && button('not-sent', 'It was not sent')}</> : <>
                    {mail.state === 'waiting' && <SendButton key={`${seen}:send`} type="button" disabled={off} onPointerDownCapture={press} onClick={() => void decide('send')} on={busy === 'send'} failed={!!problem}>Send email</SendButton>}
                    {mail.state === 'waiting' && <button key={`${seen}:change`} type="button" className="button" disabled={off} onPointerDownCapture={press} onClick={() => setAsking(true)}>Ask for a change</button>}
                    {button('refuse', 'Do not send')}
                  </>}
                </div>
              )}
          </footer>
        )}
      </div>
    </>
  )
}
