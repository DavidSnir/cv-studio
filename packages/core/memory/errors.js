// MemoryError: every error this module throws on purpose. Messages never contain SQL text.
export class MemoryError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

// Runs fn and turns a raw SQLite failure into a generic MemoryError, so no SQL text leaks out.
export function guard(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof MemoryError) throw e;
    if (e && typeof e.code === 'string' && e.code.startsWith('ERR_SQLITE')) {
      throw new MemoryError('database_error', 'The memory database operation failed.');
    }
    throw e;
  }
}
