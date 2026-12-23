// The memory walk in WebKit, the engine of the iPhone, iPad and Mac apps (memory-walk-kit.ts). The kit reads its engine
// as it loads: set for this file only, and put back for the next file in this worker.
const was = process.env['FOLD_ENGINE']
process.env['FOLD_ENGINE'] = 'webkit'
const { memoryWalk } = await import('./memory-walk-kit.ts')
if (was === undefined) delete process.env['FOLD_ENGINE']
else process.env['FOLD_ENGINE'] = was

memoryWalk()
