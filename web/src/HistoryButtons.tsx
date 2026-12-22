import { useEffect, useState } from 'react'
import { inShell } from './terminal-live.ts'

// Tag only entries visited by this window. history.length also counts earlier pages and
// forward entries, so it can't tell either button whether it can go anywhere.
export function HistoryButtons({ mac }: { mac: boolean }) {
  const [ends, setEnds] = useState({ back: false, forward: false })
  useEffect(() => {
    const session = crypto.randomUUID()
    let cursor = 0, last = 0
    const stamp = () => history.replaceState({ ...history.state, vocorumHistory: { session, cursor } }, '')
    stamp()
    const sync = () => {
      const mark = history.state?.vocorumHistory
      if (mark?.session === session) {
        if (cursor === mark.cursor) return
        cursor = mark.cursor
      } else {
        last = ++cursor
        stamp()
      }
      setEnds({ back: cursor > 0, forward: cursor < last })
    }
    const move = (back: boolean) => {
      if (back ? cursor > 0 : cursor < last) history.go(back ? -1 : 1)
    }
    const key = (e: KeyboardEvent) => {
      // In a shell Alt with an arrow goes by words.
      if (e.defaultPrevented || e.ctrlKey || e.shiftKey || inShell(e.target)) return
      const pair = mac && e.metaKey && !e.altKey ? ['[', ']'] : !e.metaKey && e.altKey ? ['ArrowLeft', 'ArrowRight'] : []
      if (!pair.includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      move(e.key === pair[0])
    }
    const side = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      if (e.type === 'mouseup') move(e.button === 3)
    }
    // A switcher selection changes the entry before the queued hashchange.
    // Stamp it at popstate so a menu opened immediately inherits its cursor
    // and Back works as soon as that menu's own traversal has landed.
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    window.addEventListener('keydown', key, true)
    window.addEventListener('mousedown', side, true)
    window.addEventListener('mouseup', side, true)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('mousedown', side, true)
      window.removeEventListener('mouseup', side, true)
    }
  }, [mac])
  return <nav className="history-buttons" aria-label="Navigation history">
    {(['back', 'forward'] as const).map(direction => {
      const back = direction === 'back'
      const shortcut = mac ? (back ? '⌘ [' : '⌘ ]') : back ? 'Alt ←' : 'Alt →'
      return <button className="icon-button" key={direction} disabled={!ends[direction]} aria-label={`Go ${direction}`} title={`Go ${direction} (${shortcut})`} onClick={() => history.go(back ? -1 : 1)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7" /></svg>
      </button>
    })}
  </nav>
}
