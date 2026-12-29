// The lists that are read from the hub, outlined while they are on their way: a row of each list in its own boxes, the classes
// its rows have, with a bar in the place of every word and a plain shape in the place of a picture. So what comes takes its
// place and nothing moves, on every screen, also after the rows are made to look otherwise. A new list gets its row here
// (tests/loading-shape.browser.test.ts holds each to the rows that come).

import type { ReactNode } from 'react'
import { Unread } from './LoadingRows.tsx'
import { NotHere, useNotHere } from './NotHere.tsx'
import { UsageBar } from './UsageBar.tsx'
import { useDesktop } from './viewport.ts'

const NAMES = ['Harbour timetable', 'Release notes', 'Sort the pictures', 'The old mill']
const SAID = ['The lamps along the pier are lit again, and the ferry leaves at nine', 'Everything is in its place now', 'Two of the four batches are in, the rest follows', 'Open on Friday from nine']
/** A name is the brighter bar. */
const one = (of: readonly string[], i: number) => <i className="to-come name" data-of={of[i % of.length]} />
const name = (i: number) => one(NAMES, i), said = (i: number) => <i className="to-come said" data-of={SAID[i % SAID.length]} />
/** Words cut at the end of their one line. */
const cut = (i: number) => <Unread of={SAID[i % SAID.length]!} />
const Face = ({ size = 'inline' }: { size?: 'inline' | 'panel' }) => <span className={`avatar ${size} shape-to-come`} />
const Sign = ({ size }: { size: number }) => <i className="shape-to-come" style={{ width: size, height: size }} />
/** The room of the buttons that come with the row: they are not drawn. */
const Press = () => <i className="icon-button" />
const Room = ({ of }: { of: string }) => <i className="button" style={{ visibility: 'hidden' }}>{of}</i>
/** What a finger holds has a box around it (HoldRow.tsx). */
const Held = ({ children }: { children: ReactNode }) => (useDesktop() ? children : <div className="notification-hold"><div className="hold-row-content">{children}</div></div>)
const Dot = () => <i className="st idle" />
const Head = ({ of = 'Notes 12', className = '' }: { of?: string; className?: string }) => <div className={`panel-section ${className}`.trim()}><Unread of={of} /></div>

