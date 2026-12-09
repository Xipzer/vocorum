// What a link preview gave away, said quietly: a small neutral circle at the top right of a card
// (or a picture) whose content came from outside the hub. Hover or tap shows two lines on what it
// reveals, with "Turn off in Settings" (the hub's own previews, for its owner) and "Don't show
// again" (this device). Only where a third party was contacted: a link card (the hub or Discord
// fetched the page) or a picture that loads from outside the hub. Never on the hub's own files.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'
import { useStore } from './store.ts'

const HIDDEN = 'preview-info-hidden'
const listeners = new Set<() => void>()
const hidden = () => localStorage.getItem(HIDDEN) === '1'
function hideAll() {
  localStorage.setItem(HIDDEN, '1')
  for (const l of listeners) l()
}
function useHidden() {
  const [h, setH] = useState(hidden)
  useEffect(() => {
    const l = () => setH(hidden())
    listeners.add(l)
    return () => void listeners.delete(l)
  }, [])
  return h
}

/** The page is the hub's own (its signed attachment), so loading it tells no one else. */
export const fromHub = (url: string | undefined) => {
  if (!url) return false
  try {
    const u = new URL(url, location.href)
    return u.origin === location.origin || (u.pathname.startsWith('/attachments/') && u.searchParams.has('hm'))
  } catch {
    return false
  }
}

export type PreviewMaker = 'hub' | 'discord' | 'picture'
const FIRST: Record<PreviewMaker, string> = {
  hub: 'To make this preview your hub fetched the page, so the site saw a visit from your hub.',
  discord: 'Discord made this preview: it fetched the page, and the picture loads from Discord.',
  picture: 'This picture loads from another site, which sees that it was shown.',
}

export function PreviewInfo({ maker }: { maker: PreviewMaker }) {
  const off = useHidden()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const owner = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('link-previews') === true)
  // Near the bottom of the chat (a card just sent), the note opens upward so it stays in view.
  // A narrow card on the chat's left edge: it opens rightward, so it never covers the channel list.
  const [up, setUp] = useState(false)
  const [rightward, setRightward] = useState(false)
  useLayoutEffect(() => {
    if (!open) return (setUp(false), setRightward(false))
    const pop = box.current?.querySelector('.preview-info-pop')
    if (!pop) return
    const area = (box.current?.closest('.messages') ?? document.documentElement).getBoundingClientRect()
    const r = pop.getBoundingClientRect()
    if (r.bottom > Math.min(window.innerHeight, area.bottom)) setUp(true)
    if (r.left < area.left) setRightward(true)
  }, [open])
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  if (off) return null
  const hover = typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches
  return (
    <span ref={box} className={`preview-info${open ? ' open' : ''}${up ? ' up' : ''}${rightward ? ' rightward' : ''}`} onMouseLeave={hover ? () => setOpen(false) : undefined}>
      <button type="button" className="preview-info-dot" aria-label="About this preview" aria-expanded={open} onMouseEnter={hover ? () => setOpen(true) : undefined} onClick={(e) => (e.stopPropagation(), setOpen(!open))}>
        <Icon name="info" size={14} />
      </button>
      {open && (
        <span className="preview-info-pop" role="dialog" aria-label="About this preview">
          <span className="preview-info-text">{FIRST[maker]}</span>
          <span className="preview-info-text">Opening a link can also let the site track that it was opened.</span>
          <span className="preview-info-actions">
            {maker === 'hub' && owner && (
              <button type="button" className="link-button" onClick={() => (setOpen(false), sessionActions.settings?.('privacy'))}>
                Turn off in Settings
              </button>
            )}
            <button type="button" className="link-button" onClick={() => (setOpen(false), hideAll())}>
              Don't show again
            </button>
          </span>
        </span>
      )}
    </span>
  )
}

/** Whether "Don't show again" was chosen on this device (Settings can show them again). */
export const previewInfoHidden = hidden
export function showPreviewInfoAgain() {
  localStorage.removeItem(HIDDEN)
  for (const l of listeners) l()
}
