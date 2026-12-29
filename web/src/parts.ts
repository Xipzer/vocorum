// What a start leaves out, because only a press opens it (later.tsx): in the order in which they come after the first picture,
// what is opened most first. Not the search and the quick switcher: their keys are typed into at once, and every letter arrives.

import { scheduledStood } from './dashboard-tabs.ts'
import { later } from './later.tsx'
import { cameBack } from './update-press.ts'
import { isPhone } from './viewport.ts'

const at = (page: string) => () => location.hash.startsWith(`#/x/${page}`)

export const AttachSheet = later(() => import('./AttachSheet.tsx').then((m) => m.AttachSheet))
export const WorkspacePopover = later(() => import('./WorkspacePopover.tsx').then((m) => m.WorkspacePopover))
export const DashboardPanel = later(() => import('./Dashboard.tsx').then((m) => m.DashboardPanel), () => scheduledStood() && !isPhone())
export const ServicesPanel = later(() => import('./Services.tsx').then((m) => m.ServicesPanel))
export const ChannelPage = later(() => import('./ChannelPage.tsx').then((m) => m.ChannelPage))
export const EmojiPicker = later(() => import('./EmojiPicker.tsx').then((m) => m.EmojiPicker))
export const EmojiDrawer = later(() => import('./EmojiPicker.tsx').then((m) => m.EmojiDrawer))
export const Settings = later(() => import('./Settings.tsx').then((m) => m.Settings), () => cameBack?.in === 'updates')
export const ChannelSettings = later(() => import('./Settings.tsx').then((m) => m.ChannelSettings))
export const ImageEditor = later(() => import('./ImageEditor.tsx').then((m) => m.ImageEditor))
export const ProfileRoles = later(() => import('./ProfileRoles.tsx').then((m) => m.ProfileRoles))
export const CreateChannelDialog = later(() => import('./CreateChannel.tsx').then((m) => m.CreateChannelDialog))
export const ProjectDialogs = later(() => import('./NewProject.tsx').then((m) => m.ProjectDialogs))
export const ManageThreads = later(() => import('./ManageThreads.tsx').then((m) => m.ManageThreads))
export const FolderSettings = later(() => import('./FolderSettings.tsx').then((m) => m.FolderSettings))
export const AddServer = later(() => import('./AddServer.tsx').then((m) => m.AddServer))
export const LeaveServer = later(() => import('./AddServer.tsx').then((m) => m.LeaveServer))
export const ShareDialog = later(() => import('./Share.tsx').then((m) => m.ShareDialog))
export const ShareWith = later(() => import('./guests/ShareWith.tsx').then((m) => m.ShareWith))
export const Person = later(() => import('./guests/PersonPage.tsx').then((m) => m.Person))
export const AddDevice = later(() => import('./SettingsPeople.tsx').then((m) => m.AddDevice))
export const CodeCard = later(() => import('./SettingsPeople.tsx').then((m) => m.CodeCard))
export const NewCode = later(() => import('./SettingsPeople.tsx').then((m) => m.NewCode))
export const UsagePage = later(() => import('./usage/page.tsx').then((m) => m.UsagePage), at('usage'))
export const HelpPage = later(() => import('./help/HelpPage.tsx').then((m) => m.HelpPage), at('help'))
export const WalkSteps = later(() => import('./help/Walk.tsx').then((m) => m.WalkSteps))
export const TerminalPage = later(() => import('./TerminalPage.tsx').then((m) => m.TerminalPage), at('terminal'))
export const DockPage = later(() => import('./dock/DockPage.tsx').then((m) => m.DockPage), at('docked'))
