// What people type, and what must stand among the first three. Written before the searches were looked at; a word for a thing
// that is not there is asked for in NOT_THERE, where nothing found is the truth. The names are made up.

/** Settings: the page, and the row on it where there is one. */
export const SETTINGS: Record<string, [page: string, row?: string]> = {
  'dark mode': ['Appearance', 'Themes'], 'light mode': ['Appearance', 'Themes'], lightmode: ['Appearance', 'Themes'], 'light-mode': ['Appearance', 'Themes'], 'Dark Mode ': ['Appearance', 'Themes'],
  'dakr mode': ['Appearance', 'Themes'], 'night mode': ['Appearance', 'Themes'], thme: ['Appearance', 'Themes'], color: ['Appearance', 'Accent colour'], 'accent color': ['Appearance', 'Accent colour'],
  background: ['Appearance', 'Chat background'], 'background picture': ['Appearance', 'Chat background'], 'app icon': ['Appearance', 'App icon'], clock: ['Appearance', 'Time format'], '24 hour': ['Appearance', 'Time format'],
  font: ['Accessibility', 'Text size in chat'], 'font size': ['Accessibility', 'Text size in chat'], 'size of the font': ['Accessibility', 'Text size in chat'], 'bigger text': ['Accessibility', 'Text size in chat'], zoom: ['Accessibility', 'Text size in chat'],
  'colour blind': ['Accessibility', 'Shapes for states'], 'color blind': ['Accessibility', 'Shapes for states'], animations: ['Accessibility', 'Reduce motion'], animation: ['Accessibility', 'Reduce motion'], 'compact mode': ['Accessibility', 'Chat Message Display'], vibration: ['Accessibility'],
  'notification sound': ['Notifications', 'Push notifications'], 'sound notification': ['Notifications', 'Push notifications'], notifcations: ['Notifications'], alerts: ['Notifications', 'Push notifications'], push: ['Notifications', 'Push notifications'],
  microphone: ['Voice & Video', 'Microphone'], mic: ['Voice & Video', 'Microphone'], headset: ['Voice & Video', 'Microphone'], sound: ['Voice & Video', 'Audio Output'], autoplay: ['Voice & Video', 'Play videos when opened'],
  shortcuts: ['Keybinds'], hotkey: ['Keybinds'], 'shortcut keys': ['Keybinds'], 'keyboard shortcut': ['Keybinds'],
  update: ['Updates'], version: ['Updates'], upgrade: ['Updates'],
  'log out': ['Log Out'], logout: ['Log Out'], 'sign out': ['Log Out'], 'log out phone': ['Devices'],
  'add phone': ['Devices', 'Add a device'], 'connect phone': ['Devices', 'Add a device'], 'pair device': ['Devices', 'Add a device'], 'qr code': ['Devices', 'Add a device'],
  '2fa': ['Setup and health', 'Security'], login: ['Setup and health', 'Security'], wifi: ['Setup and health', 'Hub'], restart: ['Setup and health', 'After a restart'], 'import from discord': ['Setup and health'],
  'my key': ['Secrets', 'Add a secret'], 'api key': ['Secrets', 'Add a secret'], password: ['Secrets', 'Add a secret'], 'api-keys': ['Secrets', 'Add a secret'],
  restore: ['Backup'], bakcup: ['Backup'],
  bug: ['Privacy', 'How you use the app'], 'online status': ['Privacy', 'Show my status'], 'link preview': ['Privacy', 'Link previews'],
  'profile picture': ['My Account'], 'change name': ['My Account', 'Display Name'], nickname: ['My Account', 'Display Name'], 'user name': ['My Account', 'Display Name'],
  offline: ['Advanced', 'Send when the hub is back'], 'dev mode': ['Advanced', 'Developer Mode'],
  help: ['Help'],
}
/** On a server's pages. */
export const SERVER_SETTINGS: Record<string, [page: string, row?: string]> = {
  invite: ['Members', 'Invite a person'], 'add friend': ['Members', 'Invite a person'], 'invite people': ['Members', 'Invite a person'], kick: ['Members'], 'new channel': ['Channels'], 'server icon': ['Overview'], 'rename server': ['Overview', 'Server Name'], admin: ['Permissions', 'Administrator'], 'mute server': ['Notification Settings', 'Mute Server'],
}

