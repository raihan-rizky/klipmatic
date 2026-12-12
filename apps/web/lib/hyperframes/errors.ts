export class HyperframeError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message)
    this.name = 'HyperframeError'
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function requireId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HyperframeError('INVALID_REQUEST', 'Invalid resource identifier.')
}

export function notFound(): never {
  throw new HyperframeError('NOT_FOUND', 'This project or revision was not found.', 404)
}
