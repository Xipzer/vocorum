// A page whose clock a test sets stands for a time at which the hub is, too: the hub's answers of a test do not say what time it
// really is (web/src/hub-clock.ts), unless the test is about just that.
import diagnostics from 'node:diagnostics_channel'

let tells = false
/** From now on the hubs of this test file say their own time, or no longer do. */
export const hubTellsTime = (on: boolean) => { tells = on }
export const keepHubTime = () => diagnostics.subscribe('http.server.request.start', (it) => {
  if (!tells) (it as { response: import('node:http').ServerResponse }).response.sendDate = false
})
