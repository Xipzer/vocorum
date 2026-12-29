// Help (#/x/help, #/x/help/<topic>): every feature by what a person wants, each with a moving picture and, where there is one, a
// walkthrough on the real app. Opened by him alone: nothing here comes by itself. All of it is in the app, so it needs no hub.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { GROUPS, groupOf, searchTopics, stepsOf, topicOf, type Device, type Found, type Group } from '../../../src/help/topics.ts'
import { ChannelsButton } from '../ChannelsButton.tsx'
import { Icon, type IconName } from '../icons.tsx'
import { goTo, leadsAway } from '../layers.ts'
import { SheetDismiss } from '../SheetDismiss.tsx'
import { PHONE, useDesktop, useMediaQuery } from '../viewport.ts'
import { filmOf, FilmPlayer, type Kind } from './Film.tsx'
import { startWalk, type Missing } from './Walk.tsx'
import { offered, useHelp } from './offers.ts'
import { walkOf } from './walks.ts'
import { Words } from './Words.tsx'

const HOME = '#/x/help'
const placeNow = () => decodeURIComponent(/^#\/x\/help\/([\w-]+)$/.exec(location.hash)?.[1] ?? '')
function usePlace() {
  const [place, setPlace] = useState(placeNow)
  useEffect(() => {
    const read = () => { if (location.hash.startsWith(HOME)) setPlace(placeNow()) }
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  return place
}
const to = (id: string) => goTo(id ? `${HOME}/${id}` : HOME)

export const goHelp = () => goTo(HOME)
export function HelpButton() {
  return <button className="icon-button help-button" title="Help" aria-label="Help" onClick={goHelp}><Icon name="help" /></button>
}

const Row = ({ t }: { t: Pick<Found, 'id' | 'title'> }) => (
  <button className="help-row" onClick={() => to(t.id)}><span>{t.title}</span></button>
)
const Sign = ({ g }: { g: Group }) => <Icon name={g.icon as IconName} size={20} className="help-sign" />

// The four that nobody meets by himself. Each stands still until it is pointed at.
const FIRST = ['queue', 'talk', 'pages', 'ask']
function Card({ id, kind }: { id: string; kind: Kind }) {
  const t = topicOf(id)!, film = filmOf(id, kind), [on, setOn] = useState(false)
  return (
    <button className="help-card" onClick={() => to(id)} onPointerEnter={(e) => e.pointerType === 'mouse' && setOn(true)} onPointerLeave={() => setOn(false)} onFocus={() => setOn(true)} onBlur={() => setOn(false)}>
      {film && <FilmPlayer film={film} playing={on} small />}
      <span className="help-card-foot"><span>{t.title}</span></span>
    </button>
  )
}

function Home({ device, phone, query, setQuery }: { device: Device; phone: boolean; query: string; setQuery: (query: string) => void }) {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => { if (device === 'computer') field.current?.focus({ preventScroll: true }) }, [device])
  const { groups, topics } = useHelp(), all = searchTopics(query, topics), absent = !all.length && searchTopics(query)[0], found = all.length || absent ? all : searchTopics(query, topics, true).slice(0, 5), asks = query.trim() !== ''
  return (
    <div className="help-home">
      <label className="help-search"><Icon name="search" size={18} />
        <input ref={field} type="search" dir="auto" value={query} placeholder="What do you want to do?" aria-label="Search in Help" onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) to(found[0].id); if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} />
      </label>
      {asks ? (
        <div className="help-found" role="list" aria-label="Found">
          {found.length === 0 && <p className="help-none" role="status">{absent ? `“${absent.title}”: this Vocorum does not have it.` : 'Nothing for that. Ask an agent in a chat: it knows Vocorum too.'}</p>}
          {found.map((t) => <button key={t.id} role="listitem" className="help-hit" onClick={() => to(t.id)}><Sign g={groupOf(t.group)} /><span><b>{t.title}</b><small>{t.says}</small></span></button>)}
        </div>
      ) : <>
        <div className="help-cards">{FIRST.filter((id) => topics.some((t) => t.id === id)).map((id) => <Card key={id} id={id} kind={device === 'computer' ? device : phone ? 'phone' : 'tablet'} />)}</div>
        {phone
          ? <div className="help-groups settings-phone-group">{groups.map((g) => <button key={g.id} className="settings-phone-row" data-icon={g.icon} onClick={() => to(g.id)}><Icon name={g.icon as IconName} size={26} /><span>{g.title}</span><Icon name="chevron" size={18} /></button>)}</div>
          : <div className="help-groups">{groups.map((g) => <section key={g.id}><h2><Sign g={g} />{g.title}</h2>{g.topics.map((t) => <Row key={t.id} t={t} />)}</section>)}</div>}
      </>}
    </div>
  )
}

