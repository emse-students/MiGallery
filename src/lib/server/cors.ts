/**
 * The CORS headers of an answer, decided from the request's `Origin`.
 *
 * Only an origin on the list is echoed back (with credentials). A request with no `Origin` is not
 * a cross-origin browser request, so it gets the plain wildcard. Any other origin gets NO
 * `Access-Control-Allow-*` header at all: answering the literal `null` would match a sandboxed
 * frame, whose `Origin` is the string "null", and let it read credentialed answers.
 * `Vary: Origin` must always accompany them (see {@link appendVary}), so a shared cache never serves
 * one origin's answer to another.
 */

export const CORS_METHODS = 'GET, POST, PUT, DELETE, PATCH, OPTIONS';
export const CORS_HEADERS = 'Content-Type, x-api-key, X-API-KEY, Authorization';

/**
 * @param origin the request's `Origin` header, or null
 * @param allowed whether `origin` is on the allowed list (ignored when `origin` is null)
 */
export function corsHeadersFor(origin: string | null, allowed: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (origin !== null && !allowed) {
    return headers;
  }
  headers['Access-Control-Allow-Origin'] = origin ?? '*';
  headers['Access-Control-Allow-Methods'] = CORS_METHODS;
  headers['Access-Control-Allow-Headers'] = CORS_HEADERS;
  headers['Access-Control-Allow-Credentials'] = 'true';
  return headers;
}

/**
 * Adds `field` to a response's `Vary` without dropping what a route already set (the streaming
 * routes send `Vary: Accept-Encoding`): a field already listed is not repeated.
 */
export function appendVary(headers: Headers, field: string): void {
  const current = headers.get('Vary');
  if (current === null || current.trim() === '') {
    headers.set('Vary', field);
    return;
  }
  const listed = current.split(',').map((f) => f.trim().toLowerCase());
  if (current.trim() === '*' || listed.includes(field.toLowerCase())) {
    return;
  }
  headers.set('Vary', `${current}, ${field}`);
}
