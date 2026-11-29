// Limits the hub and the app both hold to. No imports: the app bundles this file.

/** The longest text a message may carry. Past it the app does not send and the hub refuses: nothing is cut short. */
export const MESSAGE_MAX = 4000
