import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Where new projects go when nobody chose (the owner's rule, onboarding-plan.md): a folder the person
// keeps code in already, in this order: the projects folder of a JetBrains IDE (<Ide>Projects), then
// ~/Projects, then ~/Code; else ~/Projects (made with the first project). The fork's hub-projects.ts
// keeps the same order.
const IDE_FOLDER = /^[A-Z][a-z]+Projects$/
export function projectsRootFor(home = os.homedir()) {
  const isDir = (dir: string) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true
  const ide = (fs.existsSync(home) ? fs.readdirSync(home) : []).filter((name) => IDE_FOLDER.test(name)).sort()
  const found = [...ide, 'Projects', 'Code'].map((name) => path.join(home, name)).find(isDir)
  return found ?? path.join(home, 'Projects')
}
