// Inline outline icons (1.75 stroke, round caps): no emoji or text glyphs in chrome.

const PATHS = {
  thread: 'M4.5 5.5h15v10h-7l-4.5 3.5v-3.5H4.5z',
  // A thread: a spool of thread on its side, as Discord marks one (filled); centred in its box.
  threadCrumb: 'M12.07 1L22.93 10.78L18.84 11.77L11.51 5.17zM5.16 12.23L12.49 18.83L11.93 23L1.07 13.22zM10.67 6.65L18.07 12.09L17.03 13.24L9.63 7.81zM8.82 8.71L16.22 14.14L15.18 15.29L7.78 9.86zM6.97 10.76L14.37 16.19L13.33 17.35L5.93 11.91z',
  voiceChannel: 'M2 8h4.4l5-4.8c.6-.6 1.6-.2 1.6.7v16.2c0 .9-1 1.3-1.6.7l-5-4.8H2zM15.1 8.4l1.4-1.5a7.1 7.1 0 0 1 0 10.2l-1.4-1.5a5 5 0 0 0 0-7.2zM18.3 5.3l1.4-1.5a11.4 11.4 0 0 1 0 16.4l-1.4-1.5a9.4 9.4 0 0 0 0-13.4z',
  // Solid, as Discord's; the off pair is cut clear of its slash, which rises to the right.
  mic: 'M12 1.9a3.7 3.7 0 0 0-3.7 3.7v5.6a3.7 3.7 0 0 0 7.4 0V5.6A3.7 3.7 0 0 0 12 1.9ZM4.4 11.2a.9.9 0 0 1 1.8 0a5.8 5.8 0 0 0 11.6 0a.9.9 0 0 1 1.8 0a7.6 7.6 0 0 1-6.7 7.55V20.3h2.6a.9.9 0 0 1 0 1.8H8.5a.9.9 0 0 1 0-1.8h2.6v-1.55A7.6 7.6 0 0 1 4.4 11.2Z',
  send: 'M4 12 20 4.5 15.5 20 11.5 13 4 12ZM11.5 13 20 4.5',
  mail: 'M4 6h16v12.5H4zM4.5 6.5 12 13l7.5-6.5',
  plus: 'M12 5v14M5 12h14',
  // The composer's plus, as long as Discord's attach glyph; other pluses stay small.
  attach: 'M12 3.7v16.6M3.7 12h16.6',
  key: 'M11.5 15a3.5 3.5 0 1 1-7 0a3.5 3.5 0 0 1 7 0ZM10.5 12.5 19 4M16 7l2.5 2.5M13.5 9.5l2 2',
  // A server folder, open in the rail (filled).
  folder: 'M3 6.6A2.6 2.6 0 0 1 5.6 4h3.7c.6 0 1.2.3 1.6.7l1.5 1.7h6A2.6 2.6 0 0 1 21 9v8.4a2.6 2.6 0 0 1-2.6 2.6H5.6A2.6 2.6 0 0 1 3 17.4z',
  archive: 'M4.5 4.5h15v4h-15zM5.5 8.5v11h13v-11M10 12.5h4',
  unarchive: 'M4.5 4.5h15v4h-15zM5.5 8.5v11h13v-11M12 17.5v-5.5M9.5 14.5 12 12l2.5 2.5',
  pencil: 'M4.5 19.5 5.5 15 15.5 5l3.5 3.5-10 10-4.5 1Z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  shield: 'M12 3.5 5 6v5.5c0 4.2 3 7.6 7 9 4-1.4 7-4.8 7-9V6l-7-2.5Z',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2',
  repeat: 'M4.5 11V9.5a3 3 0 0 1 3-3h11M16 4l2.5 2.5L16 9M19.5 13v1.5a3 3 0 0 1-3 3h-11M8 20l-2.5-2.5L8 15',
  close: 'M6 6l12 12M18 6 6 18',
  // A field's clear-all, as Discord's: a filled circle with the × cut out of it.
  clear: 'M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18ZM14.44 7.93L12 10.37L9.56 7.93L7.93 9.56L10.37 12L7.93 14.44L9.56 16.07L12 13.63L14.44 16.07L16.07 14.44L13.63 12L16.07 9.56Z',
  signout: 'M10 4.5H5.5v15H10M15 8l4 4-4 4M19 12H9',
  reply: 'M10 8 5 12.5l5 4.5M5.5 12.5H14a5 5 0 0 1 5 5v1',
  trash: 'M5 7h14M10 7V5h4v2M6.5 7l1 12.5h9l1-12.5',
  file: 'M6 3.5h8l4.5 4.5v12.5H6zM14 3.5V8h4.5',
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M7.5 5.5h3v13h-3zM13.5 5.5h3v13h-3z',
  back: 'm15 6-6 6 6 6',
  backArrow: 'M20 12H4m7-7-7 7 7 7',
  chevron: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  tag: 'M3.5 4.5v6.8l9.2 9.2 7.8-7.8-9.2-9.2H4.5a1 1 0 0 0-1 1ZM8 8.5h.01',
  arrowDown: 'M12 5v14M5.5 12.5 12 19l6.5-6.5',
  arrowUp: 'M12 19V5M5.5 11.5 12 5l6.5 6.5',
  search: 'M10.5 3.3a7.2 7.2 0 1 0 0 14.4 7.2 7.2 0 0 0 0-14.4ZM15.6 15.6l6.1 6.1',
  inbox: 'M3 13 6 4h12l3 9v7H3zM3 13h5l2 3h4l2-3h5',
  bell: 'M5.5 15.8V9.5a6.5 6.5 0 0 1 13 0v6.3l1.5 2.2H4zM9.8 19.8a2.2 2.2 0 0 0 4.4 0',
  // Discord's silent-message mark: a bell with a small z.
  silent: 'M3.5 17V11.5a6.5 6.5 0 0 1 9.6-5.7V7.5h1.8l-.9 1A6.5 6.5 0 0 1 16.5 11.5V17l1.5 2H2zM7.8 20.5h4.4a2.2 2.2 0 0 1-4.4 0zM15 1.5h6v1.7l-3.3 3.6H21v1.7h-6V6.8l3.3-3.6H15z',
  copy: 'M8.5 8.5h11v11h-11zM15.5 8.5v-4h-11v11h4',
  warn: 'M12 4 2.5 20h19zM12 10v4.5M12 17.5v.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 11v5.5M12 7.5v.01',
  check: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM8 12.5l2.5 2.5L16 9.5',
  // A bare tick, as on a chosen colour swatch.
  tick: 'M5 12.5l4.5 4.5L19 7.5',
  // Discord's Mark as Read: a solid round bubble with its tail, and a tick set into its lower right: the bubble
  // is cut away along the tick's own shape, at one distance from it all round.
  markRead: 'M11.5 2A9 9 0 0 1 20.18 13.38L16.4 17.16L15.37 16.13A2.5 2.5 0 0 0 11.83 19.67L12.16 20H3.2C2.3 20 1.9 19 2.6 18.4C3.5 17.6 3.9 16.8 3.9 15.8A9 9 0 0 1 11.5 2ZM14.27 17.23L16.4 19.36L21.13 14.63L22.47 15.97L16.4 22.04L12.93 18.57Z',
  doubleTick: 'm3 12 4.5 4.5M8 12l4.5 4.5L21 8M12 11l3-3',
  error: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9 9l6 6M15 9l-6 6',
  todo: 'M5 5.5h14v13H5zM8.5 9.5h7M8.5 13h7M8.5 16h4',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 9.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5Z',
  eyeOff: 'M3 3l18 18M10.6 5.6A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.6 3.4M6.6 6.9A16 16 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9 9 0 0 0 5-1.5M10 10a2.75 2.75 0 0 0 4 4',
  star: 'm12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  hash: 'M9.5 4 8 20M16 4l-1.5 16M4.5 9h15M4 15h15',
  // Discord's Copy ... ID: a solid badge with "ID" cut out of it.
  copyId: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM7 8.5h2v7H7zM11 8.5h3a3.5 3.5 0 0 1 0 7h-3zM13 10.3v3.4h1a1.7 1.7 0 0 0 0-3.4z',
  // Discord's Mark Unread: a solid speech bubble, its corner given to a turning arrow.
  markUnread: 'M18.85 12.07A8.5 8.5 0 1 0 2.51 13.41L2 20l5.59-1.51A8.5 8.5 0 0 0 12.07 18.85A6 6 0 0 1 18.85 12.07ZM18 13.5A4.5 4.5 0 1 1 13.5 18H15A3 3 0 1 0 18 15ZM18 12v4.5l-2.5-2.25Z',
  // An announcement channel, as Discord's: a megaphone in the hash's place.
  megaphone: 'M4 9.5v5h3l8 5v-15l-8 5zM7 14.5l1 5h3l-1-4.2M18 9a4 4 0 0 1 0 6',
  stop: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM9.5 9.5h5v5h-5z',
  // Diagonal like Discord's, so it fills the grid as the other toolbar glyphs do.
  pin: 'M12 2a1.2 1.2 0 0 1 2-1l9 9a1.2 1.2 0 0 1-1 2h-5l-1 2v5a1.2 1.2 0 0 1-2 1L4 10a1.2 1.2 0 0 1 1-2h5l2-1ZM6.8 14.5l2.7 2.7-6 4.2a.7.7 0 0 1-.9-.9z',
  bookmark: 'M6.5 3.5h11v17L12 16.5l-5.5 4z',
  bookmarked: 'M6.5 3.5h11v17L12 16.5l-5.5 4z',
  at: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  feed: 'M5 6h14M5 12h14M5 18h9',
  chat: 'M5 5h14v10H9l-4 4V5Z',
  server: 'M4.5 5.5h15v5h-15zM4.5 13.5h15v5h-15zM8 8h.01M8 16h.01',
  monitor: 'M3 4.5h18v12H3zM12 16.5v4M8 20.5h8',
  tablet: 'M6 2.5h12a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM10 18.5h4',
  handset: 'M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM10.5 18.5h3',
  robot: 'M12 7V3m-1 0h2M7 7h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM2 12v3m20-3v3M9 12v3m6-3v3',
  share: 'M12 15V4M8 8l4-4 4 4M6 12v7h12v-7',
  sidebar: 'M4.5 5.5h15v13h-15zM9.5 5.5v13',
  user: 'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM3.75 21c.5-4.6 3.8-7.5 8.25-7.5s7.75 2.9 8.25 7.5z',
  accessibility: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7.4h.01M7.5 9.6l4.5 1 4.5-1M12 10.6v3M9.6 17.6l2.4-4 2.4 4',
  palette: 'M12 3.5a8.5 8.5 0 0 0 0 17c1.1 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4.5 4.5 0 0 0 4.5-4.5C21.5 6.4 17.2 3.5 12 3.5ZM7.6 11.6h.01M9.2 7.6h.01M14 6.9h.01M17.4 10h.01',
  more: 'M5 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM12 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM19 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
  // Discord's Invite: a person with a plus at their side.
  invite: 'M9.5 10.65a3.9 3.9 0 1 0 0-7.8 3.9 3.9 0 0 0 0 7.8ZM2.85 21.15c.6-4 3.2-6.4 6.65-6.4 1.5 0 2.8.45 3.85 1.3M18.5 13.5v7M15 17h7',
  // The server owner's mark beside their name in a member list (filled).
  crown: 'M2.5 7.2l4.6 3.6L12 4l4.9 6.8 4.6-3.6-1.9 10.3H4.4zM4.6 19.3h14.8V21H4.6z',
  members: 'M9.5 10.65a3.9 3.9 0 1 0 0-7.8 3.9 3.9 0 0 0 0 7.8ZM2.85 21.15c.6-4 3.2-6.4 6.65-6.4s6.05 2.4 6.65 6.4M16.6 3.2a3.9 3.9 0 0 1 0 7.2M18.6 14.9c1.6.7 2.4 2.6 2.55 6.25',
  threads: 'M1.65 1.65h15.18v11.04H8.55l-4.83 4.14v-4.14H1.65zM16.83 7.17h5.52v11.04h-2.07v4.14l-4.83-4.14h-6.9v-2.76',
  'threads-lock': 'M11.5 1.65H1.65v11.04h2.07v4.14l4.83-4.14h8.28v-1M22.35 12v6.21h-2.07v4.14l-4.83-4.14h-6.9v-2.76M15 6h7v3h-7zM16.5 6V4a2 2 0 0 1 4 0v2',
  gear: 'M10.22 6.17L10.44 3.95A8.2 8.2 0 0 1 13.56 3.95L13.78 6.17A6.1 6.1 0 0 1 14.86 6.61L16.59 5.20A8.2 8.2 0 0 1 18.80 7.41L17.39 9.14A6.1 6.1 0 0 1 17.83 10.22L20.05 10.44A8.2 8.2 0 0 1 20.05 13.56L17.83 13.78A6.1 6.1 0 0 1 17.39 14.86L18.80 16.59A8.2 8.2 0 0 1 16.59 18.80L14.86 17.39A6.1 6.1 0 0 1 13.78 17.83L13.56 20.05A8.2 8.2 0 0 1 10.44 20.05L10.22 17.83A6.1 6.1 0 0 1 9.14 17.39L7.41 18.80A8.2 8.2 0 0 1 5.20 16.59L6.61 14.86A6.1 6.1 0 0 1 6.17 13.78L3.95 13.56A8.2 8.2 0 0 1 3.95 10.44L6.17 10.22A6.1 6.1 0 0 1 6.61 9.14L5.20 7.41A8.2 8.2 0 0 1 7.41 5.20L9.14 6.61A6.1 6.1 0 0 1 10.22 6.17ZM12 9.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Z',
  keyboard: 'M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5ZM6.5 10h.01M9.5 10h.01M12.5 10h.01M15.5 10h.01M18 10h.01M8 14h8',
  backspace: 'M8.5 5.5H19a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H8.5L3.5 12l5-6.5ZM11 9.5l5 5M16 9.5l-5 5',
  // Let the surface show through the eyes and mouth at every size.
  smile: 'M12 1a11 11 0 1 1 0 22 11 11 0 1 1 0-22ZM8 9a2 2 0 1 0 0 4 2 2 0 1 0 0-4ZM16 9a2 2 0 1 0 0 4 2 2 0 1 0 0-4ZM7.6 14.2a1 1 0 0 0-.2 1.4 5.8 5.8 0 0 0 9.2 0 1 1 0 0 0-1.6-1.2 3.8 3.8 0 0 1-6 0 1 1 0 0 0-1.4-.2Z',
  external: 'M14 4.5h5.5V10M19.5 4.5 11 13M10 6H4.5v13.5H18V14',
  expand: 'M4.5 9.5v-5h5M19.5 9.5v-5h-5M4.5 14.5v5h5M19.5 14.5v5h-5',
  shrink: 'M9.5 4.5v5h-5M14.5 4.5v5h5M9.5 19.5v-5h-5M14.5 19.5v-5h5',
  download: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14',
  code: 'M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5',
  forward: 'M14 8l4.5 4.5L14 17M18.5 12.5H10a5 5 0 0 0-5 5v1',
  join: 'M4.5 12h14M13.5 6.5 19 12l-5.5 5.5',
  leave: 'M19.5 12h-14M10.5 6.5 5 12l5.5 5.5',
  boost: 'M12 3.5 18.5 9 12 20.5 5.5 9zM5.5 9h13M12 3.5v17',
  phone: 'M6.5 4h3l1.5 4-2 1.5a10 10 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15.5 15.5 0 0 1 4.5 6a2 2 0 0 1 2-2Z',
  image: 'M4.5 5.5h15v13h-15zM4.5 15.5l4.5-4.5 4 4 2.5-2.5 4 4M15 9.5h.01',
  crop: 'M6.5 2.5v14a1 1 0 0 0 1 1h14M2.5 6.5h14a1 1 0 0 1 1 1v14',
  rotate: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4',
  undo: 'M9 14.5 4.5 10 9 5.5M4.5 10h9.5a5.5 5.5 0 0 1 0 11H11',
  camera: 'M3.5 8.5a2 2 0 0 1 2-2h2.2l1.5-2.5h5.6l1.5 2.5h2.2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2ZM12 9.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
  poll: 'M5 19.5V13M10 19.5V5M15 19.5v-9M20 19.5v-4',
  slash: 'M15 4 9 20',
  // Discord's app commands glyph: three squares and a diamond.
  apps: 'M4 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM15 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM17.5 2l4.5 4.5-4.5 4.5-4.5-4.5z',
  speaker: 'M4.5 9.5h3.5l4.5-4v13l-4.5-4H4.5zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
  'speaker-off': 'M4.5 9.5h3.5l4.5-4v13l-4.5-4H4.5zM16 9.5l5 5M21 9.5l-5 5',
  'mic-off': 'M8.57 12.6A3.7 3.7 0 0 1 8.3 11.2V5.6a3.7 3.7 0 0 1 7.4-.13ZM5.71 15.46A7.6 7.6 0 0 1 4.4 11.2a.9.9 0 0 1 1.8 0a5.8 5.8 0 0 0 .81 2.96ZM10.14 16.69A5.8 5.8 0 0 0 17.8 11.2a.9.9 0 0 1 1.8 0a7.6 7.6 0 0 1-6.7 7.55V20.3h2.6a.9.9 0 0 1 0 1.8H8.5a.9.9 0 0 1 0-1.8h2.6v-1.55A7.6 7.6 0 0 1 8.76 18.07ZM2.54 22.73a.9.9 0 0 1-1.27-1.27L21.46 1.27a.9.9 0 0 1 1.27 1.27Z',
  headphones: 'M5.1 19.76A10.4 10.4 0 1 1 18.9 19.76C17.3 21.2 15.6 22.1 14.6 21.1C13.6 20 13.8 17.4 15.2 15.6C16.4 14 18.6 13.2 20.6 13.3V12A8.6 8.6 0 0 0 3.4 12V13.3C5.4 13.2 7.6 14 8.8 15.6C10.2 17.4 10.4 20 9.4 21.1C8.4 22.1 6.7 21.2 5.1 19.76Z',
  'headphones-off': 'M3.37 17.8A10.4 10.4 0 0 1 17.8 3.37L16.5 4.67A8.6 8.6 0 0 0 3.4 12V13.3C4.63 13.24 5.95 13.52 7.05 14.12ZM9.66 17.17C10.22 18.68 10.13 20.29 9.4 21.1C8.63 21.87 7.43 21.51 6.19 20.64ZM19.33 7.5L20.63 6.2A10.4 10.4 0 0 1 18.9 19.76C17.3 21.2 15.6 22.1 14.6 21.1C13.6 20 13.8 17.4 15.2 15.6C16.4 14 18.6 13.2 20.6 13.3V12A8.6 8.6 0 0 0 19.33 7.5ZM2.54 22.73a.9.9 0 0 1-1.27-1.27L21.46 1.27a.9.9 0 0 1 1.27 1.27Z',
  // Ways to reach a working agent: break in, into the run as it goes, wait in line, a branch beside it.
  into: 'M19 4v16M4 12h10.5M10.5 8l4 4-4 4',
  bolt: 'M13 3.5 5.5 13.5H11l-1 7 7.5-10H12z',
  bulb: 'M9.5 17.5h5M10.5 20.5h3M12 3.5a5.5 5.5 0 0 0-3.2 10c.5.4.7.9.7 1.5v.5h5V15c0-.6.2-1.1.7-1.5A5.5 5.5 0 0 0 12 3.5Z',
  queue: 'M4 6.5h12M4 11.5h12M4 16.5h6.5M15 13.75l5.5 3.25-5.5 3.25z',
  branch: 'M7 7.5v9M7 16.5c0-5.5 9.5-2.5 9.5-8.5M7 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM7 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM16.5 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  moon: 'M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1Z',
  moveFirst: 'M5 4.5h14M12 20V9M7 14l5-5 5 5',
  // Search filters: three lines with a knob each, as Discord's.
  filter: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  retry: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v5h-5',
  hangup: 'M3.5 14c4.7-4.3 12.3-4.3 17 0l-1.8 2.8-3.7-1.3v-2.7a11 11 0 0 0-6 0v2.7l-3.7 1.3z',
  // A private channel's glyphs, as Discord's: a small lock at the top right, where the # (the
  // megaphone, the speaker's waves) gives way to it.
  // The lock's body is drawn thinner than the line is wide, so it reads solid at any size.
  'hash-lock': 'M9.5 4 8 20M15.3 11.5 14.5 20M4.5 9h7M4 15h15M16 7.25h4.5V9H16zM17 7.25V5.6a1.25 1.25 0 0 1 2.5 0v1.65',
  'megaphone-lock': 'M4 9.5v5h3l8 5v-15l-8 5zM7 14.5l1 5h3l-1-4.2M17 7.25h4.5V9H17zM18 7.25V5.6a1.25 1.25 0 0 1 2.5 0v1.65',
  'voice-lock': 'M2 8h4.4l5-4.8c.6-.6 1.6-.2 1.6.7v16.2c0 .9-1 1.3-1.6.7l-5-4.8H2zM15 7.5h7V12h-7zM16.3 7.5V6a2.2 2.2 0 0 1 4.4 0v1.5h-1.4V6a.8.8 0 0 0-1.6 0v1.5z',
} as const

