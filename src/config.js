/**
 * Loader schema for the sync plugin, declared as a plain descriptor with a
 * `~standard` validator instead of a `schemastery` schema.
 *
 * A profile resolves `@deepseek-ai/*` packages for its own dependencies, not for
 * a bundle linked from elsewhere on disk, so importing `schemastery` here would
 * fail at import time. The loader only needs a descriptor that reports
 * `type`/`meta`/`dict` and normalizes a value, which is what `dsh-ops` ships too.
 */

import { ALL_ITEMS, DEFAULTS, resolveConfig } from './settings.js'

export { ALL_ITEMS, DEFAULTS, resolveConfig }

/** One editable field: present in the settings page, still written to the profile patch. */
function field(type, description) {
  return native({ type, meta: { volatile: true, description } })
}

/**
 * One nested field. A field inside a volatile container must not be volatile
 * itself: the loader rejects a volatile field that has no fixed object path.
 * @param type - primitive type name.
 * @param description - one line shown in the settings page.
 */
function nested(type, description) {
  return native({ type, meta: { description } })
}

/**
 * Mark a descriptor as a native schema.
 *
 * The loader, the config projector and the settings page all accept a plain
 * `{ type, meta, dict }` descriptor, but they gate on one marker: a truthy
 * `Symbol.for('schemastery')` property. Setting it is what `schemastery` itself
 * does, and it is the whole reason this file can stay import-free.
 * @param descriptor - descriptor to mark.
 * @returns The same object, marked.
 */
function native(descriptor) {
  return {
    ...descriptor,
    meta: descriptor.meta ?? {},
    [Symbol.for('schemastery')]: true,
    toJSON() {
      return JSON.parse(JSON.stringify({ ...this, toJSON: undefined }))
    },
  }
}

/** Declared fields; anything unset falls back to {@link DEFAULTS}. */
const FIELDS = {
  backend: field('string', 'Transport backend; only "webdav" is implemented.'),
  endpoint: field('string', 'WebDAV endpoint, for example https://dav.jianguoyun.com/dav/.'),
  remoteDir: field('string', 'Folder inside the WebDAV account that holds the manifest.'),
  deviceName: field('string', 'Name recorded for this computer in the uploaded manifest.'),
  include: native({
    type: 'array',
    meta: { volatile: true, description: 'Item groups to sync: bundles, config, workspaces.' },
    inner: nested('string', 'One item group.'),
  }),
  encrypt: field('boolean', 'Encrypt the uploaded manifest with the stored passphrase.'),
  autoCheck: field('boolean', 'Check the remote manifest shortly after startup.'),
  keepHistory: field('number', 'How many superseded manifests to keep remotely.'),
}

/** Loader config descriptor; `validate` normalizes exactly as the runtime does. */
export const Config = native({
  type: 'object',
  dict: FIELDS,
  '~standard': {
    version: 1,
    vendor: 'dsh-nutstore-sync',
    validate(value) {
      try {
        return { value: resolveConfig(value) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] }
      }
    },
  },
})
