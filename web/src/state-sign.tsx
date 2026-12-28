// How something stands, as a sign before its words: one sign for one state on every page of Settings that says it (Backup, Setup and
// health, Updates). Its shape and its colour say the same, and the colour is that of words for the state (.state-sign, settings.css).

import { Icon, type IconName } from './icons.tsx'

export const STATE_SIGNS = {
  done: ['tick', 'ok'],
  todo: ['warn', 'warn'],
  problem: ['error', 'danger'],
  // A device, by the version of the app it has.
  current: ['check', 'ok'],
  later: ['clock', 'info'],
  ready: ['download', 'warn'],
} as const satisfies Record<string, readonly [IconName, 'ok' | 'warn' | 'danger' | 'info']>
export type Standing = keyof typeof STATE_SIGNS

/** `icon`: a sign of its own in that colour, where the state alone says too little (a server on its way from Discord). */
export function StateSign({ state, icon, size = 20 }: { state: Standing; icon?: IconName; size?: number }) {
  const [sign, tone] = STATE_SIGNS[state]
  return <Icon name={icon ?? sign} size={size} className={`state-sign ${tone}`} />
}
