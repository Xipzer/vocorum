// The pictures of all other topics. Each is one of four kinds: a chat, a menu on something in the list, a panel behind one of the
// signs, or a page of Settings; what it says stands here. Every word on a control is the control's own.

import type { ReactNode } from 'react'
import { Icon, type IconName } from '../icons.tsx'
import type { Device } from '../../../src/help/topics.ts'
import { Bar, Box, Btn, Dlg, Face, Field, Grow, Head, Row, Says, Sw, Tag, Val, Works } from './parts.tsx'
import type { Beat, Scene } from './Scene.tsx'


/** He writes, it answers. `sent`: the step at which it goes; `then`: what follows, each at its step. */
function chat({ head, before, ask, asks = 0, sent = 0, then, box, top }: { head?: [string, IconName]; before?: string; ask: string; asks?: number; sent?: number; then: Array<{ step: number; node: (last: boolean) => ReactNode; at?: string; press?: true; ms?: number }>; box?: (n: number) => ReactNode; top?: (n: number) => ReactNode }): Scene {
  const beats: Beat[] = [{ ms: 800, step: 0, at: 'box' }, { ms: 1900, step: asks, at: 'box', press: true }, { ms: 900, step: sent }, ...then.map((t) => ({ ms: t.ms ?? 2300, step: t.step, ...(t.at && { at: t.at }), ...(t.press && { press: true as const }) }))]
  return { beats, rest: beats.length - 1, Draw: ({ n, device }) => (
    <div className="hs-chat">
      {head && <Head title={head[0]} icon={head[1]} />}
      <div className="hs-list">
        {before && <Says bot>{before}</Says>}
        {top?.(n)}
        <Grow on={n >= 2}><Says>{ask}</Says></Grow>
        {then.map((t, i) => <Grow key={i} on={n >= 3 + i}>{t.node(n > 3 + i)}</Grow>)}
      </div>
      <div className="hs-foot">{box?.(n)}<Box text={ask} typed={n === 1} device={device} /></div>
    </div>
  ) }
}

const LIST: Array<[string, 0 | 1]> = [['website', 0], ['Open the shop', 1], ['Faster pictures', 1], ['newsletter', 0], ['Spring issue', 1]]
type Item = [IconName, string]
/** A press on something in the list, a row of its menu, and what that opens. */
function menu({ on, items, pick, then, beats, plus }: { on: number; items: Item[]; pick: number; then: (k: number, device: Device) => ReactNode; beats: Beat[]; plus?: boolean }): Scene {
  const lead: Beat[] = [{ ms: 900, step: 0, at: plus ? 'plus' : 'row' }, { ms: 600, step: 0, at: plus ? 'plus' : 'row', press: true }]
  const menuBeats: Beat[] = items.length ? [{ ms: 900, step: beats[0]!.step === 0 ? 0 : 1, at: 'pick' }, { ms: 600, step: beats[0]!.step === 0 ? 0 : 1, at: 'pick', press: true }] : []
  const all = [...lead, ...menuBeats, ...beats], L = lead.length + menuBeats.length
  return { beats: all, rest: items.length ? 2 : all.length - 1, Draw: ({ n, device }) => (
    <div className="hs-side">
      <div className="hs-names"><p data-at={device === 'touch' ? 'plus' : undefined}><span>Studio</span>{device === 'computer' && <i data-at="plus"><Icon name="plus" size={15} /></i>}</p>
        {LIST.map(([name, thread], i) => <div key={name} data-thread={thread || undefined} data-at={i === on ? 'row' : undefined} data-lit={(i === on && !plus && n >= 1) || undefined}>{!thread && <Icon name="hash" size={15} />}<span>{name}</span></div>)}</div>
      <div className="hs-rest" />
      {items.length > 0 && <div className="hs-menu" data-on={(n >= 1 && n < L) || undefined} style={{ '--row': on } as React.CSSProperties}>{items.map(([icon, label], i) => <div key={label} data-at={i === pick ? 'pick' : undefined} data-over={(i === pick && n >= 2) || undefined}><span>{label}</span><Icon name={icon} size={16} /></div>)}</div>}
      {then(n - L, device)}
    </div>
  ) }
}

const SIGNS: IconName[] = ['robot', 'server', 'inbox']
/** What lies behind the robot or the two bars. */
function panel({ sign, title, tabs, tab, body, beats, then }: { sign: 0 | 1; title: string; tabs: string[]; tab: number; body: (k: number) => ReactNode; beats: Beat[]; then?: (k: number, device: Device) => ReactNode }): Scene {
  const lead: Beat[] = [{ ms: 900, step: 0, at: 'sign' }, { ms: 600, step: 0, at: 'sign', press: true }, ...(tab ? [{ ms: 800, step: 0, at: 'tab' }, { ms: 500, step: 0, at: 'tab', press: true as const }] : [])]
  const L = lead.length
  return { beats: [...lead, ...beats], rest: L, Draw: ({ n, device }) => (
    <div className="hs-behind">
      <div className="hs-signs">{SIGNS.map((s, i) => <i key={s} data-at={i === sign ? 'sign' : undefined} data-on={(i === sign && n >= 1) || undefined}><Icon name={s} size={18} /></i>)}</div>
      <div className="hs-panel" data-on={n >= 1 || undefined}>
        <header><Icon name={SIGNS[sign]!} size={16} /><b>{title}</b></header>
        <nav>{tabs.map((t, i) => <span key={t} data-at={i === tab ? 'tab' : undefined} data-on={(n >= L - 1 || !tab ? i === tab : i === 0) || undefined}>{t}</span>)}</nav>
        <div className="hs-body" data-on={(n >= L - 1 || !tab) || undefined}>{body(n - L)}</div>
      </div>
      {then?.(n - L, device)}
    </div>
  ) }
}
const AGENTS = ['Today', 'Running', 'Waiting', 'Failed'], MACHINES = ['Stats', 'Services', 'Logs', 'Usage']

