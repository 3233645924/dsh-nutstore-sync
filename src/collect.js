/**
 * Reads the syncable facts out of the running profile.
 *
 * Every read goes through a Host service — the plugin manager for packages and
 * bundle selection, the configuration editor for the profile override layer,
 * the workspace registry for project directories, and the settings service for
 * the secret-slot summary. Nothing here opens a profile file, so an export can
 * never disagree with what the runtime is actually applying.
 */

import { createHash, randomUUID } from 'node:crypto'

/** Bumped when a manifest field changes meaning; readers refuse a newer value. */
export const SCHEMA_VERSION = 2

/** Field names whose values are replaced before a manifest leaves the machine. */
const SECRET_NAME = /(token|secret|passw|api[-_]?key|credential|private[-_]?key|access[-_]?key)/i

/**
 * Names that merely resemble a secret. `apiKeyEnv` names an environment variable
 * and `tokenLimit` is a size — neither carries a secret. Note that a plain
 * `…Token` / `…Key` name is NOT excluded: `refreshToken` is a real credential, so
 * only obvious metadata suffixes are skipped, and numbers are handled separately.
 */
const NOT_A_SECRET = /(env|var|name|path|url|uri|ids?|count|length|limit|size|type|mode|hint|pattern|prefix|suffix|header|scope|kind|field)$/i

/** Placeholder written in place of a redacted value. */
export const REDACTED = '<hidden>'

/** One entry id that the profile override layer owns. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Whether one key/value pair holds a value worth hiding.
 * @param key - the field name.
 * @param value - the field value.
 * @returns True when the value must be replaced.
 */
function isSecretField(key, value) {
  if (!SECRET_NAME.test(key)) return false
  if (NOT_A_SECRET.test(key)) return false
  if (value === null || value === undefined || value === '') return false
  // A number is a setting, never a credential.
  return typeof value === 'string' || Array.isArray(value) || isPlainObject(value)
}

/**
 * Replace values under secret-looking field names, and note each path.
 * @param value - candidate subtree.
 * @param path - path prefix used for reporting.
 * @param found - accumulator for suppressed paths.
 * @returns A structurally identical copy with secret values replaced.
 */
export function redact(value, path, found) {
  if (Array.isArray(value)) return value.map((item, index) => redact(item, [...path, String(index)], found))
  if (!isPlainObject(value)) return value
  const copy = {}
  for (const [key, entry] of Object.entries(value)) {
    const next = [...path, key]
    if (isSecretField(key, entry)) {
      found.push(next.join('.'))
      copy[key] = REDACTED
      continue
    }
    copy[key] = redact(entry, next, found)
  }
  return copy
}

/** Stable digest of one serializable value, used for change detection. */
export function digest(value) {
  const text = value === undefined ? 'undefined' : JSON.stringify(value)
  return createHash('sha256').update(text).digest('hex').slice(0, 32)
}

/**
 * Collect the bundle inventory: which packages the profile depends on, at which
 * versions, and which layer selections are switched on.
 * @param pluginManager - the plugin management service.
 * @returns Package map plus the ordered selection.
 */
async function collectBundles(pluginManager) {
  if (pluginManager === undefined) throw new Error('The plugin manager service is unavailable in this profile')
  const bundles = await pluginManager.listBundles()
  const packages = {}
  const selected = []
  for (const bundle of bundles) {
    if (bundle.enabled) selected.push(bundle.name)
    // `installed` already means the profile declares this dependency; a bundle
    // shipped with the installation reports no registry `source`.
    if (!bundle.installed) continue
    const spec = bundle.installTarget?.spec ?? bundle.source
    // The install spec travels with the version: the target machine does not
    // have this package installed, so it cannot look the spec up locally.
    packages[bundle.name] = {
      version: bundle.version ?? 'unknown',
      ...(typeof spec === 'string' && spec.length > 0 ? { spec } : {}),
    }
  }
  return { packages, selected }
}

/**
 * Whether a subtree still carries a `!!js` expression.
 *
 * The profile patch allows `!!js` values. The configuration editor hands them
 * back as `{ __jsExpr: "<source>" }`, so a manifest cannot tell an evaluated
 * value from a literal one without this check. Such rows are left out of the
 * comparison entirely: writing back a flattened value would silently replace an
 * expression with its result at one moment in time.
 * @param value - candidate subtree.
 * @returns True when an expression is present.
 */
export function hasExpression(value) {
  if (Array.isArray(value)) return value.some((item) => hasExpression(item))
  if (!isPlainObject(value)) return false
  if (typeof value.__jsExpr === 'string' && Object.keys(value).length === 1) return true
  return Object.values(value).some((item) => hasExpression(item))
}

