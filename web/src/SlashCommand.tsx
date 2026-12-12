// Slash commands in the message box, as Discord's iPhone app has them (measured from his captures
// of 12 Dec, 33-slash-commands.css). "/" at the start of the box opens the picker over it: the
// commands he uses most on this device, then each app's commands under its name, and a tab an app
// along its foot. A picked command stays in the box as text, "/name" and each option as
// "name: value", typed inline; a layer under the text draws each option as a chip. The text is the
// box's own, so the box measures and wraps it as it does any text (Composer.tsx `fit`). Over the box
// a slim header: the app's picture, "/name", the options as pills (the one the caret is in filled
// with the accent; "optional" before the optional ones) and the focused option's description. An
// option with choices lists them over the header. The box's own round Send runs it.

import { handling, listen } from './perf.ts'
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { api, type Command, type CommandOption, type InteractionResult } from './api.ts'
import { Avatar } from './Avatar.tsx'
import { useBoxRoom } from './box-room.ts'
import { Icon } from './icons.tsx'
import { softKeyboardUp } from './keyboard.ts'
import { useStore } from './store.ts'
import { motion } from './text.ts'
import { isVocorum } from './vocorum-commands.tsx'

const VALUE_TYPES = new Set([3, 4, 5, 6, 7, 8, 9, 10, 11])
// Users, channels, roles and mentionables are picked from the list; typing only filters it.
const PICKED_TYPES = new Set([6, 7, 8, 9])
type Choice = { name: string; value: string | number; hint?: string; glyph?: ReactNode }

// Discord's words when a required option is empty and the command is sent.
export const REQUIRED = 'This option is required. Specify a value.'
const NOT_PICKED = 'Pick one from the list.'

/** A bot's command as listed: a subcommand is a command of its own ("/roll-out production"), as Discord lists them. */
export type Listed = Command & { base?: Command; sub?: string }
export function withSubcommands(commands: Command[]): Listed[] {
  return commands.flatMap((c) => {
    const subs = c.options.filter((o) => o.type === 1)
    return subs.length ? subs.map((s) => ({ ...c, id: `${c.id}:${s.name}`, name: `${c.name} ${s.name}`, description: s.description || c.description, options: s.options ?? [], base: c, sub: s.name })) : [c]
  })
}

// How often each command was used on this device: the picker's Frequently Used.
const USED = 'slash-used'
const usedKey = (c: Command) => `${isVocorum(c) ? `vocorum:${c.app ?? ''}` : 'bot'}:${c.name}`
function usedCounts(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(USED) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}
export function noteUsed(c: Command) {
  const counts = usedCounts()
  counts[usedKey(c)] = (counts[usedKey(c)] ?? 0) + 1
  try {
    localStorage.setItem(USED, JSON.stringify(counts))
  } catch {
    // A full or closed store: the list just has no history.
  }
}
const FREQUENT = 5
/** The picker's rows: with nothing typed after "/", those he used most (by count) first, then every row. */
export type PickerRows<T> = T[] & { frequent: number }
export function pickerRows<T extends Command>(rows: T[], query: string | false | undefined): PickerRows<T> {
  const counts = query === '' && rows.length ? usedCounts() : {}
  const frequent = rows.filter((c) => counts[usedKey(c)]).sort((a, b) => counts[usedKey(b)]! - counts[usedKey(a)]!).slice(0, FREQUENT)
  return Object.assign([...frequent, ...rows], { frequent: frequent.length })
}

