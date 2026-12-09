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

/** One problem with a request body: where it is and what is wrong. */
export interface ValidationDetail {
  path: string;
  message: string;
}

/** The request itself is wrong: a bad value or a missing field. */
export class ValidationError extends DomainError {
  /** Every problem found, when the check reports more than one place. */
  readonly details: ValidationDetail[] | undefined;

  constructor(message: string, details?: ValidationDetail[]) {
    super(message, 400);
    this.details = details;
  }
}

/** The request is well formed but clashes with the current state. */
export class ConflictError extends DomainError {
  constructor(message: string) {
    super(message, 409);
  }
}
