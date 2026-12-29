// A modal a bot opened (interaction response type 9): text inputs, file uploads,
// text displays, selects, radio groups and checkboxes, submitted back as a modal
// interaction.

import { useId, useRef, useState } from 'react'
import { displayText } from '../../src/hidden-words.ts'
import { api, pressOn, type Component } from './api.ts'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { Dialog } from './Dialog.tsx'
import { useKept } from './kept.ts'
import { Check } from './Check.tsx'
import { SelectMenu, type Option } from './components.tsx'
import { PasteField } from './PasteField.tsx'
import { Radios } from './SettingsKit.tsx'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { Waits } from './WaitRing.tsx'

export type OpenModal = { channelId: string; messageId?: string; data: { custom_id: string; title: string; components: Component[] } }

type Labelled = { customId: string; label: string; description?: string; id?: number; parentId?: number; row?: boolean }
type Field =
  | (Labelled & { kind: 'text'; style: number; placeholder?: string; required: boolean; min?: number; max?: number; value: string })
  | (Labelled & { kind: 'file'; max: number; required: boolean })
  | (Labelled & { kind: 'select'; type: number; options: Option[]; channelTypes?: number[]; placeholder?: string; required: boolean; min: number; max: number; picked: string[] })
  | (Labelled & { kind: 'radio'; options: Option[]; required: boolean; picked: string[] })
  | (Labelled & { kind: 'checks'; options: Option[]; required: boolean; min: number; max: number; picked: string[] })
  | (Labelled & { kind: 'checkbox'; checked: boolean })
  | { kind: 'display'; content: string; id?: number }
type Choice = Extract<Field, { picked: string[] }>

const defaults = (options: Option[]) => options.filter((o) => o.default).map((o) => o.value)

// Discord numbers a modal's components it was given without an id, in order, skipping
// ids the bot used, and echoes them all on submit.
function numbered(components: Component[]): Component[] {
  const used = new Set<number>()
  const walk = (c: Component | undefined) => {
    if (!c) return
    if (Number.isInteger(c['id']) && c['id'] > 0) used.add(c['id'])
    ;(c['components'] ?? []).forEach(walk)
    walk(c['component'])
  }
  components.forEach(walk)
  let next = 1
  const number = (c: Component): Component => {
    while (used.has(next)) next++
    const id = Number.isInteger(c['id']) && c['id'] > 0 ? c['id'] : next++
    return { ...c, id, ...(c['components'] && { components: c['components'].map(number) }), ...(c['component'] && { component: number(c['component']) }) }
  }
  return components.map(number)
}

function fields(components: Component[], row?: Component): Field[] {
  return components.flatMap((c): Field[] => {
    if (c.type === 1) return fields(c['components'] ?? [], c)
    if (c.type === 10) return [{ kind: 'display', content: c['content'] ?? '', id: c['id'] }]
    const inner = c.type === 18 ? c['component'] : c
    if (!inner) return []
    const base: Labelled = { customId: inner['custom_id'], label: (c.type === 18 ? c['label'] : inner['label']) ?? '', description: c.type === 18 ? c['description'] : undefined, id: inner['id'], parentId: c.type === 18 ? c['id'] : row?.['id'], row: Boolean(row) }
    const required: boolean = inner['required'] ?? true
    const options: Option[] = inner['options'] ?? []
    if (inner.type === 4)
      return [{ ...base, kind: 'text', style: inner['style'] ?? 1, placeholder: inner['placeholder'], required, min: inner['min_length'], max: inner['max_length'], value: inner['value'] ?? '' }]
    if (inner.type === 19) return [{ ...base, label: base.label || 'Files', kind: 'file', max: inner['max_values'] ?? 1, required }]
    // Selects, radios and checkboxes exist in modals only inside a Label, as in Discord.
    if (c.type !== 18) return []
    if (inner.type === 3 || (inner.type >= 5 && inner.type <= 8)) {
      const picked = inner.type === 3 ? defaults(options) : (inner['default_values'] ?? []).map((d: { id: string }) => d.id)
      return [{ ...base, kind: 'select', type: inner.type, options, channelTypes: inner['channel_types'], placeholder: inner['placeholder'], required, min: inner['min_values'] ?? 1, max: inner['max_values'] ?? 1, picked }]
    }
    if (inner.type === 21) return [{ ...base, kind: 'radio', options, required, picked: defaults(options).slice(0, 1) }]
    if (inner.type === 22) return [{ ...base, kind: 'checks', options, required, min: inner['min_values'] ?? 1, max: inner['max_values'] ?? options.length, picked: defaults(options) }]
    if (inner.type === 23) return [{ ...base, kind: 'checkbox', checked: Boolean(inner['default']) }]
    return []
  })
}

// Discord's rule: an empty answer passes only when the field is optional; any answer
// must fall within min and max.
const answered = (field: Choice, count: number) => (count === 0 ? !field.required : count >= ('min' in field ? field.min : 1) && count <= ('max' in field ? field.max : 1))

