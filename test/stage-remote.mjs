/**
 * Stage a remote manifest that differs from this machine, so `apply` can be
 * exercised against the real services without a second computer.
 *
 * Usage: `node test/stage-remote.mjs <endpoint> <account> <appPassword> <passphrase> [flags]`
 *
 * Flags (all optional, repeatable):
 *   --theme=dark             change the ui-theme preference
 *   --enable=<bundle>        add a bundle to the enabled selection
 *   --disable=<bundle>       remove a bundle from the enabled selection
 *   --drop=<entryId>         delete one config entry, to exercise removal
 *   --device=<id>            use a fixed staging device id
 */

import { open, seal } from '../src/crypto.js'
import { WebDavClient } from '../src/webdav.js'

const [endpoint, account, appPassword, passphrase, ...flags] = process.argv.slice(2)
if (!endpoint || !account || !appPassword || !passphrase) {
  console.error('usage: node test/stage-remote.mjs <endpoint> <account> <appPassword> <passphrase> [--theme=x] [--enable=b] [--disable=b] [--drop=id] [--device=id]')
  process.exit(2)
}

const options = { device: undefined, theme: undefined, enable: [], disable: [], drop: [] }
for (const flag of flags) {
  const [name, value] = flag.replace(/^--/, '').split('=')
  if (name === 'device') options.device = value
  else if (name === 'theme') options.theme = value
  else if (name === 'enable') options.enable.push(value)
  else if (name === 'disable') options.disable.push(value)
  else if (name === 'drop') options.drop.push(value)
  else {
    console.error(`unknown flag ${flag}`)
    process.exit(2)
  }
}

const dav = new WebDavClient({ baseUrl: endpoint, username: account, password: appPassword })
const path = 'DSH-Sync/v1/manifest.json'
const current = await dav.getText(path)
if (current === undefined) {
  console.error('no manifest uploaded yet')
  process.exit(1)
}

const manifest = await open(current.text, passphrase)
manifest.device = {
  id: options.device ?? 'aaaa1111-2222-3333-4444-555566667777',
  name: 'staged@elsewhere',
  platform: 'darwin',
}
manifest.capturedAt = new Date().toISOString()

if (options.theme !== undefined) {
  manifest.items.config = { ...(manifest.items.config ?? {}), 'ui-theme': { preference: options.theme } }
}
for (const id of options.drop) delete manifest.items.config?.[id]

const selected = new Set(manifest.items.bundles?.selected ?? [])
for (const name of options.enable) selected.add(name)
for (const name of options.disable) selected.delete(name)
if (manifest.items.bundles !== undefined) manifest.items.bundles.selected = [...selected]

await dav.ensureDir('DSH-Sync/v1/history')
await dav.putText(path, await seal(manifest, passphrase), 'text/plain; charset=utf-8')
console.log(JSON.stringify({
  ok: true,
  staged: true,
  configs: Object.keys(manifest.items.config ?? {}),
  selected: [...selected],
}))
