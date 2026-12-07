/** An error the API reports to the caller, with the HTTP status it maps to. */
export class DomainError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = new.target.name;
    this.status = status;
  }
}

/** The request asked for something that does not exist. */
export class NotFoundError extends DomainError {
  constructor(message: string) {
    super(message, 404);
  }
}

/** One problem with a request field, such as `lines[0].quantity`. */
export interface FieldProblem {
  path: string;
  message: string;
}

/** The request itself is wrong: a bad value or a missing field. */
export class ValidationError extends DomainError {
  /** Every field at fault, when the request was checked field by field. */
  readonly details?: FieldProblem[];

  constructor(message: string, details?: FieldProblem[]) {
    super(message, 400);
    if (details) this.details = details;
  }
}

/** The request is well formed but clashes with the current state. */
export class ConflictError extends DomainError {
  constructor(message: string) {
    super(message, 409);
  }
}
