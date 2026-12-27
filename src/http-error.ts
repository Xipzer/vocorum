// A file of its own: an added computer reads it with Node.js alone, which knows no parameter properties.

export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
