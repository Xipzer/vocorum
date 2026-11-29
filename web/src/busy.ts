// What a restart of the app would cut off right now: a joined call, a voice note being
// recorded. An automatic update waits while anything is listed here.
export const busy = new Set<'call' | 'recording'>()
