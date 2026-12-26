// In a file of its own, which loads nothing: an update source throws it, and updates.ts itself loads the sources.

// What install() throws when it changed nothing because somebody is in a call, or has the app in hand again (Hub.lastCall): no
// failure of this version, so it is not noted as one, and is installed when that is over.
export class PutOff extends Error {
  constructor() {
    super('Somebody is in a call. The update goes in by itself when it has ended.')
  }
}
