// A docked chat in the main pane: locked, the code to compare, the chat itself, or his own devices (dock-protocol).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChannelsButton } from '../ChannelsButton.tsx'
import { drawnWords, justText, textItem, TextRow } from '../copy-menu.tsx'
import { Empty } from '../Empty.tsx'
import { FormError } from '../ErrorNote.tsx'
import { ErrorRow } from '../ErrorRow.tsx'
import { PressButton } from '../PressButton.tsx'
import { StopButton } from '../StopButton.tsx'
import { Icon, type IconName } from '../icons.tsx'
import { PageWaits } from '../LoadingRows.tsx'
import { W } from '../menu-words.ts'
import { appPlatform } from '../native.ts'
import { handling } from '../perf.ts'
import { below, Sheet, usePress, type SheetAt, type SheetSpec } from '../Sheet.tsx'
import { clock, dayLine, displayName, fullStamp, headDay, shortDate } from '../text.ts'
import { offTop } from '../scroller.ts'
import { useStore } from '../store.ts'
import { isDesktop } from '../viewport.ts'
import { CodeGrid, DeviceRow, whoReads } from './DockParts.tsx'
import { deleteHere, deviceName, keepDraft, KINDS, nameOf, openAsk, OWN, parts, personOf, pick, read, readOlder, rename, run, said as why, send, standing, stillHere, theirs, unlock, useDock } from './dock.ts'
import type { Device, Dock, Job, Kind, Line, Message, Said } from './shapes.ts'
import { PlainFace } from '../Avatar.tsx'
import { directionOf, inSentence, sideBySide } from '../direction.ts'
import { NAME } from '../keyboard-asks.ts'