// Vocorum's mark: our commands' picture, as an app's picture is its commands'.
export function VocorumMark({ size = 32 }: { size?: number }) {
  return (
    <span className="command-mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 48 48" width={size * 0.62} height={size * 0.62}>
        <path d="M12 14 24 34 36 14" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

export type CommandApp = { id: string; name: string; avatar?: string | null; machine?: string | null } | null
function AppMark({ command, app, size }: { command: Command; app: CommandApp; size: 'panel' | 'inline' }) {
  if (isVocorum(command) || !app) return <VocorumMark size={size === 'panel' ? 32 : 24} />
  return <Avatar id={app.id} name={app.name} size={size} version={app.avatar} machine={app.machine} />
}

// The picker: Discord's card over the box. A heading a section (Frequently Used with its clock, then
// each app by name), a row a command (the app's picture, "/name" over its description, the app's
// name at the end), and the apps as tabs along its foot that bring their section to the top.
export function CommandPicker({ rows, pick, onPick, onChoose, appOf, app }: { rows: PickerRows<Command>; pick: number; onPick: (index: number) => void; onChoose: (c: Command) => void; appOf: (c: Command) => string; app: CommandApp }) {
  const list = useRef<HTMLDivElement>(null)
  const sections: Array<{ key: string; title: string; start: number; end: number; first: Command }> = []
  if (rows.frequent) sections.push({ key: 'frequent', title: 'Frequently Used', start: 0, end: rows.frequent, first: rows[0]! })
  for (let i = rows.frequent; i < rows.length; i++) {
    const last = sections.at(-1)
    if (last && last.key !== 'frequent' && appOf(rows[i]!) === last.title) last.end = i + 1
    else sections.push({ key: `app-${sections.length}`, title: appOf(rows[i]!), start: i, end: i + 1, first: rows[i]! })
  }
  const [shown, setShown] = useState(0)
  // A row is marked by a mouse that moves onto it, never by one that only finds itself over a row
  // the list has just laid under it (the list opening where the last tap was).
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const hover = (e: React.MouseEvent, index: number) => {
    const was = pointer.current
    pointer.current = { x: e.clientX, y: e.clientY }
    if (was && (was.x !== e.clientX || was.y !== e.clientY)) onPick(index)
  }
  // The marked row stays in view as the arrows move it; only the list scrolls for it.
  useLayoutEffect(() => {
    const el = list.current, row = el?.querySelector<HTMLElement>('[aria-selected=true]')
    if (!el || !row) return
    // The first row of a section brings its heading with it.
    const prev = row.previousElementSibling as HTMLElement | null, top = prev?.classList.contains('commands-head') ? prev.offsetTop : row.offsetTop
    if (top < el.scrollTop) el.scrollTop = top
    else if (row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = row.offsetTop + row.offsetHeight - el.clientHeight
  }, [pick, rows.length])
  const heads = () => [...(list.current?.querySelectorAll<HTMLElement>('.commands-head') ?? [])]
  const spy = () => {
    const el = list.current
    if (!el) return
    const at = heads().filter((h) => h.offsetTop <= el.scrollTop + 1).length - 1
    setShown(el.scrollTop + el.clientHeight >= el.scrollHeight - 1 ? sections.length - 1 : Math.max(0, at))
  }
  const jump = (index: number) => {
    const el = list.current, head = heads()[index]
    if (!el || !head) return
    el.scrollTop = head.offsetTop
    setShown(index)
  }
  return (
    <div className="palette commands">
      <div className="commands-list" role="listbox" aria-label="Commands" ref={list} onScroll={handling('scroll', spy)}>
        {sections.map((s) => (
          <Fragment key={s.key}>
            <div className="commands-head" role="presentation">
              {s.key === 'frequent' && <Icon name="clock" size={12} />}
              <span>{s.title}</span>
            </div>
            {rows.slice(s.start, s.end).map((c, k) => {
              const index = s.start + k
              return (
                <button key={`${s.key}:${c.id}`} type="button" role="option" aria-selected={index === pick} className={`slash-item command${index === pick ? ' on' : ''}${isVocorum(c) ? ' vocorum' : ''}`} onMouseMove={(e) => hover(e, index)} onMouseDown={(e) => e.preventDefault()} onClick={() => onChoose(c)}>
                  <AppMark command={c} app={app} size="panel" />
                  <span className="command-text">
                    <span className="slash-name"><span className="slash-mark">/</span>{c.name}</span>
                    {c.description && <span className="command-description">{c.description}</span>}
                  </span>
                  <span className="command-app">{appOf(c)}</span>
                </button>
              )
            })}
          </Fragment>
        ))}
      </div>
      <div className="commands-tabs" role="toolbar" aria-label="Apps">
        {sections.map((s, i) => (
          <button key={s.key} type="button" className={`commands-tab${i === shown ? ' on' : ''}`} aria-label={s.title} aria-pressed={i === shown} onMouseDown={(e) => e.preventDefault()} onClick={() => jump(i)}>
            {s.key === 'frequent' ? <Icon name="clock" size={20} /> : <AppMark command={s.first} app={app} size="inline" />}
          </button>
        ))}
      </div>
    </div>
  )
}

// A picked command's options in the box's text: "name: value" after "/name", in any order.
type Segment = { option: CommandOption; start: number; after: number; valueStart: number; valueEnd: number; value: string }
function segmentsOf(text: string, head: string, options: CommandOption[]): Segment[] {
  if (!options.length || !text.startsWith(head)) return []
  const names = [...options].sort((a, b) => b.name.length - a.name.length).map((o) => o.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`(\\s)(${names.join('|')}):`, 'g')
  re.lastIndex = head.length
  const found: Array<{ option: CommandOption; start: number; after: number }> = []
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const option = options.find((o) => o.name === m![2])!
    if (found.some((f) => f.option === option)) continue
    const start = m.index + 1
    found.push({ option, start, after: start + option.name.length + 1 })
  }
  return found.map((f, i) => {
    const end = found[i + 1]?.start ?? text.length
    const raw = text.slice(f.after, end), value = raw.trim()
    const valueStart = value ? f.after + raw.length - raw.trimStart().length : f.after + (text[f.after] === ' ' ? 1 : 0)
    return { ...f, valueStart, valueEnd: valueStart + value.length, value }
  })
}

type Upload = { name: string; id?: string; uploading: boolean }

/** A picked command in the box: its header, its chips, its Send and its keys (Composer.tsx). */
export function useSlashCommand({
  command,
  setCommand,
  text,
  caret,
  replaceRange,
  textarea,
  channelId,
  channels,
  desktop,
  app,
  onResult,
  onError,
}: {
  command: Listed | null
  setCommand: (c: Listed | null) => void
  text: string
  caret: number
  replaceRange: (start: number, end: number, insert: string, select?: [number, number]) => void
  textarea: RefObject<HTMLTextAreaElement | null>
  channelId: string
  channels: Array<{ id: string; name: string }>
  desktop: boolean
  app: CommandApp
  onResult: (result: InteractionResult, name: string) => void
  onError: (message: string) => void
}) {
  const base = command?.base ?? command
  const head = command ? `/${command.name}` : ''
  const options = (command?.options ?? []).filter((o) => VALUE_TYPES.has(o.type))
  const segments = command ? segmentsOf(text, head, options) : []
  const segment = (name: string) => segments.find((s) => s.option.name === name)
  // The option the caret is in: from its name to where the next one starts.
  const at = caret > head.length ? segments.filter((s) => s.start < caret).at(-1) : undefined
  const focused = at?.option

  const [picked, setPicked] = useState<Record<string, { label: string; value: string }>>({})
  const [files, setFiles] = useState<Record<string, Upload>>({})
  const [found, setFound] = useState<Choice[]>([])
  const [choicePick, setChoicePick] = useState<number | null>(null)
  const [closed, setClosed] = useState<string | null>(null)
  const [miss, setMiss] = useState<{ name: string; words: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const listId = useId()
  const hub = useStore((d) => d.state)
  const guildId = hub?.channels.find((c) => c.id === channelId)?.guild_id ?? hub?.threads.find((c) => c.id === channelId)?.guild_id ?? hub?.guild.id ?? ''

  // A new command starts clean.
  useEffect(() => {
    setPicked({})
    setFiles({})
    setFound([])
    setMiss(null)
    setError(null)
    setClosed(null)
  }, [command?.id])
  // The command's name gone from the box (Backspace, a cut, a select-all and type): the command goes, the text stays.
  useEffect(() => {
    if (command && !text.startsWith(head)) setCommand(null)
  }, [command, text, head, setCommand])

  const typed = (option: CommandOption, raw: string) => (option.type === 4 ? Number.parseInt(raw, 10) : option.type === 10 ? Number(raw) : option.type === 5 ? /^(true|yes)$/i.test(raw) : raw)
  // What an option sends: undefined when it is empty, null when what is typed cannot be sent.
  const valueOf = (option: CommandOption): string | number | boolean | undefined | null => {
    const s = segment(option.name)
    if (!s || !s.value) return undefined
    if (option.type === 11) return files[option.name]?.id && files[option.name]!.name === s.value ? files[option.name]!.id! : null
    if (PICKED_TYPES.has(option.type)) return picked[option.name]?.label === s.value ? picked[option.name]!.value : null
    const choice = option.choices?.find((c) => c.name.toLowerCase() === s.value.toLowerCase() || String(c.value) === s.value)
    if (choice) return choice.value
    const v = typed(option, s.value)
    return typeof v === 'number' && Number.isNaN(v) ? null : v
  }
  const built = (focus?: CommandOption, typedNow?: string) => {
    const list = options.flatMap((o) => {
      if (o === focus) return [{ name: o.name, type: o.type, value: typedNow ?? segment(o.name)?.value ?? '', focused: true }]
      const v = valueOf(o)
      return v === undefined || v === null ? [] : [{ name: o.name, type: o.type, value: v }]
    })
    return command?.sub ? [{ name: command.sub, type: 1, options: list }] : list
  }

  // The bot's choices for an option with autocomplete, for what is typed in it.
  const focusedValue = at?.value ?? ''
  useEffect(() => {
    window.clearTimeout(timer.current)
    if (!focused?.autocomplete || !base) return
    const option = focused, value = focusedValue
    // Only the answer for what is typed now is shown: one that comes back after a newer keystroke, or after
    // the caret left the option, is dropped (on a slow phone the answers can come back out of order).
    let current = true
    timer.current = window.setTimeout(async () => {
      const result = await api.autocomplete(channelId, base.name, built(option, value), option.name).catch(() => ({ choices: [] }))
      if (current) setFound(result.choices)
    }, 200)
    return () => {
      current = false
      window.clearTimeout(timer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused?.name, focusedValue, base?.name])

  // Choices for the focused option: static choices, true/false, channels, people, roles or the bot's autocomplete.
  const typedText = focusedValue.toLowerCase()
  const mentionText = typedText.replace(/^@/, '')
  const members = hub?.members?.[guildId] ? new Set(hub.members[guildId]!.map((m) => m.user_id)) : null
  const people = (): Choice[] =>
    (hub?.users ?? [])
      .filter((u) => (!members || members.has(u.id)) && ((u.global_name ?? '').toLowerCase().includes(mentionText) || u.username.toLowerCase().includes(mentionText)))
      .slice(0, 10)
      .map((u) => ({ name: `@${u.global_name ?? u.username}`, value: u.id, hint: u.username, glyph: '@' }))
  const roles = (): Choice[] =>
    (hub?.roles?.[guildId] ?? [])
      .filter((r) => r.name.replace(/^@/, '').toLowerCase().includes(mentionText))
      .map((r) => ({ name: r.name.startsWith('@') ? r.name : `@${r.name}`, value: r.id, hint: 'Role', glyph: '@' }))
  // A choice already in the box lists them all, so the others can be picked instead.
  const chosenAlready = Boolean(focused && focused.choices?.some((c) => c.name === at?.value))
  const listed: Choice[] = !focused || closed === focused.name
    ? []
    : focused.choices?.length
      ? focused.choices.filter((c) => chosenAlready || c.name.toLowerCase().includes(typedText))
      : focused.type === 5
        ? [{ name: 'True', value: 'true' }, { name: 'False', value: 'false' }]
        : focused.type === 7
          ? channels.filter((c) => c.name.toLowerCase().includes(typedText.replace(/^#/, ''))).map((c) => ({ name: `#${c.name}`, value: c.id }))
          : focused.type === 6
            ? people()
            : focused.type === 8
              ? roles()
              : focused.type === 9
                ? [...people(), ...roles()]
                : focused.autocomplete
                  ? found
                  : []
  // The highlighted choice: the one the arrows moved to, else the one in the box, else the first of
  // a list that must be picked from. Free text and autocomplete start with none, so Enter runs it.
  const inBox = focused && at?.value ? listed.findIndex((c) => c.name === at.value || (picked[focused.name]?.label === at.value && String(c.value) === picked[focused.name]!.value)) : -1
  const marked = choicePick ?? (inBox >= 0 ? inBox : focused && PICKED_TYPES.has(focused.type) && (focused.required || typedText) ? 0 : -1)
  useEffect(() => setChoicePick(null), [focused?.name, typedText])
  useEffect(() => setClosed(null), [focused?.name])
  // The marked choice in view, as the arrows move it and when the list opens on the one in the box.
  useEffect(() => {
    const row = marked >= 0 ? document.getElementById(`${listId}-${marked}`) : null, list = row?.parentElement
    if (!row || !list) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
  }, [listId, marked, focused?.name])

  // The box names the open list and its marked choice, as a field with a list does.
  const listOpen = Boolean(focused && listed.length), activeId = listOpen && marked >= 0 ? `${listId}-${marked}` : null
  useEffect(() => {
    const el = textarea.current
    if (!el) return
    if (listOpen) el.setAttribute('aria-controls', listId)
    else el.removeAttribute('aria-controls')
    if (activeId) el.setAttribute('aria-activedescendant', activeId)
    else el.removeAttribute('aria-activedescendant')
  }, [textarea, listOpen, activeId, listId])

  // Put the caret in an option's chip, adding the chip at the end when it is not in the box.
  const chipText = (o: CommandOption) => `${o.name}: `
  const focusOption = (o: CommandOption, from = text) => {
    const s = segmentsOf(from, head, options).find((x) => x.option === o)
    if (s) return replaceRange(0, text.length, from, [s.valueEnd, s.valueEnd])
    const next = `${from.replace(/\s+$/, '')} ${chipText(o)}`
    replaceRange(0, text.length, next, [next.length, next.length])
  }
  const fileInputs = useRef<HTMLDivElement>(null)
  const openFile = (o: CommandOption) => fileInputs.current?.querySelector<HTMLInputElement>(`input[data-option="${CSS.escape(o.name)}"]`)?.click()
  const tapPill = (o: CommandOption) => {
    setClosed(null)
    focusOption(o)
    if (o.type === 11) openFile(o)
  }
  // A tap in a file's chip picks the file, as its field did.
  useEffect(() => {
    const el = textarea.current
    if (!el || !options.some((o) => o.type === 11)) return
    const click = () => {
      const s = segmentsOf(el.value, head, options).filter((x) => x.start < el.selectionStart).at(-1)
      if (s?.option.type === 11) openFile(s.option)
    }
    el.addEventListener('click', click)
    return () => el.removeEventListener('click', click)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command?.id, textarea.current])

  const choose = (option: CommandOption, choice: Choice) => {
    const s = segment(option.name)
    if (!s) return
    if (PICKED_TYPES.has(option.type)) setPicked((p) => ({ ...p, [option.name]: { label: choice.name, value: String(choice.value) } }))
    if (miss?.name === option.name) setMiss(null)
    let next = `${text.slice(0, s.valueStart)}${choice.name}${text.slice(s.valueEnd)}`
    let caretAt = s.valueStart + choice.name.length
    // Move on to the next required option still empty, as Discord does; else the caret after the choice.
    const others = segmentsOf(next, head, options)
    const empty = options.find((o) => o.required && o !== option && !others.find((x) => x.option === o)?.value)
    if (empty) {
      const there = others.find((x) => x.option === empty)
      if (there) caretAt = there.valueEnd
      else {
        next = `${next.replace(/\s+$/, '')} ${chipText(empty)}`
        caretAt = next.length
      }
    } else if (caretAt === next.length) {
      next += ' '
      caretAt = next.length
    }
    setClosed(empty ? null : option.name)
    replaceRange(0, text.length, next, [caretAt, caretAt])
  }

  // A file option uploads the file as soon as it is picked; its value is the attachment's id. Only the
  // file picked last counts: an earlier upload that finishes later is ignored.
  // A result that lands after the command was switched or removed belongs to no one: it is dropped.
  const latestFile = useRef<Record<string, File>>({})
  // Each command in the box, a turn: a pick, even of the same command again, is a new one.
  const turn = useRef(0)
  const turnOf = useRef<Listed | null>(null)
  if (turnOf.current !== command) {
    turnOf.current = command
    turn.current++
  }
  const commandNow = useRef(command?.id)
  commandNow.current = command?.id
  useEffect(() => { latestFile.current = {} }, [command?.id])
  const attach = async (option: CommandOption, file: File) => {
    const owner = command?.id
    latestFile.current[option.name] = file
    const latest = () => commandNow.current === owner && latestFile.current[option.name] === file
    setFiles((f) => ({ ...f, [option.name]: { name: file.name, uploading: true } }))
    setError(null)
    const el = textarea.current, now = el?.value ?? text
    const s = segmentsOf(now, head, options).find((x) => x.option === option)
    const next = s ? `${now.slice(0, s.valueStart)}${file.name}${now.slice(s.valueEnd)}` : `${now.replace(/\s+$/, '')} ${chipText(option)}${file.name}`
    replaceRange(0, now.length, next, [next.length, next.length])
    try {
      const attachment = await api.upload(file, file.name)
      if (latest()) setFiles((f) => ({ ...f, [option.name]: { name: file.name, id: attachment.id, uploading: false } }))
    } catch (e) {
      if (!latest()) return
      setFiles((f) => { const { [option.name]: _, ...rest } = f; return rest })
      setError(`Could not upload ${file.name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const uploading = Object.values(files).find((f) => f.uploading)

  // A file dropped or pasted while a command is up (Composer.tsx routes it here first): it fills the file
  // option the caret is in, or else the command's only file option, when that option is empty. False, and
  // nothing changes, when there is none, it is ambiguous, the command is sending or a file is still
  // uploading, or it would replace a value: the caller then decides (a short note, not the next message).
  const takeFile = (file: File): boolean => {
    if (!command || busy || submitting.current || uploading) return false
    const fileOptions = options.filter((o) => o.type === 11)
    const empty = (o: CommandOption) => !segment(o.name)?.value && !files[o.name]
    const target = focused?.type === 11 ? focused : fileOptions.length === 1 ? fileOptions[0] : undefined
    if (!target || !empty(target)) return false
    void attach(target, file)
    return true
  }

  const finish = (c: Listed, result: InteractionResult) => {
    noteUsed(c)
    onResult(result, (c.base ?? c).name)
  }
  const run = async () => {
    if (!command || !base || submitting.current || uploading) return
    const mine = turn.current
    // What is required and empty, or typed and never picked: Discord's word under the header, the caret in it.
    const wanting = options.find((o) => (o.required && valueOf(o) === undefined) || valueOf(o) === null)
    if (wanting) {
      setMiss({ name: wanting.name, words: valueOf(wanting) === null ? NOT_PICKED : REQUIRED })
      setClosed(null)
      return focusOption(wanting)
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.command(channelId, base.name, built())
      // The box moved on while the bot answered (the command taken away, another typed or picked, the
      // same one picked again): the run is still said, and what is in the box now is left alone.
      const still = turn.current === mine
      if (!result.acknowledged) {
        if (still) setError(`The bot did not acknowledge /${base.name} within 3 seconds. Check the thread before trying again. Ref ${result.interactionId}.`)
        else onError(`The bot did not acknowledge /${base.name} within 3 seconds. Check the thread before trying again. Ref ${result.interactionId}.`)
        return
      }
      finish(command, result)
      if (!still) return
      setCommand(null)
      replaceRange(0, (textarea.current?.value ?? text).length, '')
    } catch (e) {
      if (turn.current === mine) setError(e instanceof Error ? e.message : String(e))
      else onError(e instanceof Error ? e.message : String(e))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  // Picked from the list: a command with no options goes at once, as on Discord; any other stays in the box.
  const pick = (c: Listed) => {
    const values = c.options.filter((o) => VALUE_TYPES.has(o.type))
    if (!values.length) {
      replaceRange(0, text.length, '')
      setCommand(null)
      void api.command(channelId, (c.base ?? c).name, c.sub ? [{ name: c.sub, type: 1, options: [] }] : []).then(
        (result) => (result.acknowledged ? finish(c, result) : onError(`The bot did not acknowledge /${(c.base ?? c).name} within 3 seconds. Check the thread before trying again. Ref ${result.interactionId}.`)),
        (e: unknown) => onError(e instanceof Error ? e.message : String(e)),
      )
      return
    }
    setCommand(c)
    const first = values.find((o) => o.required)
    const next = `/${c.name} ${first ? chipText(first) : ''}`
    replaceRange(0, text.length, next, [next.length, next.length])
  }
  const cancel = () => {
    setCommand(null)
    replaceRange(0, text.length, '')
  }

  // The keys, before the box's own (Composer.tsx). True: handled here.
  const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!command) return false
    const open = listed.length > 0
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setChoicePick(e.key === 'ArrowDown' ? (marked + 1) % listed.length : marked <= 0 ? listed.length - 1 : marked - 1)
      return true
    }
    // Enter or Tab takes the highlighted choice; Enter also takes the only one left.
    if (open && focused && !e.shiftKey && !e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === 'Tab')) {
      const choice = listed[marked] ?? (e.key === 'Enter' && listed.length === 1 ? listed[0] : undefined)
      if (choice && at?.value !== choice.name) {
        e.preventDefault()
        if (!e.repeat) choose(focused, choice)
        return true
      }
    }
    if (e.key === 'Enter') {
      // A command is one line. A touch screen's own Return runs nothing (Send does); a keyboard's Enter runs it.
      e.preventDefault()
      const touch = window.matchMedia('(pointer: coarse)').matches && softKeyboardUp()
      if (!touch && !e.shiftKey && !e.repeat && !e.nativeEvent.isComposing) void run()
      return true
    }
    // Backspace at the command's name takes the command away, and the box is empty: with no x over
    // the box (Discord's has none), it is the way out on a phone. In an empty chip it takes the chip.
    const el = e.currentTarget
    if (e.key === 'Backspace' && el.selectionStart === el.selectionEnd) {
      const at = el.selectionStart
      if (at <= head.length + 1) {
        e.preventDefault()
        cancel()
        return true
      }
      const empty = segments.find((s) => !s.value && s.valueStart === at)
      if (empty) {
        e.preventDefault()
        replaceRange(empty.start, text[at] === ' ' ? at + 1 : at, '', [empty.start, empty.start])
        return true
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (open && focused) setClosed(focused.name)
      else cancel()
      return true
    }
    return false
  }

  // What is still wanting: said until the option has a value it can send.
  const wantingOption = miss && options.find((o) => o.name === miss.name)
  const wanting = wantingOption && [undefined, null].includes(valueOf(wantingOption) as null) ? miss : null
  const header = command && base && (
    <SlashHeader
      command={command}
      app={app}
      options={options}
      focused={focused}
      inBox={(o) => Boolean(segment(o.name))}
      miss={wanting}
      uploading={uploading?.name}
      error={error}
      onPill={tapPill}
      choices={
        focused && listed.length > 0 ? (
          <div key={focused.name} className="palette slash-choices" role="listbox" id={listId} aria-label={focused.name}>
            {listed.map((choice, index) => (
              <button key={String(choice.value)} type="button" id={`${listId}-${index}`} role="option" aria-selected={index === marked} tabIndex={-1} className={`slash-item${index === marked ? ' on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(focused, choice)}>
                {choice.glyph && <span className="suggest-glyph">{choice.glyph}</span>}
                <span className="slash-name">{choice.glyph ? choice.name.replace(/^@/, '') : choice.name}</span>
                {choice.hint && <span className="muted">{choice.hint}</span>}
              </button>
            ))}
          </div>
        ) : null
      }
      files={
        <div ref={fileInputs} hidden>
          {options.filter((o) => o.type === 11).map((o) => (
            <input key={o.name} type="file" data-option={o.name} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void attach(o, file) }} />
          ))}
        </div>
      }
    />
  )
  const backdrop = command && <Chips textarea={textarea} text={text} segments={segments} miss={wanting?.name ?? null} />
  // The box's round Send runs the command (a computer has none: Enter runs it, as Discord's).
  const send = command && !desktop && (
    <button
      type="button"
      className="icon-button send slash-send"
      disabled={busy || Boolean(uploading)}
      aria-label="Run command"
      title="Run (Enter)"
      onPointerDown={(e) => { if (e.pointerType !== 'mouse' && document.activeElement === textarea.current) e.preventDefault() }}
      onClick={() => void run()}
    >
      <SendGlyph />
    </button>
  )
  return { header, backdrop, send, keyDown, pick, run, takeFile }
}

// Discord's filled arrow, as on the box's own Send.
function SendGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4.2 3.9c-.6-.3-1.2.3-.9.9L7.8 12l-4.5 7.2c-.3.6.3 1.2.9.9l16.9-7.3c.6-.3.6-1.2 0-1.5Z" />
    </svg>
  )
}

function SlashHeader({ command, app, options, focused, inBox, miss, uploading, error, onPill, choices, files }: {
  command: Listed
  app: CommandApp
  options: CommandOption[]
  focused: CommandOption | undefined
  inBox: (o: CommandOption) => boolean
  miss: { name: string; words: string } | null
  uploading?: string
  error: string | null
  onPill: (o: CommandOption) => void
  choices: ReactNode
  files: ReactNode
}) {
  // The choices over the header, sized from the room between the chat's header and the box (box-room.ts).
  const wrap = useRef<HTMLDivElement>(null)
  useBoxRoom(wrap)
  const required = options.filter((o) => o.required), optional = options.filter((o) => !o.required)
  // One row of pills that scrolls sideways, as Discord's: the focused one is brought into view as the
  // caret moves into its chip. Only the row scrolls, never the page.
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = row.current, on = el?.querySelector<HTMLElement>('.slash-pill.on')
    if (!el || !on) return
    const left = on.offsetLeft - el.offsetLeft, right = left + on.offsetWidth, pad = 16
    if (left - pad < el.scrollLeft) el.scrollTo({ left: Math.max(0, left - pad), behavior: motion() })
    else if (right + pad > el.scrollLeft + el.clientWidth) el.scrollTo({ left: right + pad - el.clientWidth, behavior: motion() })
  }, [focused])
  const pill = (o: CommandOption) => (
    <button
      key={o.name}
      type="button"
      className={`slash-pill${focused === o ? ' on' : ''}${miss?.name === o.name ? ' missing' : ''}${inBox(o) ? ' set' : ''}`}
      aria-pressed={focused === o}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onPill(o)}
    >
      {o.name}
    </button>
  )
  const line = miss ? miss.words : uploading ? `Uploading ${uploading}…` : (focused?.description ?? command.description)
  return (
    <div className="slash-command" ref={wrap}>
      {choices}
      <div className="slash-head" role="group" aria-label={`/${command.name}`}>
        <div className="slash-head-row">
          <AppMark command={command} app={app} size="inline" />
          <span className="slash-head-name"><span className="slash-mark">/</span>{command.name}</span>
          {options.length > 0 && <span className="slash-head-rule" aria-hidden="true" />}
          {options.length > 0 && (
            // A sideways drag here is the row's own, never the way back to the list.
            <div className="slash-pills" ref={row} data-swipe="off">
              {required.map(pill)}
              {optional.length > 0 && <span className="slash-optional">optional</span>}
              {optional.map(pill)}
            </div>
          )}
        </div>
        {line && <div className={`slash-head-line${miss ? ' missing' : ''}`} role={miss ? 'alert' : 'status'}>{line}</div>}
        {error && <div className="error slash-error" role="alert">{error}</div>}
      </div>
      {files}
    </div>
  )
}

