// Slash commands in the message box, as Discord's iPhone app has them (measured from captures,
// 33-slash-commands.css). "/" at the start of the box opens the picker over it: the
// commands he uses most on this device, then each app's commands under its name, and a tab an app
// along its foot. A picked command stays in the box as text, "/name" and each option as
// "name: value", typed inline; a layer under the text draws each option as a chip. The text is the
// box's own, so the box measures and wraps it as it does any text (Composer.tsx `fit`). Words typed
// after it go into its options by themselves (command-text.ts); those with none to go to stay in the
// box when the command goes. Over the box a slim header: the app's picture, "/name", the options as
// pills (the one the caret is in filled with the accent; "optional" before the optional ones) and the
// focused option's description. An option with choices lists them over the header. The box's own
// round Send runs it.

import { handling, listen } from './perf.ts'
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { api, type Command, type CommandOption, type InteractionResult } from './api.ts'
import { Avatar } from './Avatar.tsx'
import { useBoxRoom } from './box-room.ts'
import { Icon, VocorumGlyph } from './icons.tsx'
import { written } from './highlight.tsx'
import { KEYBOARD_EVENT, softwareReturn } from './keyboard.ts'
import { Outlines } from './Outlines.tsx'
import { byId, RELOAD, store, useStore } from './store.ts'
import { catalogueKey, modelsNamed, modelSuggestions, notePick } from './models.ts'
import { writer } from './input-owner.ts'
import { ErrorRow } from './ErrorRow.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { keptCommand } from './command-draft.ts'
import { AFTER, atSlash, fromSlash, hasName, intoOptions, isRoom, looseWords, plainText, roomy, segmentsOf, withChip, withTyped, withValue, withoutChip, type Segment } from './command-text.ts'
import { CommandUnreadable, commandDrafts, sameCommand, type CommandForm, type CommandRevision, type RecoveredCommand } from './outbox.ts'
import { fadeEnds, wheelAlong } from './row-ends.ts'
import { motion } from './text.ts'
import { beforeInvite, hasInvite, inviteOption, reservedInvite } from './invite-input.ts'
import { isVocorum } from './vocorum-commands.tsx'
import { because, failureText } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { WaitLine } from './WaitRing.tsx'
import { useWordFirst } from './word-first.ts'
import { found as fitting } from '../../src/finder.ts'

const VALUE_TYPES = new Set([3, 4, 5, 6, 7, 8, 9, 10, 11])
function watchKeyboard(change: () => void) {
  window.addEventListener(KEYBOARD_EVENT, change)
  window.addEventListener('vocorum:viewport', change)
  return () => {
    window.removeEventListener(KEYBOARD_EVENT, change)
    window.removeEventListener('vocorum:viewport', change)
  }
}

// Users, channels, roles and mentionables are picked from the list; typing only filters it.
const PICKED_TYPES = new Set([6, 7, 8, 9])
type Choice = { name: string; value: string | number; hint?: string; glyph?: ReactNode }
// Nothing filled in: always the same one, so a box that starts clean is not drawn a second time for it.
const NO_FORMS: RecoveredCommand[] = [], NO_CHOICES: Choice[] = [], NO_PICKS: CommandForm['picked'] = {}, NO_FILES: Record<string, Upload> = {}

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

/** The commands of the chat's agent that can be typed there. "invite" is the app's own. */
export const typedCommands = (commands: Command[]) => withSubcommands(commands.filter((c) => !reservedInvite(c.name)))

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
      <VocorumGlyph size={size * 0.62} round />
    </span>
  )
}

export type CommandApp = { id: string; name: string; avatar?: string | null; machine?: string | null } | null
function AppMark({ command, app, size }: { command: Command; app: CommandApp; size: 'panel' | 'inline' }) {
  if (isVocorum(command) || !app) return <VocorumMark size={size === 'panel' ? 32 : 24} />
  return <Avatar immediate id={app.id} size={size} version={app.avatar} machine={app.machine} />
}

