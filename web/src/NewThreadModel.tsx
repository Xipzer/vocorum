// The provider bubble and model pill at the top of a project channel's box: the model the next
// message's thread starts on (new-thread-model.ts). Tapping either opens the picker, a popover on
// desktop and a sheet on a phone (Sheet), grouped as the thread menu's Model is.

import { useEffect, useState } from 'react'
import { Icon } from './icons.tsx'
import { unavailable, vouched, waiting } from './ModelMenus.tsx'
import { choiceName, knownLevels, knownModels, levelsFor, menuModels, modelCategories, notePick, type Level, type ModelChoice } from './models.ts'
import { channelModel, makeChannelDefault, setChoice, takesModel, useChoice, type NewThreadChoice } from './new-thread-model.ts'
import { ProviderMark, modelName } from './providers.tsx'
import { below, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { accessName } from './model-order.ts'

const levelName = (value: string | undefined) => (!value || value === 'none' || value === 'default' ? '' : value.charAt(0).toUpperCase() + value.slice(1))
const failed = (e: unknown) => store.fail(`Model not changed: ${e instanceof Error ? e.message : String(e)}`)
const asModel = (value: string) => ({ provider: value.slice(0, value.indexOf('/')), id: value.slice(value.indexOf('/') + 1) })

/** `fixed`: why this message starts on the channel's model whatever is picked (attachments). */
export function NewThreadModel({ channelId, fixed, agent, openSheet }: {
  channelId: string
  fixed: string | null
  agent: boolean
  openSheet: (spec: SheetSpec) => void
}) {
  const supported = useStore(() => takesModel(channelId))
  const choice = useChoice(channelId)
  const [channel, setChannel] = useState<ModelChoice | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    setChannel(undefined)
    channelModel(channelId).then((m) => { if (live) setChannel(m) }, () => { if (live) setChannel(null) })
    return () => { live = false }
  }, [channelId])

  const readOnly = !supported || !!fixed
  const picked = readOnly ? null : choice
  const value = picked?.model ?? channel?.value
  const name = picked ? (picked.name ?? modelName(asModel(picked.model))) : agent ? 'Agent’s model' : channel?.name
  const level = picked ? levelName(picked.variant) : ''
  if (channel === undefined && !picked) return <div className="new-thread-model loading" aria-hidden />
  if (!name) return null
  const title = fixed ?? (!supported ? 'This bot picks the model per channel. /model changes the channel default.' : `New threads here start on ${name}${level ? ` · ${level}` : ''}`)
  const open = (el: Element) => {
    if (readOnly) return
    openSheet({ ...pickerSheet(channelId, choice, channel ?? null, openSheet), at: below(el, 'start') })
  }
  const mark = value && !(agent && !picked) ? <ProviderMark model={asModel(value)} size={14} /> : <Icon name="robot" size={14} />
  return (
    <div className={`new-thread-model${picked ? ' changed' : ''}${readOnly ? ' fixed' : ''}`} title={title}>
      {readOnly ? (
        <>
          <span className="model-bubble">{mark}</span>
          <span className="model-pill">
            <span className="model-pill-name">{name}</span>
          </span>
          {fixed && <span className="new-thread-model-note">{fixed}</span>}
        </>
      ) : (
        <>
          <button type="button" className="model-bubble" aria-label={`Model for the new thread: ${name}`} aria-haspopup="menu" onClick={(e) => open(e.currentTarget)}>{mark}</button>
          <button type="button" className="model-pill" aria-label={`Change the new thread's model, now ${name}${level ? ` · ${level}` : ''}`} aria-haspopup="menu" onClick={(e) => open(e.currentTarget)}>
            <span className="model-pill-name">{name}</span>
            {level && <span className="model-pill-level">· {level}</span>}
            <Icon name="down" size={12} />
          </button>
        </>
      )}
    </div>
  )
}

// A new model keeps the picked level when it has one of that name.
async function pick(channelId: string, m: ModelChoice, before: NewThreadChoice | null, channel: ModelChoice | null) {
  const levels = before?.variant ? await levelsFor(channelId, m.value).catch(() => []) : []
  const variant = levels.some((l) => l.value === before?.variant) ? before?.variant : undefined
  notePick(m.value)
  setChoice(channelId, m.value === channel?.value && !variant ? null : { model: m.value, name: m.name, ...(variant && { variant }) })
}