const PAGES: Item[] = [['user', 'My Account'], ['handset', 'Devices'], ['privacy', 'Privacy'], ['key', 'Secrets'], ['archive', 'Backup'], ['check', 'Setup and health'], ['palette', 'Appearance'], ['bell', 'Notifications']]
const SERVER: Item[] = [['info', 'Overview'], ['hash', 'Channels'], ['shield', 'Roles'], ['members', 'Members']]
/** A page of Settings. */
function settings({ page, of = PAGES, body, beats, then }: { page: string; of?: Item[]; body: (k: number) => ReactNode; beats: Beat[]; then?: (k: number, device: Device) => ReactNode }): Scene {
  const lead: Beat[] = [{ ms: 900, step: 0, at: 'page' }, { ms: 600, step: 0, at: 'page', press: true }]
  return { beats: [...lead, ...beats], rest: lead.length + beats.length - 1, Draw: ({ n, device }) => (
    <div className="hs-set" data-in={n >= 1 || undefined}>
      <nav>{of.map(([icon, label]) => <div key={label} data-at={label === page ? 'page' : undefined} data-lit={(label === page && n >= 1) || undefined}><Icon name={icon} size={16} /><span>{label}</span></div>)}</nav>
      <div className="hs-page-of" data-on={n >= 1 || undefined}><h4>{page}</h4>{body(n - 2)}</div>
      {then?.(n - 2, device)}
    </div>
  ) }
}

const THREAD: Item[] = [['eye', 'Mark As Read'], ['silent', 'Mute Thread'], ['model', 'Model'], ['forward', 'Give to My Agent…'], ['share', 'Share with…'], ['stop', 'Stop the Run']]
const CHANNEL: Item[] = [['eye', 'Mark As Read'], ['silent', 'Mute Channel'], ['threads', 'Manage Threads'], ['pencil', 'Edit Channel']]
const Waves = ({ short }: { short?: boolean }) => <i className="hs-waves" data-short={short || undefined}>{[3, 6, 9, 5, 8, 4, 7, 9, 6, 3, 5, 8, 4, 6].map((h, i) => <i key={i} style={{ height: `${h / 7}em` }} />)}</i>
const Note = ({ text, lit }: { text?: string; lit?: boolean }) => <div className="hs-says"><Face /><div><b>You</b><div className="hs-note" data-lit={lit || undefined}><Icon name="play" size={15} /><Waves /><small>0:06</small></div>{text && <p>{text}</p>}</div></div>
const Code = () => <svg className="hs-qr" viewBox="0 0 21 21" shapeRendering="crispEdges"><path d={[...Array(441)].map((_, i) => { const x = i % 21, y = (i / 21) | 0, corner = (a: number, b: number) => { const u = x - a, v = y - b; return u >= 0 && v >= 0 && u < 7 && v < 7 ? (Math.max(Math.abs(u - 3), Math.abs(v - 3)) !== 2 ? 1 : 0) : -1 }, c = [corner(0, 0), corner(14, 0), corner(0, 14)].find((q) => q >= 0); return (c ?? ((x * 7 + y * 13 + x * y * 3) % 5 < 2 ? 1 : 0)) ? `M${x} ${y}h1v1h-1z` : '' }).join('')} /></svg>

