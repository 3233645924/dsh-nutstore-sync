/**
 * Compares a remote manifest with the live profile and replays the difference
 * through the official services.
 *
 * Nothing here copies a file: package changes go through the plugin manager,
 * configuration changes go through the configuration editor, and project
 * directories are only ever reported, because an absolute path from another
 * machine is a suggestion rather than a fact.
 */

import { REDACTED, digest } from './collect.js'

/** The package that owns this sync; never disabled or removed by its own plan. */
const SELF = 'dsh-nutstore-sync'

/**
 * Drop absent fields from a reported row.
 *
 * Tool output must be lossless JSON, which has no `undefined`; a change row for
 * an install has no previous version and a change row for a removal has no
 * target, so those keys are omitted rather than serialized away.
 * @param fields - candidate row.
 * @returns The same row without absent values.
 */
function row(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

/**
 * Whether `candidate` names an older release than `current`.
 *
 * Versions here are semver-shaped but may carry prerelease tags
 * (`0.2.2-rc.5`). Only the numeric core decides "older"; a prerelease of the
 * same core is treated as older too, and anything unparseable counts as not
 * older, because refusing a change on a version string that cannot be read
 * would block a legitimate upgrade.
 * @param candidate - version the remote manifest names.
 * @param current - version this machine runs.
 * @returns true when applying the candidate would move backwards.
 */
function isOlder(candidate, current) {
  const parse = (value) => {
    if (typeof value !== 'string') return undefined
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(value.trim())
    if (match === null) return undefined
    return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] }
  }
  const next = parse(candidate)
  const now = parse(current)
  if (next === undefined || now === undefined) return false
  for (let index = 0; index < 3; index += 1) {
    if (next.core[index] !== now.core[index]) return next.core[index] < now.core[index]
  }
  if (next.pre === undefined) return false
  if (now.pre === undefined) return true
  return next.pre < now.pre
}

/** Human-facing change list, ordered so the safest operation runs first. */
export function plan(local, remote, options = {}) {
  const include = options.include ?? ['bundles', 'config', 'workspaces']
  const changes = []
  const notes = []

  if (include.includes('bundles')) {
    const localPackages = local.items.bundles?.packages ?? {}
    const remotePackages = remote.items.bundles?.packages ?? {}
    let selfNote
    for (const [name, record] of Object.entries(remotePackages)) {
      // An older manifest stored a bare version string; accept both shapes.
      const remoteVersion = typeof record === 'string' ? record : record?.version
      const remoteSpec = typeof record === 'string' ? undefined : record?.spec
      const localRecord = localPackages[name]
      const localVersion = typeof localRecord === 'string' ? localRecord : localRecord?.version
      if (localVersion === remoteVersion) continue
      if (name === SELF && localVersion !== undefined) {
        // Reinstalling the plugin from inside its own apply would replace the
        // module that is running, so the difference is only reported.
        selfNote = `this is the sync plugin itself (${localVersion} here, ${remoteVersion} remote)`
        continue
      }
      const action = localVersion === undefined ? 'install' : 'version'
      const rowFields = { area: 'bundles', action, name, from: localVersion, to: remoteVersion, spec: remoteSpec }
      // "Apply remote" is meant to bring a second machine in line, not to roll
      // this one back. A remote manifest is a snapshot that ages; when it names
      // an older version than the live profile, applying it would downgrade a
      // working package silently, so that row is reported and never executed.
      if (action === 'version' && isOlder(remoteVersion, localVersion)) {
        rowFields.action = 'downgrade-skipped'
        changes.push(row(rowFields))
        continue
      }
      changes.push(row(rowFields))
    }
    const localSelected = new Set(local.items.bundles?.selected ?? [])
    const remoteSelected = new Set(remote.items.bundles?.selected ?? [])
    for (const name of remoteSelected) {
      if (localSelected.has(name)) continue
      changes.push(row({ area: 'bundles', action: 'enable', name }))
      // The plugin manager appends an enabled bundle to the end of the selection,
      // which also moves it later in the patch order; say so rather than letting
      // a priority change arrive unannounced.
      notes.push(row({ area: 'bundles', action: 'order', name, reason: 'enabling appends it to the end of the bundle order' }))
    }
    for (const name of localSelected) {
      if (!remoteSelected.has(name)) {
        // Disabling the sync plugin would end the sync it is in the middle of
        // running, so the row is reported instead.
        if (name === SELF) {
          selfNote ??= 'this is the sync plugin itself'
          continue
        }
        changes.push(row({ area: 'bundles', action: 'disable', name }))
      }
    }
    if (selfNote !== undefined) notes.push(row({ area: 'bundles', action: 'kept', name: SELF, reason: selfNote }))
  }

  if (include.includes('config')) {
    const localConfig = local.items.config ?? {}
    const remoteConfig = remote.items.config ?? {}
    // A row that either side refused to export must not be replayed: the value
    // that would be written is an `!!js` result, not the expression itself.
    const leftAlone = new Set([...(local.notSynced ?? []), ...(remote.notSynced ?? [])])
    for (const [id, value] of Object.entries(remoteConfig)) {
      if (leftAlone.has(id)) continue
      if (digest(localConfig[id]) === digest(value)) continue
      changes.push(row({
        area: 'config',
        action: localConfig[id] === undefined ? 'add' : 'update',
        name: id,
        from: localConfig[id],
        to: value,
      }))
    }
    for (const id of Object.keys(localConfig)) {
      if (remoteConfig[id] !== undefined) continue
      if (leftAlone.has(id)) continue
      changes.push(row({ area: 'config', action: 'remove', name: id, from: localConfig[id] }))
    }
    for (const id of leftAlone) {
      notes.push(row({ area: 'config', action: 'skipped', name: id, reason: 'this entry uses a !!js expression' }))
    }
  }

  if (include.includes('workspaces')) {
    const localPaths = new Set((local.items.workspaces ?? []).map((row) => normalize(row.path)))
    for (const workspace of remote.items.workspaces ?? []) {
      if (localPaths.has(normalize(workspace.path))) continue
      notes.push(row({ area: 'workspaces', action: 'candidate', name: workspace.title, path: workspace.path }))
    }
  }

  return { changes, notes }
}

