import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, call } from './api.ts'
import { admit, fenceOf, LIVE_KINDS, parseBlock, WIDE, type Block, type ChoiceRefusal, type Parsed } from '../../src/board-blocks.ts'
import { clearLive, setLive, useLiveBlock } from './board-live.ts'
import { BoardBlock, edgeOf, showDiff, type BlockContext } from './BoardBlocks.tsx'
import { BOARD_CORRECT, BOARD_UPDATED, boardChanges, boardReadFailure, boardSections, boardTask, type BoardCorrection, type BoardPage } from './board-document.ts'
import { Icon } from './icons.tsx'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { store, useStore } from './store.ts'
import { dateTime } from './text.ts'
import { VersionStep } from './WorkspaceAction.tsx'

type Board = NonNullable<BoardPage['board']>

export function AgentBoard({ thread, ctx, writable, onCorrect, onCarrier, children }: { thread: string; ctx: MarkdownContext; writable: boolean; onCorrect: () => void; onCarrier: (id: string | null) => void; children: ReactNode }) {
  const [page, setPage] = useState<BoardPage | null>(null), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const online = useStore(d => d.online)
  const carrier = page?.board?.message_id ?? null
  useEffect(() => { onCarrier(carrier); return () => onCarrier(null) }, [carrier, onCarrier])
  useEffect(() => {
    const abort = new AbortController()
    let reading = false, dirty = false
    const load = async () => {
      // Off the hub (it restarts, the network drops) there is nothing to ask and nothing wrong with
      // the board: what is shown stays, and it is read again when the hub is back (`online` below).
      if (!online) return
      if (reading) { dirty = true; return }
      reading = true
      do {
        dirty = false
        try {
          const p = await call<BoardPage>(`/client/threads/${thread}/panels`, { signal: abort.signal, cache: 'no-store' })
          if (abort.signal.aborted) return
          if (p.board && (p.board.thread_id !== thread || !p.board.versions.length)) throw new Error('Invalid board')
          if (p.board?.live) setLive(thread, p.board.message_id, p.board.live.v, p.board.live.blocks, p.board.live.updated_at)
          else if (!p.board) clearLive(thread)
          setPage(p); setError('')
        } catch (e) {
          if (abort.signal.aborted) return
          // What a failed read means is one rule (board-document.ts): gone, the hub away, or an error.
          const failure = boardReadFailure(e instanceof ApiError ? e.status : null, store.data.online)
          if (failure === 'gone') { setPage(null); setError('') }
          else if (failure === 'error') setError('The board could not be loaded.')
        }
      } while (dirty && !abort.signal.aborted)
      reading = false
    }
    const update = (e: Event) => { if ((e as CustomEvent<string>).detail === thread) void load() }
    window.addEventListener(BOARD_UPDATED, update); void load()
    return () => { abort.abort(); window.removeEventListener(BOARD_UPDATED, update) }
  }, [thread, online, retry])
  if (!page?.board) return <>{error && <div className="board-notice" role="status">{error} <button onClick={() => setRetry(n => n + 1)}>Retry</button></div>}{children}</>
  return <BoardDocument key={page.board.message_id} board={page.board} seen={page.seen_version} ctx={ctx} writable={writable} onCorrect={onCorrect}/>
}

// What the person is told when the hub refuses a choice, by the reason it names.
const REFUSED: Record<ChoiceRefusal, string> = {
  chosen: 'Someone already chose. Showing their choice.', waiting: 'Someone chose already. Waiting for the agent.',
  stale: 'The board changed. Showing the latest version.', unknown: 'The board changed. Showing the latest version.',
}

