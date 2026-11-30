/**
 * Nutstore config sync: keeps one profile's settings in step across machines
 * through a WebDAV folder.
 *
 * The plugin never copies profile files. It exports a small manifest built from
 * live Host services, uploads it, and on the other machine replays the
 * difference through the same services — package management through
 * `pluginManager`, configuration through `configEditor`, and project
 * directories only as suggestions.
 *
 * Imports are limited to Node built-ins and this package's own modules: a bundle
 * linked from outside the profile cannot resolve `@deepseek-ai/*` imports, so
 * every Host capability is reached through `ctx.get()` at call time.
 */

import { hostname } from 'node:os'

import { collect, ensureDevice } from './src/collect.js'
import { applyChanges, plan as planChanges } from './src/apply.js'
import { isEnvelope, open as openEnvelope, seal } from './src/crypto.js'
import { resolveConfig } from './src/config.js'
import { ROUTE_SEGMENT, readBody, sameOrigin, sendJson } from './src/route.js'
import { WebDavClient } from './src/webdav.js'

export { Config } from './src/config.js'

/** Cordis plugin name; also the credential-record scope. */
export const name = 'dsh-nutstore-sync'

/** Only the tool registry is required up front; everything else resolves lazily. */
export const inject = ['tools']

/** Credential record holding the WebDAV login, this device's id, and the passphrase. */
const RECORD = 'dsh-nutstore-sync/webdav'

/** Remote manifest name inside the configured folder. */
const MANIFEST = 'manifest.json'

/** Relative folder holding superseded manifests. */
const HISTORY = 'history'

/** Raw tool definition; the registry accepts a plain JSON Schema here. */
const TOOL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'connect', 'plan', 'push', 'apply', 'forget'],
      description: 'Which operation to run.',
    },
    account: { type: 'string', description: 'Nutstore account email, for connect.' },
    appPassword: { type: 'string', description: 'Nutstore application password (not the login password), for connect.' },
    passphrase: { type: 'string', description: 'Passphrase that encrypts the uploaded manifest, for connect. It is stored only on this machine.' },
    endpoint: { type: 'string', description: 'WebDAV endpoint, for connect. Defaults to the configured one.' },
    label: { type: 'string', description: 'History label for this upload, for push. Defaults to a timestamp.' },
    dryRun: { type: 'boolean', description: 'For apply, report the plan without changing anything.' },
  },
  required: ['action'],
}

const OUTPUT_SCHEMA = { type: 'object', additionalProperties: true }

/** Last path segment of a directory-shaped string. */
function lastSegment(path) {
  return typeof path === 'string' ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : undefined
}

/** Host name, shortened and stripped of anything unsafe in a display string. */
function safeHostname() {
  try {
    const short = String(hostname() ?? '').split('.')[0]
    // Keep Unicode letters and digits: a non-ASCII machine name is common and
    // more useful than a generic placeholder.
    const cleaned = short.replace(/[^\p{L}\p{N}._-]/gu, '').slice(0, 32)
    return cleaned.length > 0 ? cleaned : 'machine'
  } catch {
    return 'machine'
  }
}

/**
 * Name the profile the Host actually loaded. The live patch path is the most
 * reliable source: it survives a desktop launch that sets no DSH_PROFILE.
 */
function resolveProfileName(ctx) {
  const documentPath = ctx.get('configEditor')?.documentPath
  const fromPatch = typeof documentPath === 'string'
    ? lastSegment(documentPath.replace(/[\\/][^\\/]+$/, ''))
    : undefined
  return fromPatch || lastSegment(process.env.DSH_PROFILE_DIR) || process.env.DSH_PROFILE || 'default'
}

