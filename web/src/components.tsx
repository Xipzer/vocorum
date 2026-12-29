// Discord message components: action rows, buttons, string selects and the
// Components V2 layout (Container with accent, TextDisplay, Section,
// Separator, MediaGallery, File, Thumbnail).

import { byName } from './by-name.ts'
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Attachment, Component } from './api.ts'
import { sameFile } from '../../src/spoiler-files.ts'
import { redCard } from './says-failed.ts'
import { Markdown, MdTable, keyValueBlock, type MarkdownContext } from './markdown.tsx'
import { tableShape } from './table-columns.ts'
import { Icon, type IconName } from './icons.tsx'
import { emojify } from './emoji.tsx'
import { bringIntoView } from './follow.ts'
import { below, Sheet, type SheetSpec } from './Sheet.tsx'
import { archiveLink, Attachments, Gallery, isSpoiler, kindOf, SpoilerCover, unavailableFile, MessageGalleries, type GalleryGroup, type GalleryItem, type Posted } from './Media.tsx'
import { restOf, SignInRest } from './SignInAll.tsx'
import { answersLeft, strayAnswer } from './own-press.ts'
import { ANSWER_AFTER, Waits } from './WaitRing.tsx'
import { useGuest } from './guests/frames.ts'

export type Interact = (body: { type: 'button' | 'select'; customId: string; values?: string[] }, current?: () => boolean) => Promise<void | false>

const BUTTON_STYLES: Record<number, string> = { 1: 'primary', 2: 'secondary', 3: 'success', 4: 'danger', 5: 'link', 6: 'primary' }

/** All it says, each of its texts a paragraph. */
const wordsIn = (c: Component): string => [c['content'], ...(c['components'] ?? []).map(wordsIn)].filter(Boolean).join('\n\n')

export function accentColor(value: number | null | undefined) {
  return value == null ? undefined : `#${value.toString(16).padStart(6, '0')}`
}

function emojiLabel(emoji: { name?: string } | undefined) {
  return emoji?.name && !/^\w+$/.test(emoji.name) ? <>{emojify(emoji.name)} </> : null
}

// Links from bots (embeds, buttons, media, files) open only http(s) URLs, or
// paths on this hub (attachments), like markdown links.
export function safeUrl(url: unknown): string | undefined {
  return typeof url === 'string' && (/^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url)) ? byName(url) : undefined
}

// A press waiting for the bot, for the whole message: the pressed button shows the ring, and no other
// control can be pressed. How the others look meanwhile: wait-ring.css.
const Pending = createContext<{ id: string | null; take: (id: string) => boolean; release: () => void } | null>(null)

// Nobody is there to answer a press: the agent's machine is not connected. Each control of its message reads this.
const Unanswered = createContext(false)
export const NoAnswerScope = Unanswered.Provider
export const useUnanswered = () => useContext(Unanswered)

export function AnswerScope({ children }: { children: ReactNode }) {
  const [id, set] = useState<string | null>(null)
  const held = useRef(false)
  const value = useMemo(() => ({
    id,
    take(next: string) {
      if (held.current) return false
      held.current = true
      set(next)
      return true
    },
    release() { held.current = false; set(null) },
  }), [id])
  return <Pending.Provider value={value}>{children}</Pending.Provider>
}

/** To a guest a question is content: the choices as words, none of them to press. */
const Plain = ({ words }: { words: Array<string | undefined> }) => <>{words.map((w, i) => w && <span key={i} className="choice-plain">{w}</span>)}</>

