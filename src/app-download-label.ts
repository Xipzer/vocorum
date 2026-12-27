// The name of an app download, from its platform (system-arch[-kind]): the setup page and Add a device
// both use it. A universal Mac file is for every Mac, so it is just "Mac"; a file for one chip says
// which. No imports, so the app reads it too.
const CHIPS: Record<string, string> = { aarch64: 'Apple Silicon', x86_64: 'Intel' }
const KINDS: Record<string, string> = { appimage: 'AppImage', deb: '.deb', rpm: '.rpm', nsis: 'installer', msi: '.msi', app: 'app' }
// A Mac's browser does not say which chip it has: the file for every Mac first, then Apple's own.
const MAC_ORDER = ['universal', 'aarch64', 'x86_64']
// A Linux whose browser says that it takes no .deb. Most of the others do, and only a .deb tells the system that the app opens
// Vocorum's links.
const NO_DEB = /Fedora|Red Hat|CentOS|SUSE|Arch Linux|Manjaro|Gentoo/i

/** The files for one system, the one to take first. */
export function filesFor<T extends { platform: string; file: string }>(files: T[], system: string | null, userAgent: string): T[] {
  const kinds = NO_DEB.test(userAgent) ? ['rpm', 'appimage', 'deb'] : ['deb', 'appimage', 'rpm']
  const rank = (i: T) => (system === 'darwin' ? MAC_ORDER.indexOf(archOf(i.platform, i.file)) : system === 'linux' ? kinds.indexOf(i.platform.split('-')[2] ?? '') : 0)
  return files.filter((i) => i.platform.split('-')[0] === system).sort((a, b) => rank(a) - rank(b))
}
/** An AppImage is only a file: no link opens it, so it is given the link by hand. */
export const isAppImage = (i: { platform: string }) => i.platform.endsWith('-appimage')

// The chip a file is for. The hub's own list files the universal Mac app (from 0.2.92) under
// darwin-aarch64; its name says universal.
export function archOf(platform: string, file = '') {
  const arch = platform.split('-')[1] ?? ''
  return platform.startsWith('darwin-') && /_universal\./.test(file) ? 'universal' : arch
}

export function downloadLabel(platform: string, file = '') {
  const [system, , kind] = platform.split('-')
  const arch = archOf(platform, file)
  if (system === 'darwin') return arch === 'universal' ? 'Mac' : `Mac, ${CHIPS[arch] ?? arch}`
  if (system === 'windows') return 'Windows'
  return `Linux, ${KINDS[kind ?? ''] ?? kind ?? arch}`
}
