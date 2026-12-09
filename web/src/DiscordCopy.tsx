// The Discord copy switch (docs/discord-copy.md), for the hub's owner only: one setting for the
// hub in Server settings, and in channel and thread settings Same as the hub / channel, On or
// Off, saying what the inherited value is now. Turning it on asks first, once, since every message
// there then also goes to a third party.

import { useEffect, useState } from 'react'
import { api, type Channel, type HubState } from './api.ts'
import { Feedback, Group, Item, Radios, useFeedback } from './SettingsKit.tsx'
import { Switch } from './Switch.tsx'
import { THREAD_TYPES } from './store.ts'

type Copy = { hub: boolean; channels: Record<string, boolean> }
const NOTE = 'Off: messages stay on your own machines. On: every message here, pasted passwords included, is also stored by Discord.'

// One copy of the settings for every page that shows them, asked once and after each change.
let cached: Copy | null = null
const listeners = new Set<(c: Copy | null) => void>()
const publish = (c: Copy | null) => {
  cached = c
  for (const l of listeners) l(c)
}
function useCopy(owner: boolean) {
  const [copy, setCopy] = useState<Copy | null>(cached)
  useEffect(() => {
    listeners.add(setCopy)
    // An older hub has no such route: nothing is shown.
    if (owner) void api.discordCopy().then(publish, () => publish(null))
    return () => void listeners.delete(setCopy)
  }, [owner])
  return copy
}
const save = (scope: string, copy: boolean | null) => api.setDiscordCopy(scope, copy).then(publish)

// Turning it on asks first: a soft red Turn on beside Cancel, under the setting.
function AskOn({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
  return (
    <div className="settings-confirm" role="alertdialog" aria-label="Copy to Discord">
      <span>Copy conversations to Discord? From now on every message here, pasted passwords included, is also stored on Discord's servers.</span>
      <div className="settings-actions">
        <button className="button small" autoFocus onClick={onNo}>
          Cancel
        </button>
        <button className="button small soft-danger" onClick={onYes}>
          Turn on
        </button>
      </div>
    </div>
  )
}

/** Server settings: the hub's own setting. */
export function HubDiscordCopy({ state }: { state: HubState }) {
  const owner = state.hub_owner === true
  const copy = useCopy(owner)
  const feedback = useFeedback()
  const [asking, setAsking] = useState(false)
  if (!owner || !copy) return null
  return (
    <Group title="Discord copy">
      <Item label="Copy conversations to Discord" note={NOTE}>
        <Switch label="Copy conversations to Discord" checked={copy.hub} onChange={(on) => (on ? setAsking(true) : void feedback.run(() => save('hub', false)))} />
      </Item>
      {asking && <AskOn onNo={() => setAsking(false)} onYes={() => (setAsking(false), void feedback.run(() => save('hub', true)))} />}
      <Feedback text={feedback.text} />
    </Group>
  )
}

type Choice = 'follow' | 'on' | 'off'
/** Channel and thread settings: its own setting, or the one it follows (said with its value). */
export function ChannelDiscordCopy({ state, channel }: { state: HubState; channel: Channel }) {
  const owner = state.hub_owner === true
  const copy = useCopy(owner)
  const feedback = useFeedback()
  const [asking, setAsking] = useState(false)
  if (!owner || !copy) return null
  const thread = THREAD_TYPES.has(channel.type)
  const parent = channel.parent_id ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  // What it follows: a thread its channel, a channel its category, else the hub.
  const inherited = (parent ? copy.channels[parent.id] : undefined) ?? (parent?.parent_id ? copy.channels[parent.parent_id] : undefined) ?? copy.hub
  const follows = thread ? 'Same as the channel' : parent?.type === 4 ? 'Same as the category' : 'Same as the hub'
  const own = copy.channels[channel.id]
  const value: Choice = own === undefined ? 'follow' : own ? 'on' : 'off'
  const pick = (c: Choice) => {
    if (c === value) return
    if (c === 'on') return setAsking(true)
    void feedback.run(() => save(channel.id, c === 'follow' ? null : false))
  }
  return (
    <Group title="Discord copy" note={NOTE}>
      <Item stack label="Copy conversations to Discord" note={own === undefined ? `Now ${inherited ? 'on' : 'off'}, as it follows.` : `Now ${own ? 'on' : 'off'} here, whatever it follows.`}>
        <Radios
          name={`discord-copy-${channel.id}`}
          label="Copy conversations to Discord"
          value={value}
          onChange={pick}
          options={[
            { id: 'follow', label: follows, note: `Currently ${inherited ? 'on' : 'off'}` },
            { id: 'on', label: 'On' },
            { id: 'off', label: 'Off' },
          ]}
        />
      </Item>
      {asking && <AskOn onNo={() => setAsking(false)} onYes={() => (setAsking(false), void feedback.run(() => save(channel.id, true)))} />}
      <Feedback text={feedback.text} />
    </Group>
  )
}
