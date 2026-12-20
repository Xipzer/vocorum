// The iPhone and iPad journeys in WebKit, the engine of the iPhone, iPad and Mac apps (journeys-kit.ts). The
// kit reads its engine as it loads: set for this file only, and put back for the next file in this worker.
const was = process.env['FOLD_ENGINE']
process.env['FOLD_ENGINE'] = 'webkit'
const { journeys } = await import('./journeys-scenarios.ts')
if (was === undefined) delete process.env['FOLD_ENGINE']
else process.env['FOLD_ENGINE'] = was

journeys()
