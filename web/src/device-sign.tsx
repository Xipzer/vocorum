// A device as a sign: a phone, a tablet or a computer. It is drawn here, in one colour wherever it stands for a device
// (.device-sign, 21-members-presence.css); a menu or a button takes its name alone and draws it as its own signs.

import { Icon, type IconName } from './icons.tsx'

/** A device's picture: by what its app says it runs on, else (a browser, or an iPad, whose app says iOS) by its name. */
export function deviceIcon(name: string, platform: string | null | undefined): IconName {
  if (platform ? !/ios|android/i.test(platform) : !/iphone|ipad|phone|tablet|android/i.test(name)) return 'monitor'
  return /ipad|tablet/i.test(name) ? 'tablet' : 'handset'
}

/** `name`: what it is called, or its kind where that is known. */
export function DeviceSign({ name, platform, size = 20 }: { name: string; platform?: string | null | undefined; size?: number }) {
  return <Icon name={deviceIcon(name, platform)} size={size} className="device-sign" />
}