export function DockPage({ onMenu }: { onMenu: () => void }) {
  const { open, list, picked } = useDock((d) => d)
  const dock = list?.docks.find((d) => d.id === picked)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  // It names the person, and holds what was said: it goes with the lock.
  if (sheet && !open) setSheet(null)
  const title = !open ? 'Docked chats' : picked === OWN ? 'Your devices' : dock ? personOf(dock) : 'Docked chats'
  const menu = (e: React.MouseEvent<HTMLElement>) => dock && setSheet({ at: below(e.currentTarget, 'end'), title, groups: chatMenu(dock) })
  return (
    <section className="chat dock-page" role="main" aria-label={title} onPointerDown={stillHere} onKeyDown={stillHere} onWheel={handling('wheel', stillHere)}>
      <header className="chat-header">
        <ChannelsButton onMenu={onMenu} />
        <div className="chat-titles"><span className="chat-title"><Icon name="shield" size={20} className="title-icon" /><span className="title-text" dir="auto">{title}</span></span></div>
        {open && dock?.compared && dock.state !== 'undocked' && (
          <div className="chat-actions">
            <button className="icon-button" onClick={() => openAsk({ kind: 'people', dock: dock.id })} aria-label="Who can read this" title="Who can read this"><Icon name="members" /></button>
            {standing(dock) !== 'out' && <button className="icon-button" onClick={menu} aria-label="More" title="More"><Icon name="more" /></button>}
          </div>
        )}
      </header>
      {open === null ? <PageWaits label="Loading" /> : !open ? <Locked /> : !list ? <PageWaits label="Loading" /> : picked === OWN ? <OwnDevices /> : dock ? <OneDock key={dock.id} dock={dock} onSheet={setSheet} /> : <None />}
      {open && sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </section>
  )
}

function chatMenu(dock: Dock): SheetSpec['groups'] {
  return [
    [
      { label: 'Name and Devices', icon: 'pencil', leads: true, run: () => openAsk({ kind: 'people', dock: dock.id }) },
      // One that stopped for all can only be ended.
      ...(standing(dock) === 'stopped' ? [] : [{ label: 'Make the Chat Anew', icon: 'retry' as const, leads: true, run: () => openAsk({ kind: 'repair', dock: dock.id }) }]),
    ],
    [{ label: 'Undock', icon: 'leave', red: true, leads: true, run: () => openAsk({ kind: 'undock', dock: dock.id }) }],
  ]
}

/** One thing to do, in the middle of the pane. */
function Step({ icon, title, done, children, foot }: { icon: IconName; title: string; done?: boolean; children?: ReactNode; foot?: ReactNode }) {
  // Asked in a sheet, the sheet says it.
  const error = useDock((d) => d.ask ? null : d.error)
  return (
    <div className="dock-step">
      <Empty icon={icon} title={title} done={done}>{children}</Empty>
      {foot && <div className="dock-step-foot">{foot}</div>}
      <FormError>{error}</FormError>
    </div>
  )
}

function Locked() {
  const { made, gone, busy } = useDock((d) => d)
  const atHub = appPlatform() === 'windows' || appPlatform() === 'linux'
  if (gone) return (
    <Step icon="key" title="These chats can’t be opened any more" foot={<button className="button danger" disabled={busy} onClick={() => openAsk({ kind: 'anew' })}>Start again</button>}>
      Their key is gone. Your other devices still have the chats.
    </Step>
  )
  if (!made) return (
    <Step icon="shield" title="Chat with someone on another hub" foot={<PressButton className="button success" busy={busy} onPress={() => unlock()}>Set up</PressButton>}>
      Only your devices and theirs can read it.{atHub && ' Your hub keeps the key: if the hub is lost or moved, this computer starts again.'}
    </Step>
  )
  return (
    <Step icon="key" title="Docked chats are locked" foot={<PressButton className="button success" busy={busy} onPress={() => unlock()}>Unlock</PressButton>}>
      Nothing arrives until you unlock them.
    </Step>
  )
}

const None = () => (
  <Step icon="shield" title="No docked chat open" foot={<>
    <button className="button primary" onClick={() => openAsk({ kind: 'invite' })}>Invite someone</button>
    <button className="button" onClick={() => openAsk({ kind: 'accept' })}>Open a link</button>
  </>} />
)

function OneDock({ dock, onSheet }: { dock: Dock; onSheet: (spec: SheetSpec) => void }) {
  if (dock.compared) return <DockChat dock={dock} onSheet={onSheet} />
  return <Compare dock={dock} />
}

// --- the code

// A wrong code is a possible stranger between them; everything else that ends a try is only a stop.
const DIFFERED = new Set(['no-match', 'wrong-proof'])

const triesLeft = (runs: number) => (3 - runs === 1 ? 'One try left.' : `${3 - runs} tries left.`)

function Compare({ dock }: { dock: Dock }) {
  const { list, busy } = useDock((d) => d)
  const warning = list?.warnings?.[dock.id]
  const codes = dock.compare
  if (codes?.step === 'compare') return (
    <div className="dock-step dock-compare">
      <h2>Does the other device show the same?</h2>
      <p>Compare in person or on a phone call. Not in writing.</p>
      <CodeGrid codes={codes} />
      <div className="dock-step-foot">
        <PressButton className="button danger" busy={busy} onPress={() => run('matched', { dock: dock.id, yes: false })}>They’re different</PressButton>
        <PressButton className="button success" busy={busy} onPress={() => run('matched', { dock: dock.id, yes: true })}>They match</PressButton>
      </div>
    </div>
  )
  if (codes?.step === 'waits' || codes?.step === 'matched') return <Step icon="shield" title="Waiting for the other person">They have to say that the codes match, too.</Step>
  if (codes) return <div className="dock-step"><PageWaits label="Getting the codes" /></div>
  if (warning?.dead || dock.state === 'undocked') return (
    <Step icon="warn" title={warning ? 'This link has ended' : 'Undocked'} foot={<PressButton className="button" busy={busy} onPress={() => run('forget', { dock: dock.id }, () => pick(null))}>Remove</PressButton>}>
      {warning && (DIFFERED.has(warning.why) ? 'The codes did not match. Someone may stand between you: talk before trying a new link.' : 'It was stopped three times. Make a new link to try again.')}
    </Step>
  )
  const starts = dock.starts !== false && dock.state !== 'joining'
  return (
    <Step icon={warning ? 'warn' : 'shield'} title={!warning ? 'Now compare a code' : DIFFERED.has(warning.why) ? 'The codes did not match' : 'It was stopped'} foot={<>
      <StopButton onClick={() => openAsk({ kind: 'undock', dock: dock.id })}>End link</StopButton>
      {starts && <PressButton className="button success" busy={busy} onPress={() => run('compare', { dock: dock.id })}>{warning ? 'Try again' : 'Start'}</PressButton>}
    </>}>
      {warning && DIFFERED.has(warning.why) ? `Someone may stand between you. ${triesLeft(warning.runs)}`
        : warning ? triesLeft(warning.runs) : starts ? 'Call the other person, or sit together. It shows that nobody stands between you.' : 'Call the other person, or sit together. They press Start.'}
    </Step>
  )
}

// --- the chat

// Which kinds of device he was told of, by chat: an id and kinds, nothing of the chat.
const toldKey = (id: string) => `dock-told:${id}`
const kindsOf = (devices: Device[]) => [...new Set(devices.map((d) => d.kind ?? 'unknown'))].sort().join(',')

function DockChat({ dock, onSheet }: { dock: Dock; onSheet: (spec: SheetSpec) => void }) {
  const all = useDock((d) => d.said[dock.id]), leaving = useDock((d) => d.leaving)
  const words = useMemo(() => all && leaving.length ? { ...all, messages: all.messages.filter((m) => !leaving.some((l) => l.id === m.id)) } : all, [all, leaving])
  const trouble = useDock((d) => d.trouble)
  const other = theirs(dock)
  // Told once who can read, and again when a device of another kind is there: before anything can be written.
  const kinds = kindsOf(other)
  const [told, setTold] = useState(() => localStorage.getItem(toldKey(dock.id)) ?? '')
  const known = other.length > 0 && other.some((d) => d.name || d.kind)
  const news = known && kinds.split(',').some((k) => !told.split(',').includes(k))
  const agree = () => { localStorage.setItem(toldKey(dock.id), kinds); setTold(kinds) }
  const stop = stopOf(dock)
  return <>
    <Messages dock={dock} said={words} onSheet={onSheet} />
    <div className="dock-foot">
      {stop ? <Stopped dock={dock} stop={stop} /> : !known ? (
        <div className="archived-bar" role="status">Waiting for the other device…</div>
      ) : news ? <Told dock={dock} other={other} onAgree={agree} /> : <>
        {trouble && dock.undelivered.length > 0 && <div className="footer-line" role="status">Your hub can’t be reached. What you write goes out later.</div>}
        <Box dock={dock} />
      </>}
    </div>
  </>
}

function Told({ dock, other, onAgree }: { dock: Dock; other: Device[]; onAgree: () => void }) {
  const [name, setName] = useState(dock.label ?? '')
  const mine = dock.devices.filter((d) => d.mine)
  const lines = [whoReads('them', other), whoReads('you', mine)].filter(Boolean)
  const agree = () => { if (name.trim() && name.trim() !== dock.label) rename(dock.id, name.trim()); onAgree() }
  return (
    <form className="dock-told" onSubmit={(e) => (e.preventDefault(), agree())}>
      <b>{`${inSentence(name.trim()) || 'They'} can read this on ${other.map((d) => `${inSentence(deviceName(d))} (${KINDS[d.kind ?? 'unknown']})`).join(', ')}`}</b>
      {lines.length === 2 ? <p>On Windows and Linux, programs of yours or theirs, agents included, can read this open chat.</p> : lines.map((l) => <p key={l}>{l}</p>)}
      <div>
        <label className="field"><span className="field-label">Their name, for you</span><input {...NAME} dir="auto" value={name} maxLength={80} autoComplete="off" onChange={(e) => setName(e.target.value)} /></label>
        <button className="button success">Start writing</button>
      </div>
    </form>
  )
}

type Stop = { words: string; act?: 'repair' | 'undock' | 'forget'; label?: string }
function stopOf(d: Dock): Stop | null {
  const is = standing(d), by = nameOf(d, d.removed), at = nameOf(d, d.fault?.by ?? null)
  if (is === 'undocked') return { words: 'Undocked. The chat stays on this device until you delete it.', act: 'forget', label: 'Delete chat' }
  if (is === 'out') return { words: by ? `This device was taken out by ${by}.` : 'This device was taken out of the chat.', act: 'forget', label: 'Delete chat' }
  if (is === 'stopped') return { words: 'Two devices took each other out. Undock, then dock again with a new code.', act: 'undock', label: 'Undock' }
  if (is === 'repair') return { words: `${at ? `${at} is` : 'The devices are'} out of step. Nothing can be sent until the chat is made anew.`, act: 'repair', label: 'Make it anew' }
  return null
}
function Stopped({ dock, stop }: { dock: Dock; stop: Stop }) {
  return (
    <div className="archived-bar dock-stopped" role="status">
      <Icon name={dock.state === 'undocked' ? 'info' : 'warn'} size={18} />
      <span>{stop.words}</span>
      {stop.act && <button className={`button${stop.act === 'forget' ? ' danger' : ''}`} onClick={() => openAsk({ kind: stop.act!, dock: dock.id })}>{stop.label}</button>}
    </div>
  )
}

const GROUP_MS = 7 * 60_000
const isLine = (e: Message | Line): e is Line => 'line' in e

function Messages({ dock, said, onSheet }: { dock: Dock; said: Said | undefined; onSheet: (spec: SheetSpec) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const me = useStore((d) => displayName(d.state?.users.find((u) => u.id === d.state!.me.id)))
  const first = said?.messages[0]?.id
  const was = useRef({ first, height: 0 })
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    // Older ones came in above as he stands at the very top: what he reads stays where it was. (Further down scroll-anchor.ts holds it.)
    if (was.current.first !== first && !atEnd.current && !offTop(el)) el.scrollTop = el.scrollHeight - was.current.height
    if (atEnd.current) el.scrollTop = el.scrollHeight
    was.current = { first, height: el.scrollHeight }
  }, [said, first, dock.undelivered.length])
  // What stands before his eyes is read: not behind the list on a phone, nor in a window he is not in.
  const seen = () => {
    if (dock.unread && atEnd.current && document.visibilityState === 'visible' && document.hasFocus() && scroller.current?.closest('[aria-hidden="true"]') === null) read(dock.id)
  }
  useEffect(seen)
  useEffect(() => {
    window.addEventListener('focus', seen)
    return () => window.removeEventListener('focus', seen)
  })
  if (!said) return <div className="messages-wrap dock-messages"><PageWaits label="Loading" /></div>
  const entries = [...said.messages, ...said.lines].sort((a, b) => a.at - b.at)
  const person = personOf(dock)
  const lastCopied = entries.findLastIndex((e) => !isLine(e) && e.copiedFrom)
  const missing = theirs(dock).reduce((n, d) => n + d.missing, 0)
  const rows: ReactNode[] = []
  let before: Message | null = null, day = ''
  entries.forEach((e, i) => {
    const today = new Date(e.at).toDateString()
    if (today !== day) {
      rows.push(<div key={`d${today}`} className="day-divider"><span>{dayLine(e.at)}</span></div>)
      ;[day, before] = [today, null]
    }
    if (isLine(e)) {
      rows.push(<ChatLine key={`l${e.at}${e.line}${e.device}`} line={e} person={person} />)
      before = null
    } else {
      rows.push(<Row key={e.id} dock={dock} message={e} name={e.mine ? me : person} compact={before?.device === e.device && e.at - before.at < GROUP_MS} onSheet={onSheet} />)
      before = e
    }
    if (i === lastCopied && dock.copied) {
      rows.push(<p key="copied" className="dock-note">{['Copied', nameOf(dock, dock.copied.from) && `from ${nameOf(dock, dock.copied.from)},`, shortDate(new Date(dock.copied.at))].filter(Boolean).join(' ')}</p>)
      before = null
    }
  })
  return (
    <div className="dock-messages" ref={scroller} role="log" aria-label={`Chat with ${person}`} tabIndex={0} onScroll={handling('scroll', (e) => {
      const el = e.currentTarget
      atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      // By what there is above him, not by its place: as he flicks through it, what came in above is not in that yet (scroll-anchor.ts).
      if (el.getBoundingClientRect().top - el.firstElementChild!.getBoundingClientRect().top < 400) void readOlder(dock.id)
      seen()
    })}>
      {!said.more && <div className="dock-start"><PlainFace of={person} size="panel" /><h1 dir="auto">{person}</h1><p>Only your devices and theirs can read this chat.</p></div>}
      {rows}
      {missing > 0 && <p className="dock-note" role="status">{missing === 1 ? 'A message is missing. It was asked for again.' : `${missing} messages are missing. They were asked for again.`}</p>}
      {dock.hidden > 0 && <p className="dock-note">{`${dock.hidden} ${dock.hidden === 1 ? 'message' : 'messages'} from a removed device not shown`}</p>}
      {dock.fault?.code === 'newer-version' && <p className="dock-note" role="status">{`${inSentence(nameOf(dock, dock.fault.by) ?? 'A device')} wrote with a newer Vocorum. Update this app to read it.`}<button type="button" onClick={() => void run('seen', { of: dock.id })}>OK</button></p>}
      {dock.behind && !stopOf(dock) && <p className="dock-note" role="status">A change is still on its way. Newer messages wait for it.</p>}
    </div>
  )
}

