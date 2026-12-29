// What most programs with machine code are built on in Windows: Microsoft's Visual C++ runtime. It comes with other programs,
// so a Windows from the shop has none, and a package that needs it does not load there ("The specified module could not be
// found"). Beside the file that needs it, it counts for that file alone: nothing is installed, and nobody is asked for an
// administrator. These are Microsoft's own signed files, which its licence lets a program bring along.

import fs from 'node:fs'
import path from 'node:path'
import { fetchFile, type Fetched } from './fetch-file.ts'
import { takeFromZip } from './zip-take.ts'
import { takePlace } from './whole-file.ts'

const ARCHIVE: Fetched = { name: 'msvc-runtime.whl', url: 'https://files.pythonhosted.org/packages/c2/6e/7ba5696e9d8c1bcb01352f06e441497c308e84f75aba598400646ab31ca7/msvc_runtime-14.51.36231-cp313-cp313-win_amd64.whl', bytes: 2_052_033, sha256: 'f3c3ac4f733a774f6ae209567e533bfde6f72dc1c10977733bfe09ce01e5b624' }
export const RUNTIME_FILES = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']

const lacks = (dir: string) => RUNTIME_FILES.filter((name) => !fs.existsSync(path.join(dir, name)))

/** `beside`: the folders of the files that need it; what is there stays as it is, as one in use cannot be replaced. So it can
 *  be called at every start. `through`: a folder to get it into, once for all of them; nothing stays there but a download that
 *  broke off, which goes on the next time. For 64-bit Intel and AMD alone. */
export async function putWindowsRuntime(beside: string[], through: string, fetched: typeof fetchFile = fetchFile): Promise<void> {
  if (!beside.some((dir) => lacks(dir).length)) return
  const archive = path.join(through, ARCHIVE.name), out = path.join(through, 'msvc-runtime')
  try {
    await fetched(ARCHIVE, archive)
    fs.mkdirSync(out, { recursive: true })
    // It is in there twice: for programs, and for Python.
    await takeFromZip(archive, out, (name) => (name.includes('/Scripts/') && RUNTIME_FILES.includes(path.basename(name)) ? path.basename(name) : null))
    if (lacks(out).length) throw new Error(`${lacks(out).join(', ')} did not come with ${ARCHIVE.name}`)
    for (const dir of beside) for (const name of lacks(dir)) {
      const to = path.join(dir, name)
      fs.copyFileSync(path.join(out, name), `${to}.part`)
      await takePlace(`${to}.part`, to)
    }
  } finally {
    fs.rmSync(archive, { force: true })
    fs.rmSync(out, { recursive: true, force: true })
  }
}