export const HELP: Record<string, string> = {
  'how do I add a phone?': 'add-phone', 'add my phone': 'add-phone', 'invite friend': 'invite', 'friend invite': 'invite', 'notifications not working': 'alerts', notifcations: 'alerts', 'notification sound': 'alerts',
  'dark mode': 'look', 'light mode': 'look', lightmode: 'look', 'light-mode': 'look', shortcuts: 'keys', 'keyboard shortcut': 'keys', restart: 'services', backups: 'backup', bakcup: 'backup',
  'move to a new computer': 'add-computer', 'second laptop': 'add-computer', 'agent stopped': 'stop', 'stop the agent': 'stop', 'schedule message': 'schedule', 'message schedule': 'schedule', reminder: 'remind', reminders: 'remind',
  'voice message': 'voice-note', 'dictation': 'voice-note', upload: 'files', screenshot: 'files', 'share a file': 'files', 'limit reached': 'plan', cost: 'plan', 'login expired': 'sign-in', 'log in': 'sign-in',
  'new project': 'project', terminal: 'terminal', queue: 'queue', 'change model': 'model', 'delete a chat': 'put-away', 'log out': 'lost-phone', password: 'secrets', 'my key': 'secrets', 'api-key': 'secrets', 'don’t interrupt': 'queue', bug: 'felt-wrong', mute: 'quiet', 'face id': 'lock', 'import from discord': 'move',
}

export const COMMANDS: Record<string, string> = {
  stop: 'abort', cancel: 'abort', quit: 'abort', kill: 'abort', abrot: 'abort', new: 'new-session', session: 'new-session', clear: 'compact', reset: 'new-session', summarize: 'compact', summarise: 'compact', fork: 'fork', branch: 'fork', undo: 'undo', revert: 'undo',
  newproject: 'create-new-project', shell: 'run-shell-command', terminal: 'run-shell-command', restart: 'restart-opencode-server', update: 'upgrade-and-restart', cost: 'context-usage', tokens: 'context-usage', signin: 'login', 'sign-in': 'login', reasoning: 'model-variant', think: 'model-variant',
  schedule: 'scheduled', later: 'remind', reminder: 'remind', silent: 'mute', silence: 'mute', find: 'search', serach: 'search', dark: 'theme', color: 'theme', keyboard: 'shortcuts', keybinds: 'shortcuts', phone: 'add-device', adddevice: 'add-device', dnd: 'status', preferences: 'settings', people: 'members',
}

export const EMOJI: Record<string, string> = {
  lol: '😂', haha: '😂', laugh: '😂', laughing: '😂', crying: '😭', cry: '😢', sad: '😢', 'thumbs up': '👍', thumbsup: '👍', 'thumbs-up': '👍', '+1': '👍', '-1': '👎', like: '👍', ok: '👌', yes: '✅', no: '❌', heart: '❤️', love: '❤️', fire: '🔥', lit: '🔥', party: '🎉', partying: '🥳',
  celebrate: '🎉', congrats: '🎉', thanks: '🙏', 'thank you': '🙏', pray: '🙏', please: '🙏', clap: '👏', applause: '👏', think: '🤔', hmm: '🤔', shrug: '🤷', facepalm: '🤦', eyes: '👀', look: '👀', rocket: '🚀', ship: '🚀', check: '✅', done: '✅', tick: '✅', wrong: '❌', warning: '⚠️', bug: '🐛', coffee: '☕', beer: '🍺',
  birthday: '🎂', poop: '💩', dead: '💀', skull: '💀', sick: '🤒', hello: '👋', hi: '👋', bye: '👋', wave: '👋', strong: '💪', muscle: '💪', money: '💰', time: '⏰', uk: '🇬🇧', england: '🇬🇧', germany: '🇩🇪', 'germany flag': '🇩🇪', usa: '🇺🇸', sunny: '☀️', rain: '🌧️', cofee: '☕', 'two hearts': '💕',
}

export const NAMES = ['Shop Backend Manager', 'release-notes', 'Café Büro', 'lamp_finder', 'Don’t forget the milk', 'Robin Müller', 'API v2.1', 'Отчёт', '日本語の部屋', 'Kimaki / Voice', 'general', 'Backyard plans', 'Workshop photos', 'Old release']
/** By name: chats, channels, threads, people, servers, folders. */
export const CALLED: Record<string, string> = {
  shop: 'Shop Backend Manager', backend: 'Shop Backend Manager', SHOP: 'Shop Backend Manager', 'shop manager': 'Shop Backend Manager', 'manager shop': 'Shop Backend Manager', ackend: 'Shop Backend Manager', 'shop-backend': 'Shop Backend Manager', shopbackend: 'Shop Backend Manager', shpo: 'Shop Backend Manager', 'shop bakend': 'Shop Backend Manager', 'shop backend ': 'Shop Backend Manager', managers: 'Shop Backend Manager',
  'release notes': 'release-notes', releasenotes: 'release-notes', 'notes release': 'release-notes', '#release-notes': 'release-notes', 'release note': 'release-notes', releese: 'release-notes',
  cafe: 'Café Büro', café: 'Café Büro', 'cafe buro': 'Café Büro', buero: 'Café Büro', 'lamp finder': 'lamp_finder', lampfinder: 'lamp_finder', 'lamp-finder': 'lamp_finder',
  'dont forget': 'Don’t forget the milk', "don't forget": 'Don’t forget the milk', 'don’t forget': 'Don’t forget the milk', 'forget milk': 'Don’t forget the milk', muller: 'Robin Müller', 'muller robin': 'Robin Müller', '@robin': 'Robin Müller',
  'v2.1': 'API v2.1', v21: 'API v2.1', 'api v2': 'API v2.1', отчет: 'Отчёт', ОТЧЁТ: 'Отчёт', 日本: '日本語の部屋', 部屋: '日本語の部屋', 'kimaki voice': 'Kimaki / Voice', 'kimaki/voice': 'Kimaki / Voice',
}