export type IconName = keyof typeof PATHS

const FILLED = new Set<IconName>(['pin', 'markRead', 'smile', 'play', 'pause', 'more', 'threadCrumb', 'voiceChannel', 'silent', 'bookmarked', 'apps', 'crown', 'voice-lock', 'folder', 'clear', 'copyId', 'markUnread', 'mic', 'mic-off', 'headphones', 'headphones-off'])
// Solid glyphs with shapes cut out of them, drawn even-odd.
const CUT = new Set<IconName>(['copyId', 'markUnread'])

// The tick inside a checked box.
export const Tick = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <path d="m3 8 3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" />
  </svg>
)

// Solid silhouettes in the touch message menu. Negative space, including the
// clock hands and eye, shows the actual themed surface beneath the glyph.
const SOLID: Partial<Record<IconName, string>> = {
  reply: 'M11 3.8a1 1 0 0 0-1.7-.7l-7 7a1.3 1.3 0 0 0 0 1.8l7 7a1 1 0 0 0 1.7-.7V14c5 0 8.2 2.4 10.2 6.3.2.5 1 .3 1-.3C22.2 12 18.5 7.6 11 7z',
  forward: 'M13 3.8a1 1 0 0 1 1.7-.7l7 7a1.3 1.3 0 0 1 0 1.8l-7 7a1 1 0 0 1-1.7-.7V14c-5 0-8.2 2.4-10.2 6.3-.2.5-1 .3-1-.3C1.8 12 5.5 7.6 13 7z',
  copy: 'M5 2h9a2 2 0 0 1 2 2v1H9a4 4 0 0 0-4 4v8H4a2 2 0 0 1-2-2V5a3 3 0 0 1 3-3M9 7h10a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20M11 6h2v5.5l4 2.4-1 1.8-5-3z',
  bookmark: PATHS.bookmarked,
  eye: 'M1 13c2-4.6 6.5-7 11-7h1a6 6 0 0 0 7 5.1c.5.6.9 1.2 1.2 1.9-2.2 4.5-5.8 7-10.2 7S3 17.5 1 13m6.2 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0m2.2 0a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0M19 1.5a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 1 0 0-7.6',
}

/** A solid silhouette's path, for a glyph drawn outside React (swipe-reply.ts's arrow). */
export const solidPath = (name: IconName) => SOLID[name] ?? PATHS[name]

/** Vocorum's own mark, the V of the app icon (scripts/app-icons.mjs MARK), for commands. */
export function VocorumGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path d="M12 14 24 34 36 14" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function Icon({ name, size = 20, className, solid }: { name: IconName; size?: number; className?: string; solid?: boolean }) {
  const silhouette = solid ? SOLID[name] : undefined
  const filled = !!silhouette || FILLED.has(name)
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke={filled ? 'none' : 'currentColor'} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {/* A fixed 1.75px line at any rendered size, so small and large icons weigh the same. */}
      <path d={silhouette ?? PATHS[name]} fillRule={silhouette || CUT.has(name) ? 'evenodd' : undefined} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