// Arrows move the highlight without moving focus out of the message box.
// Scroll only the option's own list, never the chat or the page behind it.
export function revealChoice(row: HTMLElement | null | undefined) {
  const list = row?.parentElement
  if (!row || !list) return
  const prev = row.previousElementSibling
  const top = prev instanceof HTMLElement && prev.classList.contains('commands-head') ? prev.offsetTop : row.offsetTop
  const bottom = row.offsetTop + row.offsetHeight
  if (top < list.scrollTop) list.scrollTop = top
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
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
  const byPointer = useRef(false)
  const hover = (e: React.MouseEvent, index: number) => {
    const was = pointer.current
    pointer.current = { x: e.clientX, y: e.clientY }
    if (was && (was.x !== e.clientX || was.y !== e.clientY) && index !== pick) {
      byPointer.current = true
      onPick(index)
    }
  }
  // At rest the list ends on a whole row or heading, never one cut by the apps under it: it takes the
  // room the card gives it down to the last row that fits there whole, and scrolls to the rest. Only
  // for other rows: the box renders for many reasons, and a list measured anew without its height is
  // taller for a moment, which moved one at its end up.
  const laid = rows.map((c) => c.id).join(' ')
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const fit = () => {
      const from = el.scrollTop, atEnd = from > 0 && from + el.clientHeight >= el.scrollHeight - 1
      measure()
      const to = atEnd ? el.scrollHeight - el.clientHeight : from
      if (Math.abs(el.scrollTop - to) >= 1) el.scrollTop = to
    }
    const measure = () => {
      el.style.maxHeight = ''
      const room = el.clientHeight
      if (el.scrollHeight <= room + 1) return
      let end = 0
      for (const row of el.children) {
        const bottom = (row as HTMLElement).offsetTop + (row as HTMLElement).offsetHeight
        if (bottom > room + 0.5) break
        end = bottom
      }
      if (end > 0) el.style.maxHeight = `${end}px`
    }
    fit()
    const viewport = window.visualViewport
    window.addEventListener('resize', fit)
    viewport?.addEventListener('resize', fit)
    // The box tells the room over it (Composer.tsx, --above-box), and that changes with no resize: a
    // long draft gives way to the command, the + sheet goes down.
    const box = el.closest<HTMLElement>('.composer-box'), above = () => box?.style.getPropertyValue('--above-box')
    let room = above()
    const told = new MutationObserver(() => { if (room !== (room = above())) fit() })
    if (box) told.observe(box, { attributeFilter: ['style'] })
    return () => {
      told.disconnect()
      window.removeEventListener('resize', fit)
      viewport?.removeEventListener('resize', fit)
    }
  }, [laid])
  // After the list has its height: the marked row in view of it. One he points at stays where it is.
  useLayoutEffect(() => {
    if (byPointer.current) byPointer.current = false
    else revealChoice(list.current?.querySelector<HTMLElement>('[aria-selected=true]'))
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
              <span dir="auto">{s.title}</span>
            </div>
            {rows.slice(s.start, s.end).map((c, k) => {
              const index = s.start + k
              return (
                <button key={`${s.key}:${c.id}`} type="button" role="option" aria-selected={index === pick} className={`slash-item command${index === pick ? ' on' : ''}${isVocorum(c) ? ' vocorum' : ''}`} onMouseMove={(e) => hover(e, index)} onMouseDown={(e) => e.preventDefault()} onClick={() => onChoose(c)}>
                  <AppMark command={c} app={app} size="panel" />
                  <span className="command-text">
                    <span className="slash-name"><span className="slash-mark">/</span>{c.name}</span>
                    {c.description && <span className="command-description" dir="auto">{c.description}</span>}
                  </span>
                  <span className="command-app" dir="auto">{appOf(c)}</span>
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

type Upload = CommandForm['files'][string] & { consumed?: boolean }

/** A picked command in the box: its header, its chips, its Send and its keys (Composer.tsx). */
// How long a run the bot has not answered reads as still working before it may have run.
export const STILL_WORKING_MS = 15_000

const MAY_HAVE_RUN = 'Check the thread before sending again. This command may have run.'

export function useSlashCommand({
  command,
  setCommand,
  text,
  here,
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
  /** The text is this chat's: false for the moment the box still has the one he came from. */
  here: boolean
  caret: number
  replaceRange: (start: number, end: number, insert: string, select?: [number, number], from?: string) => void
  textarea: RefObject<HTMLTextAreaElement | null>
  channelId: string
  channels: Array<{ id: string; name: string }>
  desktop: boolean
  app: CommandApp
  onResult: (result: InteractionResult, name: string) => void
  onError: (why: unknown) => void
}) {
  const base = command?.base ?? command
  const head = command ? `/${command.name}` : ''
  const options = (command?.options ?? []).filter((o) => VALUE_TYPES.has(o.type))
  const segments = command ? segmentsOf(text, head, options) : []
  const segment = (name: string) => segments.find((s) => s.option.name === name)
  const loose = command && hasName(text, head) ? looseWords(text, head, options) : ''
  // The option the caret is in: from its name to its chip's end.
  const at = segments.find((s) => s.start < caret && caret <= s.end)
  const focused = at?.option

  // A picked choice stands in the box by its name, and the bot gets what it stands for. One he wrote over, or whose chip is
  // gone, is none.
  const [picks, setPicks] = useState(NO_PICKS)
  const held = JSON.stringify(options.flatMap((o) => (picks[o.name] && picks[o.name]!.label === segment(o.name)?.value ? [[o.name, picks[o.name]]] : [])))
  const picked = useMemo((): CommandForm['picked'] => Object.fromEntries(JSON.parse(held)), [held])
  const [files, setFiles] = useState(NO_FILES)
  // Generated option names alone are empty. Keep even unfinished values and uploads.
  const populated = segments.some(s => s.value) || Object.keys(files).length > 0 || Boolean(loose)
  const [found, setFound] = useState(NO_CHOICES)
  // The bot's choices, while asked for and when it did not answer; Retry asks again.
  const [asking, setAsking] = useState<'waiting' | 'failed' | null>(null)
  const [asked, askAgain] = useReducer((n: number) => n + 1, 0)
  const [choicePick, setChoicePick] = useState<number | null>(null)
  const [closed, setClosed] = useState<string | null>(null)
  const [miss, setMiss] = useState<{ name: string; words: string } | null>(null)
  const [busy, setBusy] = useState(false)
  // The strip stays as it was while the command is on its way.
  const shown = useRef(focused)
  if (!busy || !options.some((o) => o === shown.current)) shown.current = focused
  const [error, setError] = useState<string | null>(null)
  // In the box again from what was kept while he filled it in.
  const [back, setBack] = useState(false)
  const submitting = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const listId = useId()
  const hub = useStore((d) => d.state)
  const [pending, setPending] = useState(NO_FORMS)
  const scope = `${hub?.bot.id}:${hub?.guild.id}:${hub?.me.id}:${channelId}`
  const currentScope = useRef(scope)
  currentScope.current = scope
  const restoring = useRef<CommandForm | RecoveredCommand | null>(null)
  // Retry on a kept run: once it is back in the box (its text), it runs.
  const runRestored = useRef<string | null>(null)
  // The runs this box sent, while it is open: those are the ones still working for a while.
  const sentHere = useRef(new Set<string>())
  const retry = useRef<CommandRevision | undefined>(undefined)
  const reading = useRef(0)
  const refresh = useCallback(async () => {
    if (currentScope.current !== scope) return
    const mine = ++reading.current
    const forms = await commandDrafts(channelId).read()
    if (mine === reading.current && currentScope.current === scope) setPending((was) => (was.length || forms.length ? forms : was))
  }, [channelId, scope])
  useLayoutEffect(() => { restoring.current = null }, [refresh])
  useEffect(() => {
    setPending(NO_FORMS)
    void refresh()
    return () => { reading.current++ }
  }, [refresh])
  // Answered: no earlier unanswered run of it is left to warn about, from now on and not once the kept ones are read again.
  const settled = (runs: Array<{ id: string; name: string; saved: CommandRevision }>) => {
    reading.current++
    setPending((kept) => kept.filter((f) => !runs.some((r) => r.id === f.id && r.name === f.name)))
    void Promise.all(runs.map((r) => commandDrafts(channelId).ran(r, r.saved))).finally(refresh)
  }
  const guildId = (hub && (byId(hub.channels, channelId) ?? byId(hub.threads, channelId))?.guild_id) ?? hub?.guild.id ?? ''

  // Retry on a kept run: it is in the box again and runs, once what was picked is back too (the next effect).
  useEffect(() => {
    if (!command || restoring.current || runRestored.current === null || text !== runRestored.current) return
    runRestored.current = null
    void run()
  }, [command, text, picked, files])
  // A new command starts clean.
  useEffect(() => {
    const restored = command && restoring.current
    if (command) restoring.current = null
    setPicks(restored?.picked ?? NO_PICKS)
    setFiles(restored?.files ?? NO_FILES)
    setFound(NO_CHOICES)
    setMiss(null)
    setError(restored && 'saved' in restored ? MAY_HAVE_RUN : null)
    setBack(Boolean(restored) && !('saved' in restored!))
    setClosed(null)
  }, [command])
  // Back in the chat, or after a restart: the words in the box are the command he was filling in, once it is known here.
  useLayoutEffect(() => {
    const form = !here || command || !fromSlash(text) ? null : keptCommand(channelId, text)
    const c = form && withSubcommands(store.commandsFor(channelId)).find((row) => row.id === form.id && row.name === form.name)
    if (!c) return
    restoring.current = form
    setCommand(c)
  }, [here, command, text, channelId, hub, setCommand])
  // A late reply to a kept run (the bot answered after the hub stopped waiting, as a fresh bot can):
  // the command ran, so its note goes, and the box's own word about it, with the command where it stands as it ran.
  const replies = useStore((d) => d.messages[channelId]?.list)
  const privateReplies = useStore((d) => d.privateReplies[channelId])
  useEffect(() => {
    const answered = new Set([...replies ?? [], ...privateReplies ?? []].map((m) => (m.interaction_metadata ?? m.interaction)?.id).filter(Boolean))
    const ran = pending.filter((f) => f.ref && answered.has(f.ref))
    if (!ran.length) return
    if (ran.some((f) => f.saved.key === retry.current?.key)) {
      if (command && !form && !submitting.current) leave()
      retry.current = undefined
      setError(null)
    }
    settled(ran)
  }, [replies, privateReplies, pending])
  // The command's name gone from the box (Backspace, a cut, a select-all and type): the command goes, the text stays.
  useEffect(() => {
    if (!command || hasName(text, head)) return
    setCommand(null)
    const words = plainText(text), at = plainText(text.slice(0, caret)).length
    if (words !== text) replaceRange(0, text.length, words, [at, at])
  }, [command, text, head, setCommand])

  const typed = (option: CommandOption, raw: string) => (option.type === 4 ? Number.parseInt(raw, 10) : option.type === 10 ? Number(raw) : option.type === 5 ? /^(true|yes)$/i.test(raw) || (/^(false|no)$/i.test(raw) ? false : null) : raw)
  // What an option sends: undefined when it is empty, null when what is typed cannot be sent.
  const valueOf = (option: CommandOption): string | number | boolean | undefined | null => {
    const s = segment(option.name)
    if (!s || !s.value) return undefined
    if (option.type === 11) return files[option.name]?.id && files[option.name]!.name === s.value ? files[option.name]!.id! : null
    if (picked[option.name]) return typed(option, picked[option.name]!.value)
    if (PICKED_TYPES.has(option.type)) return null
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

  // The bot's choices for an option with autocomplete, for what is typed in it: all of them for one picked before, so the
  // others can be picked instead.
  const focusedValue = at?.value ?? ''
  const query = focused && picked[focused.name] ? '' : focusedValue
  const catalogue = useStore(() => base?.name === 'model' && focused?.autocomplete ? catalogueKey(channelId) : null)
  useEffect(() => {
    window.clearTimeout(timer.current)
    setAsking(null)
    if (catalogue) setFound(NO_CHOICES)
    if (!focused?.autocomplete || !base) return
    if (catalogue && store.data.pendingAccess) return
    const option = focused, value = query
    // Only the answer for what is typed now is shown: one that comes back after a newer keystroke, or after
    // the caret left the option, is dropped (on a slow phone the answers can come back out of order).
    let current = true
    setAsking('waiting')
    timer.current = window.setTimeout(async () => {
      const result = await api.autocomplete(channelId, base.name, built(option, value), option.name).catch(() => ({ choices: [], unanswered: true }))
      // The bot found no model by the words as they stand.
      const naming = base.name === 'model' && option.name === 'model' && value.trim() !== '' && !result.unanswered && !result.choices.length
      if (naming) result.choices = await modelsNamed(channelId, value).then((list) => list.slice(0, 25).map((m) => ({ name: m.maker ? `${m.maker} · ${m.name}` : m.name, value: m.value })), () => [])
      if (current) setAsking(result.unanswered ? 'failed' : null)
      if (current && (!catalogue || catalogueKey(channelId) === catalogue)) setFound(base.name === 'model' && option.name === 'model' ? modelSuggestions(result.choices, value) : result.choices)
    }, 200)
    return () => {
      current = false
      window.clearTimeout(timer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId, focused?.name, query, base?.name, catalogue, asked])

  // Choices for the focused option: static choices, true/false, channels, people, roles or the bot's autocomplete.
  const members = hub?.members?.[guildId] ? new Set(hub.members[guildId]!.map((m) => m.user_id)) : null
  const people = (): Choice[] =>
    fitting((hub?.users ?? []).filter((u) => !members || members.has(u.id)), focusedValue.replace(/^@/, ''), (u) => ({ names: [u.global_name, u.username] }))
      .slice(0, 10)
      .map((u) => ({ name: `@${u.global_name ?? u.username}`, value: u.id, hint: u.username, glyph: <Avatar immediate id={u.id} size="inline" version={u.avatar} /> }))
  const roles = (): Choice[] =>
    fitting(hub?.roles?.[guildId] ?? [], focusedValue.replace(/^@/, ''), (r) => ({ names: [r.name.replace(/^@/, '')] }))
      .map((r) => ({ name: r.name.startsWith('@') ? r.name : `@${r.name}`, value: r.id, hint: 'Role', glyph: '@' }))
  // A choice already in the box lists them all, so the others can be picked instead.
  const chosenAlready = Boolean(focused && focused.choices?.some((c) => c.name === at?.value))
  const listed: Choice[] = !focused || closed === focused.name
    ? []
    : focused.choices?.length
      ? (chosenAlready ? focused.choices : fitting(focused.choices, focusedValue, (c) => ({ names: [c.name] })))
      : focused.type === 5
        ? [{ name: 'True', value: 'true' }, { name: 'False', value: 'false' }]
        : focused.type === 7
          ? fitting(channels, focusedValue.replace(/^#/, ''), (c) => ({ names: [c.name] })).map((c) => ({ name: `#${c.name}`, value: c.id }))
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
  const sends = focused && valueOf(focused)
  const isInBox = (c: Choice) => sends !== undefined && sends !== null && String(c.value) === String(sends)
  const inBox = listed.findIndex(isInBox)
  const marked = choicePick ?? (inBox >= 0 ? inBox : focused && PICKED_TYPES.has(focused.type) && (focused.required || focusedValue) ? 0 : -1)
  useEffect(() => setChoicePick(null), [focused?.name, focusedValue])
  useEffect(() => setClosed(null), [focused?.name])
  // The marked choice in view, as the arrows move it and when the list opens on the one in the box.
  useEffect(() => {
    if (marked >= 0) revealChoice(document.getElementById(`${listId}-${marked}`))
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
  const focusOption = (o: CommandOption) => {
    const s = segment(o.name)
    if (s) return replaceRange(0, text.length, text, [s.valueEnd, s.valueEnd])
    const next = withChip(text, o, head, options)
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
    // As the box gives it back: on one line, with none of the spaces that end a chip.
    const label = choice.name.trim().replace(/\s+/g, ' ')
    setPicks((p) => ({ ...p, [option.name]: { label, value: String(choice.value) } }))
    if (miss?.name === option.name) setMiss(null)
    let next = withValue(text, s, label)
    let caretAt = s.valueStart + label.length
    // Move on to the next required option still empty, as Discord does; else the caret after the choice.
    const others = segmentsOf(next, head, options)
    const empty = options.find((o) => o.required && o !== option && !others.find((x) => x.option === o)?.value)
    if (empty) {
      const there = others.find((x) => x.option === empty)
      if (there) caretAt = there.valueEnd
      else {
        next = withChip(next, empty, head, options)
        caretAt = next.length
      }
    } else if (next.slice(caretAt) === AFTER) caretAt = next.length
    setClosed(empty ? null : option.name)
    replaceRange(0, text.length, next, [caretAt, caretAt])
  }

  // A file option uploads the file as soon as it is picked; its value is the attachment's id. Only the
  // file picked last counts: an earlier upload that finishes later is ignored.
  // A result that lands after the command was switched or removed belongs to no one: it is dropped.
  const latestFile = useRef<Record<string, File>>({})
  // Each command in the box, a turn: a pick, even of the same command again, is a new one.
  const turn = useRef(0)
  useLayoutEffect(() => () => { turn.current++ }, [scope])
  // Typing, picking a different value or replacing a file doesn't necessarily
  // change the command. An answer only clears the revision actually submitted.
  const revision = useRef(0)
  useLayoutEffect(() => { revision.current++ }, [scope, command, text, picked, files])
  // Nor do the words in no option and an empty chip, of which the bot gets nothing.
  const valuesOf = (text: string) => JSON.stringify(hasName(text, head) && segmentsOf(text, head, options).filter((s) => s.value).map((s) => [s.option.name, s.value]))
  const filled = useRef(0)
  useLayoutEffect(() => { filled.current++ }, [scope, command, valuesOf(text), picked, files])
  const turnOf = useRef<Listed | null>(null)
  if (turnOf.current !== command) {
    turnOf.current = command
    turn.current++
  }
  // Files on their way when the command was taken out, for its Undo.
  const halfway = useRef<Record<string, File>>({})
  useEffect(() => {
    latestFile.current = {}
    const back = command ? halfway.current : {}
    halfway.current = {}
    for (const o of options) if (back[o.name]) void upload(o, back[o.name]!)
  }, [command])
  const attach = (option: CommandOption, file: File) => {
    const el = textarea.current, now = el?.value ?? text
    const chip = (text: string) => segmentsOf(text, head, options).find((x) => x.option === option)
    const from = chip(now) ? now : withChip(now, option, head, options), next = withValue(from, chip(from)!, file.name)
    replaceRange(0, now.length, next, [next.length, next.length])
    void upload(option, file)
  }
  const upload = async (option: CommandOption, file: File) => {
    const owner = turn.current
    latestFile.current[option.name] = file
    const latest = () => turn.current === owner && latestFile.current[option.name] === file
    setFiles((f) => ({ ...f, [option.name]: { name: file.name, uploading: true } }))
    setError(null)
    try {
      const attachment = await api.upload(file, file.name)
      if (latest()) setFiles((f) => ({ ...f, [option.name]: { name: file.name, id: attachment.id, uploading: false, blob: file } }))
    } catch (e) {
      if (!latest()) return
      setFiles((f) => { const { [option.name]: _, ...rest } = f; return rest })
      setError(because(`${file.name} was not uploaded.`, e))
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
    attach(target, file)
    return true
  }

  const finish = (c: Listed, result: InteractionResult, saved: CommandRevision) => {
    noteUsed(c)
    onResult(result, (c.base ?? c).name)
    settled([{ id: c.id, name: c.name, saved }])
  }
  const submit = async (c: Listed, form: CommandForm, options: ReturnType<typeof built>, previous?: CommandRevision) => {
    const drafts = commandDrafts(channelId)
    const mine = turn.current
    // Cancelling or picking even the same command ends this turn. A normal
    // edit keeps the turn and may outlive the answer to the earlier revision.
    const live = () => currentScope.current === scope && (!previous || (mine === turn.current &&
      withSubcommands(store.commandsFor(channelId)).some(row => row.id === c.id && row.name === c.name)))
    try {
      return await drafts.send(form, previous, async ({ sources, verify }) => {
        // An earlier upload may have expired or been consumed. Only an explicit
        // retry or revised run gets fresh IDs, and only for options still in it.
        // An upload runs nothing: a stop here leaves the reviewed record as it was.
        for (const option of options.flatMap(o => 'options' in o ? o.options : [o])) {
          if (option.type !== 11 || (!previous && !files[option.name]?.consumed)) continue
          const source = sources.find(s => s.key === option.name)
          if (source) {
            option.value = (await api.upload(source.blob, source.name)).id
            await verify()
          }
        }
      }, async ({ saved, attempt, sources }) => {
        if (c === command && mine === turn.current) retry.current = saved
        sentHere.current.add(saved.key)
        const name = (c.base ?? c).name
        const valid = store.viewerGuard()
        const result = await api.command(channelId, name, options, attempt)
        const model = name === 'model' && options.find(o => o.name === 'model')
        if (valid() && result.acknowledged && model && 'value' in model && typeof model.value === 'string') notePick(model.value)
        return { ...result, sources, saved }
      }, live)
    } finally {
      if (currentScope.current === scope) void refresh()
    }
  }
  // The command goes, and the words in none of its options are a draft like any other.
  const leave = () => {
    const el = textarea.current, now = el?.value ?? text, words = looseWords(now, head, options)
    const at = Math.max(0, words.length - now.length + (el?.selectionStart ?? now.length))
    setCommand(null)
    replaceRange(0, now.length, words, [at, at], now)
  }
  // The answer comes long after the key that sent it: the box as it is by then.
  const leaving = useRef(leave)
  leaving.current = leave
  const wordFirst = useWordFirst(() => void run())
  const run = async (): Promise<void> => {
    if (!command || !base || submitting.current || uploading || wordFirst()) return
    // Words that could still have been an option's name go into one now, and it runs with them.
    const whole = loose && !retry.current && intoOptions({ text, at: text.length }, head, options, false).text
    if (whole && looseWords(whole, head, options) !== loose) {
      runRestored.current = whole
      return replaceRange(0, text.length, whole, [whole.length, whole.length])
    }
    const mine = turn.current
    const submitted = filled.current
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
    // It is whole now: the caret goes behind it, and what he types from here on is his next draft.
    const last = segments.at(-1)
    if (caret <= (last?.end ?? head.length)) replaceRange(text.length, text.length, last?.end === text.length ? AFTER : '')
    // An answer that comes after a handoff belongs to the earlier owner. Its
    // saved attempt is settled in outbox.ts; nothing of it is shown here.
    const owner = currentScope.current, input = writer()
    const moved = () => currentScope.current !== owner || writer() !== input
    try {
      const { sources, saved, ...result } = await submit(command, { id: command.id, name: command.name, text, values: valuesOf(text), picked, files }, built(), retry.current)
      if (moved()) return
      // The box moved on while the bot answered (the command taken away, another typed or picked, the
      // same one picked again): the run is still said, and what is in the box now is left alone.
      const still = turn.current === mine
      // Not answered in Discord's 3 s: the hub still takes a later answer (a fresh bot can be slow), so the run
      // is kept (outbox.ts). In the box, the command stays with one line about it, for him to run it again (the
      // same attempt) or change it; left, its kept run is the one note (`recovery`). No raw id on either.
      if (!result.acknowledged) {
        if (still) setError(`No answer yet from /${base.name}. Check the thread before running it again.`)
        return
      }
      finish(command, result, saved)
      if (!still) return
      // The acknowledged attempt has been retired from the outbox. Further
      // edits are a fresh form, never a retry of its deleted key.
      retry.current = undefined
      const el = textarea.current
      if (submitted !== filled.current || !el || valuesOf(el.value) !== valuesOf(text)) {
        // Keep the bytes even for a reviewed attempt whose saved copy has just
        // been cleared. Never overwrite a replacement picked during the run.
        if (sources.length) setFiles(current => {
          const next = { ...current }
          for (const { key, blob } of sources) {
            const file = current[key]
            if (file && file === files[key]) next[key] = { ...file, blob, consumed: true }
          }
          return next
        })
        return
      }
      leaving.current()
    } catch (e) {
      if (moved()) return
      if (turn.current === mine) setError(failureText(e))
      else onError(e)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  // Picked from the list, or typed whole with a space, it is in the box, and Enter or the round Send runs it. A name sent
  // whole runs on a computer.
  const pick = (c: Listed, listed: boolean, typed?: { text: string; at: number }) => {
    retry.current = undefined
    const values = c.options.filter((o) => VALUE_TYPES.has(o.type))
    if (!listed && desktop && !values.length && !softwareReturn()) {
      replaceRange(0, text.length, '')
      setCommand(null)
      const owner = currentScope.current, input = writer()
      const moved = () => currentScope.current !== owner || writer() !== input
      void submit(c, { id: c.id, name: c.name, text: `/${c.name} `, picked: {}, files: {} }, c.sub ? [{ name: c.sub, type: 1, options: [] }] : []).then(
        // Unanswered, its kept run is the one note about it (the box's head, `recovery`).
        (result) => { if (!moved() && result.acknowledged) finish(c, result, result.saved) },
        (e: unknown) => { if (!moved()) onError(e) },
      )
      return
    }
    // The picker can replace a paused form directly, even with the same bot.
    setCommand({ ...c })
    const head = `/${c.name}`, first = values.find((o) => o.required), bare = first ? withChip(head, first, head, values) : `${head} `
    const line = typed && atSlash(typed)
    const next = line?.text.slice(head.length).trim() ? withTyped(`${head} `, { text: head + line.text.slice(head.length), at: line.at }, head, values) : { text: bare, at: bare.length }
    replaceRange(0, text.length, next.text, [next.at, next.at])
  }
  const cancel = () => {
    const was = command && form && (segments.some((s) => s.value) || Object.keys(files).length) ? { command, form, caret, scope, sending: Object.fromEntries(Object.entries(latestFile.current).filter(([name]) => files[name]?.uploading)) } : null
    turn.current++
    retry.current = undefined
    leave()
    if (was) store.notice('Command removed', { label: 'Undo', run: () => bringBack.current({ ...was, words: loose }) }, { chat: channelId, here: true })
  }
  // The box as it is when Undo is pressed: what he wrote since stands behind the command, in none of its options.
  const again = ({ command: c, form, caret, words, sending, scope: of }: { command: Listed; form: CommandForm; caret: number; words: string; sending: Record<string, File>; scope: string }) => {
    if (of !== scope || !here) return
    if (command) return onError('Keep or clear your draft first.')
    const more = text === words ? '' : (text.startsWith(words) ? text.slice(words.length) : text).trim()
    const next = more ? `${form.text.trimEnd()}${AFTER}${more}` : form.text
    restoring.current = form
    halfway.current = sending
    setCommand(c)
    replaceRange(0, text.length, next, [caret, caret])
  }
  const bringBack = useRef(again)
  bringBack.current = again

  /** What he typed or pasted, each word in its option; null where it stands as it is. Behind a command that was sent, also
   *  one with no answer yet, they are his next draft and in no option. */
  const place = (value: string, at: number) => {
    if (!command) return null
    const next = withTyped(text, { text: value, at }, head, options, !submitting.current && !retry.current)
    return next.text === value && next.at === at ? null : next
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
      if (choice && !isInBox(choice)) {
        e.preventDefault()
        if (!e.repeat) choose(focused, choice)
        return true
      }
    }
    if (e.key === 'Enter') {
      // A command is one line. Software Return can take a choice above but never runs it.
      e.preventDefault()
      if (!e.shiftKey && !e.repeat && !e.nativeEvent.isComposing && !softwareReturn()) void run()
      return true
    }
    // Right at the end of the last chip leaves it: what is typed there is in none of the options in the box.
    if (e.key === 'ArrowRight' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && at?.value && at.end === text.length && e.currentTarget.selectionStart === text.length) {
      e.preventDefault()
      replaceRange(text.length, text.length, AFTER)
      return true
    }
    // Backspace at the command's name takes the command away: with no x over the box (Discord's has
    // none), it is the way out on a phone. In an empty chip it takes the chip, and the room after a
    // chip goes at once: the caret is in the chip.
    const el = e.currentTarget
    if (e.key === 'Backspace' && el.selectionStart === el.selectionEnd) {
      const at = el.selectionStart
      const chip = segments.filter((s) => s.after <= at).at(-1)
      if (at <= head.length + 1 || (!chip && isRoom(text.slice(head.length, at)))) {
        e.preventDefault()
        cancel()
        return true
      }
      if (chip && !chip.value && at <= chip.end) {
        e.preventDefault()
        const left = withoutChip(text, chip, head, options)
        replaceRange(0, text.length, left.text, [left.at, left.at])
        return true
      }
      if (chip && isRoom(text.slice(chip.end, at))) {
        e.preventDefault()
        if (submitting.current) return true
        const next = text.length - text.slice(chip.end).trimStart().length
        replaceRange(chip.end, segments.some((s) => s.start === next) ? chip.end : next, '')
        return true
      }
      // An option's name is not deleted from under its value.
      if (chip && at <= chip.valueStart) {
        e.preventDefault()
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
      focused={shown.current}
      inBox={(o) => Boolean(segment(o.name))}
      miss={wanting}
      uploading={uploading?.name}
      // Changed after a run without an answer, it is another one; that run is still not answered, and its own note
      // (`recovery`) does not show while a command is in the box.
      error={error ?? (back && !busy && pending.some((f) => f.id === command.id && f.name === command.name) ? MAY_HAVE_RUN : null)}
      onPill={tapPill}
      onCancel={desktop ? cancel : undefined}
      choices={
        focused && listed.length > 0 ? (
          <div key={focused.name} className="palette slash-choices" role="listbox" id={listId} aria-label={focused.name}>
            {listed.map((choice, index) => (
              <button key={String(choice.value)} type="button" id={`${listId}-${index}`} role="option" aria-selected={index === marked} tabIndex={-1} className={`slash-item${index === marked ? ' on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(focused, choice)}>
                {choice.glyph && <span className="suggest-glyph">{choice.glyph}</span>}
                <span className="slash-name" dir="auto">{choice.glyph ? choice.name.replace(/^@/, '') : choice.name}</span>
                {choice.hint && <span className="muted" dir="auto">{choice.hint}</span>}
              </button>
            ))}
          </div>
        ) : focused && asking && closed !== focused.name ? (
          <div className="palette slash-choices" data-asking={asking} onMouseDown={(e) => e.preventDefault()}>
            {asking === 'waiting'
              ? <Outlines of="option" label="Loading options" />
              : <NotLoaded line reads={askAgain} meanwhile={<Outlines of="option" label="Loading options" />}>Couldn’t load the options.</NotLoaded>}
          </div>
        ) : null
      }
      files={
        <div ref={fileInputs} hidden>
          {options.filter((o) => o.type === 11).map((o) => (
            <input key={o.name} type="file" data-option={o.name} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) attach(o, file) }} />
          ))}
        </div>
      }
    />
  )
  const backdrop = command || /^\/[\w-]+(?:\s|$)/.test(fromSlash(text) ?? '')
    ? <Chips key={command?.id ?? 'typed'} textarea={textarea} text={text} name={hasName(text, head) ? head : ''} segments={segments} picked={picked} on={shown.current?.name} miss={wanting?.name ?? null} />
    : /```|https?:\/\//i.test(text) && <DraftInk textarea={textarea}>{draftText(text)}</DraftInk>
  const send = command && <RunCommand desktop={desktop} disabled={busy || Boolean(uploading)} run={run} />
  // What is kept of it with the words in the box (Composer.tsx). Not while it runs, nor as it ran: that is a kept run
  // (outbox.ts), which he is asked about.
  const form = useMemo((): CommandForm | null => {
    if (!command || busy || reservedInvite(command.name) || hasInvite(text)) return null
    const now = { id: command.id, name: command.name, text, values: valuesOf(text), picked, files: Object.fromEntries(Object.entries(files).filter(([, f]) => !f.uploading)) }
    return retry.current && sameCommand(JSON.parse(retry.current.raw) as CommandForm, now) ? null : now
  }, [command, busy, text, picked, files, error])
  // Its words in no option are his draft for as long as the command is not here.
  const draft = command && !reservedInvite(command.name) && !hasInvite(text) ? beforeInvite(loose) : ''
  // Review: the kept run goes back in the box, as it was, for him to look at and run again (the same
  // attempt, which the hub knows: it is not run twice). Retry: the same, and it runs.
  const review = async (form: RecoveredCommand, andRun: boolean) => {
    const known = () => withSubcommands(store.commandsFor(channelId)).find((row) => row.id === form.id && row.name === form.name)
    // Nor are the words that were in none of its options a draft of their own.
    const itsWords = looseWords(form.text, `/${form.name}`, (known()?.options ?? []).filter((o) => VALUE_TYPES.has(o.type)))
    if (text.trim() && text !== form.text && text !== itsWords) return onError('Keep or clear your draft first.')
    const before = revision.current, mine = turn.current
    try { await commandDrafts(channelId).check(form.saved) } catch (e) {
      // Unreadable files are not a change: the row and its warning stay.
      if (e instanceof CommandUnreadable) return void store.fail(e, { chat: channelId, action: RELOAD })
      void refresh()
      return onError('This command changed. Check the thread first.')
    }
    if (mine !== turn.current || revision.current !== before || currentScope.current !== scope) return
    const c = known()
    if (!c || reservedInvite(c.name) || hasInvite(form.text) || inviteOption(form.text)) return onError('This command is unavailable here.')
    retry.current = form.saved
    restoring.current = form
    runRestored.current = andRun ? form.text : null
    setCommand(c)
    replaceRange(0, text.length, form.text, [form.text.length, form.text.length])
  }
  // A run not answered yet is still working for a while (a fresh bot's first answer can take seconds), then
  // it may have run: the note says so then, not at once.
  const [now, setNow] = useState(hubNow)
  const sentAt = (form: RecoveredCommand) => Number(BigInt(form.saved.key.slice(form.saved.key.lastIndexOf(':') + 1)) >> 22n) + 1420070400000
  // Only a run this box sent is waited for: one found on opening (a restart, another window) is not live here.
  const working = (form: RecoveredCommand) => sentHere.current.has(form.saved.key) && now - sentAt(form) < STILL_WORKING_MS
  useEffect(() => {
    const next = Math.min(...pending.map((f) => sentAt(f) + STILL_WORKING_MS).filter((at) => at > hubNow()))
    if (!Number.isFinite(next)) return
    const id = window.setTimeout(() => setNow(hubNow()), next - hubNow() + 50)
    return () => window.clearTimeout(id)
  }, [pending, now])
  // Put away: every kept run of that command.
  const dismissAll = (form: RecoveredCommand) => {
    const drafts = commandDrafts(channelId)
    void Promise.all(pending.filter(f => f.id === form.id && f.name === form.name).map(f => drafts.dismiss(f.saved)))
      .catch(() => onError('Couldn’t dismiss it.')).finally(refresh)
  }
  // One note per command, whatever number of its runs went unanswered: the latest run speaks for them.
  const unanswered = [...pending.reduce((by, form) => {
    const k = `${form.id}:${form.name}`, kept = by.get(k)
    if (!kept || form.saved.key > kept.saved.key) by.set(k, form)
    return by
  }, new Map<string, RecoveredCommand>()).values()]
  const recovery = !command && unanswered.length > 0 && unanswered.map(form => working(form) ? (
    <div key={`${form.id}:${form.name}`} className="send-waiting command-working" role="status">
      <span><WaitLine>/{form.name} is still working</WaitLine></span>
      <button type="button" className="icon-button error-row-close" aria-label="Dismiss" onClick={() => dismissAll(form)}><Icon name="close" /></button>
    </div>
  ) : (
    <ErrorRow strip key={`${form.id}:${form.name}`} className="command-unanswered" role="status"
      retry={() => void review(form, true)}
      actions={[
        { label: `Review /${form.name}`, run: () => void review(form, false) },
        ...(form.ref ? [{ label: 'Copy run ID', run: () => void navigator.clipboard?.writeText(form.ref!).catch(() => {}) }] : []),
      ]}
      onDismiss={() => dismissAll(form)}>
      /{form.name} may have run. Check the thread.
    </ErrorRow>
  ))
  return { header: recovery || header, backdrop, send, keyDown, place, pick, run, takeFile, populated, form, draft }
}

function RunCommand({ desktop, disabled, run }: { desktop: boolean; disabled: boolean; run: () => void }) {
  const soft = useSyncExternalStore(watchKeyboard, softwareReturn)
  if (desktop && !soft) return null
  return (
    <button
      type="button"
      className="icon-button send slash-send"
      disabled={disabled}
      aria-label="Run command"
      title={soft ? 'Run' : 'Run (Enter)'}
      onClick={() => void run()}
    >
      <Icon name="sendKey" />
    </button>
  )
}

function SlashHeader({ command, app, options, focused, inBox, miss, uploading, error, onPill, onCancel, choices, files }: {
  command: Listed
  app: CommandApp
  options: CommandOption[]
  focused: CommandOption | undefined
  inBox: (o: CommandOption) => boolean
  miss: { name: string; words: string } | null
  uploading?: string
  error: string | null
  onPill: (o: CommandOption) => void
  /** The x at the strip's end, on a computer: on a phone Backspace at the name is the way out, as in Discord's app. */
  onCancel?: () => void
  choices: ReactNode
  files: ReactNode
}) {
  // The choices over the header, sized from the room between the chat's header and the box (box-room.ts).
  const wrap = useRef<HTMLDivElement>(null)
  useBoxRoom(wrap)
  const required = options.filter((o) => o.required), optional = options.filter((o) => !o.required)
  // One row of pills that scrolls sideways, as Discord's: the focused one is brought into view, clear of the soft ends, as
  // the caret moves into its chip. Only the row scrolls, never the page.
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!row.current) return
    const { stop } = fadeEnds(row.current), offWheel = wheelAlong(row.current)
    return () => { stop(); offWheel?.() }
  }, [command])
  useLayoutEffect(() => {
    const el = row.current, on = el?.querySelector<HTMLElement>('.slash-pill.on')
    if (!el || !on) return
    const left = on.offsetLeft - el.offsetLeft, right = left + on.offsetWidth, pad = 32
    if (left - pad < el.scrollLeft) el.scrollTo({ left: Math.max(0, left - pad), behavior: motion() })
    else if (right + pad > el.scrollLeft + el.clientWidth) el.scrollTo({ left: right + pad - el.clientWidth, behavior: motion() })
  }, [focused])
  const pill = (o: CommandOption) => (
    <button
      key={o.name}
      type="button"
      className={`slash-pill${focused === o ? ' on' : ''}${miss?.name === o.name ? ' missing' : ''}${inBox(o) ? ' set' : ''}`}
      aria-pressed={focused === o}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onPill(o)}
    >
      {o.name}
    </button>
  )
  const line = miss ? miss.words : uploading ? <WaitLine>Uploading {uploading}</WaitLine> : (focused?.description ?? command.description)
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
          {onCancel && <button type="button" className="icon-button slash-head-x" aria-label="Remove command" onMouseDown={(e) => e.preventDefault()} onClick={onCancel}><Icon name="clear" /></button>}
        </div>
        {line && <div className={`slash-head-line${miss ? ' missing' : ''}`} dir="auto" role={miss ? 'alert' : 'status'}>{line}</div>}
        {error && <ErrorRow strip className="slash-error">{error}</ErrorRow>}
      </div>
      {files}
    </div>
  )
}

// Only colour the literal text. Never insert markup into the draft or make a
// link clickable while editing. An unfinished fence runs to the end of the draft.
function draftText(text: string) {
  const parts: ReactNode[] = []
  let code = false, from = 0
  for (const match of text.matchAll(/```|https?:\/\/[^\s`<>]+/gi)) {
    const word = match[0], fence = word === '```'
    if (code && !fence) continue
    parts.push(text.slice(from, match.index), <span key={match.index} className={fence ? 'draft-fence' : 'draft-url'}>{word}</span>)
    if (fence) code = !code
    from = match.index + word.length
  }
  parts.push(text.slice(from))
  return parts
}

// One paint layer for command chips and ordinary drafts. The textarea still
// owns wrapping, the caret, selection, scrolling and all editing.
const MIRRORED = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'whiteSpace', 'wordBreak', 'overflowWrap'] as const
function DraftInk({ textarea, chips, children }: { textarea: RefObject<HTMLTextAreaElement | null>; chips?: boolean; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = layer.current, el = textarea.current ?? box?.parentElement?.querySelector('textarea')
    if (!el || !box) return
    const place = () => {
      const style = getComputedStyle(el)
      for (const prop of MIRRORED) box.style[prop] = style[prop]
      Object.assign(box.style, { left: `${el.offsetLeft + el.clientLeft}px`, top: `${el.offsetTop + el.clientTop}px`, width: `${el.clientWidth}px`, height: `${el.clientHeight}px` })
      ;(box.firstElementChild as HTMLElement | null)?.style.setProperty('translate', `${-el.scrollLeft}px ${-el.scrollTop}px`)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(el)
    const unlisten = listen(el, 'scroll', place, { passive: true })
    // Let the native editor draw selection and marked text during IME input.
    let composing = el.dataset.composing !== undefined
    const update = () => box.toggleAttribute('data-native-ink', composing || el.selectionStart !== el.selectionEnd)
    const start = () => { composing = true; update() }
    const end = () => { composing = false; update() }
    update()
    el.addEventListener('compositionstart', start)
    el.addEventListener('compositionend', end)
    el.addEventListener('select', update)
    document.addEventListener('selectionchange', update)
    return () => {
      el.removeEventListener('compositionstart', start)
      el.removeEventListener('compositionend', end)
      el.removeEventListener('select', update)
      document.removeEventListener('selectionchange', update)
      watch.disconnect()
      unlisten()
    }
    // The box itself: a resize or a scroll of it re-places the layer; its text is drawn by React.
  }, [textarea])
  return (
    <div className={`slash-backdrop${chips ? ' with-chips' : ''}`} ref={layer} aria-hidden="true">
      <div>{children}{'\u200b'}</div>
    </div>
  )
}

// A picked command's `name` is bold and its options are chips; before that it is as plain as the words.
function Chips({ textarea, text, name, segments, picked, on, miss }: { textarea: RefObject<HTMLTextAreaElement | null>; text: string; name: string; segments: Segment[]; picked: CommandForm['picked']; on: string | undefined; miss: string | null }) {
  const start = name.length || /^\s*\S*/.exec(text)![0].length
  const parts: ReactNode[] = [<span key="name" className={name ? 'slash-ink-name' : undefined}>{text.slice(0, start)}</span>]
  // Kept from before chips had their room in the text, one stands as close as its ordinary spaces.
  const tight = segments.every((s) => roomy(text, s)) ? '' : ' tight'
  // Code has its colours in what he writes himself, not in a name to pick ("Claude Opus 5.6").
  const isName = (o: CommandOption) => Boolean(picked[o.name] || o.choices?.length || o.type === 11 || PICKED_TYPES.has(o.type))
  let from = start
  for (const s of segments) {
    parts.push(
      <Fragment key={`before-${s.option.name}`}>{written(text.slice(from, s.start))}</Fragment>,
      <mark key={s.option.name} className={`slash-ink${tight}${on === s.option.name ? ' on' : ''}${miss === s.option.name ? ' missing' : ''}`}>
        {s.option.name}<span className="slash-ink-colon">:</span><span className="slash-ink-value">{isName(s.option) ? text.slice(s.after, s.end) : written(text.slice(s.after, s.end))}</span>
      </mark>,
    )
    from = s.end
  }
  parts.push(<Fragment key="tail">{written(text.slice(from))}</Fragment>)
  return <DraftInk textarea={textarea} chips={segments.length > 0}>{parts}</DraftInk>
}
