// "Copy pass" in a thread's menu, and what stands in a chat while a pass lives: whose agent may read here until when, what it
// asks, and in the friend's chat which thread his agent may use. A friend's question is shown whole, as plain text: nothing in
// it is drawn, and it reaches the agent here only by a press.
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Channel } from './api.ts'
import { useTyped } from './kept.ts'
import { hubAway } from './writes.ts'
import { call } from './api.ts'
import { PressButton } from './PressButton.tsx'
import { StopButton } from './StopButton.tsx'
import { copySoon, copyText, showCopyResult } from './clipboard.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { because } from './failure.ts'
import { bringIntoView } from './follow.ts'
import { AgentName } from './AgentName.tsx'
import { Icon } from './icons.tsx'
import { Outlines } from './Outlines.tsx'
import { answersHere, friendName, loadPasses, passNow, passesOn, usePasses, usePassesFailed, type FriendPass, type Pass, type PassQuestion } from './pass-list.ts'
import { unfold } from './unfold.ts'
import { below, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { Feedback, Group, Item, Page, useFeedback } from './SettingsKit.tsx'
import { store, THREAD_TYPES } from './store.ts'
import { Switch } from './Switch.tsx'
import { fromTime, lineOf, untilTime } from './text.ts'
import { inSentence } from './direction.ts'
import { hubNow } from './hub-clock.ts'

export const COPY_PASS = 'Copy Pass'
const PRIVATE_THREAD = 12
const HOUR = 60 * 60_000, DAY = 24 * HOUR
type Found = { places: number; friends: number; names: string[] }
type Made = { pass: Pass; link: string; text: string }
class Finds extends Error { constructor(readonly found: Found) { super('found') } }

const end = (id: string) => call(`/client/passes/${id}`, { method: 'DELETE' }).then(loadPasses)
const orSay = (what: string) => (e: Error) => void store.fail(because(what, e))
const change = (id: string, to: object) => call(`/client/passes/${id}`, { method: 'PATCH', body: JSON.stringify(to) }).then(loadPasses, orSay('The pass was not changed.'))

function changeSheet(was: Pass, at: SheetAt): SheetSpec {
  // As it is now: the notice it may be opened from is as old as the pass.
  const pass = passNow(was.id) ?? was
  // Used, its time counts from the first use.
  const from = pass.used_at ?? pass.made_at
  const row = (field: 'ends_at' | 'unused_until') => (label: string, ms: number): SheetAction =>
    ({ label, radio: true, checked: Math.abs(pass[field] - from - ms) < 60_000, run: () => void change(pass.id, { [field]: from + ms }) })
  const last = row('ends_at'), wait = row('unused_until')
  const still = (rows: Array<[string, number]>, row: typeof last) => rows.filter(([, ms]) => from + ms > hubNow()).map(([label, ms]) => row(label, ms))
  return { at, title: 'Change pass', subtitle: pass.name, headings: [...(answersHere() ? [undefined] : []), ...(pass.used_at ? ['It ends'] : ['If nobody uses it', 'Used, it ends'])], groups: [
    ...(answersHere() ? [[{ label: 'Answers by Itself', sub: 'From this thread alone. What it does not say waits for you.', toggle: true, checked: pass.by_itself === true, run: () => void change(pass.id, { by_itself: !pass.by_itself }) }]] : []),
    ...(pass.used_at ? [] : [still([['After 1 hour', HOUR], ['After 6 hours', 6 * HOUR], ['After a day', DAY]], wait)]),
    still([['After a day', DAY], ['After 3 days', 3 * DAY], ['After 7 days', 7 * DAY], ['After 30 days', 30 * DAY]], last),
  ] }
}

/** A pass to the model that is lent, copied for one friend. Made and not copied, it would only wait: so it ends. */
async function copyModelPass() {
  let made: Made | null = null
  try {
    await copySoon(call<Made>('/client/passes/model', { method: 'POST' }).then((r) => { made = r; return r.text }))
  } catch (e) {
    if (made) await end((made as Made).pass.id)
    throw e
  } finally { void loadPasses() }
}

async function copyPass(thread: Channel, at: SheetAt, open: (spec: SheetSpec) => void, how: { sure?: true; from?: 'now' } = {}) {
  let made: Made | null = null
  const link = call<Made | { found: Found }>(`/client/channels/${thread.id}/passes`, { method: 'POST', body: JSON.stringify(how) }).then((r) => {
    if ('found' in r) throw new Finds(r.found)
    made = r
    void loadPasses()
    return r.text
  })
  const say = async ({ pass }: Made) => {
    // Where the chat's own line says the rest, and has Change and End, one word is enough.
    await loadPasses()
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
    if (lineInSight(pass.id)) return store.notice('Pass copied.', undefined, { pill: true })
    store.notice(`Pass copied. Only this thread. Unused, it lasts until ${untilTime(pass.unused_until)}; used, a day from then.`, { label: 'Change', run: () => open(changeSheet(pass, at)) }, { also: { label: 'End', danger: true, run: () => void end(pass.id).then(() => store.notice('The pass has ended.', undefined, { pill: true }), orSay('The pass was not ended.')) } })
  }
  try {
    await copySoon(link)
    void say(made!)
  } catch {
    try {
      await link
    } catch (e) {
      if (!(e instanceof Finds)) return void store.fail(because('No pass was made.', e as Error))
      const { places, friends, names } = e.found
      const says = [places && `Addresses, phone numbers or email stand here ${places === 1 ? 'once' : `${places} times`}.`, friends && `${names.slice(0, 3).map(inSentence).join(', ')} ${names.length === 1 ? 'is' : 'are'} named.`].filter(Boolean).join(' ')
      return open({ at, confirm: true, title: 'Your friend’s agent would read this too', subtitle: says, groups: [[
        { label: 'Copy Pass Anyway', icon: 'copy', run: () => void copyPass(thread, at, open, { sure: true }) },
        { label: 'Only What Is Written from Now On', icon: 'clock', run: () => void copyPass(thread, at, open, { from: 'now' }) },
      ]] })
    }
    // Made, and the clipboard did not take it: a press of its own does.
    const ready = made!
    open({ at, confirm: true, title: 'Your pass is ready', groups: [[{ label: 'Copy', icon: 'copy', run: () => void copyText(ready.text, '').then((ok) => (ok ? void say(ready) : showCopyResult(false, 'Could not copy. Try again.'))) }]] })
  }
}

export const passAction = (thread: Channel, at: SheetAt, open: (spec: SheetSpec) => void): SheetAction[] =>
  !passesOn() || !THREAD_TYPES.has(thread.type) || thread.type === PRIVATE_THREAD ? [] : [{ label: COPY_PASS, icon: 'key', run: () => void copyPass(thread, at, open) }]

// --- in the chat

/** A pass's line stands on screen, in the chat he looks at. */
function lineInSight(id: string) {
  const row = document.getElementById(`pass-${id}`), pane = row?.closest('.messages')
  if (!row || !pane) return false
  const a = row.getBoundingClientRect(), b = pane.getBoundingClientRect()
  return a.height > 0 && a.top >= b.top && a.bottom <= b.bottom && row.checkVisibility()
}

function Line({ id, icon = 'linked', children, note, acts }: { id?: string; icon?: 'linked' | 'key'; children: ReactNode; note?: ReactNode; acts: ReactNode }) {
  return <div className="pass-row" id={id}><Icon name={icon} size={20} /><div className="pass-says"><span className="pass-line">{children}<span className="pass-gap"> </span><span className="pass-acts">{acts}</span></span>{note && <span className="pass-note">{note}</span>}</div></div>
}
const Act = ({ label, ends, run }: { label: string; ends?: boolean; run: (el: HTMLElement) => void }) => <button className={`line-link${ends ? ' soft-danger' : ''}`} onClick={(e) => run(e.currentTarget)}><strong>{label}</strong></button>

function OwnPass({ pass, first, open }: { pass: Pass; first: boolean; open: (spec: SheetSpec) => void }) {
  const read = pass.log.findLast((l) => l.what === 'read')
  return <Line id={`pass-${pass.id}`} icon="key" acts={<>
    <Act label="Change" run={(el) => open(changeSheet(pass, below(el)))} />
    <Act label="End" ends run={() => void end(pass.id).catch(orSay('The pass was not ended.'))} />
  </>} note={first && 'What your friend’s agent reads goes to its model, and stays with them afterwards.'}>
    {pass.used_at
      ? <><strong dir="auto">{pass.calls}</strong>’s agent may read this thread until {untilTime(pass.ends_at)}{read && <span className="pass-quiet"> · read {fromTime(read.at)}</span>}</>
      : <>A pass for this thread is out. Unused, it lasts until {untilTime(pass.unused_until)}</>}
  </Line>
}

function Question({ pass, question: q }: { pass: Pass; question: PassQuestion }) {
  // What he has begun to write stays his with Back and with a look at another chat.
  const [typed, setTyped, answered, sent] = useTyped<string | null>(`pass-answer:${q.id}`, null), [writing, setWriting] = useState(false)
  const text = writing || q.state === 'draft' ? typed : null, setText = (next: string) => { setTyped(next); setWriting(true) }
  const [busy, setBusy] = useState<string | null>(null)
  const card = useRef<HTMLElement>(null)
  const who = pass.calls ?? 'Your friend', draft = text ?? (q.state === 'draft' ? q.answer ?? '' : null)
  const say = (body: { act: string; text?: string }) => { setBusy(body.act); if (body.text) sent(); return call(`/client/pass-questions/${q.id}`, { method: 'POST', body: JSON.stringify(body) }).then(() => { answered(); setWriting(false); return loadPasses() }, (e) => { if (body.text && !hubAway(e)) setTyped((now) => now ?? body.text!); orSay('That did not reach the hub.')(e); return false }).finally(() => setBusy(null)) }
  const beside = (act: string) => busy !== null && busy !== act
  // His own answer: the box takes the keys, and it and its Send stand whole over the message box.
  const own = writing
  useLayoutEffect(() => {
    if (!own) return
    card.current!.querySelector('textarea')!.focus({ preventScroll: true })
    bringIntoView(card.current!)
  }, [own])
  return (
    <section ref={card} className="pass-question" aria-label={`A question from ${who}`}>
      <p className="pass-who"><strong dir="auto">{who}</strong> asks.{q.state === 'waits' && !q.reason && ' Your agents don’t see this until you say so.'}</p>
      <p className="pass-words" dir="auto">{q.text}</p>
      {draft !== null && <>
        <textarea className="settings-input" dir="auto" aria-label={`Your answer to ${who}`} rows={4} value={draft} onChange={(e) => setText(e.target.value)} />
        <p className="pass-note">{q.state === 'draft' ? 'Your agent wrote this. Nothing has left yet.' : 'Nothing has left yet.'}</p>
      </>}
      {q.state === 'working' && draft === null && <p className="pass-note"><span className="working-dots" aria-hidden="true"><i /><i /><i /></span> Your agent is writing an answer. You see it before it leaves.</p>}
      {q.state === 'waits' && q.reason && draft === null && <p className="pass-note">{q.reason === 'unsaid' ? 'This thread doesn’t say it.' : q.reason === 'away' ? 'No model could be reached to answer.' : 'Your agent did not answer. You can ask it again.'}</p>}
      <div className="pass-buttons">
        {draft !== null
          ? <PressButton key="send" className="button primary" disabled={beside('send') || !draft.trim()} onPress={() => say({ act: 'send', text: draft })}>Send to {inSentence(who)}</PressButton>
          : q.state === 'waits' && <PressButton key="agent" className="button success" disabled={beside('agent')} onPress={() => say({ act: 'agent' })}>Let my agent answer</PressButton>}
        {draft === null && <button className="button" disabled={busy !== null} onClick={() => setText(typed ?? '')}>Answer myself</button>}
        {text !== null && q.state !== 'draft' && <button className="button" disabled={busy !== null} onClick={() => setWriting(false)}>Back</button>}
        <PressButton className="button" disabled={beside('decline')} onPress={() => say({ act: 'decline' })}>Don’t answer</PressButton>
      </div>
    </section>
  )
}

/** What a friend's agent asked and was told without him: one quiet line for all of it, opened by a press. */
function Talk({ pass, asked }: { pass: Pass; asked: PassQuestion[] }) {
  const [open, setOpen] = useState(false), last = asked.at(-1)!
  return <div className="pass-talk">
    <button type="button" className={`steps${open ? ' open' : ''}`} aria-expanded={open} onClick={(e) => unfold(e.currentTarget, () => setOpen(!open))}>
      <Icon name="chevron" size={14} />
      <AgentName>{inSentence(pass.calls)}’s agent</AgentName>
      {!open && <span className="what" dir="auto">{asked.length > 1 && `${asked.length} questions · `}{lineOf(last.text)}{last.answer && lineOf(` → ${last.answer}`)}</span>}
      {last.state === 'thinking' && <span className="working-dots" aria-label="Being answered"><i /><i /><i /></span>}
    </button>
    {open && <div className="unfolds"><div className="relayed">
      {asked.map((q) => <div key={q.id} className="pass-told"><p className="pass-words" dir="auto">{q.text}</p>{q.answer && <p className="pass-words pass-quiet" dir="auto">{q.answer}</p>}</div>)}
    </div></div>}
  </div>
}

const stopUse = (f: FriendPass) => void end(f.id).catch(orSay('The pass was not stopped.'))
const thread = (f: FriendPass) => <strong>{inSentence(f.name)}{f.owner && <>, at {inSentence(f.owner)}’s</>}</strong>
function FriendLine({ friend: f, first }: { friend: FriendPass; first: boolean }) {
  return <Line acts={<Act label="Stop" ends run={() => stopUse(f)} />} note={first && <>Your agent will read what {inSentence(f.owner || 'your friend')}’s thread says. Use passes only from people you trust.</>}>
    {f.state === 'reaching' ? <>{f.owner ? <>{inSentence(f.owner)}’s</> : 'Your friend’s'} Vocorum can’t be reached yet. It is tried again by itself</> : <>Your agent here may read and ask {thread(f)}, until {untilTime(f.ends_at)}</>}
  </Line>
}

/** At the chat's end, as what an agent asked elsewhere is. */
export function PassRows({ chat, open, follow }: { chat: string; open: (spec: SheetSpec) => void; follow: { grew: () => void } }) {
  const all = usePasses()
  const mine = all?.passes.filter((p) => p.thread === chat && !p.ended_at) ?? [], friends = all?.friends.filter((f) => f.chats.includes(chat) && f.state !== 'ended' && !f.kind) ?? []
  const talks = mine.map((pass) => ({ pass, asked: pass.questions.filter((q) => q.state === 'thinking' || q.by_itself) })).filter((t) => t.asked.length)
  const asked = mine.flatMap((pass) => pass.questions.filter((q) => !q.ended_at && q.state !== 'thinking').map((question) => ({ pass, question })))
  const lines = [...mine.map((p) => p.used_at), ...talks.map((t) => t.asked.length), ...asked.map(({ question }) => question.state), ...friends.map((f) => f.state)].join()
  useLayoutEffect(() => { follow.grew() }, [follow, lines])
  return <>
    {mine.map((p) => <OwnPass key={p.id} pass={p} first={all!.passes.length === 1} open={open} />)}
    {talks.map((t) => <Talk key={t.pass.id} {...t} />)}
    {asked.map(({ pass, question }) => <Question key={question.id} pass={pass} question={question} />)}
    {friends.map((f) => <FriendLine key={f.id} friend={f} first={all!.friends.length === 1} />)}
  </>
}

/** A thread named in a message that is not here: a friend's, by a pass, or none he may see. */
export function FriendThread({ id }: { id: string }) {
  usePasses()
  const name = useSyncExternalStore(store.subscribe, () => friendName(id))
  return <span className="mention muted-mention">{name ? <><Icon name="linked" size={14} /> <bdi>{name}</bdi></> : '#unknown'}</span>
}

// --- Settings

const WHY: Record<string, string> = { time: 'its time was over', you: 'you ended it', two: 'two Vocorums used it', left: 'your friend stopped it', gone: 'the thread is gone', off: 'passes were switched off', away: 'it could not be reached', ended: 'your friend ended it, or its time was over', old: 'it was too old' }
export function PassesPage() {
  const all = usePasses(), failed = usePassesFailed(), feedback = useFeedback()
  if (!all) return <Page title="Passes"><Group>{failed ? <NotLoaded line reads={() => void loadPasses()} meanwhile={<Outlines of="setting" label="Loading your passes" />}>Couldn't load your passes.</NotLoaded> : <Outlines of="setting" label="Loading your passes" />}</Group></Page>
  if (!all.able) return <Page title="Passes"><p className="settings-note">Passes can’t be used on this computer.{all.why && ` ${all.why.replace(/\.$/, '')}.`}</p></Page>
  const used = (p: Pass) => p.kind ? `Lent to ${p.calls}. Today ${Math.ceil((p.used_ms ?? 0) / 60_000)} of ${p.minutes} minutes` : `${p.calls}’s agent, until ${untilTime(p.ends_at)}`
  const row = (p: Pass) => <Item key={p.id} label={p.name} note={p.ended_at ? `Ended ${fromTime(p.ended_at)}: ${WHY[p.why ?? ''] ?? 'it is over'}` : p.used_at ? used(p) : `Not used yet. It lasts until ${untilTime(p.unused_until)}`}>
    {!p.ended_at && <StopButton onPress={() => feedback.run(() => end(p.id), 'Ended.')}>End</StopButton>}
  </Item>
  const friend = (f: FriendPass) => <Item key={f.id} label={!f.owner ? f.name : f.kind ? <span><bdi>{f.owner}</bdi>’s <bdi>{f.name}</bdi></span> : <span><bdi>{f.name}</bdi>, at <bdi>{f.owner}</bdi>’s</span>} note={f.state === 'ended' ? `Ended: ${WHY[f.why ?? ''] ?? 'it is over'}` : f.state === 'reaching' ? 'Can’t be reached yet' : f.kind ? `A model your agents can use while free. What they send goes to ${inSentence(f.owner || 'your friend')}’s computer.` : `Until ${untilTime(f.ends_at)}`}>
    {f.state !== 'ended' && <StopButton onPress={() => feedback.run(() => end(f.id), 'Stopped.')} />}
  </Item>
  return (
    <Page title="Passes">
      <Group>
        <Item label="Passes" note={all.on || all.switched ? 'One thread for one friend. Off ends all.' : 'Off. Nobody can use a pass.'}>
          <Switch label="Passes" checked={all.on} onChange={(on) => feedback.run(async () => { await call('/client/passes', { method: 'PUT', body: JSON.stringify({ on }) }); await Promise.all([loadPasses(), store.loadState(false)]) }, on ? 'On.' : 'Off. All passes have ended.')} />
        </Item>
        {all.on && all.lends && <Item label={`Lend ${inSentence(all.lends.name)}`} note={`One friend, ${all.lends.minutes} minutes a day.`}>
          <PressButton className="button" onPress={() => feedback.run(copyModelPass, 'Pass copied. Send it to one friend.')}>Copy pass</PressButton>
        </Item>}
        <Feedback text={feedback.text} />
      </Group>
      {all.passes.length > 0 && <Group title="Yours">{all.passes.slice(0, 30).map(row)}</Group>}
      {all.friends.length > 0 && <Group title="From friends">{all.friends.slice(0, 30).map(friend)}</Group>}
    </Page>
  )
}
