// The pages of Settings and the words that find them.
import type { Called } from '../../src/finder.ts'
import type { IconName } from './icons.tsx'
import { W } from './menu-words.ts'

export type Section = { id: string; label: string; icon?: IconName; keywords?: string }

// Discord's two groups: what is about you (User Settings), and how this app behaves (App Settings).
// `keywords`: the name of every section and setting on the page, then other words people use for them.
// tests/settings-search.browser.test.ts opens every page and fails on a name its search does not find.
export const USER_SECTIONS: Section[] = [
  { id: 'account', label: 'My Account', icon: 'user', keywords: 'profile display name bio about me username avatar picture name colour color this device name machines' },
  { id: 'devices', label: 'Devices', icon: 'handset', keywords: 'add a device current device other devices sessions log out sign out rename pair pairing code qr new device' },
  { id: 'privacy', label: 'Privacy', icon: 'privacy', keywords: 'show my status online offline show where i am activity presence' },
  { id: 'secrets', label: 'Secrets', icon: 'key', keywords: 'add a secret vault password api key token secret agent environment' },
  { id: 'passes', label: 'Passes', icon: 'linked', keywords: 'copy pass friend agent link share thread end stop' },
  { id: 'backup', label: 'Backup', icon: 'archive', keywords: 'last backup every night nightly copy restore key folder drive usb dropbox icloud onedrive google drive another computer ssh sftp on the hub’s computer its key off' },
  { id: 'health', label: 'Setup and health', icon: 'check', keywords: 'hub setup health status not on yet doctor checks discord import migrate after a restart machines tailscale security level certificate service talk speak aloud listen voice nvidia' },
]
export const APP_SECTIONS: Section[] = [
  { id: 'appearance', label: 'Appearance', icon: 'palette', keywords: 'default themes colour themes same as device theme vocorum og light ash dark onyx accent colour color cyan pink activity colours working waiting dots blurple amber chat background dot pattern dots gradient wallpaper dim the picture app icon logo layout column widths linked sessions in the channel list time format clock 12-hour 24-hour am pm' },
  { id: 'accessibility', label: 'Accessibility', icon: 'accessibility', keywords: 'haptics vibration touch text readability text size in chat font scaling always underline links reduce motion reduced animations shapes for states tips hints help visual density chat message display default compact cozy avatars space between message groups spacing preview' },
  { id: 'notifications', label: 'Notifications', icon: 'bell', keywords: 'server default all messages only mentions nothing push notifications this device test custom settings mute' },
  { id: 'advanced', label: 'Advanced', icon: 'code', keywords: 'send unsent messages when the hub is back waiting retry automatically offline hold join messages sent within seconds image upload quality photo data saver mobile data developer mode copy message id' },
  { id: 'voice', label: 'Voice & Video', icon: 'mic', keywords: 'voice calls mute microphone deafen noise suppression input audio output sound speaker headphones play videos when opened playback' },
  { id: 'keybinds', label: 'Keybinds', icon: 'keyboard', keywords: 'keyboard shortcuts keys hotkeys' },
  { id: 'updates', label: 'Updates', icon: 'download', keywords: 'check for updates update the hub automatically version' },
]
export const SERVER_SECTIONS: Section[] = [
  { id: 'server', label: 'Overview', icon: 'info', keywords: 'server name server icon' },
  { id: 'channels', label: 'Channels', icon: 'hash', keywords: 'create channel category topic voice forum announcement' },
  { id: 'server-notifications', label: W.notificationSettings, icon: 'bell', keywords: 'server default all messages only mentions nothing mute server custom' },
  { id: 'server-privacy', label: W.privacySettings, icon: 'privacy', keywords: 'show my status show where i am activity presence' },
  { id: 'roles', label: 'Roles', icon: 'shield', keywords: 'role name role colour color everyone mention members separately' },
  { id: 'members', label: 'Members', icon: 'members', keywords: 'invite a person people kick' },
  { id: 'permissions', label: 'Permissions', icon: 'key', keywords: 'everyone manage channels roles send messages administrator' },
]
/** Other words people have for one setting, by its own name on its page: the search opens the page there. */
const ROWS: Record<string, Record<string, string>> = {
  account: { 'Display Name': 'nickname user change rename', 'Name colour': 'color' },
  devices: { 'Current Device': 'logout signout', 'Add a device': 'phone tablet connect link computer pair pairing device qr code' },
  privacy: { 'Show my status': 'online offline invisible hide', 'How you use the app': 'bug report problem crash feedback' },
  secrets: { 'Add a secret': 'my key api key token password credentials' },
  health: { Security: '2fa two factor login security', Hub: 'wifi network internet connection' },
  appearance: { Themes: 'dark mode light mode night mode theme', 'Chat background': 'picture image', 'Time format': 'clock 24 hour 24h', 'Help in the top bar': 'question mark hide title bar' },
  accessibility: { 'Text size in chat': 'font zoom bigger smaller larger text', 'Reduce motion': 'animation', 'Shapes for states': 'colour blind color blind blindness red green', 'Chat Message Display': 'compact mode' },
  notifications: { 'Push notifications': 'alert alerts sound badge banner' },
  voice: { Microphone: 'mic headset', 'Audio Output': 'sound volume speaker headphones', 'Play videos when opened': 'autoplay' },
  advanced: { 'Developer Mode': 'dev', 'Send when the hub is back': 'offline' },
  updates: { 'Check for updates': 'upgrade' },
  server: { 'Server Name': 'rename' },
  channels: { 'Create Channel': 'new add' },
  members: { 'Invite a person': 'friend friends people add' },
  permissions: { Administrator: 'admin' },
}
/** A page for the search: its name, the names on it, and other words for those that are there (its `keywords` have their names). */
export const pageCalled = ({ id, label, keywords = '' }: Section): Called =>
  ({ names: [label], also: `${keywords} ${Object.entries(ROWS[id] ?? {}).filter(([row]) => keywords.toLowerCase().includes(row.toLowerCase())).map(([, words]) => words).join(' ')}` })
/** One setting of that page. */
export const rowCalled = (page: string, row: string): Called => ({ names: [row], also: ROWS[page]?.[row] })
