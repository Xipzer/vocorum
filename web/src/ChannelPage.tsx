// A channel's own page, as Discord's on a phone and an iPad (a tap on its name in the header): Back;
// Search, its notifications and its settings at the top right; what it is (its glyph, its name and
// "Text Channel", or "Thread in #channel"); its topic; then tabs, as Discord's: Members, Media, Pins,
// Threads, Links, Files (a thread has no Threads, and one with an agent has that first, AgentCards.tsx).
// Members, Pins and Threads are the panels themselves, shown without their own frames; Media, Links and
// Files are the lists Search's tabs of the same names show (Finds.tsx). What else the header's menu held (Workspace, Linked sessions,
// Scheduled, Select messages and the rest) is under More.

import { useContext, useState } from 'react'
import { useHasAgent } from './AgentCards.tsx'
import { E } from './emoji.tsx'
import { CHANNEL_TAB_LABEL, CHANNEL_TABS, Finds, type ChannelTab, type FindKind } from './Finds.tsx'
import { Icon } from './icons.tsx'
import type { MarkdownContext } from './markdown.tsx'
import { W } from './menu-words.ts'
import { bellSheet } from './notify.ts'
import { AgentTab, EmbeddedPanels, InDrawer, MembersPanel, Panel, PinsPanel, ThreadsPanel, type Jump } from './Panels.tsx'
import { PanelTabs } from './PanelTabs.tsx'
import { ChannelTopic } from './ChannelTopic.tsx'
import { can, channelIcon, P } from './perms.ts'
import { below, PageMenus, sessionActions, Sheet, type SheetSpec } from './Sheet.tsx'
import { channelSettingsFrom } from './Settings.tsx'
import { parentName } from './guests/frames.ts'
import { store, useStore } from './store.ts'
import { plain, topicText } from './text.ts'
import { inSentence } from './direction.ts'

const CHANNEL_KIND: Record<number, string> = { 2: 'Voice Channel', 5: 'Announcement Channel', 15: 'Forum Channel' }
const FINDS = new Set<ChannelTab>(['media', 'links', 'files'])
// The tab a message was opened from: the page Back brings back (App.tsx leftList) opens on it, once, as
// Discord's details come back on Pins (list-place.ts keeps the row).
type Tab = 'agent' | ChannelTab
let leftTab: { channelId: string; tab: Tab } | null = null
store.onViewerChange(() => { leftTab = null })

export function ChannelPage({ channelId, ctx, onClose, onJump, onOpen, onOpenThread, onCreate, onSearch }: { channelId: string; ctx: MarkdownContext; onClose: () => void; onJump: Jump; onOpen: (id: string) => void; /** From its Threads, which Back brings back. */ onOpenThread: (id: string) => void; onCreate: () => void; onSearch: () => void }) {
  const state = useStore((d) => d.state)
  const agent = useHasAgent(channelId)
  // Until he picks one it is the first there is.
  const [picked, setTab] = useState<Tab | null>(() => {
    const left = leftTab
    leftTab = null
    return left?.channelId === channelId ? left.tab : null
  })
  const tab: Tab = picked && (agent || picked !== 'agent') ? picked : agent ? 'agent' : 'members'
  const jumpFrom = (tab: Tab): Jump => (c, m) => {
    leftTab = { channelId, tab }
    onJump(c, m)
  }
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const drawer = useContext(InDrawer)
  // The phone's title carries the Workspace's dot here; More, where the Workspace is listed, takes it on.
  const thread = state?.threads.find((t) => t.id === channelId)
  const channel = thread ?? state?.channels.find((c) => c.id === channelId)
  if (!state || !channel) return null
  const parent = thread ? state.channels.find((c) => c.id === thread.parent_id) : undefined, inName = thread && parentName(state, thread)
  const topic = topicText(channel.topic)
  const mark = thread ? 'threadCrumb' : channelIcon(channel)
  const tabs: Array<{ id: Tab; label: string }> = CHANNEL_TABS.filter((id) => !(thread && id === 'threads')).map((id) => ({ id, label: CHANNEL_TAB_LABEL[id] }))
  if (agent) tabs.unshift({ id: 'agent', label: 'Agent' })
  return (
    <PageMenus.Provider value>
    <Panel
      title={null}
      kind="channel"
      whole
      onClose={onClose}
      extra={
        <span className="channel-page-acts">
          <button className="icon-button" onClick={onSearch} aria-label="Search"><Icon name="search" full /></button>
          <button className="icon-button" onClick={(e) => setSheet(bellSheet(state, channel, below(e.currentTarget), setSheet, 'header'))} aria-label="Notifications"><Icon name="bell" full /></button>
          {(thread || can(P.MANAGE_CHANNELS, channel)) && <button className="icon-button" onClick={() => channelSettingsFrom(channel.id, onClose)} aria-label={thread ? W.editThread : W.editChannel}><Icon name="gear" full className="channel-page-gear" /></button>}
          <button className="icon-button" onClick={(e) => sessionActions.options?.({ at: below(e.currentTarget), open: setSheet, leave: drawer ?? onClose })} aria-label="More Options"><Icon name="more" /></button>
        </span>
      }
    >
      <div className="channel-page-id">
        <span className="channel-page-mark"><Icon name={mark} size={mark.startsWith('hash') ? 27 : 24} full /></span>
        <div className="channel-page-names">
          <h2 className="channel-page-name" dir="auto"><E>{thread ? plain(channel.name ?? '') : (channel.name ?? '')}</E></h2>
          <div className={`channel-page-kind${thread ? ' thread' : ''}`}>
            {thread ? <>Thread in {parent ? <button className="link-button" onClick={() => onOpen(parent.id)}>{inSentence(`#${parent.name}`)}</button> : inName ? inSentence(`#${inName}`) : 'a channel'}</> : (CHANNEL_KIND[channel.type] ?? 'Text Channel')}
          </div>
        </div>
      </div>
      <ChannelTopic topic={topic} page />
      <div className="channel-page-tabs">
        <PanelTabs tabs={tabs} value={tab} onChange={setTab} label="About this channel" />
      </div>
      <EmbeddedPanels value>
        {tab === 'agent' && <AgentTab channelId={channelId} onOpen={(id) => { leftTab = { channelId, tab: 'agent' }; onOpenThread(id) }} />}
        {tab === 'members' && <MembersPanel channelId={channelId} onClose={onClose} />}
        {tab === 'pins' && <PinsPanel channelId={channelId} ctx={ctx} onClose={onClose} onJump={jumpFrom('pins')} />}
        {tab === 'threads' && <ThreadsPanel channelId={channelId} onClose={onClose} onOpen={(id) => { leftTab = { channelId, tab: 'threads' }; onOpenThread(id) }} onCreate={onCreate} />}
      </EmbeddedPanels>
      {tab !== 'agent' && FINDS.has(tab) && <Finds key={tab} kind={tab as FindKind} channelId={channelId} onOpen={(r) => jumpFrom(tab)(r.channel.id, r.message.id)} />}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </Panel>
    </PageMenus.Provider>
  )
}
