/**
 * Minimal WebDAV client over `fetch`, covering exactly what a single small
 * manifest file needs: ensure the collection chain exists, read one file, write
 * it atomically, and list the backup folder.
 *
 * Nutstore (and most WebDAV servers) rate-limit and dislike deep per-file
 * probing, so the folder chain is created once per operation and results are
 * never re-HEADed.
 */

/** Path segments that must never be sent to a server unencoded. */
function encodeSegment(segment) {
  return encodeURIComponent(segment.trim())
}

/** Encode one relative path for a request, keeping the separators literal. */
function encodePath(relative) {
  return String(relative ?? '')
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeSegment)
    .join('/')
}

/** One WebDAV collection plus the manifest inside it. */
export class WebDavClient {
  /**
   * @param options - connection facts for one operation.
   * @param options.baseUrl - server root, such as `https://dav.jianguoyun.com/dav/`.
   * @param options.username - account, normally the Nutstore login email.
   * @param options.password - Nutstore application password, not the login password.
   * @param options.timeoutMs - per-request budget.
   * @param options.fetchImpl - injection point for tests.
   */
  constructor({ baseUrl, username, password, timeoutMs = 30_000, fetchImpl = globalThis.fetch }) {
    if (typeof fetchImpl !== 'function') throw new Error('This runtime provides no fetch implementation')
    const trimmed = String(baseUrl ?? '').trim()
    if (!/^https?:\/\//i.test(trimmed)) throw new Error('The WebDAV endpoint must start with http:// or https://')
    if (typeof username !== 'string' || username.length === 0) throw new Error('A WebDAV account is required')
    if (typeof password !== 'string' || password.length === 0) throw new Error('A WebDAV application password is required')
    this.base = trimmed.endsWith('/') ? trimmed : `${trimmed}/`
    this.authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
    this.timeoutMs = timeoutMs
    this.fetch = fetchImpl
  }

  /** Resolve one relative path against the endpoint, encoding each segment. */
  url(relative, isCollection) {
    const segments = String(relative ?? '').split('/').filter((segment) => segment.length > 0)
    const encoded = segments.map(encodeSegment)
    if (isCollection) return `${this.base}${encoded.join('/')}`
    const name = encoded.pop() ?? ''
    const dir = encoded.length === 0 ? '' : `${encoded.join('/')}/`
    return `${this.base}${dir}${name}`
  }

  /**
   * Perform one request with a shared timeout and one retry for transient faults.
   * @param method - HTTP method.
   * @param url - absolute target.
   * @param options - body, headers, statuses that count as an answer, and retries.
   * @returns The response, after retry policy.
   */
  async request(method, url, { body, headers, allow404 = false, acceptStatuses = [], retries = 2 } = {}) {
    let lastError
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        const response = await this.fetch(url, {
          method,
          headers: { authorization: this.authorization, ...headers },
          body,
          signal: controller.signal,
          redirect: 'follow',
        })
        if (allow404 && response.status === 404) return response
        if (response.ok || response.status === 207 || acceptStatuses.includes(response.status)) return response
        if (response.status === 401 || response.status === 403) {
          throw new Error(`WebDAV authentication failed (${response.status}). Use a Nutstore application password, not the account password.`)
        }
        if (response.status === 429 || response.status >= 500) {
          lastError = new Error(`WebDAV ${method} ${url} failed with ${response.status}`)
          await sleep(backoff(attempt))
          continue
        }
        throw new Error(`WebDAV ${method} ${url} failed with ${response.status} ${response.statusText}`)
      } catch (error) {
        if (error instanceof Error && /authentication failed/.test(error.message)) throw error
        lastError = error
        if (attempt === retries) break
        await sleep(backoff(attempt))
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastError ?? new Error(`WebDAV ${method} ${url} failed`)
  }

  /**
   * Create every missing collection on the way to `dir`, one MKCOL per level.
   * An existing collection answers 405, which is success for this purpose.
   * @param dir - relative folder path.
   */
  async ensureDir(dir) {
    const segments = String(dir ?? '').split('/').map((segment) => segment.trim()).filter(Boolean)
    let walked = ''
    for (const segment of segments) {
      walked = walked.length === 0 ? segment : `${walked}/${segment}`
      const response = await this.request('MKCOL', this.url(walked, true), { allow404: true, acceptStatuses: [301, 405] })
      if (response.status === 404) throw new Error(`WebDAV rejected the folder "${walked}"`)
      if (response.status !== 201 && response.status !== 405) {
        throw new Error(`Creating the WebDAV folder "${walked}" failed with ${response.status} ${response.statusText}`)
      }
    }
  }

  /**
   * Read one manifest, treating a missing file as "nothing uploaded yet".
   * @param relative - relative file path.
   * @returns The body and its ETag, or undefined when absent.
   */
  async getText(relative) {
    const response = await this.request('GET', this.url(relative, false), { allow404: true })
    if (response.status === 404) return undefined
    return { text: await response.text(), etag: response.headers.get('etag') ?? undefined }
  }

  /**
   * Write one manifest.
   * @param relative - relative file path.
   * @param text - whole body.
   * @param contentType - declared media type.
   */
  async putText(relative, text, contentType = 'application/json; charset=utf-8') {
    const response = await this.request('PUT', this.url(relative, false), {
      body: text,
      headers: { 'content-type': contentType, 'content-length': String(Buffer.byteLength(text, 'utf8')) },
    })
    if (response.status === 412) throw new Error('The remote manifest changed during the upload; run the sync again')
    return { etag: response.headers.get('etag') ?? undefined }
  }

  /**
   * Delete one file; a missing file is not an error.
   * @param relative - relative file path.
   */
  async deleteFile(relative) {
    const response = await this.request('DELETE', this.url(relative, false), { allow404: true })
    if (response.status === 404) return false
    return true
  }

  /**
   * List the direct children of one collection.
   * @param dir - relative folder path.
   * @returns Child names and sizes, or an empty list when the folder is absent.
   */
  async list(dir) {
    const body = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>'
    const response = await this.request('PROPFIND', this.url(dir, true), {
      body,
      headers: { depth: '1', 'content-type': 'application/xml; charset=utf-8' },
      allow404: true,
    })
    if (response.status === 404) return []
    const xml = await response.text()
    const entries = []
    for (const block of xml.split(/<(?:d|D):response>/).slice(1)) {
      const href = /<(?:d|D):href>([\s\S]*?)<\/(?:d|D):href>/.exec(block)?.[1]
      if (href === undefined) continue
      const size = /<(?:d|D):getcontentlength>(\d+)<\/(?:d|D):getcontentlength>/.exec(block)?.[1]
      const modified = /<(?:d|D):getlastmodified>([^<]*)<\/(?:d|D):getlastmodified>/.exec(block)?.[1]
      const name = decodeURIComponent(href.trim().replace(/\/+$/, '').split('/').pop() ?? '')
      if (!name || name === dir.split('/').filter(Boolean).pop()) continue
      entries.push({ name, size: size === undefined ? undefined : Number(size), modified })
    }
    return entries
  }
}

/** Exponential backoff with jitter, capped so a UI action cannot hang for minutes. */
function backoff(attempt) {
  const base = Math.min(8000, 500 * 2 ** attempt)
  return base / 2 + Math.random() * (base / 2)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
