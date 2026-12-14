import { describe, expect, it } from 'vitest';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '../src/errors.ts';

describe('error classes', () => {
  it('NotFoundError is a 404 DomainError', () => {
    const err = new NotFoundError('x');
    expect(err.status).toBe(404);
    expect(err.message).toBe('x');
    expect(err.name).toBe('NotFoundError');
    expect(err).toBeInstanceOf(DomainError);
    expect(err).toBeInstanceOf(Error);
  });

  it('ValidationError is a 400 DomainError', () => {
    const err = new ValidationError('x');
    expect(err.status).toBe(400);
    expect(err.message).toBe('x');
    expect(err.name).toBe('ValidationError');
    expect(err).toBeInstanceOf(DomainError);
  });

  it('ConflictError is a 409 DomainError', () => {
    const err = new ConflictError('x');
    expect(err.status).toBe(409);
    expect(err.message).toBe('x');
    expect(err.name).toBe('ConflictError');
    expect(err).toBeInstanceOf(DomainError);
  });

  it('DomainError keeps the status it is given', () => {
    const err = new DomainError('x', 418);
    expect(err.status).toBe(418);
    expect(err.name).toBe('DomainError');
  });

  it('subclasses are not instances of each other', () => {
    expect(new NotFoundError('x')).not.toBeInstanceOf(ValidationError);
    expect(new NotFoundError('x')).not.toBeInstanceOf(ConflictError);
    expect(new ValidationError('x')).not.toBeInstanceOf(NotFoundError);
    expect(new ValidationError('x')).not.toBeInstanceOf(ConflictError);
    expect(new ConflictError('x')).not.toBeInstanceOf(NotFoundError);
    expect(new ConflictError('x')).not.toBeInstanceOf(ValidationError);
  });
});