function Topic({ t, device: own, phone }: { t: Found; device: Device; phone: boolean }) {
  // What a finger can do is shown with a finger, also on a computer.
  const device: Device = t.id === 'hold' ? 'touch' : own
  const [now, setNow] = useState(0), [picked, setPicked] = useState<number | null>(null), [missing, setMissing] = useState<Missing | null>(null)
  const film = filmOf(t.id, device === 'computer' ? device : phone || own === 'computer' ? 'phone' : 'tablet'), moves = film?.part('.mp4'), steps = stepsOf(t, device), g = groupOf(t.group), others = g.topics.filter((o) => o.id !== t.id && offered(o.id))
  const hear = useCallback((n: number) => setNow(n), [])
  return (
    <article className="help-topic">
      {film && <FilmPlayer film={film} playing step={picked} onStep={hear} />}
      <div className="help-words">
        <p className="help-name"><Icon name={t.icon as IconName} size={16} />{t.name}</p>
        <h1>{t.title}</h1>
        <p className="help-says">{t.says}</p>
        <ol className="help-steps">
          {steps.map((s, i) => <li key={i} aria-current={(moves && now === i) ? 'step' : undefined}>{moves ? <button onClick={() => setPicked(picked === i ? null : i)} aria-pressed={picked === i}><i>{i + 1}</i><span><Words of={s} /></span></button> : <div><i>{i + 1}</i><span><Words of={s} /></span></div>}</li>)}
        </ol>
        {t.needs && <p className="help-needs"><Icon name="info" size={16} />{t.needs}</p>}
        {missing && <p className="help-missing" role="status">{missing.say}</p>}
        {!offered(t.id) ? <p className="help-missing" role="status">This Vocorum does not have it.</p> : walkOf(t.id, own) && <button className="button success wide help-show" onClick={() => (missing ? missing.go() : setMissing(startWalk(t)))}>{missing?.label ?? 'Show me'}</button>}
      </div>
      <section className="help-more"><h2>{g.title}</h2><div>{others.map((o) => <Row key={o.id} t={o} />)}</div></section>
    </article>
  )
}

export function HelpPage({ onMenu }: { onMenu: () => void }) {
  const place = usePlace(), phone = useMediaQuery(PHONE), device: Device = useDesktop() ? 'computer' : 'touch'
  const topic = topicOf(place), group = topic ? groupOf(topic.group) : GROUPS.find((g) => g.id === place)
  const crumb = (label: ReactNode, id?: string) => id === undefined ? <span className="help-here">{label}</span> : <button className="help-crumb" onClick={() => to(id)}>{label}</button>
  // Back from what he found leads to his words.
  const [query, setQuery] = useState('')
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => { body.current!.scrollTop = 0 }, [place])
  return (
    <section className="chat overview help">
      {phone
        // A page off Settings, as Notifications is one: the same head, by the same rules.
        ? <header className="panel-head">
          <SheetDismiss mode="pushed" className="panel-back menu" label={topic || group ? 'Back' : 'Channels'} onClick={() => { if (topic || group) return to(topic && group && !query.trim() ? group.id : ''); leadsAway(); onMenu() }} />
          <div className="panel-title" role="heading" aria-level={2} dir="auto">{group ? group.title : 'Help'}</div>
        </header>
        : <header className="chat-header">
          <ChannelsButton onMenu={onMenu} />
          <div className="chat-titles"><span className="chat-title"><Icon name="help" size={20} className="title-icon" />
            {group ? <>{crumb('Help', '')}<Icon name="chevron" size={14} />{topic ? topic.title : group.title}</> : 'Help'}
          </span></div>
        </header>}
      <div ref={body} className="messages">
        {topic ? <Topic key={topic.id} t={topic} device={device} phone={phone} />
          : group ? <div className="help-home"><div className="help-groups one"><section>{group.topics.filter((t) => offered(t.id)).map((t) => <Row key={t.id} t={t} />)}</section></div></div>
          : <Home device={device} phone={phone} query={query} setQuery={setQuery} />}
      </div>
    </section>
  )
}
