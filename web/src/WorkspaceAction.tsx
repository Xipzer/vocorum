import { useCallback, useRef, type ComponentPropsWithoutRef } from 'react'
import { useLayerPress } from './Sheet.tsx'

// A changed destination gets a new native control. The browser then drops
// a held mouse or key, and a pending mobile export loses its source. Guard
// a touch separately: its compatibility click can land on the new element.
// Loss of access and a new viewer remove the control. A refresh which
// leaves the same reader and file in place keeps the gesture too.
function leave(el: HTMLElement) {
  if (document.activeElement !== el) return
  const reader = el.closest<HTMLElement>('.workspace-pop')
  queueMicrotask(() => {
    if (reader?.isConnected && document.activeElement === document.body) reader.focus({ preventScroll: true })
  })
}

const trackLink = (el: HTMLAnchorElement | null) => el ? () => leave(el) : undefined

export function WorkspaceLink({ file, ...props }: ComponentPropsWithoutRef<'a'> & { file: string }) {
  const target = JSON.stringify([file, props.href?.split('?')[0]])
  const press = useLayerPress(target)
  return <a key={target} {...props} ref={trackLink} onPointerDownCapture={press} />
}

type Step = { from: string; to?: string; onClick: () => void }
export function VersionStep({ from, to, onClick, ...props }: Omit<ComponentPropsWithoutRef<'button'>, 'onClick'> & Step) {
  const target = JSON.stringify([from, to])
  const press = useLayerPress(target)
  const requested = useRef<string | undefined>(undefined)
  // Only following a step he actually pressed keeps the arrow focused
  // (including repeated Enter). A live change leaves focus on the reader.
  const track = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return
    const follow = requested.current === from
    requested.current = undefined
    if (follow && !el.disabled && document.activeElement === document.body) el.focus({ preventScroll: true })
    return () => {
      if (document.activeElement !== el) requested.current = undefined
      leave(el)
    }
  }, [from])
  return <button key={target} {...props} ref={track} onPointerDownCapture={press} onClick={e => {
    requested.current = document.activeElement === e.currentTarget ? to : undefined
    onClick()
  }} />
}
