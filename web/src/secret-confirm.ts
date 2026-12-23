// A fresh passkey for one action on one secret in his vault, then the call itself.
import { appCan, confirmSecretInApp, native } from './native.ts'
import { confirmed } from './step-up.ts'

export async function confirmSecret<T>(name: string, action: 'reveal' | 'change', body: Record<string, unknown> = {}): Promise<T> {
  // An app from before the general confirm (no `step-up`) still has its own for secrets.
  if (native && !appCan('step-up')) return (await confirmSecretInApp(name, action, body)) as T
  const route = `/client/secrets/${name}`
  return confirmed<T>(`${route}/confirm`, { action }, action === 'reveal' ? { route: `${route}/reveal`, method: 'POST' } : { route, method: 'PUT', body })
}
