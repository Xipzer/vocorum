// In a file of its own, which loads nothing: an update source throws it, and updates.ts itself loads the sources.

// What install() throws when it changed nothing because somebody is in a call: no failure of this version, so it is
// not noted as one, and is installed when the call has ended.
export class PutOff extends Error {
  constructor() {
    super('Somebody is in a call. The update goes in by itself when it has ended.')
  }
}
