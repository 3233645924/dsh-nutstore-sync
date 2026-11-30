/**
 * Pure config normalization. Kept free of any package import so the offline
 * checks can exercise it outside a DSH profile, where only `@deepseek-ai/*`
 * packages that the profile itself depends on are resolvable.
 */

/** Every syncable item group, in manifest order. */
export const ALL_ITEMS = ['bundles', 'config', 'workspaces']

/**
 * Older names for the same group. Plugin overrides and global settings both come
 * from the profile override layer, so they travel together as `config`.
 */
const ALIASES = { plugins: 'config' }

/** Values used for anything the profile leaves unset. */
export const DEFAULTS = {
  backend: 'webdav',
  endpoint: 'https://dav.jianguoyun.com/dav/',
  remoteDir: 'DSH-Sync/v1',
  deviceName: '',
  include: ALL_ITEMS,
  encrypt: true,
  autoCheck: false,
  keepHistory: 10,
}

/**
 * Normalize the loader config into the shape the rest of the plugin reads.
 * @param raw - loader config, possibly empty.
 * @returns A complete config object.
 */
export function resolveConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const resolved = { ...DEFAULTS }
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) resolved[key] = value
  }
  if (!Array.isArray(resolved.include) || resolved.include.length === 0) resolved.include = [...ALL_ITEMS]
  const expanded = resolved.include.map((name) => ALIASES[name] ?? name)
  resolved.include = [...new Set(expanded.filter((name) => ALL_ITEMS.includes(name)))]
  if (resolved.include.length === 0) resolved.include = [...ALL_ITEMS]
  if (!Number.isSafeInteger(resolved.keepHistory) || resolved.keepHistory < 0) resolved.keepHistory = DEFAULTS.keepHistory
  return resolved
}
