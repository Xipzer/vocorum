// Draws the typed blocks of a Workspace Board with Vocorum's own components. Blocks are data
// validated by src/board-blocks.ts; text goes through React escaping or the chat's inline
// Markdown, media only from this thread's attachments, and charts are drawn from numbers.
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Attachment } from './api.ts'
import { ACTION_FAILED_MS, type AskState, type Block, type Cell, type FileItem, type RequestItem, type StepItem, type StepState } from '../../src/board-blocks.ts'
import { NEWEST_ONLY } from '../../src/briefing.ts'
import { highlight } from './highlight.tsx'
import { Icon } from './icons.tsx'
import { inline, type MarkdownContext } from './markdown.tsx'
import { pressOnce, strayPress } from './own-press.ts'
import { clock as clockTime } from './text.ts'

export type BlockContext = {
  md: MarkdownContext
  // The thread attachment a block names, as the hub resolved it (the agent's own newest file of
  // that name); the board never names a URL for media.
  file: (name: string) => Attachment | undefined
  // Show a changed file's diff when the board has one.
  showDiff: (path: string) => void
  // Choose an option of an actions block (latest version only). Absent on older versions.
  choose?: (block: string, option: string) => Promise<void>
  // Show the newest version, from an earlier one whose choices cannot answer.
  openNewest?: () => void
  // Who chose what on this version, by actions block id.
  choices: Record<string, { option: string; user_id: string; at: string }>
  // Choices sent and not acknowledged yet, or not in time, by actions block id.
  pending?: Record<string, { option: string; user_id: string; at: string; state: 'waiting' | 'failed' }>
  // Show one of this thread's messages in the chat (a request's own message).
  openMessage?: (messageId: string) => void
  // Whether a message a block names is a message of this thread (the hub's list): only those link.
  isThreadMessage?: (messageId: string) => boolean
}

