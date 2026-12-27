// The lists that are read from the hub, outlined while they are on their way: a row of each list in its own boxes, the classes
// its rows have, with a bar in the place of every word and a plain shape in the place of a picture. So what comes takes its
// place and nothing moves, on every screen, also after the rows are made to look otherwise. A new list gets its row here
// (tests/loading-shape.browser.test.ts holds each to the rows that come).

import type { ReactNode } from 'react'
import { LoadingMark, Unread } from './LoadingRows.tsx'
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

function Card({ i }: { i: number }) {
  return <div className="cm-row aged unread">{!i && <div className="day-divider"><span><Unread of="26 December 2026" /></span></div>}<div className="cm-main">
    <Face /><span className="inbox-by"><b className="cm-author">{name(i)}</b><span className="ov-age title-age num"><Unread of="12:41" /></span></span>
    <div className="inbox-words"><div className="cm-text"><div className="markdown">{said(i)}</div></div></div>
  </div></div>
}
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
const Notice = ({ i }: { i: number }) => (
  <div className="notif"><div className="notif-open"><span className="notif-avatar"><Face size="panel" /></span>
    <span className="notif-head"><span className="notif-line">{said(i % 2 ? 1 : 0)}</span><span className="notif-ago num"><Unread of="4h" /></span></span>
    <span className="notif-quote">{said(i + 1)}</span></div></div>
)
const Member = ({ i }: { i: number }) => <div className="member"><span className="member-avatar"><Face size="panel" /></span><span className="member-name"><span className="member-line"><b>{one(['Harbour', 'Sam', 'Studio', 'Workstation'], i)}</b></span></span></div>
const Reactor = ({ i }: { i: number }) => <li className="reactions-user"><Face /><span className="reactions-name">{one(['Harbour', 'Sam', 'Studio'], i)}</span></li>
const Find = ({ i }: { i: number }) => <div className="find-row"><span className="find-mark shape-to-come" /><span className="find-text"><b>{name(i)}</b><span className="find-sub"><Unread of="example.com/harbour/times" /></span></span></div>
const Tile = () => <div className="search-media-tile shape-to-come" />
// Its last answer takes two lines nearly always; beside a name in the middle of its row, one line fewer put the name lower.
const Done = ({ i }: { i: number }) => <div className="today-row"><span className="today-main"><Dot /><span className="today-head"><span className="today-title">{name(i)}</span><span className="today-time num"><Unread of="12:41" /></span></span><span className="today-text">{said(0)}</span></span></div>
const Earlier = ({ i }: { i: number }) => <div className="today-main"><span className="today-text">{said(i + 1)}</span><span className="today-time num"><Unread of="12:41" /></span></div>
/** Beside its two buttons on a phone the note takes two or three lines. These words, drawn smaller, break where it does. */
const Device = ({ i }: { i: number }) => <div className="settings-list-row"><i className="settings-online" /><div className="settings-item-text"><div className="settings-label">{one(['Workstation', 'Phone'], i)}</div><div className="settings-item-note"><i className="to-come said" data-of="The lamps along the pier are lit again, and the first ferry leaves at nine" /></div></div><div className="settings-actions"><Room of="Rename" /><Room of="Log Out" /></div></div>
const Secret = () => <div className="settings-list-row settings-secret"><div className="settings-item-text"><div className="settings-label"><Unread of="HARBOUR_TOKEN" /></div><div className="settings-item-note">{said(1)}</div></div></div>
const Updated = ({ i }: { i: number }) => <details><summary><Sign size={24} /><span className="update-name">{one(['Workstation', 'Phone'], i)}</span><span className="update-state"><Unread of="Current" /></span><Sign size={16} /></summary></details>
const Way = ({ i }: { i: number }) => <div className="settings-radio"><i className="settings-dot" /><span className="settings-radio-text"><span>{one(['Same as the channel', 'On', 'Off'], i)}</span>{!i && <small><Unread of="Currently on" /></small>}</span></div>
const Model = ({ i }: { i: number }) => <div className="bulk-model-row"><Sign size={18} /><span className="bulk-model-name">{one(['Large model', 'Small model', 'A quick one'], i)}</span><span className="bulk-model-tick" /></div>
const Level = ({ i }: { i: number }) => <span className="button bulk-level">{one(['Low', 'Medium', 'High'], i)}</span>
const Option = ({ i }: { i: number }) => <div className="slash-item"><span className="slash-name">{name(i)}</span></div>
const Choice = ({ i }: { i: number }) => <div className="sheet-item"><span className="sheet-item-text">{name(i)}</span></div>
const Lane = ({ i }: { i: number }) => <div className="tl-lane"><div className="tl-name"><span>{one(['Workstation', 'Phone'], i)}</span><small><Unread of="2 h 10 min" /></small></div><div className="tl-track"><i className="tl-used shape-to-come" style={{ left: `${12 + i * 20}%`, width: '34%' }} /></div></div>
const Happened = ({ i }: { i: number }) => <li><span className="num"><Unread of="26 Dec, 12:41" /></span><span>{said(i)}</span></li>
const Moment = ({ i }: { i: number }) => <li><time className="num"><Unread of="12:41" /></time><span>{said(i)}</span></li>