/** Compare two paths the way a case-insensitive filesystem does on Windows. */
function normalize(path) {
  return String(path ?? '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
}

/**
 * Apply one plan through the Host services.
 * @param services - resolved services plus a progress sink.
 * @param changes - the change rows from {@link plan}.
 * @param options - dry run and cancellation.
 * @returns Applied rows, skipped rows, and failures.
 */
export async function applyChanges(services, changes, options = {}) {
  const { pluginManager, configEditor, workspaceRegistry, logger } = services
  const dryRun = options.dryRun === true
  const applied = []
  const skipped = []
  const failed = []

  for (const change of changes) {
    if (options.signal?.aborted) {
      skipped.push({ ...change, reason: 'cancelled' })
      continue
    }
    try {
      if (change.area === 'bundles') {
        // A downgrade row is a report, not an instruction: applying the older
        // version the remote manifest names would undo an upgrade made here.
        if (change.action === 'downgrade-skipped') {
          skipped.push({
            ...change,
            applied: false,
            reason: `${change.to} is older than ${change.from} here, so nothing was changed`,
            hint: 'Upload from this machine first if the newer version should be shared.',
          })
          continue
        }
        if (dryRun) {
          applied.push({ ...change, dryRun: true })
          continue
        }
        const outcome = await applyBundleChange(pluginManager, change)
        ;(outcome.applied ? applied : skipped).push({ ...change, ...outcome })
        continue
      }
      if (change.area === 'config') {
        if (dryRun) {
          applied.push({ ...change, dryRun: true })
          continue
        }
        const outcome = await applyConfigChange(configEditor, change)
        ;(outcome.applied ? applied : skipped).push({ ...change, ...outcome })
        continue
      }
      if (change.area === 'workspaces') {
        const outcome = await applyWorkspaceChange(workspaceRegistry, change, dryRun)
        ;(outcome.applied ? applied : skipped).push({ ...change, ...outcome })
        continue
      }
      skipped.push({ ...change, reason: 'unknown area' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger?.warn?.(`nutstore-sync: ${change.area}/${change.action} ${change.name} failed: ${message}`)
      failed.push(row({ ...change, error: message }))
    }
  }

  return { applied, skipped, failed }
}

/** Install, enable, disable, or leave one bundle alone. */
async function applyBundleChange(pluginManager, change) {
  if (change.action === 'enable') {
    const result = await pluginManager.setBundleEnabled(change.name, true)
    return describeBundleOutcome(result)
  }
  if (change.action === 'disable') {
    const result = await pluginManager.setBundleEnabled(change.name, false)
    return describeBundleOutcome(result)
  }
  if (change.action === 'install' || change.action === 'version') {
    // The manifest carries the install spec, because this machine may not have
    // the package at all; fall back to the local inventory for an older
    // manifest that only recorded versions.
    let spec = change.spec
    if (typeof spec !== 'string' || spec.length === 0) {
      const bundles = await pluginManager.listBundles()
      const known = bundles.find((bundle) => bundle.name === change.name)
      spec = known?.installTarget?.spec ?? known?.source
    }
    if (spec === undefined) {
      return {
        applied: false,
        reason: 'needs manual install',
        hint: `Run plugin_manager install_bundle with target "${change.name}@${change.to}" on this machine.`,
      }
    }
    const result = await pluginManager.installBundle(spec, { enabled: true })
    return { ...describeBundleOutcome(result), spec }
  }
  return { applied: false, reason: `unsupported bundle action ${change.action}` }
}

/** Translate a plugin-manager result into an applied/skipped verdict. */
function describeBundleOutcome(result) {
  const application = result?.application
  if (application === 'failed' || application === 'cancelled' || application === 'overridden') {
    return row({ applied: false, reason: `plugin manager reported ${application}`, detail: result?.error?.code })
  }
  if (application === 'restart-required') return { applied: true, restartRequired: true }
  return { applied: true }
}

/** Rewrite one profile entry's override through the configuration editor. */
async function applyConfigChange(configEditor, change) {
  const entry = configEditor.entries().find((candidate) => candidate.options.id === change.name)
  if (entry === undefined) {
    return { applied: false, reason: 'this profile has no such entry' }
  }
  if (change.action === 'remove') {
    await configEditor.edit(entry, (_current, inherited) => structuredClone(inherited))
    return { applied: true }
  }
  const missing = []
  const next = keepLocalSecrets(change.to, change.from, [], missing)
  if (missing.length > 0) {
    // Writing the placeholder would replace a real credential with the literal
    // text "<hidden>", so this row is reported instead of half-applied.
    return { applied: false, reason: 'the remote manifest hides values this entry needs', paths: missing }
  }
  await configEditor.edit(entry, () => structuredClone(next))
  return { applied: true }
}

/**
 * Replace masked leaves with the value this machine already holds.
 *
 * A masked field can only be carried over when this profile has the same path;
 * otherwise the caller is told which paths need to be filled in by hand.
 * @param remote - the value from the remote manifest.
 * @param local - the value currently in this profile.
 * @param path - path prefix used for reporting.
 * @param missing - accumulator for paths with no local counterpart.
 * @returns The value to write.
 */
export function keepLocalSecrets(remote, local, path, missing) {
  if (remote === REDACTED) {
    if (local === undefined || local === REDACTED) missing.push(path.join('.'))
    return local
  }
  if (Array.isArray(remote)) {
    return remote.map((item, index) => keepLocalSecrets(item, Array.isArray(local) ? local[index] : undefined, [...path, String(index)], missing))
  }
  if (remote === null || typeof remote !== 'object') return remote
  const base = local !== null && typeof local === 'object' && !Array.isArray(local) ? local : {}
  const copy = {}
  for (const [key, value] of Object.entries(remote)) {
    copy[key] = keepLocalSecrets(value, base[key], [...path, key], missing)
  }
  return copy
}

/** Report a project directory instead of writing one. */
async function applyWorkspaceChange(workspaceRegistry, change, dryRun) {
  if (workspaceRegistry === undefined) return { applied: false, reason: 'the workspace registry is unavailable' }
  const existing = workspaceRegistry.list().some((workspace) => normalize(workspace.path) === normalize(change.path))
  if (existing) return { applied: false, reason: 'already present' }
  if (dryRun) return { applied: true, dryRun: true, reason: 'would add' }
  return {
    applied: false,
    reason: 'left for you to add',
    hint: `Add "${change.path}" on this machine through the workspace list; a path from another computer is only a suggestion.`,
  }
}
