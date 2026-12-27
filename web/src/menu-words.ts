// How a label is written, everywhere (tests/menu-words.test.ts):
// - What Discord has too is written as Discord writes it, in a menu and anywhere else: "Server Name", "Mark As Read", "Log Out".
// - A row of a menu has capitals like its neighbours, ours too: "Show as Output Feed". Small words stay small, and a row that
//   only says why there is nothing to choose is a sentence.
// - All else of ours has one capital: "Setup and health".
//
// Below: the words of every menu item Discord also has (its desktop menus: thread More, channel, category and server menus,
// message menu; its user and link menus). Every menu takes them from here, so one item reads the same wherever it appears.
// Items Discord does not have keep our own words where they are made.
export const W = {
  jumpToTop: 'Jump To Top',
  markAsRead: 'Mark As Read',
  markUnread: 'Mark Unread',
  markFolderAsRead: 'Mark Folder As Read',
  folderSettings: 'Folder Settings',
  closeAllFolders: 'Close All Folders',
  // Discord iPhone's Notifications More (core's phone Notifications page).
  markAllAsRead: 'Mark All as Read',
  addToFavorites: 'Add to Favorites',
  removeFromFavorites: 'Remove from Favorites',
  // A channel kept at the top of its list (ours has no Favorites server yet, so a channel never says Favorites).
  pinChannelToTop: 'Pin Channel to Top',
  unpinChannel: 'Unpin Channel',
  // Every invite here is to the whole server (Settings, Members): there is no invite to one channel,
  // so no menu says Discord's "Invite to Channel".
  inviteToServer: 'Invite to Server',
  copyLink: 'Copy Link',
  openLink: 'Open Link',
  notificationSettings: 'Notification Settings',
  pinnedMessages: 'Pinned Messages',
  editThread: 'Edit Thread',
  editChannel: 'Edit Channel',
  editCategory: 'Edit Category',
  createThread: 'Create Thread',
  createChannel: 'Create Channel',
  createCategory: 'Create Category',
  createTextChannel: 'Create Text Channel',
  duplicateChannel: 'Duplicate Channel',
  deleteChannel: 'Delete Channel',
  deleteCategory: 'Delete Category',
  deleteThread: 'Delete Thread',
  moveTo: 'Move to',
  closeThread: 'Close Thread',
  openThread: 'Open Thread',
  leaveThread: 'Leave Thread',
  joinThread: 'Join Thread',
  serverSettings: 'Server Settings',
  leaveServer: 'Leave Server',
  // Discord says Kick; who is removed here can be invited again.
  removeFromServer: 'Remove from Server',
  privacySettings: 'Privacy Settings',
  hideMutedChannels: 'Hide Muted Channels',
  collapseCategory: 'Collapse Category',
  // Discord ticks Collapse Category; ours names the way back in the same words.
  expandCategory: 'Expand Category',
  collapseAllCategories: 'Collapse All Categories',
  copyServerId: 'Copy Server ID',
  copyChannelId: 'Copy Channel ID',
  copyCategoryId: 'Copy Category ID',
  copyUserId: 'Copy User ID',
  copyRoleId: 'Copy Role ID',
  copyMessageId: 'Copy Message ID',
  copyMessageLink: 'Copy Message Link',
  copyText: 'Copy Text',
  copyImage: 'Copy Image',
  copyMediaLink: 'Copy Media Link',
  openMediaLink: 'Open Media Link',
  addReaction: 'Add Reaction',
  editMessage: 'Edit Message',
  pinMessage: 'Pin Message',
  unpinMessage: 'Unpin Message',
  deleteMessage: 'Delete Message',
  editProfile: 'Edit Profile',
  closeDm: 'Close DM',
  // Mute Thread, Unmute Channel...: the kind as Discord writes it (notify.ts kindOf).
  mute: (kind: string) => `Mute ${kind}`,
  unmute: (kind: string) => `Unmute ${kind}`,
} as const

/** What marks a thing read, with the one sign it has in every menu. The Inbox's own buttons keep Discord's tick. */
export const readItem = <T extends unknown[]>(run: (...what: T) => void, label: string = W.markAsRead) => ({ label, icon: 'eye' as const, run })
