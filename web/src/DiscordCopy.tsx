// The Discord copy switch (docs/discord-copy.md), for the hub's owner only: one setting for the
// hub in Server settings, and in channel and thread settings Same as the hub / channel, On or
// Off, saying what the inherited value is now. Turning it on asks first, once, since every message
// there then also goes to a third party. It is a machine's Kimaki that copies: a hub with no agent yet
// has nothing to copy with, and does not show the switch unless something is on.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, type Channel, type HubState } from './api.ts'
import { noAgentYet } from './ConnectComputer.tsx'
import { Feedback, Group, Item, Radios, useFeedback } from './SettingsKit.tsx'
import { Switch } from './Switch.tsx'
import { store, THREAD_TYPES, useStore } from './store.ts'
import { Outlines } from './LoadingRows.tsx'
import { hubAway } from './writes.ts'

type Copy = { hub: boolean; channels: Record<string, boolean> }
const NOTE = 'On, Discord also stores every message here, pasted passwords included.'

// Every place that shows it has the last confirmed value, and a read started before a write cannot replace its result.
// `want`: what is on its way to the hub, shown from the press on.
// `none`: the hub was asked and has none to give (an older one, or it could not be read).
type Want = { scope: string; value: boolean | null }
let current: { copy: Copy | null; want?: Want | undefined; none?: boolean } = { copy: null }
let revision = 0
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => void listeners.delete(notify)
}
function publish(copy: Copy | null, want?: Want, none = false) {
  current = { copy, want, none }
  for (const notify of listeners) notify()
}
store.onViewerChange(() => { revision++; publish(null) })

function useCopy(owner: boolean, scope: string) {
  // A permission event precedes the new state. Close the old question then,
  // but only ask for settings once the viewer or ownership actually changes.
  const access = useStore(d => d.viewerVersion)
  const viewer = store.settingsViewer()
  const { copy, want, none } = useSyncExternalStore(subscribe, () => current)
  const agentless = useStore(noAgentYet)
  // Once shown it stays: turned off here, it does not go from under the finger.
  const shown = useRef(false)
  if (!agentless || (copy && (copy.hub || Object.values(copy.channels).some(Boolean)))) shown.current = true
  const idle = !shown.current
  const feedback = useFeedback()
  const [asking, setAsking] = useState<{ copy: Copy; scope: string; value: true | null } | null>(null)
  useEffect(() => setAsking(null), [access, scope])
  const read = (first = false) => {
    const turn = ++revision
    // An older hub has no such route: nothing is shown.
    void api.discordCopy().then(value => { if (revision === turn) publish(value) }, () => { if (first && revision === turn) publish(null, undefined, true) })
  }
  useEffect(() => {
    if (!owner || current.want) return
    read(true)
  }, [owner, viewer])
  const save = (value: boolean | null) => {
    setAsking(null)
    if (!copy || current.copy !== copy || current.want || access !== store.data.viewerVersion || !store.data.state?.hub_owner) return
    const write = ++revision
    publish(copy, { scope, value })
    void feedback.run(async () => {
      try {
        const saved = await api.setDiscordCopy(scope, value)
        if (revision === write) publish(saved)
      } catch (error) {
        if (revision !== write) return
        publish(copy)
        // Not known whether it was made: the hub says which it is.
        if (hubAway(error)) read()
        throw error
      }
    })
  }
  const choose = (value: boolean | null) => {
    if (!copy || want) return
    feedback.set(null)
    // The parent may have changed in another window. The displayed value
    // is not consent to remove an override, even when it says "off".
    if (value === false) save(false)
    else setAsking({ copy, scope, value })
  }
  const result = <>
    {asking && asking.scope === scope && asking.copy === copy && !want && (
      <AskOn follow={asking.value === null} onNo={() => setAsking(null)} onYes={() => save(asking.value)} />
    )}
    <Feedback text={feedback.text} />
  </>
  const wanted = (copy: Copy): Copy => {
    if (!want) return copy
    if (want.scope === 'hub') return { ...copy, hub: want.value === true }
    const { [want.scope]: _, ...rest } = copy.channels
    return { ...copy, channels: want.value === null ? rest : { ...rest, [want.scope]: want.value } }
  }
  return { copy: owner && !idle && copy ? wanted(copy) : null, asked: owner && !none && !idle, saving: Boolean(want), choose, result }
}

// Turning it on asks first: a soft red Turn on beside Cancel, under the setting.
function AskOn({ follow, onYes, onNo }: { follow: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="settings-confirm" role="alertdialog" aria-label="Copy to Discord">
      <span>{follow
        ? 'Follow the parent setting? If copying is on now or turns on later, Discord will also store messages here, including pasted passwords.'
        : "Copy conversations to Discord? From now on every message here, pasted passwords included, is also stored on Discord's servers."}</span>
      <div className="settings-actions">
        <button className="button small" autoFocus onClick={onNo}>
          Cancel
        </button>
        <button className="button small soft-danger" onClick={onYes}>
          {follow ? 'Follow' : 'Turn on'}
        </button>
      </div>
    </div>
  )
}

/** Server settings: the setting for the whole hub. */
export function HubDiscordCopy({ state }: { state: HubState }) {
  const { copy, asked, saving, choose, result } = useCopy(state.hub_owner === true, 'hub')
  // It has its place before the hub has said which it is: what stands around it does not move.
  if (!copy && !asked) return null
  const label = 'Copy conversations to Discord'
  const toggle = copy ? <Switch label={label} checked={copy.hub} saving={saving} onChange={choose} /> : <i className="settings-switch unknown" aria-hidden="true" />
  return (
    <Group>
      <Item label={label} note={NOTE}>{toggle}</Item>
      {result}
    </Group>
  )
}

type Choice = 'follow' | 'on' | 'off'
/** Channel and thread settings: its own setting, or the one it follows (said with its value). */
export function ChannelDiscordCopy({ state, channel }: { state: HubState; channel: Channel }) {
  const { copy, asked, saving, choose, result } = useCopy(state.hub_owner === true, channel.id)
  if (!copy) return asked ? <Group><Outlines of="setting" label="Loading this setting" /></Group> : null
  const thread = THREAD_TYPES.has(channel.type)
  const parent = channel.parent_id ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  // Match DiscordCopy.copies: only the direct parent can override the hub.
  // A category must not mask an enabled hub in its grandchild's confirmation.
  const inherited = (channel.parent_id ? copy.channels[channel.parent_id] : undefined) ?? copy.hub
  const follows = thread ? 'Same as the channel' : parent?.type === 4 ? 'Same as the category' : 'Same as the hub'
  const own = copy.channels[channel.id]
  const value: Choice = own === undefined ? 'follow' : own ? 'on' : 'off'
  const pick = (c: Choice) => {
    if (c === value) return
    choose(c === 'follow' ? null : c === 'on')
  }
  return (
    <Group>
      <Item stack label="Copy conversations to Discord" note={NOTE}>
        <Radios
          name={`discord-copy-${channel.id}`}
          label="Copy conversations to Discord"
          value={value}
          saving={saving}
          onChange={pick}
          options={[
            { id: 'follow', label: follows, note: `Currently ${inherited ? 'on' : 'off'}` },
            { id: 'on', label: 'On' },
            { id: 'off', label: 'Off' },
          ]}
        />
      </Item>
      {result}
    </Group>
  )
}
