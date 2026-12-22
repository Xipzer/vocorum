import type { IconName } from './icons.tsx'

/** A device's picture: by what its app says it runs on, else (a browser, or an iPad, whose app says iOS) by its name. */
export function deviceIcon(name: string, platform: string | null | undefined): IconName {
  if (platform ? !/ios|android/i.test(platform) : !/iphone|ipad|phone|tablet|android/i.test(name)) return 'monitor'
  return /ipad|tablet/i.test(name) ? 'tablet' : 'handset'
}