const STATE_LABEL: Record<StepState, string> = { pending: 'Pending', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped' }
export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`
}
const diffId = (path: string) => `board-diff-${path.replace(/[^A-Za-z0-9]+/g, '-')}`
const md = (text: string | undefined, ctx: BlockContext) => (text === undefined ? null : inline(text, ctx.md))

// One clock per board ticks every running step once a second.
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [on])
  return now
}

// Said of a named file the agent has not attached to the thread (another author's file of that
// name does not count).
const missing = (name: string) => `The agent has not attached ${name} to this thread`

function FileLink({ name, ctx, children }: { name: string; ctx: BlockContext; children: ReactNode }) {
  const a = ctx.file(name)
  return a ? <a className="bb-file-link" href={a.url} target="_blank" rel="noopener noreferrer" download={a.filename}><Icon name="attach" size={14} />{children}</a> : <span className="ws-meta">{missing(name)}</span>
}

// A picture from the thread's attachments, or a note in its place.
function Shot({ name, alt, ctx }: { name: string; alt: string; ctx: BlockContext }) {
  const a = ctx.file(name)
  return a ? <img src={a.proxy_url ?? a.url} alt={alt} loading="lazy" style={a.width && a.height ? { aspectRatio: `${a.width} / ${a.height}` } : undefined} /> : <div className="bb-missing">{missing(name)}</div>
}

// A block's state as its card's left edge (card-edges.css); a block with no state has none.
// A list of steps is failed if one failed, running while one runs, done once all are done or skipped.
// Status values: the worst tone among them, green only when every one is.
export function edgeOf(block: Block): string | undefined {
  switch (block.kind) {
    case 'step': return STEP_EDGE[block.state]
    case 'steps': {
      const states = block.items.map((s) => s.outcome)
      return states.includes('failed') ? 'failed' : states.includes('running') ? 'running' : states.length && states.every((s) => s === 'done' || s === 'skipped') ? 'done' : 'idle'
    }
    case 'status': {
      const tones = block.items.map((x) => x.tone)
      return tones.includes('bad') ? 'failed' : tones.includes('warn') ? 'waiting' : tones.length && tones.every((t) => t === 'ok') ? 'done' : tones.includes('info') ? 'info' : undefined
    }
    case 'progress': return block.items.every((x) => x.value >= x.max) ? 'done' : 'running'
    case 'tests': return block.failed > 0 ? 'failed' : block.passed > 0 ? 'done' : 'idle'
    case 'requests': return block.items.some((item) => item.asks.some((a) => a.state === 'waiting-you')) ? 'waiting' : undefined
    default: return undefined
  }
}
const STEP_EDGE: Record<StepState, string> = { pending: 'idle', running: 'running', done: 'done', failed: 'failed', skipped: 'idle' }

// Memoised: a board redraw (a new version, a notice) leaves an unchanged block alone.
export const BoardBlock = memo(function BoardBlock({ block, ctx }: { block: Block; ctx: BlockContext }) {
  return <>
    <Body block={block} ctx={ctx} />
    {block.redacted && <div className="bb-redacted ws-meta"><Icon name="shield" size={12} />Redacted</div>}
  </>
})

function Body({ block, ctx }: { block: Block; ctx: BlockContext }) {
  switch (block.kind) {
    case 'step': return <Step block={block} ctx={ctx} />
    case 'steps': return <Steps items={block.items} />
    case 'status': return <dl className="bb-status">{block.items.map((x, i) => <div key={i} data-tone={x.tone}><dt>{x.label}</dt><dd>{md(x.value, ctx)}</dd></div>)}</dl>
    case 'progress': return <div className="bb-progress">{block.items.map((x, i) => {
      const pct = Math.max(0, Math.min(100, Math.round((x.value / x.max) * 100)))
      return <div key={i}><div className="bb-bar-head"><span>{x.label}</span><span className="num">{x.detail ?? `${x.value} of ${x.max}`}</span></div>
        <div className="bb-track" role="progressbar" aria-label={x.label} aria-valuemin={0} aria-valuemax={x.max} aria-valuenow={x.value}><i style={{ width: `${pct}%` }} /></div></div>
    })}</div>
    case 'files': return <Files items={block.items} ctx={ctx} />
    case 'diff': return <figure className="bb-diff" id={diffId(block.path)}>
      <figcaption><span className="mono">{block.path}</span>{(block.add !== undefined || block.del !== undefined) && <span className="num bb-counts">{block.add !== undefined && <span className="bb-add">+{block.add}</span>}{block.del !== undefined && <span className="bb-del">−{block.del}</span>}</span>}</figcaption>
      {block.summary && <div className="ws-meta">{md(block.summary, ctx)}</div>}
      {block.patch && <pre className="look-code"><code>{highlight('diff', block.patch)}</code></pre>}
      {block.file && <FileLink name={block.file} ctx={ctx}>Full patch · {block.file}</FileLink>}
    </figure>
    case 'tests': return <Tests block={block} ctx={ctx} />
    case 'table': {
      const numeric = block.columns.map((_, j) => block.rows.length > 0 && block.rows.every((r) => r[j] === null || typeof r[j] === 'number' || /^[-+]?[$£€]?[\d,.]+%?$/.test(String(r[j]))))
      const cell = (c: Cell) => (c === null ? '' : typeof c === 'number' ? c.toLocaleString() : md(c, ctx))
      return <div className="ws-table-wrap bb-table"><table className="ws-table"><thead><tr>{block.columns.map((c, j) => <th key={j} className={numeric[j] ? 'n' : undefined}>{c}</th>)}</tr></thead>
        <tbody>{block.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={numeric[j] ? 'n num' : undefined}>{cell(c)}</td>)}</tr>)}</tbody></table></div>
    }
    case 'chart': return <Chart block={block} />
    case 'image': return <figure className="bb-image"><Shot name={block.file} alt={block.alt} ctx={ctx} />{block.caption && <figcaption>{md(block.caption, ctx)}</figcaption>}</figure>
    case 'preview': return <div className="bb-preview">
      <div className="bb-preview-head"><span className="bb-preview-title">{block.title}</span>{block.url && <a className="button" href={block.url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={16} />Open</a>}</div>
      {block.note && <div className="ws-meta">{md(block.note, ctx)}</div>}
      {block.shots.length > 0 && <div className="bb-shots" data-count={block.shots.length}>{block.shots.map((name) => <Shot key={name} name={name} alt={name} ctx={ctx} />)}</div>}
    </div>
    case 'log': return <figure className="bb-log">
      {(block.title || block.total !== undefined) && <figcaption>{block.title}{block.total !== undefined && block.total > block.lines.length && <span className="num"> · last {block.lines.length} of {block.total.toLocaleString()} lines</span>}</figcaption>}
      <pre className="look-code"><code>{block.lines.join('\n')}</code></pre>
      {block.file && <FileLink name={block.file} ctx={ctx}>Full log · {block.file}</FileLink>}
    </figure>
    case 'actions': return <Actions block={block} ctx={ctx} />
    case 'requests': return <Requests items={block.items} ctx={ctx} />
  }
}

// A choice goes to the agent as a button click; danger asks for a second click first, and a second
// press: a held Enter is one (own-press.ts), so it arms the choice and does not then confirm it. It waits
// for the agent to acknowledge it ("Waiting for the agent…"); acknowledged, the block says who
// chose what and takes no more. Not acknowledged in time, it says so briefly and asks again.
function Actions({ block, ctx }: { block: Extract<Block, { kind: 'actions' }>; ctx: BlockContext }) {
  const [armed, setArmed] = useState<string | null>(null), [sending, setSending] = useState<string | null>(null), [error, setError] = useState('')
  useEffect(() => {
    if (!error) return
    const id = window.setTimeout(() => setError(''), ACTION_FAILED_MS)
    return () => window.clearTimeout(id)
  }, [error])
  const chosen = block.id ? ctx.choices[block.id] : undefined
  const pending = block.id ? ctx.pending?.[block.id] : undefined
  const waiting = sending ?? (pending?.state === 'waiting' ? pending.option : null)
  const usable = Boolean(block.id && ctx.choose && !chosen && !waiting)
  const run = async (id: string, danger: boolean) => {
    if (!usable) return
    if (danger && armed !== id) { setArmed(id); return }
    setSending(id); setError(''); setArmed(null)
    try { await ctx.choose!(block.id!, id) } catch (e) { setError(e instanceof Error ? e.message : 'Not sent. Try again.') } finally { setSending(null) }
  }
  const label = (id: string) => block.options.find((o) => o.id === id)?.label ?? id
  const failed = error || (pending?.state === 'failed' && !sending ? "The agent didn't answer. Choose again." : '')
  return <div className="bb-actions">
    {block.prompt && <div className="bb-actions-prompt">{md(block.prompt, ctx)}</div>}
    {chosen
      ? <div className="bb-chosen ws-meta" role="status">{ctx.md.userName(chosen.user_id) ?? 'Someone'} chose <b>{label(chosen.option)}</b> · {clockTime(chosen.at)}</div>
      : waiting
        ? <div className="bb-chosen bb-waiting ws-meta" role="status"><span className="shimmer">Waiting for the agent…</span> <b>{label(waiting)}</b></div>
        : <div className="bb-actions-row">{block.options.map((o) => <button key={o.id} className={`button${o.style === 'danger' ? ' danger' : o.style === 'primary' ? ' primary' : ''}`} disabled={!usable} aria-pressed={armed === o.id || undefined} title={o.send} onKeyDown={pressOnce} onClick={(e) => { if (!strayPress(e)) void run(o.id, o.style === 'danger') }}>{armed === o.id ? `Confirm: ${o.label}` : o.label}</button>)}</div>}
    {!chosen && !block.id && <div className="ws-meta">This choice has no id, so the agent cannot receive it. Reply in the chat.</div>}
    {!chosen && block.id && !ctx.choose && <div className="ws-meta bb-older">An earlier version. {NEWEST_ONLY}.{ctx.openNewest && <> <button className="link-button" onClick={ctx.openNewest}>Open the newest</button></>}</div>}
    {!chosen && !waiting && failed && <div className="board-notice" role="status">{failed}</div>}
  </div>
}

function Mark({ state }: { state: StepState }) {
  return <span className="bb-step-mark" data-state={state} aria-hidden="true">{state === 'done' ? <Icon name="check" size={16} /> : state === 'failed' ? <Icon name="close" size={14} /> : state === 'running' ? <i /> : state === 'skipped' ? '–' : '○'}</span>
}

// How long a step has run, or took: from `started` to now while it runs, to `ended` once it has
// one; null without a start, or without an end when it is not running.
const running = (state: StepState, started?: string, ended?: string) => state === 'running' && Boolean(started) && !ended
function span(state: StepState, started: string | undefined, ended: string | undefined, now: number) {
  if (!started || (!ended && state !== 'running')) return null
  return clock((ended ? Date.parse(ended) : now) - Date.parse(started))
}

function Step({ block, ctx }: { block: Extract<Block, { kind: 'step' }>; ctx: BlockContext }) {
  const live = running(block.state, block.started, block.ended)
  const time = span(block.state, block.started, block.ended, useNow(live))
  return <div className="bb-step" data-state={block.state}>
    <Mark state={block.state} />
    <div className="bb-step-text"><span className={live ? 'bb-step-label shimmer' : 'bb-step-label'}>{block.label}</span>
      <span className="ws-meta">{[STATE_LABEL[block.state], block.tool].filter(Boolean).join(' · ')}{block.detail && <> · {md(block.detail, ctx)}</>}</span></div>
    {time && <span className="ws-meta num" role="timer" aria-label={`${live ? 'Running for' : 'Took'} ${time}`}>{time}</span>}
  </div>
}

function Steps({ items }: { items: StepItem[] }) {
  const now = useNow(items.some((s) => running(s.outcome, s.started, s.ended)))
  return <ol className="bb-steps">{items.map((s, i) => {
    const time = span(s.outcome, s.started, s.ended, now)
    return <li key={i} data-state={s.outcome} data-active={s.active || undefined} aria-current={s.active ? 'step' : undefined}>
      <Mark state={s.outcome} />
      <span className="bb-steps-label">{s.label}</span>
      {s.tool && <span className="bb-tool mono">{s.tool}</span>}
      <span className="ws-meta num">{time && time !== '0s' ? time : STATE_LABEL[s.outcome]}</span>
    </li>
  })}</ol>
}

function Files({ items, ctx }: { items: FileItem[]; ctx: BlockContext }) {
  const add = items.reduce((n, f) => n + (f.add ?? 0), 0), del = items.reduce((n, f) => n + (f.del ?? 0), 0)
  return <div className="bb-files">
    <div className="ws-meta num">{items.length} {items.length === 1 ? 'file' : 'files'} · <span className="bb-add">+{add}</span> <span className="bb-del">−{del}</span></div>
    {items.map((f, i) => <button key={i} className="bb-file" onClick={() => ctx.showDiff(f.path)} title={f.from ? `${f.from} → ${f.path}` : f.path}>
      <span className="bb-change" data-change={f.change} aria-label={{ A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed' }[f.change]}>{f.change}</span>
      <span className="bb-path mono"><span className="bb-dir">{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : ''}</span>{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
      <span className="num bb-counts">{f.add !== undefined && <span className="bb-add">+{f.add}</span>}{f.del !== undefined && <span className="bb-del">−{f.del}</span>}</span>
    </button>)}
  </div>
}

function Tests({ block, ctx }: { block: Extract<Block, { kind: 'tests' }>; ctx: BlockContext }) {
  const total = block.passed + block.failed + block.skipped
  return <div className="bb-tests" data-failed={block.failed > 0 || undefined}>
    <div className="bb-tests-head">
      <span className="bb-tests-verdict">{block.failed ? <Icon name="error" size={18} /> : <Icon name="check" size={18} />}{block.failed ? `${block.failed} failed` : 'All passed'}</span>
      <span className="ws-meta num">{block.passed} passed{block.skipped ? ` · ${block.skipped} skipped` : ''} · {total} total{block.ms !== undefined ? ` · ${clock(block.ms)}` : ''}</span>
    </div>
    <div className="bb-tests-strip" aria-hidden="true"><i data-tone="ok" style={{ flexGrow: block.passed }} /><i data-tone="bad" style={{ flexGrow: block.failed }} /><i data-tone="muted" style={{ flexGrow: block.skipped }} /></div>
    {block.command && <div className="ws-meta mono">{block.command}</div>}
    {block.failures.map((f, i) => <div key={i} className="bb-failure"><span className="mono">{f.name}</span>{f.message && <span className="ws-meta">{md(f.message, ctx)}</span>}</div>)}
    {block.file && <FileLink name={block.file} ctx={ctx}>Full report · {block.file}</FileLink>}
  </div>
}

function Chart({ block }: { block: Extract<Block, { kind: 'chart' }> }) {
  const W = 560, H = 160, P = 4
  const all = block.series.flatMap((s) => s.values)
  // Bars start at zero; lines fit their own range so a small drift is visible.
  const min = Math.min(...all), max = Math.max(...all), pad = (max - min || Math.abs(max) || 1) * 0.15
  const lo = block.type === 'bar' ? Math.min(0, min) : min - pad, hi = block.type === 'bar' ? Math.max(max, lo + 1, 0) : max + pad
  const n = block.series[0]!.values.length
  const y = (v: number) => H - P - ((v - lo) / (hi - lo || 1)) * (H - 2 * P)
  const fmt = (v: number) => `${Number.isInteger(v) ? v.toLocaleString() : v.toFixed(1)}${block.unit ?? ''}`
  const step = (W - 2 * P) / n
  return <figure className="bb-chart">
    <div className="bb-legend">{block.series.map((s, i) => <span key={i} data-series={i}><i />{s.name} <span className="num">{fmt(s.values.at(-1)!)}</span></span>)}</div>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${block.series.map((s) => s.name).join(', ')}: latest ${block.series.map((s) => fmt(s.values.at(-1)!)).join(', ')}`}>
      {block.type === 'bar' && <line x1={0} x2={W} y1={y(0)} y2={y(0)} className="bb-axis" />}
      {block.type === 'bar'
        ? block.series.map((s, si) => s.values.map((v, i) => { const bw = (step * 0.7) / block.series.length; return <rect key={`${si}-${i}`} data-series={si} x={P + i * step + step * 0.15 + si * bw} width={bw} y={Math.min(y(v), y(0))} height={Math.abs(y(0) - y(v))} rx={1.5} /> }))
        : block.series.map((s, si) => <polyline key={si} data-series={si} fill="none" vectorEffect="non-scaling-stroke" points={s.values.map((v, i) => `${P + i * step + step / 2},${y(v)}`).join(' ')} />)}
    </svg>
    {block.labels.length > 0 && <div className="bb-labels num"><span>{block.labels[0]}</span><span>{block.labels.at(-1)}</span></div>}
  </figure>
}