const LINES: Record<Line['line'], { icon: IconName; words: (who: string, device: string) => string }> = {
  docked: { icon: 'shield', words: () => 'The codes matched' },
  added: { icon: 'monitor', words: (who, device) => `${who} added a device: ${device}` },
  removed: { icon: 'monitor', words: (who, device) => `${who} removed a device: ${device}` },
  repaired: { icon: 'retry', words: (who) => `${who} made the chat anew` },
  // Who did it is known only of this device itself: the other person's and his own other ones look the same here.
  undocked: { icon: 'leave', words: (who) => who === 'You' ? 'You undocked' : 'This chat was undocked' },
}
function ChatLine({ line, person }: { line: Line; person: string }) {
  const { icon, words } = LINES[line.line]
  return <TextRow says={drawnWords} className="message system"><Icon name={icon} size={18} /><span>{words(line.mine ? 'You' : inSentence(person), inSentence(line.name ?? 'one without a name'))}</span><time className="message-time num">{clock(line.at)}</time></TextRow>
}

function Row({ dock, message, name, compact, onSheet }: { dock: Dock; message: Message; name: string; compact: boolean; onSheet: (spec: SheetSpec) => void }) {
  const stamp = new Date(message.at).toISOString()
  const waits = message.mine && dock.undelivered.includes(message.id)
  const press = usePress((at: SheetAt) => onSheet({
    at,
    title: name,
    groups: [
      textItem(justText(message.text)),
      [{ label: 'Delete on This Device', icon: 'trash', red: true, run: () => deleteHere(dock.id, message) }],
    ],
  }))
  // Several devices of one person write as that person; the device is said on the name.
  const device = nameOf(dock, message.device) ?? undefined
  return (
    <div className={`message${compact ? ' compact' : ''}`} tabIndex={-1} {...press}>
      {compact && <span className="row-time" title={fullStamp(stamp)}>{clock(message.at)}</span>}
      <div className="message-body">
        {!compact && (
          <div className="message-head">
            <span className="author-avatar"><PlainFace of={name} size="inline" /></span>
            <span className="author" dir="auto" title={device}>{name}</span>
            <span className="message-time"><span className="head-day">{headDay(stamp)}</span>{clock(message.at)}</span>
          </div>
        )}
        <div className="dock-text" dir={directionOf(message.text)}>{parts(message.text).map((p, i) => p.url
          ? <button key={i} type="button" className="dock-link" onClick={() => openAsk({ kind: 'link', url: p.url! })}>{p.text}</button>
          : <span key={i}>{p.text}</span>)}</div>
        {waits && <span className="dock-waits"><Icon name={dock.state === 'undocked' ? 'warn' : 'clock'} size={12} />{dock.state === 'undocked' ? 'Not delivered' : 'Not delivered yet'}</span>}
      </div>
    </div>
  )
}

