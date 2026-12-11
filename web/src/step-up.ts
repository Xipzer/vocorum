// A fresh confirm for one action (src/step-up.ts on the hub), then the call it allows. A browser
// confirms with a passkey here; the apps confirm with their key behind Touch ID, Face ID or Windows
// Hello, inside the app (feature `step-up`, confirm_step_up), which makes the call itself: the app
// knows which call each confirm route and action allows, so a page cannot make it sign another. One helper for every
// action that needs it (a secret, a machine's terminal), so each confirm works the same way.

import { startAuthentication } from '@simplewebauthn/browser'
import { call } from './api.ts'
import { appCan, invoke, native } from './native.ts'

export type Then = { route: string; method: 'POST' | 'PUT'; body?: Record<string, unknown> }

export const canConfirm = () => !native || appCan('step-up')

export async function confirmed<T>(route: string, body: Record<string, unknown>, then: Then): Promise<T> {
  if (native) {
    if (!appCan('step-up')) throw new Error('Update the app to confirm this here, or confirm it from a browser.')
    return invoke<T>('confirm_step_up', { route, action: body['action'], body: then.body ?? null })
  }
  const { challengeId, options } = await call<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>(route, { method: 'POST', json: body })
  const response = await startAuthentication({ optionsJSON: options })
  return call<T>(then.route, { method: then.method, json: { ...then.body, challengeId, response } })
}