// The chips: a layer under the box's text, the same text in the same box, each option drawn on its
// grey ground. It only paints; the text, its caret and its height are the box's.
const MIRRORED = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'whiteSpace', 'wordBreak', 'overflowWrap'] as const
function Chips({ textarea, text, segments, miss }: { textarea: RefObject<HTMLTextAreaElement | null>; text: string; segments: Segment[]; miss: string | null }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = textarea.current, box = layer.current
    if (!el || !box) return
    const place = () => {
      const style = getComputedStyle(el)
      for (const prop of MIRRORED) box.style[prop] = style[prop]
      Object.assign(box.style, { left: `${el.offsetLeft + el.clientLeft}px`, top: `${el.offsetTop + el.clientTop}px`, width: `${el.clientWidth}px`, height: `${el.clientHeight}px` })
      ;(box.firstElementChild as HTMLElement | null)?.style.setProperty('translate', `0 ${-el.scrollTop}px`)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(el)
    const unlisten = listen(el, 'scroll', place, { passive: true })
    return () => {
      watch.disconnect()
      unlisten()
    }
    // The box itself: a resize or a scroll of it re-places the layer; its text is drawn by React.
  }, [textarea])
  const parts: ReactNode[] = []
  let from = 0
  for (const s of segments) {
    const end = Math.max(s.valueEnd, s.after + (text[s.after] === ' ' ? 1 : 0))
    parts.push(text.slice(from, s.start), <mark key={s.option.name} className={`slash-ink${miss === s.option.name ? ' missing' : ''}`}>{text.slice(s.start, end)}</mark>)
    from = end
  }
  parts.push(text.slice(from), '\u200b')
  return (
    <div className="slash-backdrop" ref={layer} aria-hidden="true">
      <div>{parts}</div>
    </div>
  )
}
