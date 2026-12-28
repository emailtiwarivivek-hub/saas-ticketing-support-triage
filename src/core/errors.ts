export class ForbiddenError extends Error {
  constructor() { super("You do not have permission to do this."); this.name = "ForbiddenError"; }
}
/** Someone else changed the ticket first. */
export class ConflictError extends Error {
  constructor() { super("The ticket changed since you last saw it."); this.name = "ConflictError"; }
}
export class NotFoundError extends Error {
  constructor(what: string) { super(`${what} not found.`); this.name = "NotFoundError"; }
}
