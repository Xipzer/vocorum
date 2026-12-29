// What each of the two may do in a direct message, as on Discord: the hub allows this (access.ts) and the app offers no more
// (web/src/perms.ts). There is no server round it, so nobody manages it: no settings, no deleting of the other's words.
const VIEW_CHANNEL = 1n << 10n, SEND_MESSAGES = 1n << 11n, READ_MESSAGE_HISTORY = 1n << 16n
const ATTACH_FILES = 1n << 15n, ADD_REACTIONS = 1n << 6n, USE_APPLICATION_COMMANDS = 1n << 31n, PIN_MESSAGES = 1n << 51n
export const DM_RIGHTS = VIEW_CHANNEL | SEND_MESSAGES | READ_MESSAGE_HISTORY | ATTACH_FILES | ADD_REACTIONS | USE_APPLICATION_COMMANDS | PIN_MESSAGES
/** A person can be called too, a machine's agent cannot. */
export const CALL_RIGHTS = 1n << 20n | 1n << 21n
