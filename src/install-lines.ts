// The line that installs Vocorum on a computer, as README.md has it, for each system. `join`: as one more computer of this hub.
const SCRIPTS = 'https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts'

export const installLines = (join?: string) => ({
  unix: `command -v curl >/dev/null && curl -fsSLO ${SCRIPTS}/install.sh || wget -qO install.sh ${SCRIPTS}/install.sh && sh install.sh${join ? ` --join ${join}` : ''}`,
  windows: `irm ${SCRIPTS}/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1${join ? ` -Join ${join}` : ''}`,
})