/**
 * Collect the profile override layer: the exact config each entry pins on top
 * of whatever its bundle declares.
 * @param configEditor - the configuration editor service.
 * @param suppressed - accumulator for redacted paths.
 * @param expressions - accumulator for entries skipped because of `!!js`.
 * @returns Entry id to override config.
 */
export function collectConfig(configEditor, suppressed, expressions) {
  if (configEditor === undefined) throw new Error('The configuration editor service is unavailable in this profile')
  const rows = configEditor.configuration()
  const entries = {}
  for (const row of rows) {
    const id = row.entry.options.id
    if (id === undefined || id === 'dsh-nutstore-sync') continue
    const override = isPlainObject(row.override) ? row.override : {}
    if (Object.keys(override).length === 0) continue
    if (hasExpression(override)) {
      // Reported, never written back: see hasExpression.
      expressions.push(id)
      continue
    }
    entries[id] = redact(override, [id], suppressed)
  }
  return entries
}

/**
 * Collect project directories. Paths are exported verbatim because a target
 * machine resolves them itself; this plugin never writes one.
 * @param workspaceRegistry - the workspace registry service.
 * @returns Ordered title and path pairs.
 */
async function collectWorkspaces(workspaceRegistry) {
  if (workspaceRegistry === undefined) return []
  const workspaces = workspaceRegistry.list()
  return workspaces.map((workspace) => ({
    id: workspace.id,
    title: workspace.title,
    path: workspace.path,
  }))
}

/**
 * Count the credential records this machine holds, without any value. The
 * manifest only ever carries the count, which is what the settings page tells
 * the user stays local.
 * @param credentials - the credential service, when mounted.
 * @returns Record count per kind.
 */
async function collectSecrets(credentials) {
  if (credentials === undefined) return { records: 0, kinds: {} }
  const records = await credentials.listRecords()
  const kinds = {}
  for (const record of records) kinds[record.kind] = (kinds[record.kind] ?? 0) + 1
  return { records: records.length, kinds }
}

/**
 * Build one complete manifest from the live services.
 * @param services - the resolved Host services.
 * @param options - device identity and the requested item groups.
 * @returns A manifest with a digest per item group.
 */
export async function collect(services, options) {
  const { pluginManager, configEditor, workspaceRegistry, credentials, profileName } = services
  const { device, include } = options
  const suppressed = []
  const expressions = []
  const items = {}
  const digests = {}

  if (include.includes('bundles')) {
    items.bundles = await collectBundles(pluginManager)
    digests.bundles = digest(items.bundles)
  }
  if (include.includes('config')) {
    items.config = collectConfig(configEditor, suppressed, expressions)
    digests.config = digest(items.config)
  }
  if (include.includes('workspaces')) {
    items.workspaces = await collectWorkspaces(workspaceRegistry)
    digests.workspaces = digest(items.workspaces)
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    generator: 'dsh-nutstore-sync',
    profile: profileName,
    device,
    capturedAt: new Date().toISOString(),
    items,
    digests,
    redacted: { count: suppressed.length, paths: suppressed.slice(0, 200) },
    notSynced: expressions,
    secrets: await collectSecrets(credentials),
  }
}

/**
 * Read the current device identity from the credential record, creating one on
 * first use so two machines never share an id.
 * @param credentials - the credential service.
 * @param key - record key owned by this plugin.
 * @param fallbackName - name to record when none is configured.
 * @returns The stored identity.
 */
export async function ensureDevice(credentials, key, fallbackName) {
  const record = await credentials.readRecord(key)
  const payload = record?.kind === 'grant' && isPlainObject(record.payload) ? record.payload : undefined
  const existing = isPlainObject(payload?.device) ? payload.device : undefined
  if (existing !== undefined && typeof existing.id === 'string' && existing.id.length > 0) {
    const storedName = typeof existing.name === 'string' ? existing.name : ''
    // A name captured from a placeholder (an unresolved profile, or a host name
    // that emptied out) is upgraded once, so both machines agree on this device.
    const placeholder = storedName.length === 0 || storedName === 'default' || /@machine$/.test(storedName)
    if (!placeholder) {
      return { id: existing.id, name: storedName, platform: process.platform }
    }
    const renamed = { id: existing.id, name: fallbackName, platform: process.platform }
    if (storedName !== fallbackName) {
      await credentials.modifyRecord(key, async (current) => {
        const base = current?.kind === 'grant' && isPlainObject(current.payload) ? current.payload : {}
        return { kind: 'grant', payload: { ...base, device: renamed } }
      })
    }
    return renamed
  }
  const device = { id: randomUUID(), name: fallbackName, platform: process.platform }
  await credentials.modifyRecord(key, async (current) => {
    const base = current?.kind === 'grant' && isPlainObject(current.payload) ? current.payload : {}
    return { kind: 'grant', payload: { ...base, device } }
  })
  return device
}
