/**
 * errors.ts — Application error types.
 *
 * Services throw `AppError` with an HTTP status and a stable machine-readable
 * `code`. The HTTP layer converts it into the standard error response:
 *   { "error": { "code": "NOT_FOUND", "message": "...", "details": ... } }
 * Anything that is not an AppError becomes a generic 500 so internal details
 * (stack traces, SQL) never leak to the browser.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, "BAD_REQUEST", message, details);
export const validationError = (message: string, details?: unknown) => new AppError(422, "VALIDATION_ERROR", message, details);
export const unauthorized = (message = "Please sign in to continue.") => new AppError(401, "UNAUTHORIZED", message);
export const forbidden = (message = "You do not have access to this resource.") => new AppError(403, "FORBIDDEN", message);
/** We return 404 (not 403) for other users' resources so IDs cannot be probed. */
export const notFound = (what = "Resource") => new AppError(404, "NOT_FOUND", `${what} not found.`);
export const conflict = (message: string, details?: unknown) => new AppError(409, "CONFLICT", message, details);
export const tooManyRequests = (message = "Too many requests. Please wait a moment and try again.") =>
  new AppError(429, "RATE_LIMITED", message);
export const unavailable = (message: string) => new AppError(503, "UNAVAILABLE", message);
