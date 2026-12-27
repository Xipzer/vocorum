// Kimaki's own log of one or more machines as one list, in Machines, or the log of one service on its page. What a machine keeps saying
// is one row that opens; a search steps through its hits and leaves the lines around them; lines he picks can be
// copied or handed to an agent. It follows the newest line until he scrolls up, and then keeps its place.

import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { AskButton, useAskAgent, type Ask } from './AskAgent.tsx'
import { useGrows } from './card-grows.ts'
import { copyText } from './clipboard.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { useFleet } from './fleet.ts'
import { Empty } from './Empty.tsx'
import { Icon } from './icons.tsx'
import { foldLines, mergeLogs, type LogRow, type SourcedLine } from './log-lines.ts'
import { selectLogs, type MachineLog } from './machine-log.ts'
import { awayState } from './computer-away.ts'
import { store, useMachineName, useStore } from './store.ts'
import { clockSeconds, hourCycle } from './text.ts'
import { handling } from './perf.ts'
import { Outline, Unread } from './LoadingRows.tsx'

const COLOURS = ['var(--step-read)', 'var(--step-agent)', 'var(--step-write)', 'var(--step-web)']
// Opened, a row shows this many of its newest lines.
const OPEN_LINES = 100
// Lines on their way: as long as these.
const UNREAD = ['Connected to the hub', 'Listening for messages in 12 channels', 'Run finished in 48 seconds', 'Next look in 5 minutes', 'A new thread was made for this routine', 'Run started']

const times = (row: LogRow) => (row.lines.length < 2 ? '' : `${row.range && `${row.range}, `}since ${clockSeconds(row.lines[0]!.at)}`)
const has = (text: string, words: string) => text.toLowerCase().includes(words)

function Marked({ text, words }: { text: string; words: string }) {
  if (!words) return text
  const low = text.toLowerCase(), parts = []
  let from = 0
  for (let at = low.indexOf(words); at >= 0; at = low.indexOf(words, from)) {
    parts.push(<Fragment key={at}>{text.slice(from, at)}<mark>{text.slice(at, at + words.length)}</mark></Fragment>)
    from = at + words.length
  }
  return <>{parts}{text.slice(from)}</>
}

type RowProps = { row: LogRow; name: string | null; colour: string | null; words: string; hit: boolean; picked: boolean; cursor: boolean; open: boolean; onOpen: (key: string) => void }
const Row = memo(function Row({ row, name, colour, words, hit, picked, cursor, open, onOpen }: RowProps) {
  const text = (line: SourcedLine) => <Marked text={line.text} words={words} />
  return (
    <div className={`log-row ${row.level}`} data-key={row.key} data-at={row.at} data-hit={hit || undefined} data-picked={picked || undefined} data-cursor={cursor || undefined} style={colour ? { borderLeftColor: colour } : undefined}>
      <span className="log-at num">{clockSeconds(row.at)}</span>
      {name && <span className="log-source">{name}</span>}
      <span className="log-text">
        {row.lines.length > 1 && <button type="button" className="db-repeat num" tabIndex={-1} aria-expanded={open} aria-label={`${row.lines.length} times. ${open ? 'Close' : 'Show each'}`} onClick={() => onOpen(row.key)}>×{row.lines.length}</button>}
        {text(row.lines.at(-1)!)}
        {row.lines.length > 1 && <small> {times(row)}</small>}
        {open && <span className="log-each">{row.lines.slice(-OPEN_LINES).map((l, i) => <span key={i}><span className="log-at num">{clockSeconds(l.at)}</span><span>{text(l)}</span></span>)}</span>}
      </span>
    </div>
  )
})

/** The machines read, each on or off, in the colour its lines carry. */
function Sources({ logs, colourOf }: { logs: MachineLog[]; colourOf: (machine: string) => string }) {
  const { machines } = useFleet()
  const machineName = useMachineName()
  const on = logs.map((l) => l.machine)
  // The last one off would leave nothing to read: it brings the others back.
  const press = (name: string) => selectLogs(!on.includes(name) ? [...on, name] : on.length > 1 ? on.filter((m) => m !== name) : machines.filter((m) => m.online !== false || m.name === name).map((m) => m.name))
  return (
    <div className="log-sources" role="group" aria-label="Machines">
      {machines.map((m) => (
        <button key={m.name} type="button" className="log-source-chip" aria-pressed={on.includes(m.name)} onClick={() => press(m.name)}>
          <i style={{ background: colourOf(m.name) }} />{machineName(m.name)}{m.online === false && <small>{awayState(m).toLowerCase()}</small>}
        </button>
      ))}
    </div>
  )
}