function Pin({ i }: { i: number }) {
  const desktop = useDesktop()
  return <div className="pin">
    <Held>
      <div className="result-head"><Face /><span className="pin-by"><b>{name(i)}</b><span className="num"><Unread of="Today at 12:41" /></span></span><span className="pin-actions"><Press />{desktop && <Press />}</span></div>
      <div className="pin-body"><div className="pin-text"><div className="markdown">{said(i)}</div></div></div>
    </Held>
  </div>
}
function Mention({ i }: { i: number }) {
  return <div className="ov-item mention-row"><Held><span className="mention-open">
    <span className="ov-main"><Dot /><span className="ov-title">
      <span className="mention-by"><span className="ov-author">{name(i)}</span><span className="ov-age title-age num"><Unread of="12:41" /></span></span>
      <span className="ov-where"><Unread of="Home · #harbour" /></span>
    </span></span>
    <span className="ov-line">{cut(i)}</span>
  </span></Held></div>
}
function Card({ i }: { i: number }) {
  return <div className="cm-row aged unread">{!i && <div className="day-divider"><span><Unread of="26 December 2026" /></span></div>}<div className="cm-main">
    <Face /><span className="inbox-by"><b className="cm-author">{name(i)}</b><span className="ov-age title-age num"><Unread of="12:41" /></span></span>
    <div className="inbox-words"><div className="cm-text"><div className="markdown">{said(i)}</div></div></div>
  </div></div>
}
const Chat = ({ i }: { i: number }) => (
  <div className="cm-group unread-chat inbox-card">
    <div className="cm-group-head"><Held><span className="inbox-place"><span className="inbox-server"><i className="shape-to-come" /></span><span className="cm-where"><span className="inbox-title"><span className="inbox-name">{name(i)}</span></span><span className="cm-server"><Unread of="Home › #harbour" /></span></span></span></Held></div>
    <Card i={0} />
  </div>
)
function Found({ i }: { i: number }) {
  const cards = useDesktop()
  return <div className="result">
    <span className="result-where">{cards ? <><Sign size={16} /><b>{name(i)}</b></> : <Unread of="#harbour" />}</span>
    <span className="search-message">{cards && <Face />}
      <span className="result-head">{!cards && <Face />}<b>{name(i + 1)}</b><span className="num"><Unread of="Today at 12:41" /></span></span>
      <span className="snippet">{said(i)}</span>
    </span>
  </div>
}
const Kept = ({ i }: { i: number }) => (
  <div className="reminder-row scheduled"><span className="reminder-main planned"><i className="shape-to-come plan-sign" style={{ width: 16, height: 16 }} /><span className="reminder-text">{cut(i)}</span><span className="reminder-when num"><Unread of="Tomorrow at 09:00 · #harbour" /></span></span></div>
)
const Run = ({ i }: { i: number }) => (
  <div className="run-row"><span className="run-pick"><Dot /></span><div className="run-two"><div className="run-name"><span className="ov-title">{name(i)}</span></div><div className="run-says"><span className="ov-line"><Unread of="Working · Large model · High" /></span></div></div><span className="ov-age num"><Unread of="4m" /></span></div>
)
const Linked = ({ i }: { i: number }) => (
  <div className="result link-item"><span className="link-open"><span className="link-title"><Dot /><b>{name(i)}</b></span><span className="link-where"><Unread of="#harbour · Studio" /></span><span className="link-last">{cut(i)}</span></span></div>
)
const Notice = ({ i }: { i: number }) => (
  <div className="notif"><div className="notif-open"><span className="notif-avatar"><Face size="panel" /></span>
    <span className="notif-head"><span className="notif-line">{said(i % 2 ? 1 : 0)}<span className="notif-ago num"><Unread of="4h" /></span></span></span>
    <span className="notif-quote">{said(i + 1)}</span></div></div>
)
const Member = ({ i }: { i: number }) => <div className="member"><span className="member-avatar"><Face size="panel" /></span><span className="member-name"><span className="member-line"><b>{one(['Harbour', 'Sam', 'Studio', 'Workstation'], i)}</b></span></span></div>
const Reactor = ({ i }: { i: number }) => <li className="reactions-user"><Face /><span className="reactions-name">{one(['Harbour', 'Sam', 'Studio'], i)}</span></li>
const Find = ({ i }: { i: number }) => <div className="find-row"><span className="find-mark shape-to-come" /><span className="find-text"><b>{name(i)}</b><span className="find-sub"><Unread of="example.com/harbour/times" /></span></span></div>
const Tile = () => <div className="search-media-tile shape-to-come" />
const Session = ({ i }: { i: number }) => (
  <div className="ov-item need-card"><span className="ov-main"><Dot /><span className="ov-title">{name(i)}</span><span className="ov-age num"><Unread of="4m" /></span><span className="ov-where"><Unread of="harbour · Studio" /></span></span><div className="ov-line">{cut(i)}</div></div>
)
const Done = ({ i }: { i: number }) => <div className="today-row two"><span className="today-main"><Dot /><span className="today-head"><span className="today-title">{name(i)}</span><span className="today-time num"><Unread of="12:41" /></span></span><span className="today-text">{cut(i)}</span></span></div>
const Earlier = ({ i }: { i: number }) => <div className="today-main"><span className="today-text">{said(i + 1)}</span><span className="today-time num"><Unread of="12:41" /></span></div>
const Ask = ({ i }: { i: number }) => (
  <section><h3 className="db-list-head"><Unread of="Needs you 3" /></h3><div className="db-card"><div className="today-row asked-row">
    <span className="today-main"><Dot /><span className="today-head"><span className="asked-words">{said(i + 1)}</span><span className="today-time num"><Unread of="4m" /></span></span><span className="asked-note">{said(i + 1)}</span><span className="asked-from">{name(i)}</span></span>
  </div></div></section>
)
const Setting = ({ i }: { i: number }) => <div className="settings-item"><div className="settings-item-text"><div className="settings-label">{name(i)}</div><div className="settings-item-note">{said(i)}</div></div></div>
/** Beside its two buttons the note takes two or three lines on a narrow page. These words, drawn smaller, break where it does. */
const Device = ({ i }: { i: number }) => <div className="settings-list-row"><Sign size={24} /><div className="settings-item-text"><div className="settings-label">{one(['Workstation', 'Phone'], i)}</div><div className="settings-item-note"><i className="to-come said" data-of="The lamps along the pier are lit again, and the first ferry leaves at nine" /></div></div><div className="settings-actions"><Room of="Rename" /><Room of="Log Out" /></div></div>
/** A row that opens its page: its picture in a column 26 wide, its name, a line under it, what it is set to, the arrow. */
const Opens = ({ picture, name, note, value }: { picture?: number; name: ReactNode; note?: ReactNode; value?: ReactNode }) => (
  <div className={`settings-item${picture ? ' with-lead' : ''} line opens`}>
    {picture && <i className="shape-to-come" style={{ width: picture, height: picture, marginInline: (26 - picture) / 2 }} />}
    <div className="settings-item-text"><div className="settings-label"><span className="settings-name">{name}</span></div>{note && <div className="settings-item-note">{note}</div>}</div>
    {value && <span className="settings-value">{value}</span>}<Sign size={18} />
  </div>
)
const DeviceLine = ({ i }: { i: number }) => <Opens picture={24} name={one(['Workstation', 'Phone'], i)} />
const UpdatedLine = ({ i }: { i: number }) => <Opens picture={24} name={one(['Workstation', 'Phone'], i)} value={<Unread of="Current" />} />
const CheckLine = ({ i }: { i: number }) => <Opens picture={20} name={name(i)} note={cut(i + 1)} />
const PlanLine = ({ i }: { i: number }) => <Opens picture={22} name={one(['sam@example.com', 'studio@example.com'], i)} note={<span className="of-limits"><span className="of-plan"><span className="plan-badge"><Unread of={['Max 20x', 'Pro'][i % 2]!} /></span></span><small className="num"><Unread of="84% · 2h" /></small><UsageBar value={0} measure="week" /></span>} />
const token = <code><Unread of="HARBOUR_TOKEN" /></code>
/** Under it the faces of the machines it is on. */
const SecretLine = () => <Opens name={token} note={<span className="db-faces"><span className="db-face"><i className="avatar inline shape-to-come" /></span></span>} />
const Secret = () => <div className="settings-list-row settings-secret"><div className="settings-item-text"><div className="settings-label">{token}</div><div className="settings-item-note">{said(1)}</div></div></div>
const Health = ({ i }: { i: number }) => (
  <section className="settings-group"><h3 className="settings-heading"><Unread of={['Discord', 'Machines', 'Security'][i % 3]!} /></h3><div className="settings-list">
    <div className="settings-list-row settings-health-row"><Sign size={20} /><div className="settings-item-text"><div className="settings-label">{name(i)}</div><div className="settings-item-note">{said(i + 1)}</div></div></div>
  </div></section>
)
const Updated = ({ i }: { i: number }) => <details><summary><Sign size={20} /><span className="update-name">{one(['Workstation', 'Phone'], i)}</span><span className="update-state"><Unread of="Current" /></span><Sign size={16} /></summary></details>
/** Choices: what each is called, and what stands under it. */
const ways = (names: readonly string[], notes: readonly string[]) => ({ i }: { i: number }) => (
  <div className="settings-radio"><i className="settings-dot" /><span className="settings-radio-text"><span>{one(names, i)}</span>{notes[i] && <small><Unread of={notes[i]} /></small>}</span></div>
)
const Way = ways(['Same as the channel', 'On', 'Off'], ['Currently on'])
const Night = ways(['On the hub’s computer', 'Also in a folder I choose', 'Off'], ['Without the files. Lost with that computer.', 'With the files. A drive, cloud or computer.'])
const Thread = ({ i }: { i: number }) => <div className="settings-radio modal-check"><i className="settings-dot" /><span className="settings-radio-text"><span>{i ? name(i) : <Unread of="All 12 selected" />}</span>{i > 0 && <small><Unread of="#harbour · 4m" /></small>}</span></div>
const Model = ({ i }: { i: number }) => <div className="bulk-model-row"><Sign size={18} /><span className="bulk-model-name">{one(['Large model', 'Small model', 'A quick one'], i)}</span><span className="bulk-model-tick" /></div>
const Level = ({ i }: { i: number }) => <span className="tab">{one(['Low', 'Medium', 'High'], i)}</span>
const Option = ({ i }: { i: number }) => <div className="slash-item"><span className="slash-name">{name(i)}</span></div>
const Choice = ({ i }: { i: number }) => <div className="sheet-item"><span className="sheet-item-text">{name(i)}</span></div>
const PinLine = ({ i }: { i: number }) => <li><span className="vcard-row"><b className="vcard-name">{one(['Harbour', 'Sam'], i)}</b><span className="vcard-text">{cut(i)}</span></span></li>
const Paper = ({ i }: { i: number }) => <li><span className="vcard-row"><Sign size={16} /><span className="vcard-text">{name(i)}</span><span className="vcard-meta"><Unread of="Page · v2" /></span></span></li>
const LinkLine = ({ i }: { i: number }) => <li><span className="vcard-row"><Dot /><span className="vcard-text">{name(i)}</span><span className="vcard-meta"><Unread of="Working" /></span></span></li>
const Cell = () => <span className="emoji-cell"><i className="shape-to-come" style={{ width: 'var(--emoji-glyph, 40px)', height: 'var(--emoji-glyph, 40px)' }} /></span>
const Folder = ({ i }: { i: number }) => <div className="friend-folder"><div><b>{name(i)}</b><small><Unread of="~/projects/harbour" /></small></div><Room of="Add" /></div>
const Told = ({ i }: { i: number }) => <li><time className="num"><Unread of="12:41" /></time><span>{cut(i)}</span></li>
const Lane = ({ i }: { i: number }) => <div className="tl-lane"><div className="tl-name"><span>{one(['Workstation', 'Phone'], i)}</span><small><Unread of="2 h 10 min" /></small></div><div className="tl-track"><i className="tl-used shape-to-come" style={{ left: `${12 + i * 20}%`, width: '34%' }} /></div></div>
const Happened = ({ i }: { i: number }) => <li><span className="num"><Unread of="26 Dec, 12:41" /></span><span>{said(i)}</span></li>
const Moment = ({ i }: { i: number }) => <li><time className="num"><Unread of="12:41" /></time><span>{said(i)}</span></li>
const Quick = ({ i }: { i: number }) => <li><span className="sp-what">{said(i)}</span><b className="sp-word"><Unread of="Quick" /></b><span className="sp-time num"><Unread of="usually 40 ms, one in ten over 90 ms" /></span></li>
const Counted = ({ i }: { i: number }) => <tr><th scope="row">{name(i)}</th><td className="n num"><Unread of="12" /></td><td className="n num"><Unread of="4 min" /></td><td className="bar" /></tr>
const Plan = ({ i }: { i: number }) => (
  <li className="pl-account"><div className="pl-head"><span className="pl-mark"><Sign size={18} /></span><h3 className="pl-name">{one(['Claude Max', 'ChatGPT Pro'], i)}</h3><span className="pl-state"><Unread of="Ready" /></span></div>
    <div className="pl-who"><span className="pl-kind"><Unread of="Subscription" /></span><ul className="pl-rows"><li><span className="db-face"><Face /></span><span className="pl-row-name"><Unread of="Workstation" /></span><span className="pl-uses none"><Unread of="2 threads" /></span></li></ul></div>
    <div className="pl-limits">{['Session', 'Week'].map((l) => <div key={l} className="pl-limit"><span className="pl-label"><Unread of={l} /></span><span className="measure-bar pl-track" data-none="" /><span className="pl-numbers num"><Unread of="62% · 38% left" /></span><span className="pl-when"><Unread of="in 4 h" /></span></div>)}</div></li>
)