/**
 * Mount the sync plugin.
 * @param ctx - Host context.
 * @param rawConfig - loader config.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  // A device name distinct per machine matters: two computers both called
  // "desktop" would be indistinguishable in the plan output.
  const deviceName = () => config.deviceName || `${resolveProfileName(ctx)}@${safeHostname()}`
  const profileLabel = () => resolveProfileName(ctx)
  const logger = ctx.logger?.(name)

  /** Resolve services lazily so a late-mounting one degrades a feature, not the plugin. */
  const services = () => ({
    pluginManager: ctx.get('pluginManager'),
    configEditor: ctx.get('configEditor'),
    workspaceRegistry: ctx.get('workspaceRegistry'),
    credentials: ctx.get('credentials'),
    logger,
    profileName: profileLabel(),
  })

  /** Require one service, naming it in the failure so the fix is obvious. */
  function requireService(key) {
    const service = ctx.get(key)
    if (service === undefined) throw new Error(`The ${key} service is unavailable in this profile`)
    return service
  }

  /** Read the stored record's payload without ever logging its secret half. */
  async function readPayload() {
    const credentials = requireService('credentials')
    const record = await credentials.readRecord(RECORD)
    return record?.kind === 'grant' && record.payload !== null && typeof record.payload === 'object'
      ? record.payload
      : {}
  }

  /** Merge one patch into the stored record, keeping the parts already there. */
  async function writePayload(patch) {
    const credentials = requireService('credentials')
    await credentials.modifyRecord(RECORD, async (current) => {
      const base = current?.kind === 'grant' && current.payload !== null && typeof current.payload === 'object'
        ? current.payload
        : {}
      return { kind: 'grant', payload: { ...base, ...patch } }
    })
  }

  /** Build a client from the stored record, or explain exactly what is missing. */
  async function client() {
    const stored = await readPayload()
    const webdav = stored.webdav ?? {}
    const endpoint = webdav.endpoint ?? config.endpoint
    const missing = []
    if (typeof webdav.username !== 'string' || webdav.username.length === 0) missing.push('account')
    if (typeof webdav.password !== 'string' || webdav.password.length === 0) missing.push('application password')
    if (missing.length > 0) {
      const error = new Error(`No WebDAV ${missing.join(' and ')} is stored yet. Run nutstore_sync with action "connect" first.`)
      error.code = 'NOT_CONNECTED'
      throw error
    }
    return new WebDavClient({ baseUrl: endpoint, username: webdav.username, password: webdav.password })
  }

  /** Remote path of one file inside the configured folder. */
  function remotePath(file) {
    const dir = String(config.remoteDir ?? '').trim().replace(/^\/+|\/+$/g, '')
    return dir.length === 0 ? file : `${dir}/${file}`
  }

  /** Fetch and decode the remote manifest; undefined when nothing was uploaded yet. */
  async function pullManifest(dav) {
    const fetched = await dav.getText(remotePath(MANIFEST))
    if (fetched === undefined) return undefined
    const stored = await readPayload()
    if (isEnvelope(fetched.text)) {
      const passphrase = stored.passphrase
      if (typeof passphrase !== 'string' || passphrase.length === 0) {
        const error = new Error('The remote manifest is encrypted. Run "connect" with the same passphrase to open it.')
        error.code = 'PASSPHRASE_REQUIRED'
        throw error
      }
      return { manifest: await openEnvelope(fetched.text, passphrase), etag: fetched.etag, encrypted: true }
    }
    return { manifest: JSON.parse(fetched.text), etag: fetched.etag, encrypted: false }
  }

  /**
   * Name one manifest by its own identity, so a history file never borrows the
   * label of the upload that replaced it.
   * @param manifest - manifest to name.
   */
  function stampOf(manifest) {
    const label = typeof manifest?.label === 'string' && manifest.label.length > 0 ? `${manifest.label}-` : ''
    const captured = String(manifest?.capturedAt ?? new Date().toISOString()).replace(/[:.]/g, '-')
    const device = String(manifest?.device?.id ?? 'unknown').slice(0, 8)
    return `${label}${captured}-${device}`
  }

  /**
   * Keep one manifest as history without touching the current upload.
   * @param dav - connected client.
   * @param text - the manifest body exactly as it stands on the server.
   * @param label - override for the history file name.
   */
  async function saveHistory(dav, text, label) {
    await dav.ensureDir(remotePath(HISTORY))
    const name = label === undefined ? `entry-${Date.now()}` : label
    await dav.putText(remotePath(`${HISTORY}/${name}.json`), text, 'text/plain; charset=utf-8')
    await pruneHistory(dav)
    return name
  }

  /** Serialize and upload a manifest, encrypting it when the passphrase is set. */
  async function pushManifest(dav, manifest, { allowPlaintext = false } = {}) {
    const stored = await readPayload()
    const passphrase = stored.passphrase
    const hasPassphrase = typeof passphrase === 'string' && passphrase.length > 0
    if (config.encrypt !== false && !hasPassphrase && !allowPlaintext) {
      const error = new Error(
        'Encryption is on but no passphrase is stored, so the upload was refused rather than sent in plain text. '
        + 'Run "connect" again with passphrase, or turn encrypt off in the plugin settings.',
      )
      error.code = 'PASSPHRASE_REQUIRED'
      throw error
    }
    const shouldEncrypt = config.encrypt !== false && hasPassphrase
    const body = shouldEncrypt ? await seal(manifest, passphrase) : JSON.stringify(manifest, null, 2)
    await dav.ensureDir(config.remoteDir)
    // The copy that is about to be replaced keeps its own name, so history stays
    // readable after several uploads.
    const previous = await dav.getText(remotePath(MANIFEST))
    if (previous !== undefined) {
      const previousManifest = isEnvelope(previous.text)
        ? (hasPassphrase ? await openEnvelope(previous.text, passphrase) : undefined)
        : undefined
      const label = previousManifest === undefined ? undefined : stampOf(previousManifest)
      await saveHistory(dav, previous.text, label)
    }
    await dav.putText(remotePath(MANIFEST), body, shouldEncrypt ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8')
    return { encrypted: shouldEncrypt, bytes: Buffer.byteLength(body, 'utf8') }
  }

  /** Keep only the configured number of superseded manifests. */
  async function pruneHistory(dav) {
    const limit = Number(config.keepHistory ?? 0)
    if (!Number.isSafeInteger(limit) || limit <= 0) return
    const entries = (await dav.list(remotePath(HISTORY))).filter((entry) => /\.json$/.test(entry.name))
    const sorted = entries.sort((a, b) => String(a.name).localeCompare(String(b.name)))
    for (const entry of sorted.slice(0, Math.max(0, sorted.length - limit))) {
      await dav.deleteFile(remotePath(`${HISTORY}/${entry.name}`))
    }
  }

  /** Compose the local manifest, creating the device identity on first use. */
  async function localManifest() {
    const resolved = services()
    const device = await ensureDevice(resolved.credentials, RECORD, deviceName())
    return collect(resolved, { device, include: config.include })
  }

  const operations = {
    /** Report configuration, connectivity, and the local manifest summary. */
    async status() {
      const stored = await readPayload()
      const local = await localManifest()
      let remote
      try {
        const dav = await client()
        const pulled = await pullManifest(dav)
        remote = pulled === undefined
          ? { present: false }
          : {
            present: true,
            capturedAt: pulled.manifest.capturedAt,
            device: pulled.manifest.device,
            digests: pulled.manifest.digests,
            encrypted: pulled.encrypted,
          }
      } catch (error) {
        remote = { present: false, error: error instanceof Error ? error.message : String(error) }
      }
      const warnings = []
      if (config.encrypt !== false && !(typeof stored.passphrase === 'string' && stored.passphrase.length > 0)) {
        warnings.push('Encryption is on but no passphrase is stored, so uploads are refused. Run "connect" with passphrase.')
      }
      if (remote?.present === true && remote.encrypted === false && config.encrypt !== false) {
        warnings.push('The manifest already on the server is not encrypted. Pushing again will replace it with an encrypted copy.')
      }
      return {
        ok: true,
        profile: profileLabel(),
        device: local.device,
        connected: typeof stored.webdav?.username === 'string',
        endpoint: stored.webdav?.endpoint ?? config.endpoint,
        remoteDir: config.remoteDir,
        include: config.include,
        encrypt: config.encrypt !== false,
        hasPassphrase: typeof stored.passphrase === 'string' && stored.passphrase.length > 0,
        capturedAt: local.capturedAt,
        digests: local.digests,
        counts: {
          packages: Object.keys(local.items.bundles?.packages ?? {}).length,
          selected: (local.items.bundles?.selected ?? []).length,
          entries: Object.keys(local.items.config ?? {}).length,
          workspaces: (local.items.workspaces ?? []).length,
          redacted: local.redacted.count,
        },
        secretRecords: local.secrets.records,
        warnings,
        remote,
      }
    },

    /** Store the WebDAV login, and optionally the manifest passphrase. */
    async connect(args) {
      if (typeof args.account !== 'string' || args.account.length === 0) throw new Error('account is required')
      if (typeof args.appPassword !== 'string' || args.appPassword.length === 0) throw new Error('appPassword is required')
      const endpoint = typeof args.endpoint === 'string' && args.endpoint.length > 0 ? args.endpoint : config.endpoint
      const patch = { webdav: { endpoint, username: args.account, password: args.appPassword } }
      if (typeof args.passphrase === 'string' && args.passphrase.length > 0) patch.passphrase = args.passphrase
      await writePayload(patch)
      const dav = new WebDavClient({ baseUrl: endpoint, username: args.account, password: args.appPassword })
      await dav.ensureDir(config.remoteDir)
      return { ok: true, endpoint, remoteDir: config.remoteDir, verified: true }
    },

    /** Compare the local profile with the remote manifest without changing anything. */
    async plan() {
      const local = await localManifest()
      const dav = await client()
      const pulled = await pullManifest(dav)
      if (pulled === undefined) {
        return { ok: true, remote: 'empty', changes: [], notes: [], hint: 'Run action "push" to upload this machine first.' }
      }
      const diff = planChanges(local, pulled.manifest, { include: config.include })
      return {
        ok: true,
        remoteDevice: pulled.manifest.device,
        remoteCapturedAt: pulled.manifest.capturedAt,
        changes: diff.changes,
        notes: diff.notes,
      }
    },

    /** Upload this machine's manifest, saving the previous remote copy to history. */
    async push(args) {
      const local = await localManifest()
      const dav = await client()
      const label = typeof args.label === 'string' && args.label.length > 0
        ? args.label
        : stampOf(local)
      const written = await pushManifest(dav, local)
      return {
        ok: true,
        label,
        encrypted: written.encrypted,
        bytes: written.bytes,
        digests: local.digests,
        counts: {
          entries: Object.keys(local.items.config ?? {}).length,
          workspaces: (local.items.workspaces ?? []).length,
          redacted: local.redacted.count,
        },
      }
    },

    /** Replay the remote manifest onto this machine. */
    async apply(args) {
      const dryRun = args.dryRun === true
      const local = await localManifest()
      const dav = await client()
      const pulled = await pullManifest(dav)
      if (pulled === undefined) return { ok: false, reason: 'the remote folder holds no manifest yet' }
      const diff = planChanges(local, pulled.manifest, { include: config.include })
      if (diff.changes.length === 0 && diff.notes.length === 0) {
        return { ok: true, alreadyInStep: true, applied: [], skipped: [], failed: [], notes: [] }
      }
      let snapshot
      if (!dryRun) {
        // Keep this machine's own state recoverable. Uploading the local
        // manifest here would overwrite the very state being applied, so the
        // copy goes straight to history instead.
        try {
          const stored = await readPayload()
          const encrypted = config.encrypt !== false
          const body = encrypted
            ? await seal(local, stored.passphrase ?? '')
            : JSON.stringify(local, null, 2)
          if (encrypted && (typeof stored.passphrase !== 'string' || stored.passphrase.length === 0)) {
            throw Object.assign(new Error('no passphrase is stored, so the local snapshot was not saved'), { code: 'PASSPHRASE_REQUIRED' })
          }
          const name = await saveHistory(dav, body, `before-apply-${stampOf(local)}`)
          snapshot = { saved: true, name, bytes: Buffer.byteLength(body, 'utf8') }
          logger?.info?.(`saved a ${snapshot.bytes}-byte snapshot of this machine before applying`)
        } catch (error) {
          if (error?.code !== 'PASSPHRASE_REQUIRED') throw error
          snapshot = { saved: false, reason: error.message }
        }
      }
      const outcome = await applyChanges(services(), diff.changes, { dryRun, signal: args.signal })
      const result = {
        ok: outcome.failed.length === 0,
        dryRun,
        remoteDevice: pulled.manifest.device,
        applied: outcome.applied,
        skipped: outcome.skipped,
        failed: outcome.failed,
        notes: diff.notes,
        restartRequired: outcome.applied.some((row) => row.restartRequired === true),
      }
      // A dry run writes nothing, so there is no snapshot to report. Omitting
      // the key keeps the result lossless JSON.
      if (snapshot !== undefined) result.snapshot = snapshot
      return result
    },

    /** Forget the stored login, passphrase, and device identity. */
    async forget() {
      const credentials = requireService('credentials')
      await credentials.deleteRecord(RECORD)
      return { ok: true, note: 'The WebDAV login, passphrase, and device id were removed from this machine.' }
    },
  }

  const description = 'Keep this profile\'s settings in step with other computers through a Nutstore WebDAV folder. '
    + 'Actions: status shows what would travel and whether the folder is reachable; connect stores the Nutstore account and application password; '
    + 'plan lists the differences between this machine and the uploaded manifest; push uploads this machine after saving the previous upload to history; '
    + 'apply replays the uploaded manifest here and reports every change it made, skipped, or refused; forget removes the stored login. '
    + 'Credential values are never uploaded, and project folders from another computer are only suggested.'

  const definition = {
    name: 'nutstore_sync',
    description,
    parameters: TOOL_SCHEMA,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const operation = operations[args.action]
      if (operation === undefined) throw new Error(`unknown action ${args.action}`)
      return operation({ ...args, signal: exec.signal })
    },
    isConcurrencySafe: () => false,
  }

  ctx.effect(() => ctx.tools.register(definition), 'nutstore-sync: nutstore_sync tool')

  /** Operations the configuration page may invoke, and nothing else. */
  const ROUTES = {
    '/status': () => operations.status(),
    '/connect': (body) => operations.connect(body),
    '/forget': () => operations.forget(),
    '/plan': () => operations.plan(),
    '/push': (body) => operations.push(body),
    '/apply': (body) => operations.apply(body),
    '/settings': (body) => settingsCall(body),
  }

  /**
   * Read or write this plugin's own configuration.
   *
   * The page prefers the row's native form; this is the fallback for the case
   * where the settings service cannot project one. Both paths end in
   * `configEditor.edit` inside the settings service, so neither writes the
   * profile patch directly.
   * @param body - optional `patch` and `revision`.
   */
  async function settingsCall(body) {
    const settings = requireService('settings')
    let views = []
    try {
      views = await settings.describe()
    } catch (error) {
      return { available: false, error: error instanceof Error ? error.message : String(error) }
    }
    const view = views.find((entry) => entry.ns === name)
    const writing = body?.patch !== undefined || Array.isArray(body?.ops)
    if (!writing) {
      return {
        available: true,
        writable: settings.writable === true,
        revision: view?.revision,
        value: view?.value,
        schema: view?.schema,
        namespaces: views.map((entry) => entry.ns),
      }
    }
    if (view === undefined) return { available: false, error: `the settings service does not list "${name}"` }
    const revision = body.revision ?? view.revision
    // Both entry points resolve to `void` and reject on a stale revision, so the
    // answer is the refreshed view rather than a returned acceptance flag.
    if (Array.isArray(body?.ops)) await settings.mutate(name, body.ops, revision)
    else await settings.update(name, body.patch, revision)
    const refreshed = (await settings.describe()).find((entry) => entry.ns === name)
    return { available: true, accepted: true, revision: refreshed?.revision, value: refreshed?.value }
  }

  /**
   * Answer one call from the configuration page.
   *
   * The page runs in the GUI's origin and holds no Host access, so every button
   * it offers lands here. The route replies with the operation's own result,
   * reported failures included, rather than inventing a second shape.
   * @param request - incoming request.
   * @param response - response to own.
   */
  async function routeHandler(request, response) {
    if (!sameOrigin(request)) {
      sendJson(response, 403, { ok: false, error: 'cross-origin request refused' })
      return
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'only POST is accepted' })
      return
    }
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    const run = ROUTES[path.slice(ROUTE_SEGMENT.length)]
    if (run === undefined) {
      sendJson(response, 404, { ok: false, error: `unknown path ${path}` })
      return
    }
    let body = {}
    try {
      const text = await readBody(request)
      if (text.trim().length > 0) body = JSON.parse(text)
    } catch (error) {
      const tooLarge = error?.code === 'body-too-large'
      sendJson(response, tooLarge ? 413 : 400, {
        ok: false,
        error: tooLarge ? 'request body is too large' : `request body is not JSON: ${error instanceof Error ? error.message : String(error)}`,
      })
      return
    }
    try {
      sendJson(response, 200, { ok: true, result: await run(body) })
    } catch (error) {
      logger?.warn?.(`settings call ${path} failed: ${error instanceof Error ? error.message : String(error)}`)
      sendJson(response, 200, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        code: error?.code,
      })
    }
  }

  // The web server may mount after this plugin, so wait for it instead of
  // reading it once and silently losing the page's only channel.
  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(
      () => scoped.webServer.register({ kind: 'prefix', path: ROUTE_SEGMENT, handler: routeHandler }),
      'nutstore-sync: settings route',
    )
  })

  if (config.autoCheck) {
    ctx.effect(() => {
      const timer = setTimeout(() => {
        void operations.status().catch((error) => {
          logger?.warn?.(`startup check failed: ${error instanceof Error ? error.message : String(error)}`)
        })
      }, 8_000)
      return () => clearTimeout(timer)
    }, 'nutstore-sync: startup check')
  }
}
