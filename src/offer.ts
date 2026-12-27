// A button of an agent's message that the app presses itself: "Sign in on all computers", after a sign-in in the chat. It offers
// something and asks nothing, so it makes no thread wait for him, brings no alert, and is not drawn once there is nothing to do.

export const SIGN_IN_ALL = 'vocorum:sign-in-all:'
export const isOffer = (c: object) => 'custom_id' in c && typeof c.custom_id === 'string' && c.custom_id.startsWith(SIGN_IN_ALL)