// Buttons keep the style the bot gave them, as in Discord: primary (accent), secondary
// (neutral), success (green), danger (red); link buttons open the URL.
export function Button({ c, interact, disabled, first }: { c: Component; interact: Interact; disabled: boolean; first: boolean }) {
  const pending = useContext(Pending)!, unanswered = useUnanswered()
  // Retry and a model selector can share the same bot custom_id.
  const control = useId()
  const busy = pending.id === control
  const [failed, setFailed] = useState(false)
  const guest = useGuest()
  const style = BUTTON_STYLES[c['style']] ?? 'secondary'
  // A bot can reuse a button id for a different choice. Release the row
  // when that choice goes away, but keep it locked across identical history.
  const active = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => { active.current?.(); answersLeft() }, [c['id'], c['custom_id'], c['label'], c['emoji']?.id, c['emoji']?.name, style, !!c['disabled']])
  if (style === 'link')
    return (
      <a className="button" href={safeUrl(c['url'])} target="_blank" rel="noreferrer noopener">
        {emojiLabel(c['emoji'])}
        <span className="button-words" dir="auto">{c['label']}</span> <Icon name="external" size={14} />
      </a>
    )
  void first
  if (guest) return <Plain words={[c['label'] ?? c['emoji']?.name]} />
  const kind = style === 'secondary' ? '' : style
  return (
    <button
      className={`button ${kind}`}
      disabled={disabled || unanswered || c['disabled'] || pending.id !== null}
      onClick={async (e) => {
        // One request in flight per message: a double click, or another button, must not answer too.
        if (strayAnswer(e) || !pending.take(control)) return
        const finish = () => {
          if (active.current !== finish) return
          active.current = null
          pending.release()
        }
        active.current = finish
        setFailed(false)
        try { setFailed(await interact({ type: 'button', customId: c['custom_id'] }, () => active.current === finish) === false) }
        finally { finish() }
      }}
      aria-busy={busy || undefined}
      data-held={(pending.id !== null && !busy) || undefined}
    >
      <Waits on={busy} failed={failed} after={ANSWER_AFTER}>
        {emojiLabel(c['emoji'])}
        {c['emoji'] ? <span className="button-words" dir="auto">{c['label']}</span> : c['label']}
      </Waits>
    </button>
  )
}

export type Option = { label: string; value: string; description?: string; default?: boolean; emoji?: { name?: string } }

const SELECTS = new Set([3, 5, 6, 7, 8])
// The select a message is about: the first of its controls that can be used, in the order they are drawn (rows, sections,
// containers). None where a button stands before it: the list would lie over what he may want to press.
function firstSelect(components: Component[]): Component | null {
  const first = (all: Component[]): Component | null => {
    for (const c of all) {
      if (SELECTS.has(c.type) || (c.type === 2 && !c['url'])) { if (!c['disabled']) return c; continue }
      const inner = first([...(c['components'] ?? []), ...(c['accessory'] ? [c['accessory']] : [])])
      if (inner) return inner
    }
    return null
  }
  const control = first(components)
  return control && SELECTS.has(control.type) ? control : null
}

// A message whose picker should open as it arrives (the reply to a control standing in for a
// command): which select that is, and what to tell once it has opened.
const OpenFirst = createContext<{ select: Component | null; opened: () => void } | null>(null)

type SelectProps = { c: Component; interact: Interact; disabled: boolean; /** The component as the message has it, when `c` is a copy. */ source?: Component }

// A bot may replace the options before the interaction response arrives.
// Reset the page's selection, but keep the pending identity on the control
// so its replacement can receive focus without accepting another answer.
export function Select(props: SelectProps) {
  const control = useId()
  const guest = useGuest()
  const { c } = props
  const options: Option[] = c['options'] ?? []
  // The people, roles and channels in a list the app fills are no edit of the bot's: one who joins changes the rows, not the menu he has open.
  // An edit that gives a value another label is another list: what was picked, or is on its way, belongs to the old one.
  const page = JSON.stringify([c['custom_id'], c['placeholder'], c['min_values'], c['max_values'], c['disabled'], c['type'] === 3 && options.map(o => [o.value, o.label, o.default])])
  // What the bot wrote; a list the app fills names people and places that are not his to see.
  if (guest) return <Plain words={c['type'] === 3 ? options.map((o) => o.label) : [c['placeholder']]} />
  return <SelectPage key={page} {...props} control={control} />
}