const AWAY = 24
/** `of`: one program's own log and not Kimaki's, with whose agents it is and what an agent is told of it. */
export function Logs({ logs, of }: { logs: MachineLog[]; of?: { threads: string[]; from: string; read: string } }) {
  const { machines } = useFleet()
  const machineName = useMachineName()
  const [query, setQuery] = useState('')
  const [problems, setProblems] = useState(false)
  const [at, setAt] = useState<string | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [cursor, setCursor] = useState<string | null>(null)
  // The newest line there was when he scrolled up: what came since is counted.
  const [away, setAway] = useState<number | null>(null)
  const asking = useAskAgent()
  const body = useRef<HTMLDivElement>(null)

  const all = useMemo(() => foldLines(mergeLogs(logs)), [logs])
  const rows = useMemo(() => (problems ? all.filter((r) => r.level !== 'info') : all), [all, problems])
  const words = query.trim().toLowerCase()
  const hits = useMemo(() => (words ? rows.filter((r) => r.lines.some((l) => has(l.text, words))) : []), [rows, words])
  // The one he stepped to, else the newest.
  const hitAt = at && hits.some((r) => r.key === at) ? hits.findIndex((r) => r.key === at) : hits.length - 1
  const hit = hits[hitAt]?.key ?? null
  const several = logs.length > 1
  const colourOf = (machine: string) => COLOURS[Math.max(0, machines.findIndex((m) => m.name === machine)) % COLOURS.length]!
  const bad = all.filter((r) => r.level !== 'info').length
  const newest = all.at(-1)?.at ?? 0
  const fresh = away === null ? 0 : rows.reduce((sum, r) => sum + (r.at > away ? r.lines.filter((l) => l.at > away).length : 0), 0)

  // Where the lines in view stand in the list, so that a new line, or one that moved down as it repeated, moves none of them.
  const held = useRef<Array<{ key: string; at: string; top: number }>>([])
  // Whether he is at the newest line, and where the list stood when it was last seen or put there.
  const end = useRef(true), stood = useRef(0)
  const look = useCallback(() => {
    const el = body.current
    if (!el) return
    // Short of its end where it stood before: the room for it changed, and he did not go up.
    end.current = el.scrollHeight - el.scrollTop - el.clientHeight < AWAY || (end.current && el.scrollTop === stood.current)
    stood.current = el.scrollTop
    const top = el.getBoundingClientRect().top, up = el.scrollTop, seen = []
    for (const row of el.querySelectorAll<HTMLElement>('.log-row[data-key]')) {
      const box = row.getBoundingClientRect()
      if (box.bottom <= top) continue
      if (box.top >= top + el.clientHeight) break
      seen.push({ key: row.dataset.key!, at: row.dataset.at!, top: box.top - top + up })
    }
    held.current = seen
  }, [])
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    if (end.current) el.scrollTop = el.scrollHeight
    else {
      const now = new Map([...el.querySelectorAll<HTMLElement>('.log-row[data-key]')].map((row) => [row.dataset.key!, row]))
      const same = held.current.find((h) => now.get(h.key)?.dataset.at === h.at)
      const by = same ? now.get(same.key)!.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - same.top : 0
      // Written, the same place too, it ends an iPhone's glide.
      if (Math.abs(by) >= 1) el.scrollTop += by
    }
    look()
  }, [rows, look])
  const scrolled = () => {
    look()
    setAway((was) => (end.current ? null : (was ?? newest)))
  }
  const toEnd = () => { const el = body.current; if (el) el.scrollTop = el.scrollHeight }
  const show = (key: string) => {
    const el = body.current, row = el?.querySelector<HTMLElement>(`.log-row[data-key="${CSS.escape(key)}"]`)
    if (!el || !row) return
    const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top
    if (top < 0 || top + row.offsetHeight > el.clientHeight) el.scrollTop += top - el.clientHeight / 2
  }
  // A search shows its hit; a new line on its own moves nothing.
  useLayoutEffect(() => { if (words && hit) show(hit) }, [words, at])
  const step = (by: number) => { if (hits.length) setAt(hits[(hitAt + by + hits.length) % hits.length]!.key) }

  const open = useCallback((key: string) => setOpened((was) => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next }), [])
  const last = useRef<string | null>(null)
  const pick = (key: string, range: boolean) => {
    const from = rows.findIndex((r) => r.key === last.current), to = rows.findIndex((r) => r.key === key)
    setPicked((was) => {
      const next = new Set(was)
      if (range && from >= 0) for (const r of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(r.key)
      else if (!next.delete(key)) next.add(key)
      return next
    })
    last.current = key
  }
  const clicked = (e: MouseEvent) => {
    if (!(e.target instanceof Element) || e.target.closest('button')) return
    // Words marked with the mouse are for copying, not a pick.
    if (!window.getSelection()?.isCollapsed) return
    const key = e.target.closest<HTMLElement>('.log-row')?.dataset.key
    if (key) { pick(key, e.shiftKey); setCursor(null) }
  }
  const keyed = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || !rows.length) return
    const i = rows.findIndex((r) => r.key === cursor)
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const next = rows[i < 0 ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowUp' ? -1 : 1)))]!
      if (e.shiftKey && cursor) { if (!picked.has(cursor)) pick(cursor, false); pick(next.key, true) }
      setCursor(next.key)
      show(next.key)
    } else if (e.key === ' ' && cursor) { e.preventDefault(); pick(cursor, e.shiftKey) }
    else if (e.key === 'Enter' && cursor && rows[i]!.lines.length > 1) { e.preventDefault(); open(cursor) }
  }
  // Escape first lets the lines go; the panel closes with the next one.
  const letGo = (e: KeyboardEvent) => { if (e.key === 'Escape' && picked.size) { e.stopPropagation(); setPicked(new Set()) } }
  const chosen = rows.filter((r) => picked.has(r.key))
  const inWords = (r: LogRow) => `${clockSeconds(r.at)} ${of ? '' : `${machineName(r.source)} `}${r.text}${r.lines.length > 1 ? ` (${r.lines.length} times, ${times(r)})` : ''}`
  const ask = (): Ask => {
    const from = [...new Set(chosen.map((r) => machineName(r.source)))]
    const kept = chosen.map(inWords)
    let left = 0
    while (kept.length > 1 && kept.join('\n').length > 3000) { kept.shift(); left++ }
    // A line that names one of his threads is about that thread's agent.
    const known = new Set(store.data.state?.threads.map((t) => t.id))
    const threads = [...new Set(chosen.toReversed().flatMap((r) => r.text.match(/\b\d{16,20}\b/g) ?? []).filter((id) => known.has(id)))]
    return { threads: of ? [...new Set([...of.threads, ...threads])] : threads, ...(of && { read: of.read }), text: `${of ? of.from : `From Kimaki's log on ${from.join(' and ')}`}:\n\`\`\`\n${left ? `(${left} more before these)\n` : ''}${kept.join('\n').slice(0, 3000).replaceAll('```', "'''")}\n\`\`\`\nFind out what is wrong and fix it.` }
  }
  // Machines with the same to say say it in one line.
  const quiet = [...new Set(logs.flatMap((l) => l.quiet ?? []))]
  const waiting = logs.every((l) => l.lines === null && !l.quiet)
  // No machine sent a line: the reason says it all, and there is nothing to search.
  // While one of them is still asked it stays as it was: its field would come for that moment only.
  const mute = useRef(false)
  if (!logs.some((l) => l.lines === null && !l.quiet) || all.length) mute.current = !all.length && logs.every((l) => l.quiet)
  const none = mute.current
  // Nor did any answer: as for any list that did not come, with a Retry for them all.
  const failed = none && logs.every((l) => l.retry)
  // Why one has no line comes under the machines and goes again: the lines below go along in one move. With it, or another
  // height of the window, the newest line stays the last one in view. Where the list is higher than it stood he went up,
  // and the scroll event that tells is still to come.
  const keep = useCallback(() => {
    const el = body.current
    if (!el || !end.current || el.scrollTop < Math.min(stood.current, el.scrollHeight - el.clientHeight) - 1) return
    el.scrollTop = el.scrollHeight
    stood.current = el.scrollTop
  }, [])
  const said = useGrows<HTMLDivElement>(keep)
  useLayoutEffect(() => {
    if (!body.current) return
    const seen = new ResizeObserver(keep)
    seen.observe(body.current)
    return () => seen.disconnect()
  }, [none])
  const where = [...new Set(chosen.map((r) => machineName(r.source)))]

  const unread = <Outline label="Loading the log">{UNREAD.map((of, i) => <div key={i} className="log-row"><span className="log-at num"><Unread of="12:41:07" /></span>{several && <span className="log-source"><Unread of="Studio" /></span>}<span className="log-text"><Unread of={of} /></span></div>)}</Outline>
  return (
    <div className="log" data-twelve={hourCycle().hour12} onKeyDown={letGo}>
      <div ref={said} className="log-said">
        {!of && machines.length > 1 && <Sources logs={logs} colourOf={colourOf} />}
        {!none && quiet.map((why) => <p key={why} className="db-quiet log-quiet">{several ? `${logs.filter((l) => l.quiet === why).map((l) => machineName(l.machine)).join(', ')}: ${why}` : why}</p>)}
      </div>
      {!none && <div className="log-tools">
        <label className="service-search">
          <Icon name="search" size={18} />
          <input dir="auto" value={query} placeholder="Find in the log" aria-label="Find in the log" spellCheck={false} onChange={(e) => { setQuery(e.target.value); setAt(null) }}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } else if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? 1 : -1) } }} />
          {words && <span className="log-found num" role="status">{hits.length ? `${hitAt + 1} of ${hits.length}` : 'Nothing'}</span>}
          {words && hits.length > 0 && <>
            <button type="button" className="icon-button" aria-label="Older" title="Older" onClick={() => step(-1)}><Icon name="arrowUp" /></button>
            <button type="button" className="icon-button" aria-label="Newer" title="Newer" onClick={() => step(1)}><Icon name="arrowDown" /></button>
          </>}
        </label>
        {(bad > 0 || problems) && <button type="button" className="service-filter" aria-pressed={problems} onClick={() => setProblems(!problems)}><b className="num">{bad}</b> {bad === 1 ? 'problem' : 'problems'}</button>}
      </div>}
      {none && !failed && <Empty icon="feed" title={quiet.length === 1 ? quiet[0]!.replace(/\.$/, '') : 'No logs now'}>{quiet.length > 1 && quiet.map((why) => <span key={why} className="log-why">{logs.filter((l) => l.quiet === why).map((l) => machineName(l.machine)).join(', ')}: {why}</span>)}</Empty>}
      {failed && <NotLoaded reads={() => { for (const l of logs) l.retry?.() }} meanwhile={<div className="log-frame"><div className="db-log-body" data-several={several || undefined}>{unread}</div></div>}>Couldn't load the log.</NotLoaded>}
      {!none && <div className="log-frame">
        <div ref={body} className="db-log-body" role="log" aria-live="off" aria-label="Lines" tabIndex={0} data-several={several || undefined} onScroll={handling('scroll', scrolled)} onClick={clicked} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }} onKeyDown={keyed}>
          {waiting && unread}
          {!waiting && !rows.length && <div className="db-quiet">{problems ? 'No problems in these lines.' : 'No lines.'}</div>}
          {rows.map((r) => (
            // With another machine in it, it is another list: its lines have a name in front of them, or none.
            <Row key={`${several} ${r.key}`} row={r} name={several ? machineName(r.source) : null} colour={several ? colourOf(r.source) : null} words={words} hit={r.key === hit} picked={picked.has(r.key)} cursor={r.key === cursor}
              open={opened.has(r.key) || Boolean(words && r.key === hit && !has(r.text, words))} onOpen={open} />
          ))}
        </div>
        {away !== null && <button type="button" className="button primary log-new" aria-label={fresh ? undefined : 'To the newest line'} onClick={toEnd}>{fresh > 0 && <span className="num">{fresh} new</span>}<Icon name="arrowDown" size={16} /></button>}
      </div>}
      {chosen.length > 0 && (
        <div className="log-picked">
          <span className="log-picked-words"><b className="num">{chosen.reduce((n, r) => n + r.lines.length, 0)} {chosen.length === 1 && chosen[0]!.lines.length === 1 ? 'line' : 'lines'}</b><small className="num">{!of && `${where.join(', ')}, `}{clockSeconds(chosen.at(-1)!.at)}</small></span>
          <button type="button" className="button" onClick={() => void copyText(chosen.map(inWords).join('\n'))}><Icon name="copy" size={16} /> Copy</button>
          <AskButton onAsk={(from) => asking.ask(ask(), from)} />
          <button type="button" className="icon-button" aria-label="Let go of these lines" title="Let go of these lines" onClick={() => setPicked(new Set())}><Icon name="close" /></button>
        </div>
      )}
      {asking.card}
    </div>
  )
}
