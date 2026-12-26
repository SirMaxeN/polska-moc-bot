/** `code` is a stable identifier that the activity pages translate into a message. */
export class ActivityError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
