// What bin/vocorum.js runs in Windows where the packages lack that part of Microsoft's.

import path from 'node:path'
import { mendNative } from './native-parts.ts'

try {
  await mendNative(path.resolve(import.meta.dirname, '..'))
} catch (error) {
  console.error((error as Error).message, `(${((error as Error).cause as Error).message})`)
  process.exitCode = 1
}