function BoardDocument({ board, seen, ctx, writable, onCorrect }: { board: Board; seen: number | null; ctx: MarkdownContext; writable: boolean; onCorrect: () => void }) {
  const { versions, thread_id: thread } = board, latest = versions[versions.length - 1]!
  const [baseline] = useState(() => seen ?? latest.v)
  const [chosen, pick] = useState<number | null>(null), [notice, setNotice] = useState('')
  // The version on screen stays while he reads: a newer one waits behind "vN is ready" in the
  // byline until he asks for it, so the board never changes or widens under him by itself.
  const [shown, setShown] = useState(latest.v)
  const newest = useRef(latest.v)
  newest.current = latest.v
  const kept = versions.find(v => v.v === shown)
  const selected = versions.find(v => v.v === chosen) ?? kept ?? latest, i = versions.indexOf(selected)
  // An earlier version he stepped back to is read only; the one kept on screen is not.
  const historical = chosen !== null && selected.v !== latest.v
  const behind = !historical && selected.v !== latest.v
  const showLatest = () => { pick(null); setShown(latest.v); setNotice('') }
  // A refused choice ("Showing the latest version") shows the newest version once it has arrived.
  const follow = useRef(false)
  useEffect(() => {
    if (!follow.current || chosen !== null || shown === latest.v) return
    follow.current = false
    setShown(latest.v)
  }, [latest.v, shown, chosen])
  const sections = useMemo(() => boardSections(selected.markdown), [selected.markdown])
  // Typed blocks, decided in document order with the hub's rules (count and unique ids).
  const typed = useMemo(() => {
    const out = new Map<string, Parsed>(), state = { blocks: 0, ids: new Set<string>() }
    sections.forEach((section, si) => section.blocks.forEach((text, bi) => {
      const fence = fenceOf(text)
      if (fence) out.set(`${si}:${bi}`, admit(parseBlock(fence.kind, fence.body), state))
    }))
    return out
  }, [sections])
  const prior = versions.find(v => v.v === baseline)
  const change = useMemo(() => !historical && prior && prior.v !== selected.v ? boardChanges(boardSections(prior.markdown), sections) : null, [historical, prior, selected.v, sections])
  const root = useRef<HTMLElement>(null), marked = useRef(seen ?? 0)
  useEffect(() => {
    const el = root.current
    if (!el || historical || marked.current >= selected.v) return
    let active = true, inflight = false, visible = !('IntersectionObserver' in window)
    const mark = () => {
      if (!active || inflight || !visible || document.visibilityState !== 'visible' || marked.current >= selected.v) return
      inflight = true
      void call(`/client/threads/${thread}/panels/board/seen`, { method: 'POST', json: { v: selected.v } }).then(() => { marked.current = Math.max(marked.current, selected.v) }, () => {}).finally(() => { inflight = false })
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); mark() })
    observer?.observe(el); document.addEventListener('visibilitychange', mark); mark()
    return () => { active = false; observer?.disconnect(); document.removeEventListener('visibilitychange', mark) }
  }, [thread, selected.v, historical])
  const correct = useCallback((block: string, el: HTMLElement) => {
    const selection = window.getSelection()
    const quote = selection?.rangeCount && el.contains(selection.anchorNode) && el.contains(selection.focusNode) && selection.toString().trim() ? selection.toString() : block
    const accepted = !window.dispatchEvent(new CustomEvent<BoardCorrection>(BOARD_CORRECT, { cancelable: true, detail: { thread, v: selected.v, quote } }))
    setNotice(accepted ? 'Correction added to your draft.' : 'The draft was not changed. Finish the current edit first.')
    if (accepted) onCorrect()
  }, [thread, selected.v, onCorrect])
  const choices = useMemo(() => Object.fromEntries((selected.choices ?? []).map(c => [c.block, c])), [selected.choices])
  const pending = useMemo(() => Object.fromEntries((selected.pending ?? []).map(c => [c.block, c])), [selected.pending])
  const files = board.files
  const blockCtx = useMemo<BlockContext>(() => ({
    md: ctx, file: (name) => files?.[name], showDiff: (path) => { showDiff(root.current, path) }, choices, pending,
    openMessage: ctx.openMessage && ((id) => ctx.openMessage!(thread, id)),
    isThreadMessage: (id) => Boolean(board.messages?.includes(id)),
    openNewest: historical ? <VersionStep from={String(selected.v)} to={String(latest.v)} className="link-button" onClick={showLatest}>Open the newest</VersionStep> : undefined,
    // Sent as a button click to the agent. A newer version or someone else's choice: refresh.
    choose: historical ? undefined : async (block, option) => {
      let answer: { acknowledged: boolean }
      try {
        answer = await call<{ acknowledged: boolean }>(`/client/threads/${thread}/panels/board/actions`, { method: 'POST', json: { v: selected.v, block, option } })
      } catch (e) {
        if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
          window.dispatchEvent(new CustomEvent(BOARD_UPDATED, { detail: thread }))
          follow.current = true
          setShown(newest.current)
          throw new Error(REFUSED[e.reason as ChoiceRefusal] ?? REFUSED.stale)
        }
        throw new Error('Not sent. Try again.')
      }
      window.dispatchEvent(new CustomEvent(BOARD_UPDATED, { detail: thread }))
      // Not acknowledged in time: the choice did not count, and anyone may choose again.
      if (!answer.acknowledged) throw new Error("The agent didn't answer. Choose again.")
    },
  }), [ctx, files, board.messages, choices, pending, historical, thread, selected.v, latest.v])
  return <section ref={root} className="agent-board" aria-label="Agent board">
    <div className="board-heading"><div><span className="ws-label">Board</span><h2>{selected.title}</h2></div>
      <div className="look-versions" role="group" aria-label="Board versions">
        <VersionStep from={String(selected.v)} to={versions[i - 1]?.v.toString()} className="icon-button" aria-label="Older board version" disabled={i === 0} onClick={() => { pick(versions[i - 1]!.v); setNotice('') }}><Icon name="chevron" size={16} className="flip"/></VersionStep>
        <span className="num">v{selected.v}</span>
        <VersionStep from={String(selected.v)} to={versions[i + 1]?.v.toString()} className="icon-button" aria-label="Newer board version" disabled={i === versions.length - 1} onClick={() => { if (i === versions.length - 2) showLatest(); else { pick(versions[i + 1]!.v); setNotice('') } }}><Icon name="chevron" size={16}/></VersionStep>
      </div>
    </div>
    <div className="ws-meta board-byline">{[board.machine, Number.isFinite(Date.parse(selected.updated_at)) ? dateTime(selected.updated_at) : null, historical ? 'Earlier version · Read only' : !writable ? 'Read only' : null].filter(Boolean).join(' · ')}
      {behind && <> · <VersionStep from={String(selected.v)} to={String(latest.v)} className="link-button board-newer" onClick={showLatest}>v{latest.v} is ready · Show</VersionStep></>}</div>
    {!historical && !behind && baseline !== latest.v && <div className="board-changes" role="status">{change ? `Since v${baseline}: ${change.added} ${change.added === 1 ? 'line' : 'lines'} added, ${change.removed} removed.` : `Your last viewed version (v${baseline}) is no longer in history.`}</div>}
    {sections.map((section, si) => <section key={si} className="board-section" aria-label={section.heading || 'Brief'}>
      {section.heading && <h3 className="ws-label">{section.heading}</h3>}
      {section.blocks.map((text, bi) => {
        const parsed = typed.get(`${si}:${bi}`)
        if (parsed && 'block' in parsed) {
          const changed = change?.changed.has(`${si}:${bi}`)
          return !historical && parsed.block.id !== undefined && LIVE_KINDS.has(parsed.block.kind) ? <LiveBlock key={bi} thread={thread} v={selected.v} block={parsed.block} changed={changed} ctx={blockCtx}/> : <BlockCard key={bi} block={parsed.block} changed={changed} ctx={blockCtx}/>
        }
        if (parsed) return <div key={bi} className="board-line board-invalid" data-changed={change?.changed.has(`${si}:${bi}`) || undefined}><div className="board-prose"><span className="ws-meta">{parsed.invalid}. Shown as text.</span><Markdown text={text} ctx={ctx}/></div></div>
        const task = boardTask(text), done = task?.state === 'Done' || task?.state === 'Cancelled'
        return <div key={bi} className="board-line" data-changed={change?.changed.has(`${si}:${bi}`) || undefined} data-done={done || undefined} data-wait={/^(waiting on you|decisions)$/i.test(section.heading) || undefined}>
          {task && <span className={`board-task ${task.state === 'In progress' ? 'current' : ''}`} role="img" aria-label={task.state}>{task.state === 'Done' ? <Icon name="check" size={16}/> : task.state === 'Cancelled' ? <Icon name="close" size={14}/> : task.state === 'In progress' ? '●' : '○'}</span>}
          <div className="board-prose"><Markdown text={task?.text ?? text} ctx={ctx}/></div>
          {!historical && writable && <button className="icon-button board-correct" title="Quote in a correction" aria-label={`Correct ${section.heading || 'brief'} line ${bi + 1}`} onMouseDown={e => e.preventDefault()} onClick={e => correct(text, e.currentTarget.parentElement!)}><Icon name="pencil" size={15}/></button>}
        </div>
      })}
    </section>)}
    {notice && <div className="board-notice" role="status">{notice}</div>}
  </section>
}

// A step, steps, log or progress block the agent may replace between versions: it follows its
// own live copy (same id and kind), and only it redraws when that changes.
// A typed block's card. Its left edge says the block's state as it is now (a live block's latest).
function BlockCard({ block, changed, ctx }: { block: Block; changed?: boolean; ctx: BlockContext }) {
  return <div className="board-block" data-kind={block.kind} data-wide={WIDE.has(block.kind) || undefined} data-changed={changed || undefined} data-edge={edgeOf(block)}>
    <BoardBlock block={block} ctx={ctx}/>
  </div>
}

function LiveBlock({ thread, v, block, changed, ctx }: { thread: string; v: number; block: Block; changed?: boolean; ctx: BlockContext }) {
  const text = useLiveBlock(thread, v, block.id)
  const live = useMemo(() => {
    const fence = text ? fenceOf(text) : null
    const parsed = fence && fence.kind === block.kind ? parseBlock(fence.kind, fence.body) : null
    return parsed && 'block' in parsed && parsed.block.id === block.id ? parsed.block : null
  }, [text, block.kind, block.id])
  return <BlockCard block={live ?? block} changed={changed} ctx={ctx}/>
}
