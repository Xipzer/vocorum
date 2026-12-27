// Gives libsql what it is built on in Windows (bin/native.mjs says why): after packages came in, and before anything loads
// it. Read by Node alone, as bin/vocorum.js runs it before the packages do.

import path from 'node:path'
import { bareNative } from '../bin/native.mjs'
import { putWindowsRuntime } from './windows-runtime.ts'

/** `root`: the folder that node_modules is in. */
export async function mendNative(root: string, { windows, put = putWindowsRuntime }: { windows?: string; put?: typeof putWindowsRuntime } = {}): Promise<void> {
  const bare = bareNative(root, windows)
  if (!bare.length) return
  try {
    await put(bare, path.join(root, 'node_modules'))
  } catch (error) {
    throw new Error("Windows lacks a part of Microsoft's that Vocorum needs, and it could not be downloaded. Check the internet connection, then run this again.", { cause: error })
  }
}
