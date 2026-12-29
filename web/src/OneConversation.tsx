// Edit Channel: one long chat with the agent in the channel itself, in place of a thread for each message (R187). The
// computer whose agent works there keeps the choice, so it is read each time this opens. Last on its page, so that what
// stands above does not move when the answer is there.

import { awayLine } from './computer-away.ts'
import { useEffect, useRef, useState } from 'react'
import { api, type Channel, type ChannelConversation } from './api.ts'
import { refused, useWhenBack } from './known.ts'
import { useWhenCut } from './hub-away.ts'
import { Feedback, Group, Item, useFeedback } from './SettingsKit.tsx'
import { machineName } from './store.ts'
import { Switch } from './Switch.tsx'
import { hubAway } from './writes.ts'
import { inSentence } from './direction.ts'

const LABEL = 'One conversation'

export function OneConversation({ channel }: { channel: Channel }) {
  const [now, setNow] = useState<ChannelConversation | null>(null)
  const [unread, setUnread] = useState(false)
  const [saving, setSaving] = useState(false)
  const open = useRef(true)
  const feedback = useFeedback({ latestOnly: true, target: `conversation:${channel.id}` })
  // Refused (he may not): no row. No answer: none until the hub is back.
  // His presses so far. What was asked before one says how it was before it, whenever it answers.
  const presses = useRef(0)
  const read = () => {
    const asked = presses.current, stands = () => open.current && asked === presses.current
    void api.channelConversation(channel.id).then((said) => { if (stands()) { setNow(said); setUnread(false) } }, (e) => { if (stands()) setUnread(!refused(e)) })
  }
  useEffect(() => {
    open.current = true
    read()
    return () => { open.current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id])
  useWhenBack(unread, read)
  useWhenCut(read)
  if (!now?.machine) return null
  const name = machineName(now.machine)
  const why = now.state === 'away' ? `${awayLine(now.machine)}.` : now.state === 'old' ? `Update ${inSentence(name)} to use this.` : null
  const choose = async (on: boolean) => {
    presses.current++
    setSaving(true)
    await feedback.run(async () => {
      const said = await api.channelConversation(channel.id, on).catch((e) => { if (hubAway(e) && open.current) read(); throw e })
      if (open.current) setNow(said)
    })
    if (open.current) setSaving(false)
  }
  return (
    <Group>
      <Item label={LABEL} note={why ?? 'Messages here go to one long chat, not a new thread each.'}>
        <Switch label={LABEL} checked={now.on === true} disabled={why !== null} saving={saving} onChange={(on) => void choose(on)} />
      </Item>
      <Feedback text={feedback.text} />
    </Group>
  )
}
