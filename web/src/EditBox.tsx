import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { editNames } from './box-names.ts'
import { pastedWords } from './clipboard.tsx'
import { softwareReturn } from './keyboard.ts'
import { Icon } from './icons.tsx'
import { SendMark } from './SendMark.tsx'
import { typeAtCaret } from './message-box.ts'
import { textHeight } from './text-height.ts'
import { keepCaret } from './viewport.ts'
import { WaitLine } from './WaitRing.tsx'
import { W } from './menu-words.ts'

// Words edited where they stand: a message in the chat, or one that is still scheduled. Enter saves,
// Escape leaves, and Discord's line under the box says so, its two verbs doing what the keys do; a phone
// has no such keys and is shown the verbs alone. `foot`: in the message box's place at a phone's chat foot, as in
// Discord's app: a bar over the words says what they are and leaves, and the box's own button saves. Called as it goes, its field still there.
export function EditBox({ text, busy, canSave = true, foot, before, onText, onCompose, onSave, onCancel }: {
  text: string; busy: boolean; canSave?: boolean; foot?: () => void; before?: ReactNode
  onText: (text: string) => void; onCompose?: () => void; onSave: () => void; onCancel: () => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  // Who and what it mentions is named in the field; `text` and all that is made of it have the ids.
  const [typed, setTyped] = useState(() => ({ text, ...editNames(text) }))
  const now = typed.text === text ? typed : { text, ...editNames(text) }
  // As tall as its words, up to the most the style allows.
  const fit = () => { if (box.current) box.current.style.height = `${textHeight(box.current)}px` }
  useLayoutEffect(fit, [text])
  useLayoutEffect(() => {
    const el = box.current
    // By its own width: as the window says it has changed, the page around the field has not yet.
    const sizes = new ResizeObserver(fit)
    if (el) sizes.observe(el)
    // Written on from its end; a field given its words has its caret before them.
    if (el) {
      el.setSelectionRange(el.value.length, el.value.length)
      el.scrollTop = el.scrollHeight
    }
    return () => sizes.disconnect()
  }, [])
  const goes = useRef(foot)
  goes.current = foot
  useLayoutEffect(() => () => goes.current?.(), [])
  const field = (
    <textarea
      dir="auto"
      ref={box}
      aria-label={W.editMessage}
      autoFocus
      value={now.shown}
      readOnly={busy}
      onCompositionStart={onCompose}
      onChange={(e) => {
        const words = now.ids(e.target.value)
        setTyped({ ...now, text: words, shown: e.target.value })
        onText(words)
      }}
      onPaste={(e) => {
        const { value, selectionStart: start, selectionEnd: end } = e.currentTarget, text = e.clipboardData.getData('text/plain')
        const words = now.pasted(pastedWords(text), value.slice(0, start).slice(-2), value.slice(end, end + 2))
        if (busy || words === text) return
        e.preventDefault()
        typeAtCaret(e.currentTarget, words)
      }}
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
  )
  if (foot) return <>
    <div className="footer-line reply-bar" data-edit="" data-row-action="">
      <span>Editing message</span>
      <button type="button" className="icon-button" disabled={busy} onMouseDown={keepCaret} onClick={onCancel} aria-label="Cancel edit">
        <Icon name="clear" />
      </button>
    </div>
    <div className="edit-notes" data-edit="">{before}</div>
    <div className="composer" data-edit="" onMouseDown={keepCaret}>
      {field}
      <button type="button" className="icon-button send" disabled={!canSave} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => { if (!busy) onSave() }} aria-label="Save">
        {busy ? <SendMark size={22} done={false} /> : <Icon name="sendKey" />}
      </button>
    </div>
  </>
  return (
    <div className="edit-box">
      {before}
      {field}
      <div className="subtext">
        <span className="edit-key">escape to </span><button type="button" className="link-button" disabled={busy} onClick={onCancel}>cancel</button> • <span className="edit-key">enter to </span><button type="button" className="link-button" disabled={busy || !canSave} onClick={onSave}>save</button>{busy && <> <WaitLine /></>}
      </div>
    </div>
  )
}
