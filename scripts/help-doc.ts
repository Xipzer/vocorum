// Writes docs/help.md from the topics of Help (src/help/topics.ts). tests/help.test.ts is red when they differ.
import fs from 'node:fs'
import path from 'node:path'
import { helpDoc } from '../src/help/say.ts'

fs.writeFileSync(path.join(import.meta.dirname, '../docs/help.md'), helpDoc())