// Open at once on what is known, as a thread's own Model and Reasoning are (ModelMenus.tsx): the bot
// can be slow, or on another machine, and its answer fills the sheet in place.
function levelSheet(channelId: string, choice: NewThreadChoice | null, channel: ModelChoice | null): SheetSpec {
  const model = choice?.model ?? channel?.value
  if (!model) return { title: 'Reasoning', groups: [waiting('Reasoning levels unavailable')] }
  const now: SheetAction[] = [{ label: levelName(choice?.variant) || 'Default', radio: true, checked: true, run: () => {} }]
  const known = knownLevels(channelId, model)
  const later = levelsFor(channelId, model).then((levels) => levelSpec(channelId, model, choice, channel, levels)).catch((e) => unavailable('Reasoning', now, e))
  return { ...(known ? levelSpec(channelId, model, choice, channel, known) : { title: 'Reasoning', groups: [now, waiting('Loading levels…')] }), later }
}

function levelSpec(channelId: string, model: string, choice: NewThreadChoice | null, channel: ModelChoice | null, levels: Level[]): SheetSpec {
  const current = choice?.variant ?? 'none'
  return {
    title: 'Reasoning',
    groups: [levels.length > 1
      ? levels.map((l) => ({
          label: levelName(l.value) || 'Default',
          radio: true,
          checked: l.value === current,
          run: () => setChoice(channelId, model === channel?.value && l.value === 'none' ? null : { model, ...(choice?.name && { name: choice.name }), ...(model === channel?.value && !choice && { name: channel.name }), ...(l.value !== 'none' && { variant: l.value }) }),
        }))
      : [{ label: levels.length ? 'This model has no levels' : 'Reasoning levels unavailable', disabled: true, run: () => {} }]],
  }
}

const TITLE = 'Model for the new thread'
function pickerSheet(channelId: string, choice: NewThreadChoice | null, channel: ModelChoice | null, openSheet: (spec: SheetSpec) => void): SheetSpec {
  const known = knownModels(channelId), fresh = menuModels(channelId)
  const value = choice?.model ?? channel?.value
  const now: SheetAction[] = value ? [{ label: choice?.name ?? channel?.name ?? value, art: <ProviderMark model={asModel(value)} size={18} />, radio: true, checked: true, run: () => {} }] : []
  const later = fresh.then((list) => pickerSpec(channelId, choice, channel, openSheet, list, null)).catch((e) => unavailable(TITLE, now, e))
  return { ...(known ? pickerSpec(channelId, choice, channel, openSheet, known, fresh) : { title: TITLE, groups: [now, waiting('Loading models…')] }), later }
}

// `fresh`: the bot's list on its way, while `list` is the last one it gave.
function pickerSpec(channelId: string, choice: NewThreadChoice | null, channel: ModelChoice | null, openSheet: (spec: SheetSpec) => void, list: ModelChoice[], fresh: Promise<ModelChoice[]> | null): SheetSpec {
  const current = choice?.model ?? channel?.value
  const provider = current?.slice(0, current.indexOf('/'))
  const categories = modelCategories(list, provider)
  const category = (label: string, entries: ModelChoice[], icon?: 'clock' | 'star'): SheetAction => {
    const menu = (): SheetSpec => {
      const rows = entries.map((m): SheetAction => ({
        label: choiceName(m, entries),
        sub: [m.value === channel?.value && 'Channel default', accessName(m)].filter(Boolean).join(' · ') || undefined,
        art: <ProviderMark model={m} size={18} />,
        radio: true,
        checked: m.value === current,
        run: () => void vouched(m, fresh).then((now) => pick(channelId, now, choice, channel)).catch(failed),
      }))
      return { title: label, groups: icon ? [rows] : [rows.filter((_, i) => entries[i]!.access !== 'api'), rows.filter((_, i) => entries[i]!.access === 'api')] }
    }
    return { label, icon, art: icon ? undefined : <ProviderMark model={entries[0]!} size={18} decorative />, more: menu, chevron: true, run: () => openSheet(menu()) }
  }
  const level = levelName(choice?.variant)
  return {
    title: TITLE,
    groups: [
      ...(choice ? [[{ label: 'Use channel default', icon: 'undo' as const, sub: channel?.name, run: () => setChoice(channelId, null) }]] : []),
      categories.filter((c) => c.icon).map((c) => category(c.label, c.rows, c.icon)),
      categories.filter((c) => !c.icon).map((c) => category(c.label, c.rows)),
      [{ label: 'Reasoning', icon: 'bulb', sub: level || 'Default', more: () => levelSheet(channelId, choice, channel), run: () => openSheet(levelSheet(channelId, choice, channel)) }],
      ...(choice ? [[{ label: 'Make this the channel default', icon: 'pin' as const, sub: 'Every new thread here', run: () => void makeChannelDefault(channelId, choice).then(() => { setChoice(channelId, null); store.notice(`${choice.name ?? choice.model} is now this channel's model`) }, failed) }]] : []),
    ],
  }
}