/** `rows`: as many as there are, where nobody says how many come. `box`: what holds them. `long`: it fades towards its foot.
 *  `menu`: choices, of which nobody knows a word yet: the small V in the room they take, not their rows. */
type List = { row: (at: { i: number }) => ReactNode; rows: number; box?: (rows: ReactNode) => ReactNode; long?: true; menu?: true }
const LISTS = {
  card: { row: Card, rows: 3 },
  found: { row: Found, rows: 3, long: true },
  notice: { row: Notice, rows: 3, box: (rows) => <><Head of="Recent Activity" className="notif-section" />{rows}</>, long: true },
  member: { row: Member, rows: 4 },
  reactor: { row: Reactor, rows: 3 },
  find: { row: Find, rows: 3, box: (rows) => <div className="find-rows">{rows}</div>, long: true },
  tile: { row: Tile, rows: 6, box: (rows) => <div className="search-media">{rows}</div>, long: true },
  done: { row: Done, rows: 3 },
  earlier: { row: Earlier, rows: 2 },
  device: { row: Device, rows: 1, box: (rows) => <><h4 className="settings-subhead"><Unread of="Current Device" /></h4><div className="settings-list">{rows}</div></> },
  secret: { row: Secret, rows: 1, box: (rows) => <div className="settings-list">{rows}</div> },
  updated: { row: Updated, rows: 2, box: (rows) => <div className="update-devices">{rows}</div> },
  way: { row: Way, rows: 3, menu: true, box: (rows) => <div className="settings-radios">{rows}</div> },
  model: { row: Model, rows: 4, menu: true },
  level: { row: Level, rows: 3, menu: true },
  option: { row: Option, rows: 3, menu: true },
  choice: { row: Choice, rows: 3, menu: true },
  lane: { row: Lane, rows: 2, box: (rows) => <div className="tl-lanes">{rows}<div className="tl-hours" /></div> },
  history: { row: Happened, rows: 3, box: (rows) => <ol className="history">{rows}</ol> },
  moment: { row: Moment, rows: 3, box: (rows) => <ol className="tl-lines">{rows}</ol> },
} satisfies Record<string, List>
export type OutlineOf = keyof typeof LISTS

/** What stands in a list's place while it is read: nothing for a moment, then its rows in outline. An empty list says so only
 *  once it was read. `label` is only heard; without one it is part of an outline that has it. */
export function Outlines({ of, label, rows, bare }: { of: OutlineOf; label?: string; rows?: number; /** Its rows alone: their heading, and what holds them, stand there already. */ bare?: boolean }) {
  const list: List = LISTS[of], Row = list.row
  const all = Array.from({ length: rows ?? list.rows }, (_, i) => <Row key={i} i={i} />)
  return (
    <div className="outlines" data-of={of} data-menu={list.menu && ''} data-long={list.long && !bare ? '' : undefined} {...(label ? { role: 'status', 'aria-label': label } : {})}>
      {label && <span className="visually-hidden">{label}</span>}
      {list.menu && <LoadingMark size={24} label="" />}
      <div className="outline-rows" aria-hidden="true">{list.box && !bare ? list.box(<>{all}</>) : all}</div>
    </div>
  )
}

/** The heading of a list in a panel, on its way. */
export const HeadUnread = () => <div aria-hidden="true"><Head of="Online 3" /></div>