// The request ledger: what each of the person's messages asked for, and where each ask stands.
// One line on top counts the asks by state, in the order the bar under it is drawn.
const ASK_ORDER: AskState[] = ['done', 'doing', 'waiting-you', 'waiting-agent', 'open', 'not-doing']
const ASK_LABEL: Record<AskState, string> = { open: 'Open', doing: 'Doing', done: 'Done', 'waiting-you': 'Waiting on you', 'waiting-agent': 'Waiting on the agent', 'not-doing': 'Not doing' }
const settled = (item: RequestItem) => item.asks.every((a) => a.state === 'done' || a.state === 'not-doing')
const asksOf = (n: number) => `${n} ${n === 1 ? 'ask' : 'asks'}`
function askedAt(iso: string) {
  const d = new Date(iso)
  const time = clockTime(d)
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`
}

function AskMark({ state }: { state: AskState }) {
  return <span className="bb-ask-mark" data-state={state} aria-hidden="true">{state === 'done' ? <Icon name="check" size={16} /> : state === 'doing' ? <i /> : state === 'waiting-you' ? <Icon name="at" size={16} /> : state === 'waiting-agent' ? <Icon name="clock" size={16} /> : state === 'not-doing' ? '–' : '○'}</span>
}

function Requests({ items, ctx }: { items: RequestItem[]; ctx: BlockContext }) {
  const asks = items.flatMap((item) => item.asks)
  const counts = ASK_ORDER.map((state) => ({ state, n: asks.filter((a) => a.state === state).length })).filter((c) => c.n > 0)
  // Newest first, whatever order they were written in.
  const newest = [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return <div className="bb-requests">
    <div className="bb-req-summary num"><b>{asksOf(asks.length)}</b>{counts.map((c) => <span key={c.state} data-state={c.state}>· {c.n} {ASK_LABEL[c.state].toLowerCase()}</span>)}</div>
    <div className="bb-req-bar" aria-hidden="true">{counts.map((c) => <i key={c.state} data-state={c.state} style={{ flexGrow: c.n }} />)}</div>
    <ol className="bb-req-groups">{newest.map((item) => <RequestGroup key={item.id} item={item} ctx={ctx} />)}</ol>
  </div>
}

function RequestGroup({ item, ctx }: { item: RequestItem; ctx: BlockContext }) {
  // A message whose asks are all done or not being done folds to one line until it is opened.
  const done = settled(item)
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? !done
  if (!open) return <li className="bb-req-group" data-folded="">
    <button className="bb-req-fold" aria-expanded={false} onClick={() => setChosen(true)}>
      <span className="ws-meta num">{askedAt(item.at)}</span>
      <span className="bb-req-fold-words">{item.words}</span>
      <span className="bb-req-fold-count">{asksOf(item.asks.length)}, all settled</span>
      <Icon name="down" size={16} />
    </button>
  </li>
  return <li className="bb-req-group">
    <div className="bb-req-head">
      <span className="ws-meta num">{askedAt(item.at)}</span>
      {item.message && ctx.openMessage && ctx.isThreadMessage?.(item.message) && <button className="bb-req-open" onClick={() => ctx.openMessage!(item.message!)}><Icon name="chat" size={14} />Open message</button>}
      {done && <button className="bb-req-open bb-req-hide" aria-expanded={true} onClick={() => setChosen(false)}>{asksOf(item.asks.length)}, all settled<Icon name="down" size={14} /></button>}
    </div>
    <Words text={item.words} />
    <ul className="bb-asks">{item.asks.map((a) => <li key={a.id} data-state={a.state}>
      <AskMark state={a.state} />
      <div className="bb-ask-text"><span>{md(a.text, ctx)}</span>{a.note && <span className="ws-meta">{md(a.note, ctx)}</span>}</div>
      <span className="bb-ask-state">{ASK_LABEL[a.state]}</span>
    </li>)}</ul>
  </li>
}

// The person's own words, as a quote: two lines, and the rest on request. Drawn as plain text.
function Words({ text }: { text: string }) {
  const quote = useRef<HTMLQuoteElement>(null)
  const [open, setOpen] = useState(false), [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = quote.current
    if (!el || open) return
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [open, text])
  return <div className="bb-req-quote">
    <blockquote ref={quote} className="bb-req-words" data-open={open || undefined}>{text}</blockquote>
    {(long || open) && <button className="bb-req-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
  </div>
}

export function showDiff(root: HTMLElement | null, path: string) {
  const el = root?.querySelector<HTMLElement>(`#${CSS.escape(diffId(path))}`)
  if (!el) return false
  el.scrollIntoView({ block: 'start', behavior: 'smooth' })
  el.dataset['flash'] = ''
  window.setTimeout(() => delete el.dataset['flash'], 1200)
  return true
}
