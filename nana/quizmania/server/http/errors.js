'use strict';
// Application errors carry an HTTP status and a stable machine-readable code.
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = true;
  }
}
const badRequest = (msg, details) => new AppError(400, 'bad_request', msg, details);
const validation = (details) => new AppError(422, 'validation_failed', 'Some fields need attention.', details);
const unauthorized = (msg = 'Please log in to continue.') => new AppError(401, 'unauthorized', msg);
const forbidden = (msg = 'You do not have permission to do that.') => new AppError(403, 'forbidden', msg);
// Not-found is also used when a resource exists but belongs to someone else, so that IDs cannot be probed.
const notFound = (what = 'Item') => new AppError(404, 'not_found', `${what} not found.`);
const conflict = (msg, code = 'conflict') => new AppError(409, code, msg);
const tooMany = (msg = 'Too many requests. Please wait and try again.', retryAfter) => {
  const e = new AppError(429, 'rate_limited', msg); e.retryAfter = retryAfter; return e;
};
const unavailable = (msg, code = 'unavailable') => new AppError(503, code, msg);

module.exports = { AppError, badRequest, validation, unauthorized, forbidden, notFound, conflict, tooMany, unavailable };