// Opened again it has the files he chose, and the field names them.
function chosen(el: HTMLInputElement | null, files: File[] = [], anew = false) {
  if (!el || (el.files?.length && !anew) || !files.length) return
  const had = new DataTransfer()
  for (const file of files) had.items.add(file)
  el.files = had.files
}

type Props = { modal: OpenModal; ctx: MarkdownContext; onClose: () => void; /** It opens again, as he left it. */ onAgain: () => void; onResult: (result: Awaited<ReturnType<typeof api.interaction>>) => void }

// A modal that answers another is a new dialog with its own fields, not the first one's.
export function ModalDialog(props: Props) {
  const shown = useRef({ modal: props.modal, serial: 0 })
  if (shown.current.modal !== props.modal) shown.current = { modal: props.modal, serial: shown.current.serial + 1 }
  return <ModalForm key={shown.current.serial} {...props} />
}

function ModalForm({ modal, ctx, onClose, onAgain, onResult }: Props) {
  const [list] = useState(() => fields(numbered(modal.data.components)))
  // The same form on the same message: a bot may give each opening its own id, and one that asks something else gets a fresh form.
  // What the bot had filled in is told by its length: this name is written on the device too.
  const { value: { values, picks, checks, files }, change, send, cancel, leave, waiting } = useKept(`form:${modal.channelId}:${modal.messageId}:${JSON.stringify([modal.data.title, modal.data.components], (k, v) => (k === 'value' && typeof v === 'string' ? v.length : v))}`, () => ({
    values: Object.fromEntries(list.flatMap((f) => (f.kind === 'text' ? [[f.customId, f.value]] : []))) as Record<string, string>,
    picks: Object.fromEntries(list.flatMap((f) => ('picked' in f ? [[f.customId, f.picked]] : []))) as Record<string, string[]>,
    checks: Object.fromEntries(list.flatMap((f) => (f.kind === 'checkbox' ? [[f.customId, f.checked]] : []))) as Record<string, boolean>,
    files: {} as Record<string, File[]>,
  }), pressOn(modal), (form) => {
    // On the device only what was written at length: a key or a password is asked for in a field of one line. Nor what
    // the chat would hide: a private key or a list of secrets takes several.
    const long = list.flatMap((f) => {
      const said = f.kind === 'text' && f.style === 2 ? form.values[f.customId] : undefined
      if (f.kind !== 'text' || !said?.trim() || said === f.value) return []
      const asked = `${f.label}:\n${said}`
      return displayText(asked) === asked ? [[f.customId, said]] : []
    })
    return long.length ? { ...form, files: {}, values: Object.fromEntries(long) } : null
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstText = list.find((f) => f.kind === 'text')
  const formId = useId()
  const pick = (customId: string, next: string[]) => change({ picks: { ...picks, [customId]: next } })

  // More than were asked for: the field names those that go, and he is told.
  const take = (field: Field & { kind: 'file' }, el: HTMLInputElement) => {
    const all = [...(el.files ?? [])], some = all.slice(0, field.max)
    if (some.length < all.length) chosen(el, some, true)
    setError(some.length < all.length ? `Up to ${field.max} files. The first ${field.max} are chosen.` : null)
    change({ files: { ...files, [field.customId]: some } })
  }

  const submit = async () => {
    setBusy(true)
    setError(null)
    const answer = async () => {
      const components = []
      for (const f of list) {
        if (f.kind === 'display') {
          components.push({ type: 10, id: f.id })
          continue
        }
        const ids = { customId: f.customId, id: f.id, parentId: f.parentId, row: f.row }
        if (f.kind === 'text') components.push({ ...ids, type: 4, value: values[f.customId] ?? '' })
        else if (f.kind === 'file') {
          const attachmentIds = []
          for (const file of files[f.customId] ?? []) attachmentIds.push((await api.upload(file, file.name)).id)
          components.push({ ...ids, type: 19, attachmentIds })
        } else if (f.kind === 'select') components.push({ ...ids, type: f.type, values: picks[f.customId] ?? [] })
        else if (f.kind === 'radio') components.push({ ...ids, type: 21, value: picks[f.customId]?.[0] ?? null })
        else if (f.kind === 'checks') components.push({ ...ids, type: 22, values: picks[f.customId] ?? [] })
        else components.push({ ...ids, type: 23, value: Boolean(checks[f.customId]) })
      }
      const result = await api.interaction({ type: 'modal', channelId: modal.channelId, messageId: modal.messageId, customId: modal.data.custom_id, components })
      // Nobody took the answers (the bot is down or slow): they stay here to send again.
      if (!result.acknowledged) throw new Error("The bot didn't answer. Try again.")
      // Its question ended meanwhile: what he wrote or chose is still his, here and in the bot's private answer.
      if ((result.data as { outcome?: unknown } | null)?.outcome === 'gone') throw new Error('This question is closed. Your answer was not sent.')
      return result
    }
    try {
      const result = await send(answer(), 'The form was not sent.')
      onClose()
      onResult(result)
    } catch (e) {
      setError(failureText(e, 'The form was not sent.'))
    } finally {
      setBusy(false)
    }
  }

  const invalid = list.some((f) => {
    if (f.kind === 'text') {
      const value = values[f.customId] ?? ''
      return value.trim() ? value.length < (f.min ?? 0) : f.required
    }
    if (f.kind === 'file') return f.required && !(files[f.customId]?.length ?? 0)
    if ('picked' in f) return !answered(f, picks[f.customId]?.length ?? 0)
    return false
  })

  // One thing asked, in the words of the title over it: said once, a screen reader still hears it.
  const said = (field: Labelled) => list.length === 1 && field.label.trim() === modal.data.title.trim()
  const head = (field: Labelled & { required?: boolean }) => (
    <>
      {said(field) ? <span className="visually-hidden">{field.label}</span> : <span className="field-label">
        <bdi>{field.label}</bdi>
        {field.required && <span className="required" aria-hidden="true">*</span>}
      </span>}
      {field.description && <span className="field-description" dir="auto">{field.description}</span>}
    </>
  )

  return (
    <Dialog
      title={modal.data.title}
      onClose={(away) => { if (away) leave(true); else cancel({ says: 'Answers discarded', open: onAgain }); onClose() }}
      onSubmit={() => void submit()}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button success" disabled={busy || invalid}>
            <Waits on={busy} failed={!!error} says={waiting && 'Waiting for the hub'}>Submit</Waits>
          </button>
        </>
      )}
    >
      {list.map((field, index) => {
        if (field.kind === 'display') return <Markdown key={index} text={field.content} ctx={ctx} />
        if (field.kind === 'file')
          return (
            <label key={field.customId} className="field">
              {head(field)}
              <input type="file" multiple={field.max > 1} ref={(el) => chosen(el, files[field.customId])} onChange={(e) => take(field, e.target)} />
            </label>
          )
        if (field.kind === 'select') {
          const options = field.type === 3 ? field.options : ctx.selectOptions?.(field.type, field.channelTypes, modal.channelId) ?? []
          return (
            <div key={field.customId} className="field">
              {head(field)}
              <SelectMenu options={options} min={field.min} max={field.max} placeholder={field.placeholder} picked={picks[field.customId] ?? []} optional={!field.required} label={field.label} onPick={(next) => pick(field.customId, next)} />
            </div>
          )
        }
        if (field.kind === 'radio')
          return (
            <div key={field.customId} className="field">
              {head(field)}
              <Radios name={field.customId} label={field.label} value={picks[field.customId]?.[0] ?? null} options={field.options.map((o) => ({ id: o.value, label: o.label, note: o.description }))} onChange={(value) => pick(field.customId, [value])} onClear={field.required ? undefined : () => pick(field.customId, [])} />
            </div>
          )
        if (field.kind === 'checks') {
          const picked = picks[field.customId] ?? []
          return (
            <div key={field.customId} className="field">
              {head(field)}
              <div className="settings-radios" role="group" aria-label={field.label}>
                {field.options.map((o) => {
                  const on = picked.includes(o.value)
                  return <Check key={o.value} label={o.label} note={o.description} checked={on} disabled={!on && picked.length >= field.max} onChange={() => pick(field.customId, on ? picked.filter((v) => v !== o.value) : [...picked, o.value])} />
                })}
              </div>
            </div>
          )
        }
        if (field.kind === 'checkbox')
          return (
            <div key={field.customId} className="field">
              <Check label={field.label} note={field.description} checked={Boolean(checks[field.customId])} onChange={() => change({ checks: { ...checks, [field.customId]: !checks[field.customId] } })} />
            </div>
          )
        const id = `${formId}-${index}`
        return (
          <div key={field.customId} className="field">
            <label className="field-head" htmlFor={id}>{head(field)}</label>
            {field.style === 2 ? (
              <textarea dir="auto" id={id} rows={4} value={values[field.customId] ?? ''} placeholder={field.placeholder} aria-required={field.required} minLength={field.min} maxLength={field.max} autoFocus={field === firstText} onChange={(e) => change({ values: { ...values, [field.customId]: e.target.value } })} />
            ) : (
              <PasteField id={id} autoCapitalize="sentences" autoCorrect="on" value={values[field.customId] ?? ''} placeholder={field.placeholder} aria-required={field.required} minLength={field.min} maxLength={field.max} autoFocus={field === firstText} onChange={(e) => change({ values: { ...values, [field.customId]: e.target.value } })} />
            )}
          </div>
        )
      })}
      <FormError>{error}</FormError>
    </Dialog>
  )
}
