/**
 * Restore a named set of config overrides on the remote staging manifest, so the
 * real profile can be put back through the sanctioned `apply` path instead of
 * being edited by hand.
 *
 * Usage: `node test/restore-remote.mjs <endpoint> <account> <appPassword> <passphrase> <jsonFile>`
 *
 * The JSON file holds `{ "config": { "<entryId>": { ... } } }` and replaces the
 * matching entries on the staged manifest.
 */

import { readFile } from 'node:fs/promises'

import { open, seal } from '../src/crypto.js'
import { WebDavClient } from '../src/webdav.js'

const [endpoint, account, appPassword, passphrase, file] = process.argv.slice(2)
if (!endpoint || !account || !appPassword || !passphrase || !file) {
  console.error('usage: node test/restore-remote.mjs <endpoint> <account> <appPassword> <passphrase> <jsonFile>')
  process.exit(2)
}

const wanted = JSON.parse(await readFile(file, 'utf8'))
const dav = new WebDavClient({ baseUrl: endpoint, username: account, password: appPassword })
const path = 'DSH-Sync/v1/manifest.json'
const current = await dav.getText(path)
if (current === undefined) {
  console.error('no manifest uploaded yet')
  process.exit(1)
}

const manifest = await open(current.text, passphrase)
manifest.device = { id: 'aaaa1111-2222-3333-4444-555566667777', name: 'staged@elsewhere', platform: 'darwin' }
manifest.capturedAt = new Date().toISOString()
manifest.items.config = { ...(manifest.items.config ?? {}), ...wanted.config }

await dav.ensureDir('DSH-Sync/v1/history')
await dav.putText(path, await seal(manifest, passphrase), 'text/plain; charset=utf-8')
console.log(JSON.stringify({ ok: true, restored: Object.keys(wanted.config) }))