export const MODELS = ['anthropic/claude-opus-5-6', 'anthropic/claude-sonnet-5-2', 'openai/gpt-6.2-astra', 'openai/gpt-6.2-mini', 'google/gemini-4-pro', 'google/gemini-4-flash', 'xai/grok-6', 'deepseek/deepseek-v5']
export const MODEL: Record<string, string> = {
  opus: 'anthropic/claude-opus-5-6', 'claude opus': 'anthropic/claude-opus-5-6', 'opus 5': 'anthropic/claude-opus-5-6', opus5: 'anthropic/claude-opus-5-6', 'opus-5': 'anthropic/claude-opus-5-6', 'opus 5.6': 'anthropic/claude-opus-5-6', '5.6 opus': 'anthropic/claude-opus-5-6', 'claude-opus': 'anthropic/claude-opus-5-6', oups: 'anthropic/claude-opus-5-6', 'opus ': 'anthropic/claude-opus-5-6', Claude: 'anthropic/claude-opus-5-6',
  sonnet: 'anthropic/claude-sonnet-5-2', sonet: 'anthropic/claude-sonnet-5-2', gpt: 'openai/gpt-6.2-astra', gpt6: 'openai/gpt-6.2-astra', 'gpt 6': 'openai/gpt-6.2-astra', chatgpt: 'openai/gpt-6.2-astra', openai: 'openai/gpt-6.2-astra', 'open ai': 'openai/gpt-6.2-astra', 'gpt 6.2': 'openai/gpt-6.2-astra', mini: 'openai/gpt-6.2-mini', gemini: 'google/gemini-4-pro', flash: 'google/gemini-4-flash', 'google gemini': 'google/gemini-4-pro', 'gemini flash': 'google/gemini-4-flash', 'flash gemini': 'google/gemini-4-flash', gemeni: 'google/gemini-4-pro', grok: 'xai/grok-6', deepseek: 'deepseek/deepseek-v5', 'deep seek': 'deepseek/deepseek-v5',
}

/** Nothing of the kind is there: nothing is shown. */
export const NOT_THERE = ['delete account', 'billing address', 'qwertz', 'teletext']

/** What the agents' bot offers beside the app's own. */
export const BOT = `resume: Resume an existing OpenCode session
new-session: Start a new OpenCode session
new-worktree: Create a git worktree from the current HEAD by default. Optionally pick a base branch.
merge-worktree: Merge worktree commits into the default branch
worktrees: List worktrees and toggle automatic worktree creation for this channel
last-sessions: List the 20 most recently active sessions across all projects
tasks: List scheduled tasks created via send --send-at
add-project: Create Discord channels for a project. Use npx for unlisted projects
remove-project: Remove Discord channels for a project
create-new-project: Create a new project folder, initialize git, and start a session
abort: Abort, stop, terminate, or cancel the current OpenCode request in this thread
compact: Compact the session context by summarizing conversation history
share: Share the current session as a public URL
diff: Show git diff as a shareable URL
fork: Fork the session from a past user message
fork-subagent: Fork a subagent task session into a new thread
btw: Ask something without polluting or blocking the current session
model: Set model preference, change thinking level, or clear overrides
model-variant: Change thinking level for current model. Tied to the model; lost when you switch models
login: Authenticate with an AI provider (OAuth or API key). Use this instead of /connect
agent: Set the preferred agent for this channel or session
queue: Queue a message after the current response (use Remove button to unqueue)
clear-queue: Clear all queued messages in this thread
queue-command: Queue a user command to run after the current response finishes
undo: Undo the last assistant message (revert file changes)
redo: Redo previously undone changes
verbosity: Set output verbosity for this channel
restart-opencode-server: Restart opencode server and re-register slash commands
run-shell-command: Run a shell command in the project directory. Tip: prefix messages with ! as shortcut
context-usage: Show token usage and context window percentage for this session
session-id: Show current session ID, Discord thread ID, and opencode attach command for this thread
upgrade-and-restart: Upgrade kimaki to the latest version and restart the bot
transcription-key: Set API key for voice message transcription (OpenAI or Gemini)
mcp: List and manage MCP servers for this project
screenshare: Start screen sharing via VNC tunnel (auto-stops after 30 minutes; Stop button on reply)
vscode: Open VS Code in the browser (auto-stops after 30 minutes; Stop button on reply)`.split('\n').map((line) => { const [name, ...rest] = line.split(': '); return { name: name!, description: rest.join(': ') } })