function SelectPage({ c, interact, disabled: off, source = c, control }: SelectProps & { control: string }) {
  const unanswered = useUnanswered(), disabled = off || unanswered
  const first = useContext(OpenFirst)
  const opens = Boolean(first && first.select === source && !disabled)
  const options: Option[] = c['options'] ?? []
  const [picked, setPicked] = useState<string[]>(options.filter((o) => o.default).map((o) => o.value))
  const pending = useContext(Pending)!
  const busy = pending.id === control
  const submit = async (values: string[]) => {
    if (!pending.take(control)) return
    try {
      if (await interact({ type: 'select', customId: c['custom_id'], values }) !== false) setPicked(values)
    } finally { pending.release() }
  }
  return <SelectMenu options={options} min={c['min_values'] ?? 1} max={c['max_values'] ?? 1} placeholder={c['placeholder']} picked={picked} busy={busy} off={unanswered} disabled={disabled || c['disabled'] || (pending.id !== null && !busy)} onPick={(values) => void submit(values)} onOpen={opens ? first!.opened : undefined} />
}

/** A select's trigger and its field-anchored list (a sheet on phones). A modal's optional
 *  select may be left empty: picking its one value again clears it, and Done takes none. */
export function SelectMenu({ options, min, max, placeholder, picked, busy = false, off = false, disabled, optional = false, label, onPick, onOpen }: { options: Option[]; min: number; max: number; placeholder?: string; picked: string[]; busy?: boolean; /** Off for as long as its machine is away, not for the moment of a press. */ off?: boolean; disabled?: boolean; optional?: boolean; label?: string; onPick: (values: string[]) => void; /** Given: the list opens by itself, then this is called. */ onOpen?: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<ReturnType<typeof below> | null>(null)
  const [marked, setDraft] = useState<string[]>([])
  // One who left meanwhile is picked no more.
  const draft = marked.filter((v) => options.some((o) => o.value === v))
  const open = (el: HTMLButtonElement) => {
    // A field partly out of the chat's view (under the message box) comes into it first.
    if (el.closest('.chat-history')) bringIntoView(el, true)
    setDraft(picked)
    setAt(below(el, 'start'))
  }
  useEffect(() => {
    const el = trigger.current
    if (!onOpen || disabled || !el) return
    el.focus({ preventScroll: true })
    open(el)
    onOpen()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onOpen, disabled])
  const title = placeholder || 'Make a selection'
  // One spec for each opening: a tap that opens it again is a new sheet (Sheet).
  const spec = useMemo<SheetSpec | null>(() => at && { title, groups: [], at, plain: true, half: { shown: 0.526 } }, [title, at])
  const shown = options.filter((o) => picked.includes(o.value)).map((o) => o.label).join(', ')
  return (
    <div className={`select${at ? ' open' : ''}`}>
      <button type="button" ref={trigger} className="select-trigger" data-off={off || undefined} aria-haspopup="dialog" aria-expanded={Boolean(at)} aria-busy={busy} aria-label={label && `${label}: ${shown || title}`} disabled={disabled} onClick={(e) => {
        if (!busy) open(e.currentTarget)
      }}>
        <span className={shown ? '' : 'muted'} dir="auto">{shown || title}</span>
        <Icon name="down" size={16} />
      </button>
      {spec && trigger.current && createPortal(<Sheet spec={spec} onClose={() => setAt(null)} picker={{ trigger: trigger.current, body: (finish, cancel) => <>
        <div className="sheet-group choice-options" role="listbox" aria-label={title} aria-multiselectable={max > 1 || undefined}>
          {options.map((option) => {
            const on = draft.includes(option.value)
            return (
              <button
                key={option.value}
                className={`sheet-item${option.description ? ' two-line' : ''}`} role="option" aria-selected={on} disabled={!on && max > 1 && draft.length >= max}
                onClick={() => {
                  if (max === 1) finish(() => onPick(on && optional ? [] : [option.value]))
                  else setDraft(on ? draft.filter((v) => v !== option.value) : [...draft, option.value])
                }}
              >
                <span className="sheet-item-text" dir="auto">
                  <span>{emojiLabel(option.emoji)}{option.label}</span>
                  {option.description && <span className="sheet-sub-label" dir="auto">{option.description}</span>}
                </span>
                {on && <Icon name="check" size={16} />}
              </button>
            )
          })}
          {!options.length && <span className="choice-empty">No options available</span>}
        </div>
        {max > 1 && <div className="choice-foot"><span className="num">{draft.length} of {max} selected</span><button className="button choice-cancel" onClick={cancel}>Cancel</button><button className="button success" disabled={draft.length < min && !(optional && !draft.length)} onClick={() => finish(() => onPick(draft))}>Done</button></div>}
        {max === 1 && !options.length && <button className="button choice-cancel" onClick={cancel}>Close</button>}
      </> }} />, document.body)}
    </div>
  )
}

export function FileCard({ url, name, size }: { url: string; name: string; size?: number }) {
  return (
    <a className="file-card" href={safeUrl(url)} target="_blank" rel="noreferrer noopener" download={name}>
      <Icon name="file" size={18} />
      <span className="file-name" dir="auto">{name}</span>
      {size != null && <span className="file-size">{size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1048576).toFixed(1)} MB`}</span>}
      <span className="file-open">Open</span>
    </a>
  )
}

// A container's accent shows as Discord's 4px bar on the left; grey or no accent, no bar.
function accentBar(accent: number | null | undefined): string | null {
  if (accent == null) return null
  const r = (accent >> 16) & 255
  const g = (accent >> 8) & 255
  const b = accent & 255
  if (Math.max(r, g, b) - Math.min(r, g, b) < 30) return null
  return `rgb(${r} ${g} ${b})`
}

// Groups of "**Label** value" lines split by separators, with the same labels in each
// group, are a table (Kimaki's, which Discord shows as the stack). Titled groups become rows;
// untitled groups are records, drawn as a grid or left as cards by tableShape.
export function comparison(children: Component[]): { head: string[]; rows: Array<[string, string[]]> } | null {
  const groups: Array<NonNullable<ReturnType<typeof keyValueBlock>>> = []
  for (const [i, c] of children.entries()) {
    if (i % 2 === 1) {
      if (c.type !== 14) return null
      continue
    }
    const kv = c.type === 10 ? keyValueBlock(c['content'] ?? '') : null
    if (!kv) return null
    groups.push(kv)
  }
  if (groups.length < 2 || children.length % 2 === 0) return null
  const labels = groups[0]!.rows.map(([label]) => label)
  if (groups.some((g) => g.rows.length !== labels.length || g.rows.some(([label], j) => label !== labels[j]))) return null
  const titled = groups.every((g) => g.title)
  if (titled) return { head: ['', ...labels], rows: groups.map((g) => [g.title!, g.rows.map(([, v]) => v)]) }
  if (groups.some((g) => g.title) || labels.length < 2) return null
  // Untitled groups are records: a row each in the grid, or left as the cards they came as
  // (tableShape). Never a column each.
  const records = groups.map((g) => g.rows.map(([, value]) => value))
  if (tableShape(labels, records) === 'cards') return null
  return { head: labels, rows: records.map((r) => [r[0]!, r.slice(1)]) }
}

// The attachment a gallery entry, File or thumbnail points at: by URL, attachment:// name or id.
function fileOf(media: { url?: unknown; proxy_url?: unknown } | undefined, files: Attachment[]): Attachment | undefined {
  const file = files.find((a) => sameFile(media?.url, a) || sameFile(media?.proxy_url, a))
  if (file) return file
  // Older component-only records may predate the separate attachments list.
  const link = typeof media?.url === 'string' && archiveLink(media.url)
  if (!link) return
  let filename = link[2]!
  try { filename = decodeURIComponent(filename) } catch { /* keep the original label */ }
  return { id: link[1]!, filename, size: 0, url: '' }
}

// A gallery entry with what its attachment knows: the hub's copy, the size, whether it is gone.
export function galleryItem(item: { media?: { url?: string; proxy_url?: string; width?: number; height?: number }; description?: string; spoiler?: boolean }, files: Attachment[]): GalleryItem {
  const a = fileOf(item.media, files)
  const url = a?.url || item.media?.url || ''
  return {
    url,
    alt: item.description ?? a?.description,
    tint: a?.tint,
    name: item.description || a?.filename || decodeURIComponent(url.split('?')[0]!.split('/').pop() || 'Image'),
    file: a && !unavailableFile(a) ? { url: a.url, name: a.filename } : undefined,
    size: a?.size,
    width: a?.width ?? item.media?.width,
    height: a?.height ?? item.media?.height,
    video: a ? kindOf(a) === 'video' : /\.(mp4|webm|mov|m4v)$/i.test(url.split('?')[0]!),
    spoiler: Boolean(item.spoiler),
    missing: a && unavailableFile(a) ? a : undefined,
    attachment: a,
  }
}

const itemsOf = (c: Component, files: Attachment[]): GalleryItem[] => (c['items'] ?? []).map((item: Parameters<typeof galleryItem>[0]) => galleryItem(item, files))

// Of a covered container none is in it, and of the others what is neither covered nor gone.
function galleriesOf(components: Component[], files: Attachment[]): GalleryGroup[] {
  return components.flatMap((c) => c['spoiler'] ? [] : c.type === 12 ? [{ of: c, items: itemsOf(c, files).filter((i) => !i.spoiler && !i.missing) }] : galleriesOf(c['components'] ?? [], files))
}

// The attachments no component places. A gallery, File or thumbnail shows its file where the
// message puts it, as on Discord; listing it again under them would show it twice.
export function unshown(attachments: Attachment[], components: Component[]): Attachment[] {
  const shown: unknown[] = []
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    for (const [key, inner] of Object.entries(value)) {
      if ((key === 'file' || key === 'media') && inner && typeof inner === 'object') shown.push((inner as { url?: unknown }).url, (inner as { proxy_url?: unknown }).proxy_url)
      else walk(inner)
    }
  }
  walk(components)
  return shown.length ? attachments.filter(a => !shown.some(url => sameFile(url, a))) : attachments
}

/** `channelId`: where the message is, so its user, role and channel menus list that server's. */
/** `files`: the message's attachments, which galleries and File components show in place. */
export function Components({ onFirstOpened, posted, ...props }: Parameters<typeof ComponentList>[0] & { posted?: Posted; /** Given: the select it is about opens by itself, then this is called. */ onFirstOpened?: () => void }) {
  const pending = useContext(Pending)
  const first = useMemo(() => (onFirstOpened && !props.disabled ? { select: firstSelect(props.components), opened: onFirstOpened } : null), [onFirstOpened, props.disabled, props.components])
  const outer = useContext(OpenFirst)
  // Always the same tree: an open list survives being told it has opened.
  const galleries = useMemo(() => ({ groups: galleriesOf(props.components, props.files ?? []), posted }), [props.components, props.files, posted])
  const list = <OpenFirst.Provider value={first ?? outer}><MessageGalleries.Provider value={galleries}><ComponentList {...props} /></MessageGalleries.Provider></OpenFirst.Provider>
  return pending ? list : <AnswerScope>{list}</AnswerScope>
}

function ComponentList({ components, ctx, interact, disabled = false, channelId, files = [] }: { components: Component[]; ctx: MarkdownContext; interact: Interact; disabled?: boolean; channelId?: string; files?: Attachment[] }) {
  return (
    <>
      {components.map((c, index) => (
        <ComponentView key={c['id'] ?? index} c={c} ctx={ctx} interact={interact} disabled={disabled} channelId={channelId} files={files} />
      ))}
    </>
  )
}

function ComponentView({ c, ctx, interact, disabled, channelId, files }: { c: Component; ctx: MarkdownContext; interact: Interact; disabled: boolean; channelId?: string; files: Attachment[] }) {
  switch (c.type) {
    case 1:
      // The app's own button: the row goes with it.
      if (restOf(c)) return <SignInRest c={restOf(c)!} />
      return (
        <div className="action-row">
          {(c['components'] ?? []).map((child: Component, index: number) =>
            child.type === 2 ? (
              <Button key={child['custom_id'] ?? index} c={child} interact={interact} disabled={disabled} first={index === 0} />
            ) : (
              <ComponentView key={index} c={child} ctx={ctx} interact={interact} disabled={disabled} channelId={channelId} files={files} />
            ),
          )}
        </div>
      )
    case 2:
      return <Button c={c} interact={interact} disabled={disabled} first={false} />
    case 3:
    case 5:
    case 6:
    case 7:
    case 8:
      const options: Option[] = c.type === 3 ? c['options'] ?? [] : ctx.selectOptions?.(c.type, c['channel_types'], channelId) ?? []
      return <Select c={{ ...c, options }} source={c} interact={interact} disabled={disabled} />
    case 9:
      return (
        <div className="section">
          <div className="section-body">
            <ComponentList components={c['components'] ?? []} ctx={ctx} interact={interact} disabled={disabled} channelId={channelId} files={files} />
          </div>
          {c['accessory'] && (
            <div>
              <ComponentView c={c['accessory']} ctx={ctx} interact={interact} disabled={disabled} channelId={channelId} files={files} />
            </div>
          )}
        </div>
      )
    case 10:
      return <Markdown text={c['content'] ?? ''} ctx={ctx} />
    case 11: {
      const a = fileOf(c['media'], files)
      if (a && unavailableFile(a)) return <Attachments attachments={[{ ...a, description: c['description'] ?? a.description }]} />
      return (
        <SpoilerCover spoiler={Boolean(c['spoiler']) || Boolean(a && isSpoiler(a))} className="thumbnail">
          <img className="thumbnail" src={a?.url ?? c['media']?.url} alt={c['description'] ?? ''} loading="lazy" />
        </SpoilerCover>
      )
    }
    case 12:
      return <Gallery of={c} items={itemsOf(c, files)} />
    case 13: {
      const url: string = c['file']?.url ?? ''
      const a = fileOf(c['file'], files)
      return (
        <SpoilerCover spoiler={Boolean(c['spoiler']) && !(a && isSpoiler(a))}>
          {a ? <Attachments attachments={[a]} ctx={ctx} /> : <FileCard url={url} name={c['name'] ?? decodeURIComponent(url.split('?')[0]!.split('/').pop() ?? 'file')} size={c['size']} />}
        </SpoilerCover>
      )
    }
    case 14:
      return <div className={`separator${c['divider'] === false ? ' invisible' : ''}${c['spacing'] === 2 ? ' large' : ''}`} />
    case 17: {
      const bar = accentBar(c['accent_color']), red = redCard(c['accent_color'], wordsIn(c))
      const table = comparison(c['components'] ?? [])
      // A table sent as a container (Kimaki's tables, which Discord cannot draw) is drawn as the
      // markdown table it was: the same layout, the message's lane, cards when narrow. Only a
      // container that also says something with an accent or a spoiler keeps its box.
      const drawn = table && (
        <div className="markdown sent-table">
          <MdTable block={{ head: table.head, align: table.head.map(() => null), rows: table.rows.map(([label, values]) => [label, ...values]) }} ctx={ctx} id={`c${c['id'] ?? ''}`} boxed />
        </div>
      )
      if (drawn && !bar && !c['spoiler']) return drawn
      return (
        <SpoilerCover key={c['spoiler'] ? 'covered' : 'open'} spoiler={Boolean(c['spoiler'])} className="words">
          <div className={`container ${red || (bar ? 'accented' : '')}`.trim()} style={bar ? ({ '--bar': bar } as CSSProperties) : undefined}>
            {red && <Icon name="error" size={16} />}
            {drawn || <ComponentList components={c['components'] ?? []} ctx={ctx} interact={interact} disabled={disabled} channelId={channelId} files={files} />}
          </div>
        </SpoilerCover>
      )
    }
    default:
      return null
  }
}