/** `rows`: as many as there are, where nobody says how many come. `box`: what holds them. `long`: it fades towards its foot. */
type List = { row: (at: { i: number }) => ReactNode; rows: number; box?: (rows: ReactNode) => ReactNode; long?: true }
const LISTS = {
  pin: { row: Pin, rows: 3, long: true },
  mention: { row: Mention, rows: 3, long: true },
  card: { row: Card, rows: 3 },
  inbox: { row: Chat, rows: 3, long: true },
  'inbox mentions': { row: Chat, rows: 3, box: (rows) => <><Head of="Mentions 3" />{rows}</>, long: true },
  saved: { row: Kept, rows: 3, box: (rows) => <div className="plan-list"><div className="db-card">{rows}</div></div>, long: true },
  found: { row: Found, rows: 8, long: true },
  scheduled: { row: Kept, rows: 3, box: (rows) => <section className="plan-list"><h3 className="db-list-head"><Unread of="Messages 3" /></h3><div className="db-card">{rows}</div></section>, long: true },
  linked: { row: Linked, rows: 3, box: (rows) => <><Head of="Working 3" />{rows}</>, long: true },
  notice: { row: Notice, rows: 8, box: (rows) => <><Head of="Recent Activity" className="notif-section" />{rows}</>, long: true },
  member: { row: Member, rows: 4 },
  reactor: { row: Reactor, rows: 3 },
  find: { row: Find, rows: 8, box: (rows) => <div className="find-rows db-card">{rows}</div>, long: true },
  tile: { row: Tile, rows: 12, box: (rows) => <div className="search-media">{rows}</div>, long: true },
  session: { row: Session, rows: 3, box: (rows) => <div className="ov-section"><h3 className="db-list-head"><Unread of="Needs you 3" /></h3>{rows}</div>, long: true },
  run: { row: Run, rows: 3, box: (rows) => <div className="run-list"><h3 className="db-list-head"><Unread of="harbour 3 Studio" /></h3><div className="db-card">{rows}</div></div>, long: true },
  done: { row: Done, rows: 4 },
  earlier: { row: Earlier, rows: 2 },
  ask: { row: Ask, rows: 4, long: true },
  setting: { row: Setting, rows: 1 },
  device: { row: Device, rows: 1, box: (rows) => <><h4 className="settings-subhead"><Unread of="Current Device" /></h4><div className="settings-list">{rows}</div></> },
  /** Where a page has no room for more than a line (PageRoom, SettingsKit.tsx). */
  'device line': { row: DeviceLine, rows: 1, box: (rows) => <><h3 className="settings-heading"><Unread of="Current Device" /></h3>{rows}</> },
  secret: { row: Secret, rows: 1, box: (rows) => <div className="settings-list">{rows}</div> },
  'secret line': { row: SecretLine, rows: 1 },
  health: { row: Health, rows: 4 },
  'health line': { row: CheckLine, rows: 4, box: (rows) => <>
    <section className="settings-group"><div className="settings-item"><div className="settings-item-text"><div className="settings-label">{one(['4 things need you'], 0)}</div><div className="settings-item-note"><Unread of="Checked just now" /></div></div><div className="settings-item-control"><Room of="Check now" /></div></div></section>
    <section className="settings-group">{rows}</section>
  </> },
  updated: { row: Updated, rows: 2, box: (rows) => <div className="update-devices">{rows}</div> },
  'updated line': { row: UpdatedLine, rows: 1 },
  way: { row: Way, rows: 3, box: (rows) => <div className="settings-radios">{rows}</div> },
  night: { row: Night, rows: 3, box: (rows) => <div className="settings-radios">{rows}</div> },
  thread: { row: Thread, rows: 5, box: (rows) => <><div className="field"><span className="field-label"><Unread of="Show" /></span><div className="select"><div className="select-trigger"><Unread of="All open threads" /></div></div></div><div className="settings-radios many-threads">{rows}</div></> },
  model: { row: Model, rows: 4 },
  level: { row: Level, rows: 3, box: (rows) => <span className="panel-tabs inner">{rows}</span> },
  option: { row: Option, rows: 3 },
  choice: { row: Choice, rows: 3 },
  'pin line': { row: PinLine, rows: 3, box: (rows) => <ul className="vcard-list">{rows}</ul> },
  paper: { row: Paper, rows: 3, box: (rows) => <ul className="vcard-list">{rows}</ul> },
  chat: { row: LinkLine, rows: 3, box: (rows) => <ul className="vcard-list">{rows}</ul> },
  emoji: { row: Cell, rows: 63, box: (rows) => <section><h4><Unread of="People" /></h4><div className="emoji-grid">{rows}</div></section> },
  folder: { row: Folder, rows: 3 },
  record: { row: Told, rows: 4, box: (rows) => <ol className="friend-record">{rows}</ol> },
  lane: { row: Lane, rows: 2, box: (rows) => <div className="tl-lanes">{rows}<div className="tl-hours" /></div> },
  days: { row: Lane, rows: 2, box: (rows) => (
    <>
      <div className="tl-strip">{Array.from({ length: 30 }, (_, i) => <span key={i}><i className="shape-to-come" style={{ width: '100%', height: `${30 + (i * 37) % 60}%` }} /></span>)}</div><div className="tl-ends"><Unread of="27 Nov" /><Unread of="Today" /></div>
      <div className="tl-head"><Press /><Press /><h3><Unread of="Today 2 h 10 min" /></h3></div>
      <div className="tl-lanes">{rows}<div className="tl-hours" /></div>
    </>) },
  history: { row: Happened, rows: 3, box: (rows) => <ol className="history">{rows}</ol> },
  ran: { row: Happened, rows: 6, box: (rows) => <ol className="tm-record">{rows}</ol> },
  moment: { row: Moment, rows: 6, box: (rows) => <ol className="tl-lines">{rows}</ol> },
  quick: { row: Quick, rows: 6, box: (rows) => <><p className="us-note"><Unread of="The last 7 days" /></p><section className="ov-section"><h3><Unread of="Workstation" /></h3><ul className="sp-rows">{rows}</ul></section></> },
  counted: { row: Counted, rows: 6, box: (rows) => <div className="ov-section"><h3><Unread of="Where the time goes" /></h3>{rows}</div> },
  plan: { row: Plan, rows: 3, box: (rows) => <div className="pl"><p className="pl-headline"><i className="to-come said" data-of="All of the accounts have room now. The next limit comes free again on Wednesday evening" /></p><ul className="pl-list">{rows}</ul></div>, long: true },
  'plan line': { row: PlanLine, rows: 4, box: (rows) => <div className="pl"><div className="settings-layer phone cards"><section className="settings-group"><h3 className="settings-heading"><Unread of="3 of 5 have room" /></h3>{rows}</section></div></div>, long: true },
} satisfies Record<string, List>
export type OutlineOf = keyof typeof LISTS

/** What stands in a list's place while it is read: nothing for a moment, then its rows in outline. An empty list says so only
 *  once it was read; without a connection, that it is not here. `label` is only heard; without one it is part of an outline
 *  that has it. */
export function Outlines({ of, label, rows, bare }: { of: OutlineOf; label?: string; rows?: number; /** Its rows alone: their heading, and what holds them, stand there already. */ bare?: boolean }) {
  const list: List = LISTS[of], Row = list.row
  const empty = useNotHere()
  const all = Array.from({ length: rows ?? list.rows }, (_, i) => <Row key={i} i={i} />)
  return (
    <div className="outlines" data-of={of} data-long={list.long && !bare ? '' : undefined} data-not-here={empty} {...(label ? { role: 'status', 'aria-label': label } : {})}>
      {label && (empty ? <NotHere /> : <span className="visually-hidden">{label}</span>)}
      <div className="outline-rows" aria-hidden="true">{list.box && !bare ? list.box(<>{all}</>) : all}</div>
    </div>
  )
}

/** The heading of a list in a panel, on its way. */
export const HeadUnread = () => <div aria-hidden="true" data-not-here={useNotHere()}><Head of="Online 3" /></div>
