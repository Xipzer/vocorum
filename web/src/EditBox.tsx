import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { softwareReturn } from './keyboard.ts'
import { textHeight } from './text-height.ts'
import { WaitLine } from './WaitRing.tsx'
import { W } from './menu-words.ts'

// Words edited where they stand: a message in the chat, or one that is still scheduled. Enter saves,
// Escape leaves, and Discord's line under the box says so, its two verbs doing what the keys do; a phone
// has no such keys and is shown the verbs alone.
export function EditBox({ text, busy, canSave = true, before, onText, onCompose, onSave, onCancel }: {
  text: string; busy: boolean; canSave?: boolean; before?: ReactNode
  onText: (text: string) => void; onCompose?: () => void; onSave: () => void; onCancel: () => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  // As tall as its words, up to the most the style allows.
  const fit = () => { if (box.current) box.current.style.height = `${textHeight(box.current)}px` }
  useLayoutEffect(fit, [text])
  useLayoutEffect(() => {
    const el = box.current
    window.addEventListener('resize', fit)
    // Written on from its end; a field given its words has its caret before them.
    if (el) {
      el.setSelectionRange(el.value.length, el.value.length)
      el.scrollTop = el.scrollHeight
    }
    return () => window.removeEventListener('resize', fit)
  }, [])
  return (
    <div className="edit-box">
      {before}
      <textarea
        ref={box}
        aria-label={W.editMessage}
        autoFocus
        value={text}
        readOnly={busy}
        onCompositionStart={onCompose}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') onCancel()
          // An on-screen keyboard's Return is a new line, as in the message box: saving is the word under it.
          if (e.key === 'Enter' && !e.shiftKey && !softwareReturn()) {
            e.preventDefault()
            if (!e.repeat) onSave()
          }
        }}
      />
      <div className="subtext">
        <span className="edit-key">escape to </span><button type="button" className="link-button" disabled={busy} onClick={onCancel}>cancel</button> • <span className="edit-key">enter to </span><button type="button" className="link-button" disabled={busy || !canSave} onClick={onSave}>save</button>{busy && <> <WaitLine /></>}
      </div>
    </div>
  )
}
