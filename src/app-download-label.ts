// The name of an app download, from its platform (system-arch[-kind]): the setup page and Add a device
// both use it. A universal Mac file is for every Mac, so it is just "Mac"; a file for one chip says
// which. No imports, so the app reads it too.
const CHIPS: Record<string, string> = { aarch64: 'Apple Silicon', x86_64: 'Intel' }
const KINDS: Record<string, string> = { appimage: 'AppImage', deb: '.deb', rpm: '.rpm', nsis: 'installer', msi: '.msi', app: 'app' }
// A Mac's browser does not say which chip it has: the file for every Mac first, then Apple's own.
export const MAC_ORDER = ['universal', 'aarch64', 'x86_64']

export function downloadLabel(platform: string) {
  const [system, arch = '', kind] = platform.split('-')
  if (system === 'darwin') return arch === 'universal' ? 'Mac' : `Mac, ${CHIPS[arch] ?? arch}`
  if (system === 'windows') return 'Windows'
  return `Linux, ${KINDS[kind ?? ''] ?? kind ?? arch}`
}
