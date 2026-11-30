/**
 * The small JSON endpoint the configuration page talks to.
 *
 * The page is a browser module with no access to Host services, so every button
 * it offers becomes one call here. The route is registered on the Host web
 * server next to the GUI, which makes it reachable from the GUI origin and from
 * nothing else — provided the origin is checked, which {@link sameOrigin} does.
 */

/** Path segment owned by this plugin; unique so no other route can collide. */
export const ROUTE_SEGMENT = '/dsh-nutstore-sync-7341'

/** Largest request body accepted, comfortably above any call this page makes. */
export const MAX_BODY = 64 * 1024

/**
 * Write one JSON payload.
 *
 * The connection is closed after every answer on purpose. The Host server drops
 * idle sockets after five seconds, and a browser holding one of those sockets
 * sends its next request into a connection that is already gone, which surfaces
 * as "Failed to fetch" with no request ever reaching the Host. Closing on our
 * own response keeps the page from ever holding one.
 * @param response - response to own.
 * @param status - HTTP status.
 * @param payload - value to serialize.
 */
export function sendJson(response, status, payload) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    connection: 'close',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(payload))
}

/**
 * Read a request body, refusing anything above the cap.
 * @param request - request to drain.
 * @param limit - largest accepted size in bytes.
 * @returns The body decoded as UTF-8.
 */
export async function readBody(request, limit = MAX_BODY) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) {
      const error = new Error('request body is too large')
      error.code = 'body-too-large'
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Whether a request came from the page this plugin is installed into.
 *
 * Two headers carry the answer, and neither can be forged by another origin:
 * `Origin` is set by the browser on every cross-origin request and cannot be
 * rewritten by script, and `Sec-Fetch-Site` names the relationship the browser
 * itself observed. A request that names a relationship other than same-origin
 * is refused even when it carries no `Origin`, which is what closes the gap for
 * a future request type that omits the header.
 * @param request - incoming request.
 * @returns true when the request is safe to answer.
 */
export function sameOrigin(request) {
  const site = request.headers['sec-fetch-site']
  if (typeof site === 'string' && site.length > 0 && site !== 'same-origin' && site !== 'none') return false
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  const host = request.headers.host
  if (typeof host !== 'string' || host.length === 0) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}
