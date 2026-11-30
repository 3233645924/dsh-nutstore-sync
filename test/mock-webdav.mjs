/**
 * Minimal WebDAV server for exercising the sync plugin without a real account.
 *
 * It supports exactly the methods the plugin uses — MKCOL, PUT, GET, DELETE and
 * PROPFIND — over an in-memory tree, so an end-to-end run can prove that the
 * upload envelope round-trips and that a second machine plans the right diff.
 *
 * Usage: `node test/mock-webdav.mjs [port]`
 * The chosen port is printed as `listening <port>` on stdout.
 */

import { createServer } from 'node:http'

/** Collections and files keyed by decoded path, e.g. `/dav/DSH-Sync/v1`. */
const tree = new Map([['/dav', { collection: true }]])

/** Basic-auth credentials accepted by the mock. */
const USER = 'tester@example.com'
const PASSWORD = 'app-password-1234'

/** Reply helpers. */
function send(response, status, body = '', headers = {}) {
  response.writeHead(status, { 'content-length': Buffer.byteLength(body), ...headers })
  response.end(body)
}

/** Escape a path for a WebDAV href. */
function href(path, collection) {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return collection ? `${encoded}/` : encoded
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const path = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/'

  const authorization = request.headers.authorization ?? ''
  const expected = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`
  if (authorization !== expected) {
    send(response, 401, 'unauthorized', { 'www-authenticate': 'Basic realm="mock"' })
    return
  }

  const node = tree.get(path)

  if (request.method === 'PROPFIND') {
    if (node === undefined || node.collection !== true) {
      send(response, 404, 'not found')
      return
    }
    const depth = request.headers.depth ?? '1'
    const members = depth === '0'
      ? [[path, node]]
      : [[path, node], ...[...tree].filter(([key]) => key.startsWith(`${path === '/' ? '' : path}/`) && key !== path)]
    const body = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${members
      .map(([key, value]) => {
        const self = key === path
        const size = value.collection ? '' : `<d:getcontentlength>${Buffer.byteLength(value.body, 'utf8')}</d:getcontentlength>`
        return `<d:response><d:href>${href(key, value.collection)}</d:href><d:propstat><d:prop><d:resourcetype>${value.collection ? '<d:collection/>' : ''}</d:resourcetype>${size}<d:getlastmodified>Mon, 30 Nov 2026 06:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
      })
      .join('')}</d:multistatus>`
    send(response, 207, body, { 'content-type': 'application/xml; charset=utf-8' })
    return
  }

  if (request.method === 'MKCOL') {
    if (node !== undefined) {
      send(response, 405, 'already exists')
      return
    }
    const parent = tree.get(path.slice(0, path.lastIndexOf('/')) || '/')
    if (parent === undefined || parent.collection !== true) {
      send(response, 409, 'missing parent')
      return
    }
    tree.set(path, { collection: true })
    send(response, 201, '')
    return
  }

  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')

    if (request.method === 'PUT') {
      const parent = tree.get(path.slice(0, path.lastIndexOf('/')) || '/')
      if (parent === undefined || parent.collection !== true) {
        send(response, 409, 'missing parent')
        return
      }
      tree.set(path, { collection: false, body })
      send(response, node === undefined ? 201 : 204, '', { etag: `"${body.length}"` })
      return
    }

    if (request.method === 'GET') {
      if (node === undefined || node.collection === true) {
        send(response, 404, 'not found')
        return
      }
      send(response, 200, node.body, { etag: `"${node.body.length}"` })
      return
    }

    if (request.method === 'DELETE') {
      if (node === undefined) {
        send(response, 404, 'not found')
        return
      }
      tree.delete(path)
      send(response, 204, '')
      return
    }

    send(response, 405, 'method not allowed')
  })
})

/** Deterministic port so the caller can dial it without parsing output races. */
const port = Number(process.argv[2] ?? 8741)
server.listen(port, '127.0.0.1', () => {
  console.log(`listening ${port}`)
})
