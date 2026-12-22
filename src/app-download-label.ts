// The name of an app download, from its platform (system-arch[-kind]): the setup page and Add a device
// both use it. A universal Mac file is for every Mac, so it is just "Mac"; a file for one chip says
// which. No imports, so the app reads it too.
const CHIPS: Record<string, string> = { aarch64: 'Apple Silicon', x86_64: 'Intel' }
const KINDS: Record<string, string> = { appimage: 'AppImage', deb: '.deb', rpm: '.rpm', nsis: 'installer', msi: '.msi', app: 'app' }
// A Mac's browser does not say which chip it has: the file for every Mac first, then Apple's own.
export const MAC_ORDER = ['universal', 'aarch64', 'x86_64']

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
