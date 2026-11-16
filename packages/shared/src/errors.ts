/** An error a person can act on: what happened, why, and what to do next. */
export class UserError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
    readonly code = 'USER_ERROR',
  ) {
    super(message);
    this.name = 'UserError';
  }
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