export const MORE: Record<string, Scene> = {
  'first-job': { beats: [{ ms: 900, step: 0, at: 'row' }, { ms: 700, step: 0, at: 'row', press: true }, { ms: 1900, step: 1, at: 'box' }, { ms: 1000, step: 2 }, { ms: 2800, step: 2 }], rest: 4, Draw: ({ n, device }) => (
    <div className="hs-side">
      <div className="hs-names"><p><span>Studio</span>{device === 'computer' && <i><Icon name="plus" size={15} /></i>}</p>{LIST.slice(0, 3).map(([name, thread], i) => <div key={name} data-thread={thread || undefined} data-at={i === 0 ? 'row' : undefined} data-lit={(i === 0 && n > 0 && n < 3) || undefined}>{!thread && <Icon name="hash" size={15} />}<span>{name}</span></div>)}
        <Grow on={n >= 3}><div data-thread data-lit><span>A faster start page</span></div></Grow></div>
      <div className="hs-rest"><div className="hs-chat"><Head title={n >= 3 ? 'A faster start page' : 'website'} icon={n >= 3 ? 'threadCrumb' : 'hash'} /><div className="hs-list"><Grow on={n >= 3}><Says>Make the start page faster</Says></Grow><Grow on={n >= 4}><Says bot>The pictures are the slow part. I make them smaller now.</Says></Grow></div><div className="hs-foot"><Box text="Make the start page faster" typed={n === 2} device={device} /></div></div></div>
    </div>
  ) },
  project: { ...menu({ on: 0, plus: true, items: [], pick: 0, beats: [{ ms: 1700, step: 1, at: 'name' }, { ms: 700, step: 1, at: 'make', press: true }, { ms: 2600, step: 2 }], then: (k, device) => <><Dlg title="Create Channel" on={k === 0 || k === 1} foot={<Btn go at="make">Create Channel</Btn>}><Field text="bakery" typed={k >= 0} at="name" hint="new-channel" /><small>Folder: ~/Projects/bakery on Studio</small></Dlg>
    <div className="hs-over" data-on={k >= 2 || undefined}><div className="hs-chat"><Head title="bakery" icon="hash" /><div className="hs-list" /><div className="hs-foot"><Box text="Build a site for a bakery" typed={k >= 2} device={device} /></div></div></div></> }) },
  files: chat({ before: 'The new page is up. How does it look?', ask: 'This button is cut off', asks: 1, sent: 2, top: (n) => <Grow on={n >= 2}><div className="hs-shot"><i /><i /></div></Grow>, box: (n) => <div className="hs-drop" data-on={n < 2 || undefined}><div className="hs-shot"><i /><i /></div></div>, then: [{ step: 2, node: () => <Says bot>I see it. The text is too long for it: fixed.</Says>, ms: 2800 }] }),
  'voice-note': { beats: [{ ms: 900, step: 0, at: 'mic' }, { ms: 600, step: 0, at: 'mic', press: true }, { ms: 2200, step: 1 }, { ms: 1300, step: 2, at: 'mic', press: true }, { ms: 2800, step: 2 }], rest: 4, Draw: ({ n }) => (
    <div className="hs-chat"><div className="hs-list"><Says bot>The draft is ready. What do you think?</Says><Grow on={n >= 3}><Note text={n >= 4 ? 'Shorter, please, and start with the price.' : undefined} /></Grow><Grow on={n >= 4}><Says bot>Shorter it is. The price comes first now.</Says></Grow></div>
      <div className="hs-foot"><div className="hs-box"><Icon name="attach" size={18} /><span>{n === 1 || n === 2 ? <Waves short /> : 'Message Studio'}</span><i className="hs-send" data-at="mic" data-on={n === 1 || n === 2 || undefined}><Icon name="mic" size={18} /></i></div></div></div>
  ) },
  model: menu({ on: 1, items: THREAD, pick: 2, beats: [{ ms: 1000, step: 2, at: 'b' }, { ms: 600, step: 2, at: 'b', press: true }, { ms: 2200, step: 2 }], then: (k) => <Dlg title="Model" on={k >= 0}><Row label="Opus" note="Thinks longest" end={k < 2 && <Icon name="check" size={16} />} /><Row label="Sonnet" note="Faster" at="b" lit={k >= 1} end={k >= 2 && <Icon name="check" size={16} />} /><Row label="GPT" note="Another company" /></Dlg> }),
  later: chat({ ask: 'Check all links every Monday at nine', then: [{ step: 1, node: () => <Says bot>Done. The first time is this Monday at 9:00.</Says> }, { step: 2, node: () => <div className="hs-card"><Icon name="calendar" size={16} /><b>Check all links</b><small>Mondays, 9:00</small><span>Cancel</span></div>, ms: 2800 }] }),
  commands: { beats: [{ ms: 900, step: 0, at: 'box', press: true }, { ms: 1800, step: 0, at: 'box' }, { ms: 1700, step: 1 }, { ms: 900, step: 2, at: 'cmd' }, { ms: 1200, step: 2, at: 'cmd', press: true }], rest: 1, Draw: ({ n, device }) => (
    <div className="hs-chat"><div className="hs-list"><Says bot>All links work again.</Says></div><div className="hs-foot">
      <div className="hs-cmds" data-on={n >= 1 || undefined}>{([['model', 'Change the model of this thread'], ['services', 'What runs on your computers'], ['theme', 'Change how the app looks'], ['invite', 'Invite a person']] as const).map(([c, what]) => (n < 2 || c === 'theme') && <Row key={c} label={`/${c}`} note={what} at={c === 'theme' ? 'cmd' : undefined} lit={c === 'theme' && n >= 3} />)}</div>
      <Box text={n >= 2 ? '/th' : '/'} typed={n >= 1} device={device} /></div></div>
  ) },
  stop: menu({ on: 1, items: THREAD, pick: 5, beats: [{ ms: 1300, step: 1 }, { ms: 1800, step: 2, at: 'box' }], then: (k, device) => <div className="hs-over" data-on={k >= 0 || undefined}><div className="hs-chat"><Head title="Open the shop" icon="threadCrumb" /><div className="hs-list"><Says bot>I rewrite all pages now.</Says><Grow on={k >= 0}><Tag icon="stop">Stopped</Tag></Grow></div><div className="hs-foot"><Box text="Only the first page" typed={k >= 1} device={device} /></div></div></div> }),
  watch: { beats: [{ ms: 1600, step: 0 }, { ms: 1000, step: 1, at: 'steps' }, { ms: 600, step: 1, at: 'steps', press: true }, { ms: 3000, step: 1 }], rest: 3, Draw: ({ n, device }) => (
    <div className="hs-chat"><Head title="Faster pictures" icon="threadCrumb" /><div className="hs-list"><Says>Make the start page faster</Says><Says bot>The pictures are the slow part.</Says>
      <div className="hs-steps"><div data-at="steps"><Icon name="chevron" size={14} />3 steps</div><Grow on={n >= 2}><p><b>read</b>start.html</p><p><b>shell</b>make pictures smaller</p><p><b>edit</b>start.html</p></Grow></div></div>
      <div className="hs-foot"><Works /><Box text="" typed={false} device={device} /></div></div>
  ) },
  jobs: { beats: [{ ms: 1300, step: 0 }, { ms: 1300, step: 0 }, { ms: 1300, step: 0 }, { ms: 1300, step: 0 }, { ms: 1000, step: 1, at: 'cancel' }, { ms: 1800, step: 1, at: 'cancel' }], rest: 2, Draw: ({ n, device }) => (
    <div className="hs-chat"><div className="hs-list"><Says>Download the whole archive</Says><Says bot>It is large. Here is how far it is.</Says>
      <div className="hs-card tall"><Icon name="download" size={16} /><b>The archive</b><small>{[12, 31, 48, 66, 79, 84][n]} of 120 GB</small><span data-at="cancel">Cancel</span><Bar of={[0.1, 0.26, 0.4, 0.55, 0.66, 0.7][n]!} /></div></div>
      <div className="hs-foot"><Box text="" typed={false} device={device} /></div></div>
  ) },
  today: panel({ sign: 0, title: 'Agents', tabs: AGENTS, tab: 0, beats: [{ ms: 1200, step: 1, at: 'one' }, { ms: 600, step: 1, at: 'one', press: true }, { ms: 1800, step: 1 }], body: (k) => <><Row dot="wait" label="Move the blog" note="Asks: keep the old links?" at="one" lit={k >= 1} /><Row dot="warn" label="Spring issue" note="Failed: no space left" /><Row dot="ok" label="Open the shop" note="Works on the cart" /><Row dot="ok" label="Faster pictures" note="Done: twice as fast" /></> }),
  answer: panel({ sign: 0, title: 'Agents', tabs: AGENTS, tab: 2, beats: [{ ms: 1300, step: 1, at: 'yes' }, { ms: 600, step: 1, at: 'yes', press: true }, { ms: 2400, step: 1 }], body: (k) => <><div className="hs-ask"><b>Move the blog</b><p>Keep the old links?</p><div><Btn at="yes" on={k >= 1}>Yes, keep them</Btn><Btn>No</Btn></div></div><div className="hs-ask"><b>Spring issue</b><p>Which picture goes on top?</p><div><Btn>The garden</Btn><Btn>The market</Btn></div></div></> }),
  give: menu({ on: 1, items: THREAD, pick: 3, beats: [{ ms: 800, step: 1, at: 'who' }, { ms: 600, step: 1, at: 'who', press: true }, { ms: 1900, step: 2, at: 'say' }, { ms: 1500, step: 2, at: 'send', press: true }], then: (k) => <Dlg title="Give to My Agent" on={k >= 0} foot={<Btn at="send" on={k >= 3}>{k >= 3 ? 'Sent' : 'Send'}</Btn>}><Row face="S" label="Studio" note="Faster pictures" at="who" lit={k >= 1} /><Row face="L" label="Laptop" note="Spring issue" /><Field text="Is this shop safe to open?" typed={k >= 2} at="say" hint="What should it do?" /></Dlg> }),
  briefing: chat({ ask: 'Give me a briefing', then: [{ step: 1, node: (last) => <div className="hs-brief"><b>Today</b><Row dot="ok" label="The shop is open" /><div className="hs-ask"><p>Free shipping over fifty?</p><div><Btn on={last}>Yes</Btn><Btn>Not yet</Btn></div></div></div>, ms: 2400 }, { step: 1, node: () => <div className="hs-ask"><p>Move the blog tonight?</p><div><Btn on>Tonight</Btn><Btn>Later</Btn></div></div>, ms: 1700 }, { step: 2, node: () => <div className="hs-end"><Btn go at="all">Send</Btn></div>, at: 'all', press: true, ms: 2200 }] }),
  bulk: menu({ on: 0, items: CHANNEL, pick: 2, beats: [{ ms: 1600, step: 1, at: 'view' }, { ms: 900, step: 2, at: 'go' }, { ms: 600, step: 2, at: 'go', press: true }, { ms: 2200, step: 2 }], then: (k) => <Dlg title="Manage Threads" on={k >= 0} foot={<><Btn>Message…</Btn><Btn go at="go">{k >= 3 ? 'All go on' : 'Continue 3'}</Btn></>}><div className="hs-pills"><i data-on data-at="view">Stopped on an error</i><i>Quiet for a week</i></div>{['Open the shop', 'Faster pictures', 'Spring issue'].map((t) => <Row key={t} label={t} dot={k >= 3 ? 'ok' : 'warn'} end={<Icon name="check" size={16} />} />)}</Dlg> }),
  'talk-away': { beats: [{ ms: 1000, step: 0, at: 'small' }, { ms: 600, step: 0, at: 'small', press: true }, { ms: 1100, step: 1, at: 'ball' }, { ms: 1400, step: 1, at: 'spot', press: true }, { ms: 2200, step: 2, at: 'spot', press: true }], rest: 3, Draw: ({ n, device }) => (
    <div className="hs-chat"><Head title="Open the shop" icon="threadCrumb" /><div className="hs-list"><Says bot>The cart takes cards now.</Says><Says bot>Next are the letters to the buyers.</Says></div><div className="hs-foot"><Box text="" typed={false} device={device} /></div>
      <div className="hs-call" data-on={n < 2 || undefined}><i data-at="small"><Icon name="chevron" size={18} /></i><div className="hs-voice"><i /><i /><i /><Face bot /><i /><i /><i /></div><small>Speaking</small></div>
      <i className="hs-spot" data-at="spot" /><div className="hs-ball" data-at="ball" data-on={n >= 2 || undefined} data-away={n >= 3 || undefined} data-open={n >= 4 || undefined}><Face bot /><span><Icon name="mic" size={15} /><Icon name="speaker" size={15} /><Icon name="hangup" size={15} /></span></div></div>
  ) },
  speed: { beats: [{ ms: 1500, step: 0, at: 'speed' }, { ms: 1300, step: 0, at: 'speed', press: true }, { ms: 1500, step: 0, at: 'speed', press: true }, { ms: 1500, step: 0 }], rest: 1, Draw: ({ n }) => (
    <div className="hs-chat"><div className="hs-call" data-on><div className="hs-voice" data-fast={n || undefined}><i /><i /><i /><Face bot /><i /><i /><i /></div><small>Speaking</small><div className="hs-keys"><em><Icon name="mic" size={18} /></em><em data-at="speed" data-lit={n > 0 || undefined}>{['1x', '1.25x', '1.5x', '1.5x'][n]}</em><em><Icon name="hangup" size={18} /></em></div></div></div>
  ) },
  'on-this-computer': { beats: [{ ms: 1700, step: 0 }, { ms: 900, step: 1, at: 'here' }, { ms: 700, step: 1, at: 'here', press: true }, { ms: 3000, step: 1 }], rest: 1, Draw: ({ n, device }) => (
    <div className="hs-chat"><div className="hs-list"><Says bot>Which picture goes on top?</Says><Note text={n >= 3 ? 'The one with the garden.' : undefined} /><Grow on={n < 3}><div className="hs-under"><Btn at="here" go>Do it on this computer</Btn></div></Grow><Grow on={n >= 3}><Says bot>The garden is on top now.</Says></Grow></div><div className="hs-foot"><Box text="" typed={false} device={device} /></div></div>
  ) },
  'add-computer': panel({ sign: 1, title: 'Machines', tabs: MACHINES, tab: 0, body: () => <><Row face="S" dot="ok" label="Studio" note="2 agents work" /><div className="hs-under left"><Btn at="add">+ Add a computer</Btn></div></>, beats: [{ ms: 900, step: 0, at: 'add' }, { ms: 600, step: 0, at: 'add', press: true }, { ms: 2300, step: 1, at: 'copy', press: true }, { ms: 2300, step: 2 }, { ms: 2200, step: 2 }], then: (k) => <Dlg title="Add a computer" on={k >= 2}><small>1. In a terminal on the other computer</small><div className="hs-line"><code>npx vocorum join …</code><Btn at="copy" on={k >= 2}>{k >= 2 ? 'Copied' : 'Copy'}</Btn></div><small>2. Type this code there</small><div className="hs-code">482 915</div><Grow on={k >= 4}><Row face="L" dot="ok" label="Laptop" note="Joined" /></Grow></Dlg> }),
  plan: panel({ sign: 1, title: 'Machines', tabs: MACHINES, tab: 3, beats: [{ ms: 2200, step: 0 }, { ms: 1000, step: 1, at: 'acc' }, { ms: 2000, step: 1, at: 'acc', press: true }], body: (k) => <><Row face="C" label="Claude" note="you@example.com" at="acc" lit={k >= 2} end={k >= 2 && <Btn>Remove</Btn>} /><div className="hs-lims"><small>5 hours</small><Bar of={0.38} /><small>anew 14:00</small><small>Week</small><Bar of={0.71} /><small>anew Friday</small></div><Row face="G" label="ChatGPT" note="you@example.com" /><div className="hs-lims"><small>Week</small><Bar of={0.12} /><small>anew Sunday</small></div></> }),
  load: panel({ sign: 1, title: 'Machines', tabs: MACHINES, tab: 0, beats: [{ ms: 2800, step: 0 }, { ms: 1200, step: 1 }], body: (k) => <>{([['S', 'Studio', [0.62, 0.48, 0.71]], ['L', 'Laptop', [0.08, 0.35, 0.9]]] as const).map(([f, name, of]) => <div key={name}><Row face={f} dot="ok" label={name} note={name === 'Studio' ? '2 agents work' : 'Idle'} /><div className="hs-lims two">{['Processor', 'Memory', 'Disk'].map((w, i) => <span key={w}><small>{w}</small><Bar of={k < 0 ? 0 : of[i]!} /></span>)}</div></div>)}</> }),
  services: panel({ sign: 1, title: 'Machines', tabs: MACHINES, tab: 1, beats: [{ ms: 900, step: 1, at: 'sv' }, { ms: 900, step: 1, at: 'sv', press: true }, { ms: 900, step: 2, at: 're' }, { ms: 600, step: 2, at: 're', press: true }, { ms: 2400, step: 2 }], body: (k) => <><Row dot={k >= 4 ? 'ok' : 'warn'} label="shop-server" note={k >= 4 ? 'Runs, since now' : 'Crashed 4 minutes ago'} at="sv" lit={k >= 1} /><Grow on={k >= 1}><div className="hs-log"><code>port 8080 is taken</code></div><div className="hs-under left"><Btn at="re" on={k >= 3}>Restart</Btn><Btn>Stop</Btn><Btn>Log</Btn></div></Grow><Row dot="ok" label="nightly-backup" note="Runs at 3:00" /><Row dot="ok" label="blog-preview" note="Runs for 6 days" /></> }),
  terminal: panel({ sign: 1, title: 'Machines', tabs: MACHINES, tab: 0, beats: [{ ms: 900, step: 0, at: 'term' }, { ms: 700, step: 0, at: 'term', press: true }, { ms: 1300, step: 1, at: 'open' }, { ms: 700, step: 2, at: 'open', press: true }, { ms: 3000, step: 2 }], body: () => <><Row face="S" dot="ok" label="Studio" note="2 agents work" end={<i className="hs-icon" data-at="term"><Icon name="terminal" size={17} /></i>} /><Row face="L" dot="ok" label="Laptop" note="Idle" end={<i className="hs-icon"><Icon name="terminal" size={17} /></i>} /></>, then: (k) => <><Dlg title="Terminal on Studio" on={k === 2 || k === 3} foot={<Btn go at="open">Open</Btn>}><Row icon="passcode" label="Your passkey" note="Confirmed" end={<Icon name="check" size={16} />} /></Dlg><div className="hs-term" data-on={k >= 4 || undefined}><p><b>studio ~ $</b> uptime</p><p>up 12 days, 2 users</p><p><b>studio ~ $</b> <i /></p></div></> }),
  'add-phone': settings({ page: 'Devices', beats: [{ ms: 900, step: 1, at: 'add' }, { ms: 600, step: 1, at: 'add', press: true }, { ms: 2200, step: 2 }, { ms: 2400, step: 2 }], body: (k) => <><Row icon="monitor" label="Studio" note="This device" /><Grow on={k >= 3}><Row icon="handset" label="iPhone" note="Added now" /></Grow><div className="hs-under left"><Btn at="add" on={k >= 1}>Add a device</Btn></div></>, then: (k) => <Dlg title="Add a device" on={k === 2}><Code /></Dlg> }),
  alerts: settings({ page: 'Notifications', beats: [{ ms: 900, step: 1, at: 'sw' }, { ms: 900, step: 1, at: 'sw', press: true }, { ms: 3000, step: 1 }], body: (k) => <><small>This device</small><Row label="Push notifications" end={<Sw on={k >= 1} />} /></>, then: (k) => <div className="hs-toast" data-on={k >= 2 || undefined}><Face bot /><span><b>Move the blog</b><small>Keep the old links?</small></span></div> }),
  hold: { beats: [{ ms: 900, step: 0, at: 'msg' }, { ms: 700, step: 0, at: 'msg', press: true }, { ms: 1900, step: 0 }, { ms: 700, step: 1, at: 'msg', press: true }, { ms: 1100, step: 1, at: 'left', press: true }, { ms: 1500, step: 1 }, { ms: 1900, step: 2, at: 'send', press: true }], rest: 2, Draw: ({ n }) => (
    <div className="hs-chat"><div className="hs-list"><Says>Is the shop ready?</Says><i className="hs-left" data-at="left" /><div className="hs-swipe" data-on={n === 4 || undefined}><Says bot at="msg">Nearly. The cart still needs your word.</Says></div></div>
      <div className="hs-foot"><Grow on={n >= 5}><small className="hs-re">Replying to <b>Studio</b></small></Grow><Box text="Free over fifty" typed={n >= 5} device="touch" /></div>
      <div className="hs-menu sheet" data-on={n === 2 || undefined}>{([['reply', 'Reply'], ['copy', 'Copy Text'], ['forward', 'Forward'], ['pin', 'Pin Message']] as Item[]).map(([icon, label]) => <div key={label}><span>{label}</span><Icon name={icon} size={16} /></div>)}</div>
      <div className="hs-hold" data-on={n === 6 || undefined}><div><span><b>Queue</b></span><Icon name="queue" size={18} /></div><div><span><b>Interrupt</b></span><Icon name="bolt" size={18} /></div></div></div>
  ) },
  quiet: menu({ on: 1, items: THREAD, pick: 1, beats: [{ ms: 1000, step: 1, at: 'b' }, { ms: 600, step: 1, at: 'b', press: true }, { ms: 2000, step: 1 }], then: (k) => <Dlg title="Mute Thread" on={k >= 0}>{['For 1 Hour', 'For 8 Hours', 'For 24 Hours', 'Until I turn it back on'].map((t, i) => <Row key={t} label={t} at={i === 1 ? 'b' : undefined} lit={i === 1 && k >= 1} end={i === 1 && k >= 1 && <Icon name="check" size={16} />} />)}</Dlg> }),
  secrets: settings({ page: 'Secrets', beats: [{ ms: 1300, step: 1, at: 'name' }, { ms: 1500, step: 1, at: 'value' }, { ms: 900, step: 1, at: 'add', press: true }, { ms: 2800, step: 2 }], body: (k) => <><small>Add a secret</small><Field text="SHOP_KEY" typed={k >= 0} at="name" hint="NAME" /><Field text="abcdefghijklmn" secret typed={k >= 1} at="value" hint="Value" /><div className="hs-under left"><Btn go at="add">Add</Btn></div><Grow on={k >= 2}><Row icon="key" label="SHOP_KEY" note="Agents on Studio may use it" /></Grow></>, then: (k) => <div className="hs-toast wide" data-on={k >= 3 || undefined}><Face /><span><b>You</b><small>Use SHOP_KEY for the shop</small></span></div> }),
  backup: settings({ page: 'Backup', beats: [{ ms: 900, step: 1, at: 'way' }, { ms: 700, step: 1, at: 'way', press: true }, { ms: 900, step: 1, at: 'use', press: true }, { ms: 2800, step: 2 }], body: (k) => <><Row label="On the hub’s computer" end={<i className="hs-radio" data-on={k < 1 || undefined} />} /><Row label="Also in a folder I choose" at="way" end={<i className="hs-radio" data-on={k >= 1 || undefined} />} /><Grow on={k >= 1}><Row icon="folder" label="Dropbox" note={k >= 3 ? 'Last backup: now' : 'On Studio'} end={k >= 3 ? <Icon name="check" size={16} /> : <Btn at="use">Use</Btn>} /></Grow><Grow on={k >= 3}><Row icon="key" label="Your key" note="Without it nobody can read the copy" end={<Btn>Copy</Btn>} /></Grow></> }),
  'lost-phone': settings({ page: 'Devices', beats: [{ ms: 900, step: 1, at: 'ph' }, { ms: 600, step: 1, at: 'ph', press: true }, { ms: 1000, step: 1, at: 'out', press: true }, { ms: 2300, step: 1 }], body: (k) => <><Row icon="monitor" label="Studio" note="This device" /><Grow on={k < 3}><Row icon="handset" label="iPhone" note="Last seen yesterday" at="ph" lit={k >= 1} end={k >= 1 && <Btn at="out">Log Out</Btn>} /></Grow><Row icon="tablet" label="iPad" note="Last seen an hour ago" /></> }),
  lock: settings({ page: 'Privacy', beats: [{ ms: 1000, step: 1, at: 'lk' }, { ms: 1000, step: 1, at: 'lk', press: true }, { ms: 2600, step: 1 }], body: (k) => <><Row label="Show my status" end={<Sw on at="none" />} /><Row label="Lock Vocorum" note="Asks for Face ID when you come back" at="lk" lit={k === 1} end={<Val>{k >= 2 ? 'When I leave' : 'Off'}</Val>} /></>, then: (k) => <Dlg title="Lock Vocorum" on={k === 1}>{['Off', 'When I leave', 'After 5 minutes', 'After 1 hour'].map((t) => <Row key={t} label={t} lit={t === 'When I leave'} />)}</Dlg> }),
  invite: settings({ of: SERVER, page: 'Members', beats: [{ ms: 900, step: 1, at: 'inv' }, { ms: 600, step: 1, at: 'inv', press: true }, { ms: 1900, step: 2, at: 'copy', press: true }, { ms: 2300, step: 2 }], body: (k) => <><Row face="Y" label="You" note="Owner" /><Grow on={k >= 3}><Row face="R" label="Robin" note="Joined now" /></Grow><div className="hs-under left"><Btn go at="inv">Invite</Btn></div></>, then: (k) => <Dlg title="Invite a person" on={k === 2}><div className="hs-line"><code>vocorum.example.com/i/…</code><Btn at="copy" on={k >= 2}>Copied</Btn></div></Dlg> }),
  share: menu({ on: 1, items: THREAD, pick: 4, beats: [{ ms: 1100, step: 2, at: 'who' }, { ms: 600, step: 2, at: 'who', press: true }, { ms: 1000, step: 2, at: 'go', press: true }, { ms: 2200, step: 2 }], then: (k) => <Dlg title="Share with…" on={k >= 0} foot={<Btn go at="go">{k >= 3 ? 'Shared' : 'Share'}</Btn>}><Row face="R" label="Robin" at="who" lit={k >= 1} end={<i className="hs-radio" data-on={k >= 1 || undefined} />} /><Row face="+" label="Someone new" end={<i className="hs-radio" />} /><Row label="From when" end={<Val>From the start</Val>} /></Dlg> }),
  'friend-agents': { beats: [{ ms: 900, step: 0, at: 'ag' }, { ms: 700, step: 0, at: 'ag', press: true }, { ms: 1000, step: 1, at: 'lv' }, { ms: 900, step: 1, at: 'lv', press: true }, { ms: 900, step: 2, at: 'fo', press: true }, { ms: 2300, step: 2 }], rest: 5, Draw: ({ n }) => (
    <div className="hs-behind"><div className="hs-who"><i className="hs-mini big">R</i><b>Robin</b><small>Friend</small><div><Btn>Message</Btn><Btn at="ag">Agents: {n >= 3 ? 'Normal' : 'Off'}</Btn></div></div>
      <Dlg title="Robin’s agents" on={n >= 2} foot={<Btn at="fo">Add a folder</Btn>}>{['Off', 'Normal', 'Trusted'].map((t) => <Row key={t} label={t} at={t === 'Normal' ? 'lv' : undefined} end={<i className="hs-radio" data-on={(n >= 3 ? t === 'Normal' : t === 'Off') || undefined} />} />)}<Grow on={n >= 5}><Row icon="folder" label="website" note="They may use it" /></Grow></Dlg></div>
  ) },
  docked: { beats: [{ ms: 900, step: 0, at: 'plus' }, { ms: 700, step: 0, at: 'plus', press: true }, { ms: 1000, step: 1, at: 'mk' }, { ms: 1600, step: 1, at: 'mk', press: true }, { ms: 2000, step: 2 }, { ms: 2600, step: 2 }], rest: 5, Draw: ({ n, device }) => (
    <div className="hs-side"><div className="hs-names"><p><span>Direct Messages</span></p><div><i className="hs-mini">R</i><span>Robin</span></div><p><span>Docked chats</span><i data-at="plus"><Icon name="plus" size={15} /></i></p><Grow on={n >= 4}><div data-lit><Icon name="privacy" size={15} /><span>Robin</span></div></Grow></div><div className="hs-rest" />
      <div className="hs-over" data-on={n >= 5 || undefined}><div className="hs-chat"><Head title="Robin" icon="privacy" /><div className="hs-list"><Says name="Robin">Only we two read this.</Says></div><div className="hs-foot"><Box to="Robin" text="" typed={false} device={device} /></div></div></div>
      <Dlg title="Invite Someone" on={n === 2 || n === 3} foot={<Btn go at="mk">{n === 3 ? 'Link copied' : 'Make a link'}</Btn>}><small>Send it to one person. It works once.</small></Dlg><Dlg title="Compare the code" on={n === 4} foot={<Btn go>They match</Btn>}><div className="hs-code">27 04 91</div></Dlg></div>
  ) },
  move: settings({ page: 'Setup and health', beats: [{ ms: 900, step: 0, at: 'mv' }, { ms: 700, step: 0, at: 'mv', press: true }, { ms: 1300, step: 1 }, { ms: 900, step: 2, at: 'br', press: true }, { ms: 1100, step: 2 }, { ms: 2400, step: 2 }], body: () => <><Row icon="check" label="The hub runs" /><Row icon="download" label="Move from Discord" end={<Btn at="mv">Move</Btn>} /></>, then: (k) => <Dlg title="Move from Discord" on={k >= 2} foot={<Btn go at="br">{k >= 5 ? 'All here' : k >= 3 ? 'Bringing it over' : 'Bring it over'}</Btn>}><Row face="G" label="Garden club" note={k >= 5 ? '12 channels, 8,410 messages' : '12 channels'} end={k >= 5 && <Icon name="check" size={16} />} />{k >= 3 && k < 5 && <Bar of={k === 3 ? 0.3 : 0.8} />}</Dlg> }),
  both: settings({ of: SERVER, page: 'Overview', beats: [{ ms: 900, step: 1, at: 'sw' }, { ms: 900, step: 1, at: 'sw', press: true }, { ms: 2800, step: 1 }], body: (k) => <><Row label="Server Name" end={<Val>Garden club</Val>} /><Row label="Copy conversations to Discord" end={<Sw on={k >= 1} />} /><Grow on={k >= 2}><div className="hs-two"><span><small>Here</small>See you Sunday</span><Icon name="join" size={16} /><span><small>Discord</small>See you Sunday</span></div></Grow></> }),
  leave: chat({ ask: 'Export all my messages', then: [{ step: 1, node: () => <Says bot>All of them are in one folder now.</Says> }, { step: 1, node: () => <div className="hs-card"><Icon name="folder" size={16} /><b>vocorum-export</b><small>214 files</small></div>, ms: 2800 }] }),
  jump: { beats: [{ ms: 900, step: 0 }, { ms: 1500, step: 1 }, { ms: 1700, step: 1 }, { ms: 2400, step: 2 }], rest: 2, Draw: ({ n, device }) => (
    <div className="hs-chat"><Head title={n >= 3 ? 'Open the shop' : 'newsletter'} icon={n >= 3 ? 'threadCrumb' : 'hash'} /><div className="hs-list">{n >= 3 ? <Says bot>The shop is open.</Says> : <Says bot>The spring issue is out.</Says>}</div><div className="hs-foot"><Box text="" typed={false} device={device} /></div>
      <Dlg title="" on={n < 3}><Field text="shop" typed={n >= 1} hint="Where would you like to go?" />{(n >= 2 ? ['Open the shop', 'shop-pictures'] : ['newsletter', 'Spring issue', 'website']).map((t, i) => <Row key={t} icon={/[A-Z]/.test(t) ? 'threadCrumb' : 'hash'} label={t} lit={i === 0} />)}</Dlg></div>
  ) },
  find: { beats: [{ ms: 900, step: 0, at: 'find' }, { ms: 600, step: 0, at: 'find', press: true }, { ms: 2200, step: 1 }, { ms: 900, step: 2, at: 'from', press: true }, { ms: 2400, step: 2 }], rest: 4, Draw: ({ n }) => (
    <div className="hs-chat"><Head title="website" icon="hash" end={<i data-at="find"><Icon name="search" size={17} /></i>} /><div className="hs-look" data-on={n >= 1 || undefined}><Field text="shipping" typed={n >= 2} hint="Search" /><div className="hs-pills"><i data-at="from" data-on={n >= 3 || undefined}>From: Studio</i><i>Files</i><i>This week</i></div>
      <Grow on={n >= 2}><Says bot>Free <mark>shipping</mark> starts at fifty now.</Says></Grow><Grow on={n === 2 || n === 3}><Says>What does <mark>shipping</mark> cost?</Says></Grow><Grow on={n >= 2}><Says bot>The letters name the day of <mark>shipping</mark>.</Says></Grow></div></div>
  ) },
  look: settings({ page: 'Appearance', beats: [{ ms: 1000, step: 1, at: 't1' }, { ms: 1600, step: 1, at: 't1', press: true }, { ms: 1000, step: 1, at: 't2', press: true }, { ms: 2200, step: 1 }], body: (k) => <><small>Theme</small><div className="hs-themes">{['Dark', 'Light', 'Ash', 'Onyx'].map((t, i) => <span key={t} data-theme-of={t} data-at={i === 1 ? 't1' : i === 3 ? 't2' : undefined} data-on={(k < 1 ? i === 0 : k < 2 ? i === 1 : i === 3) || undefined}><i /><small>{t}</small></span>)}</div><Row label="Accent colour" end={<Val>Blue</Val>} /></> }),
  keys: { beats: [{ ms: 1400, step: 0 }, { ms: 3200, step: 0 }], rest: 1, Draw: ({ n }) => (
    <div className="hs-chat"><Head title="website" icon="hash" /><div className="hs-list" /><Dlg title="Keyboard Shortcuts" on={n >= 1}>{([['Jump to any chat', 'Ctrl K'], ['Search', 'Ctrl F'], ['Queue a message', 'Alt Enter'], ['Every key', 'Ctrl /']] as const).map(([t, key]) => <Row key={t} label={t} end={<span className="hs-kbd">{key.split(' ').map((one) => <kbd key={one}>{one}</kbd>)}</span>} />)}</Dlg></div>
  ) },
}