function Box({ dock }: { dock: Dock }) {
  const [text, setText] = useState(dock.draft ?? '')
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const person = personOf(dock)
  useLayoutEffect(() => {
    const el = field.current!
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])
  useEffect(() => { if (isDesktop()) field.current?.focus({ preventScroll: true }) }, [])
  const now = useRef(text)
  const put = (next: string) => { now.current = next; setText(next); setError(null) }
  const change = (next: string) => { put(next); keepDraft(dock.id, next) }
  const go = async () => {
    const words = text.trim()
    if (!words) return
    put('')
    // Refused, his words are his again, also when he is in another chat by now: before anything he wrote since.
    try { await send(dock.id, words) } catch (e) { change(now.current ? `${words}\n${now.current}` : words); setError(why(e)) }
  }
  return (
    <div className="footer dock-box">
      <div className="composer-box">{error && <ErrorRow strip>{error}</ErrorRow>}<div className="composer">
        <textarea dir="auto" ref={field} rows={1} value={text} placeholder={`Message ${inSentence(person)}`} aria-label={`Message ${person}`} autoComplete="off" onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && isDesktop()) { e.preventDefault(); void go() } }} />
        {(text.trim() || !isDesktop()) && <button type="button" className="icon-button send" disabled={!text.trim()} onClick={() => void go()} aria-label="Send" title="Send"><Icon name="sendKey" /></button>}
      </div></div>
    </div>
  )
}

