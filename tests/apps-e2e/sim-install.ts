// The shell functions every Simulator test sends to the Mac with its script (sim-install.sh): an app is put
// in a Simulator only by sim_app_install, which takes the microphone from it and reads that back.
import fs from 'node:fs'

export const SIM_INSTALL = fs.readFileSync(new URL('./sim-install.sh', import.meta.url), 'utf8')
