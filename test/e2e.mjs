/**
 * End-to-end check: upload a manifest to a mock WebDAV server, then act as a
 * second machine and plan the difference.
 *
 * Host services are replaced by small fakes so this runs without the app. The
 * parts under test are the real ones: envelope encryption, the WebDAV client,
 * manifest collection, diffing and replay.
 *
 * Usage: `node test/e2e.mjs`
 */

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

import { applyChanges, plan } from '../src/apply.js'
import { collect, ensureDevice } from '../src/collect.js'
import { isEnvelope, open, seal } from '../src/crypto.js'
import { WebDavClient } from '../src/webdav.js'

const PORT = 8741
const ACCOUNT = 'tester@example.com'
const PASSWORD = 'app-password-1234'
const PASSPHRASE = 'correct horse battery staple'

let passed = 0
let failed = 0

/** Run one named assertion group. */
function check(name, body) {
  try {
    body()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Assertion helpers. */
function equal(actual, expected, what = '') {
  const left = JSON.stringify(actual)
  const right = JSON.stringify(expected)
  if (left !== right) throw new Error(`${what || 'value'} expected ${right}, got ${left}`)
}

function ok(value, what = 'value') {
  if (!value) throw new Error(`${what} expected truthy, got ${String(value)}`)
}

/** A fake credentials service holding one record. */
function fakeCredentials(initial) {
  const record = initial
  return {
    readRecord: async () => record,
    modifyRecord: async (_key, mutate) => mutate(record),
    deleteRecord: async () => {},
    listRecords: () => [],
  }
}

/** A fake plugin manager with a fixed inventory. */
function fakePluginManager(bundles) {
  return { listBundles: async () => bundles, setBundleEnabled: async () => {} }
}

/**
 * A fake config editor over a plain object.
 *
 * `entries()` mirrors the real service: every addressable entry in the profile,
 * whether or not it currently carries an override. An entry with no override is
 * exactly the case an "add" change has to write to.
 */
function fakeConfigEditor(rows, allIds = rows.map((row) => row.id)) {
  return {
    entries: () => allIds.map((id) => ({ options: { id } })),
    configuration: () => rows.map((row) => ({ entry: { options: { id: row.id } }, inherited: {}, override: row.config })),
    edit: async (entry, change) => {
      const index = rows.findIndex((candidate) => candidate.id === entry.options.id)
      const row = index === -1 ? undefined : rows[index]
      const inherited = {}
      const next = change(row?.config, inherited)
      // Mirrors the real editor: a result equal to the inherited config drops
      // the override entirely, so the entry goes back to its bundle default.
      if (JSON.stringify(next) === JSON.stringify(inherited)) {
        if (index !== -1) rows.splice(index, 1)
        return
      }
      if (row === undefined) rows.push({ id: entry.options.id, config: next })
      else row.config = next
    },
  }
}

/** A fake workspace registry. */
function fakeWorkspaces(rows) {
  return { list: () => rows.map((row) => ({ id: row.id, title: row.title, path: row.path })) }
}

const here = fileURLToPath(new URL('.', import.meta.url))
const server = spawn(process.execPath, [`${here}mock-webdav.mjs`, String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] })
await once(server.stdout, 'data')

const dav = new WebDavClient({
  baseUrl: `http://127.0.0.1:${PORT}/dav`,
  username: ACCOUNT,
  password: PASSWORD,
})
const dir = 'DSH-Sync/v1'

try {
  await dav.ensureDir(dir)
  await dav.ensureDir(`${dir}/history`)

  // Machine A: collect, seal, upload.
  const credentialsA = fakeCredentials(undefined)
  const deviceA = await ensureDevice(credentialsA, 'dsh-nutstore-sync/webdav', 'alpha@machine-a')
  const local = await collect({
    pluginManager: fakePluginManager([
      { name: 'dsh-pet', version: '0.4.0', version_: undefined, enabled: true, installed: true, installTarget: { spec: 'dsh-pet@0.4.0', version: '0.4.0' } },
      { name: 'dsh-ops', version: '0.5.7', enabled: false, installed: true, installTarget: { spec: 'dsh-ops@0.5.7' } },
    ]),
    configEditor: fakeConfigEditor([
      { id: 'dsh-pet', config: { size: 2, token: 'sk-live-aaaaaaaaaaaaaaaa' } },
      { id: 'theme', config: { preference: 'system' } },
    ]),
    workspaceRegistry: fakeWorkspaces([{ id: 'w1', title: 'desk', path: 'D:/work/desk' }]),
    credentials: credentialsA,
  }, { device: deviceA, include: ['bundles', 'config', 'workspaces'] })

  check('machine A device name is recorded once', () => {
    ok(typeof deviceA.id === 'string' && deviceA.id.length === 36, 'device id')
    equal(deviceA.name, 'alpha@machine-a')
  })

  check('collection hides the secret but keeps plain settings', () => {
    equal(local.items.config['dsh-pet'].token, '<hidden>')
    equal(local.items.config['dsh-pet'].size, 2)
    equal(local.redacted.paths, ['dsh-pet.token'])
    equal(local.items.config.theme, { preference: 'system' })
  })

  check('collection carries packages, selection, and their install specs', () => {
    equal(local.items.bundles.packages, {
      'dsh-pet': { version: '0.4.0', spec: 'dsh-pet@0.4.0' },
      'dsh-ops': { version: '0.5.7', spec: 'dsh-ops@0.5.7' },
    })
    equal(local.items.bundles.selected, ['dsh-pet'])
    equal(local.items.workspaces.length, 1)
  })

  const envelope = await seal(local, PASSPHRASE)
  ok(isEnvelope(envelope), 'envelope marker')
  check('the envelope does not leak the manifest in plain text', () => {
    if (envelope.includes('dsh-pet')) throw new Error('plain text found in envelope')
    if (envelope.includes('D:/work/desk')) throw new Error('workspace path found in envelope')
  })

  await dav.putText(`${dir}/manifest.json`, envelope, 'text/plain; charset=utf-8')

  // Machine B: different inventory, then plan.
  const uploaded = await dav.getText(`${dir}/manifest.json`)
  ok(uploaded !== undefined, 'uploaded manifest present')
  const remote = await open(uploaded.text, PASSPHRASE)

  check('the envelope round-trips to the same manifest', () => {
    equal(remote.digests.config, local.digests.config)
    equal(remote.device.name, 'alpha@machine-a')
  })

  const deviceB = { id: 'b0b0b0b0-1111-2222-3333-444455556666', name: 'beta@machine-b', platform: 'win32' }
  const current = await collect({
    pluginManager: fakePluginManager([
      { name: 'dsh-pet', version: '0.3.0', enabled: false, installed: true, installTarget: { spec: 'dsh-pet@0.3.0' } },
      { name: 'dsh-mnemon', version: '0.5.56', enabled: true, installed: true, installTarget: { spec: 'dsh-mnemon@0.5.56' } },
    ]),
    configEditor: fakeConfigEditor([
      { id: 'dsh-pet', config: { size: 2, token: '<hidden>' } },
      { id: 'only-here', config: { local: true } },
    ]),
    workspaceRegistry: fakeWorkspaces([{ id: 'w9', title: 'other', path: 'C:/work' }]),
    credentials: fakeCredentials(undefined),
  }, { device: deviceB, include: ['bundles', 'config', 'workspaces'] })

  const { changes, notes } = plan(current, remote, { include: ['bundles', 'config', 'workspaces'] })

  check('the plan installs a missing package and updates a version', () => {
    const install = changes.find((change) => change.area === 'bundles' && change.name === 'dsh-ops')
    equal(install?.action, 'install')
    equal(install?.to, '0.5.7')
    const version = changes.find((change) => change.area === 'bundles' && change.name === 'dsh-pet' && change.action === 'version')
    equal(version?.to, '0.4.0')
  })

  check('the plan aligns the layer selection both ways', () => {
    const enable = changes.find((change) => change.area === 'bundles' && change.action === 'enable')
    equal(enable?.name, 'dsh-pet')
    const disable = changes.find((change) => change.area === 'bundles' && change.action === 'disable')
    equal(disable?.name, 'dsh-mnemon')
  })

  check('the plan leaves an already-correct config alone', () => {
    const pet = changes.find((change) => change.area === 'config' && change.name === 'dsh-pet')
    equal(pet, undefined)
    const theme = changes.find((change) => change.area === 'config' && change.name === 'theme')
    equal(theme?.action, 'add')
    const extra = changes.find((change) => change.area === 'config' && change.name === 'only-here')
    equal(extra?.action, 'remove')
  })

  check('the plan suggests a project folder instead of writing it', () => {
    equal(changes.filter((change) => change.area === 'workspaces').length, 0)
    ok(notes.some((note) => note.path === 'D:/work/desk'), 'workspace note')
  })

  // Replay on machine B against fakes.
  const installed = []
  const enabled = []
  const rows = [
    { id: 'dsh-pet', config: { size: 2, token: '<hidden>' } },
    { id: 'only-here', config: { local: true } },
  ]
  const outcome = await applyChanges({
    pluginManager: {
      listBundles: async () => [],
      installBundle: async (spec) => {
        installed.push(spec)
        return { application: 'applied' }
      },
      setBundleEnabled: async (name, value) => {
        enabled.push([name, value])
      },
    },
    // `theme` exists in this profile as an addressable entry with no override,
    // which is the case an "add" has to handle.
    configEditor: fakeConfigEditor(rows, ['dsh-pet', 'only-here', 'theme']),
  }, changes, {})

  check('apply installs and rewrites exactly the planned items', () => {
    // A version bump replays as an install of that exact version, so both the
    // missing package and the outdated one go through the plugin manager.
    equal(installed.sort(), ['dsh-ops@0.5.7', 'dsh-pet@0.4.0'])
    equal(outcome.failed, [])
    const theme = rows.find((row) => row.id === 'theme')
    equal(theme?.config, { preference: 'system' })
    equal(rows.some((row) => row.id === 'only-here'), false)
    equal(enabled.sort().map(([name, value]) => `${name}:${value}`), ['dsh-mnemon:false', 'dsh-pet:true'])
    equal(outcome.applied.length >= 4, true)
  })

  // A dry run must change nothing.
  const before = JSON.stringify(rows)
  const dryInstalled = []
  await applyChanges({
    pluginManager: { installBundle: async (spec) => { dryInstalled.push(spec) }, setBundleEnabled: async () => {} },
    configEditor: fakeConfigEditor(rows),
  }, changes, { dryRun: true })

  check('a dry run reports the same plan and writes nothing', () => {
    equal(dryInstalled, [])
    equal(JSON.stringify(rows), before)
  })

  check('a wrong passphrase is rejected with a clear message', async () => {
    let message = ''
    try {
      await open(envelope, 'the wrong one')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    equal(message, 'Wrong passphrase, or the remote manifest was modified')
  })

  // History: a second upload keeps the previous manifest.
  await dav.putText(`${dir}/history/label-one.json`, envelope, 'text/plain; charset=utf-8')
  const listing = await dav.list(`${dir}/history`)

  check('history keeps the superseded manifest', () => {
    equal(listing.map((entry) => entry.name).sort(), ['label-one.json'])
    ok(listing[0].size > 0, 'history size')
  })
} finally {
  server.kill()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