// --- his own devices

// Named as he knows it: the job has the ids the chats use.
function jobTitle(job: Job, group: Dock | undefined) {
  const names = sideBySide(job.devices.map((id) => nameOf(group, id) ?? 'a device'), ' and ')
  return job.action === 'add' ? `Add ${names} to your docked chats?` : job.action === 'remove' ? `Remove ${names} from your docked chats?` : 'Make the chat anew?'
}

function OwnDevices() {
  const { list, busy, error } = useDock((d) => d)
  if (!list) return null
  const { compare, job, large } = list.own
  const group = list.docks.find((d) => d.own)
  const inside = group?.devices ?? []
  const outside = (list.own.devices).filter((d) => !d.in)
  if (compare?.step === 'compare') return (
    <div className="dock-step dock-compare">
      <h2>Does your other device show the same?</h2>
      <CodeGrid codes={compare} />
      <div className="dock-step-foot">
        <PressButton className="button danger" busy={busy} onPress={() => run('ownMatched', { yes: false })}>They’re different</PressButton>
        <PressButton className="button success" busy={busy} onPress={() => run('ownMatched', { yes: true })}>They match</PressButton>
      </div>
    </div>
  )
  if (compare) return <Step icon="monitor" title={compare.step === 'waits' ? 'Now press “They match” there, too' : 'Open docked chats on the other device'} foot={<PressButton className="button" busy={busy} onPress={() => run('ownStop')}>Cancel</PressButton>} />
  return (
    <div className="dock-own">
      {list.sameId && <p className="settings-note" role="status">Another of your devices says it is this one. Sign one of them out.</p>}
      {list.copied && <p className="settings-note" role="status">These chats are an older copy. Lock them and start again on this device.</p>}
      <FormError>{error}</FormError>
      {job && (
        <div className="dock-card" role="status">
          <b>{jobTitle(job, group)}</b>
          {/* The one press gives the chats as well: said here, where he decides (dock-protocol 3.5). */}
          <span>{job.waits ? job.action === 'add' ? 'It gets everything written there so far.' : job.why ? 'It stopped half-way.' : 'It needs your confirmation.' : `${job.left.length} ${job.left.length === 1 ? 'chat' : 'chats'} left`}</span>
          {job.waits && <div>
            <PressButton className="button" busy={busy} onPress={() => run('giveUp')}>Cancel</PressButton>
            <PressButton className="button success" busy={busy} onPress={() => run('goOn')}>Confirm</PressButton>
          </div>}
        </div>
      )}
      {outside.concat(list.own.devices.filter((d) => d.in)).map((d) => {
        const warning = list.warnings?.[`own:${d.device}`]
        return warning && (
          <div className="dock-card" key={`w${d.device}`} role="alert">
            <b>{DIFFERED.has(warning.why) ? `The codes with ${inSentence(d.name)} did not match` : `The code with ${inSentence(d.name)} was stopped`}</b>
            <span>{warning.dead ? 'Sign it out and pair it again.' : `${triesLeft(warning.runs)}`}</span>
            <div><button className="button" onClick={() => void run('seen', { of: `own:${d.device}` })}>OK</button></div>
          </div>
        )
      })}
      {!job && list.own.absent.map((a) => (
        <div className="dock-card" key={`a${a.device}`}>
          <b>{`${inSentence(nameOf(group, a.device) ?? 'A device')} is missing ${a.docks.length === 1 ? 'a chat' : `${a.docks.length} chats`}`}</b>
          <span>{sideBySide(a.docks.map((id) => { const d = list.docks.find((x) => x.id === id); return d ? personOf(d) : 'A chat' }), ', ')}</span>
          <div><PressButton className="button success" busy={busy} onPress={() => run('bring', { device: a.device })}>Add</PressButton></div>
        </div>
      ))}
      {large.map((l) => (
        <div className="dock-card" key={l.dock + l.device}>
          <b>{`Copy ${Math.round(l.bytes / 1e6)} MB of chats to ${inSentence(nameOf(group, l.device) ?? 'a device')}?`}</b>
          <div><PressButton className="button success" busy={busy} onPress={() => run('copyLarge', { dock: l.dock, device: l.device })}>Copy</PressButton></div>
        </div>
      ))}
      {inside.length > 0 && <>
        <h2>In your docked chats</h2>
        <ul>{inside.map((d) => <DeviceRow key={d.id} device={d} dock={group}>{!d.me && <PressButton className="button" busy={busy} disabled={Boolean(job)} onPress={() => run('remove', { devices: [d.id] })}>Remove</PressButton>}</DeviceRow>)}</ul>
      </>}
      {outside.length > 0 && <>
        <h2>Not in them</h2>
        <ul>{outside.map((d) => <DeviceRow key={d.device} device={{ id: d.device, me: d.me, mine: true, name: d.name, kind: d.kind in KINDS ? d.kind as Kind : null, missing: 0, since: null, approvedBy: null }} first={!d.me && !d.dockId && 'set up docked chats on it first'}>{!d.me && d.dockId && <PressButton className="button" busy={busy} disabled={Boolean(job)} onPress={() => run('approve', { device: d.device })}>Approve</PressButton>}</DeviceRow>)}</ul>
      </>}
      {inside.length === 0 && outside.length === 0 && <Empty icon="monitor" title="No devices yet">They come with your first docked chat.</Empty>}
    </div>
  )
}
