// The Discord copy switch (docs/discord-copy.md), for the hub's owner only: one setting for the
// hub in Server settings, and in channel and thread settings Same as the hub / channel, On or
// Off, saying what the inherited value is now. Turning it on asks first, once, since every message
// there then also goes to a third party.

import { useEffect, useState, useSyncExternalStore } from 'react'
import { api, type Channel, type HubState } from './api.ts'
import { Feedback, Group, Item, Radios, useFeedback } from './SettingsKit.tsx'
import { Switch } from './Switch.tsx'
import { store, THREAD_TYPES, useStore } from './store.ts'
import { Icon } from './icons.tsx'

type Copy = { hub: boolean; channels: Record<string, boolean> }
const NOTE = 'Off: messages stay on your own machines. On: every message here, pasted passwords included, is also stored by Discord.'

// Welcome can stay mounted behind Settings. Both show the last confirmed
// value, and a read started before a write cannot replace its result.
let current: { copy: Copy | null; saving: boolean } = { copy: null, saving: false }
let revision = 0
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => void listeners.delete(notify)
}
function publish(copy: Copy | null, saving = false) {
  current = { copy, saving }
  for (const notify of listeners) notify()
}
store.onViewerChange(() => { revision++; publish(null) })

function useCopy(owner: boolean, scope: string) {
  // A permission event precedes the new state. Close the old question then,
  // but only ask for settings once the viewer or ownership actually changes.
  const access = useStore(d => d.viewerVersion)
  const viewer = store.settingsViewer()
  const { copy, saving } = useSyncExternalStore(subscribe, () => current)
  const feedback = useFeedback()
  const [asking, setAsking] = useState<{ copy: Copy; scope: string; value: true | null } | null>(null)
  useEffect(() => setAsking(null), [access, scope])
  useEffect(() => {
    if (!owner || current.saving) return
    const read = ++revision
    // An older hub has no such route: nothing is shown.
    void api.discordCopy().then(value => { if (revision === read) publish(value) }, () => { if (revision === read) publish(null) })
  }, [owner, viewer])
  const save = (value: boolean | null) => {
    setAsking(null)
    if (!copy || current.copy !== copy || current.saving || access !== store.data.viewerVersion || !store.data.state?.hub_owner) return
    const write = ++revision
    publish(copy, true)
    void feedback.run(async () => {
      try {
        const saved = await api.setDiscordCopy(scope, value)
        if (revision === write) publish(saved)
      } catch (error) {
        if (revision !== write) return
        publish(copy)
        throw error
      }
    })
  }
  const choose = (value: boolean | null) => {
    if (!copy || saving) return
    feedback.set(null)
    // The parent may have changed in another window. The displayed value
    // is not consent to remove an override, even when it says "off".
    if (value === false) save(false)
    else setAsking({ copy, scope, value })
  }
  const result = <>
    {asking && asking.scope === scope && asking.copy === copy && !saving && (
      <AskOn follow={asking.value === null} onNo={() => setAsking(null)} onYes={() => save(asking.value)} />
    )}
    <Feedback text={feedback.text} />
  </>
  return { copy: owner ? copy : null, saving, choose, result }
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

/** First steps and Server settings change the very same hub setting. */
export function HubDiscordCopy({ state, welcome = false }: { state: HubState; welcome?: boolean }) {
  const { copy, saving, choose, result } = useCopy(state.hub_owner === true, 'hub')
  if (!copy) return null
  const label = 'Copy conversations to Discord'
  const toggle = <Switch label={label} checked={copy.hub} disabled={saving} onChange={choose} />
  if (welcome) return <>
    <div className="welcome-step welcome-choice">
      <span className="welcome-icon"><Icon name="link" size={20} /></span>
      <span className="welcome-text"><b>{label}</b><span>{NOTE}</span></span>
      {toggle}
    </div>
    {result}
  </>
  return (
    <Group title="Discord copy">
      <Item label={label} note={NOTE}>{toggle}</Item>
      {result}
    </Group>
  )
}

type Choice = 'follow' | 'on' | 'off'
/** Channel and thread settings: its own setting, or the one it follows (said with its value). */
export function ChannelDiscordCopy({ state, channel }: { state: HubState; channel: Channel }) {
  const { copy, saving, choose, result } = useCopy(state.hub_owner === true, channel.id)
  if (!copy) return null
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
    <Group title="Discord copy" note={NOTE}>
      <Item stack label="Copy conversations to Discord" note={own === undefined ? `Now ${inherited ? 'on' : 'off'}, as it follows.` : `Now ${own ? 'on' : 'off'} here, whatever it follows.`}>
        <Radios
          name={`discord-copy-${channel.id}`}
          label="Copy conversations to Discord"
          value={value}
          disabled={saving}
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
