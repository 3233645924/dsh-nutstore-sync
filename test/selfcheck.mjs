/**
 * Offline checks for the parts that do not need a running Host: the envelope,
 * the WebDAV client against a mock fetch, and the diff planner.
 *
 * Run with: node test/selfcheck.mjs
 */

import assert from 'node:assert/strict'

import { isEnvelope, open as openSealed, seal } from '../src/crypto.js'
import { WebDavClient } from '../src/webdav.js'
import { applyChanges, plan, keepLocalSecrets } from '../src/apply.js'
import { REDACTED, collectConfig, hasExpression, redact } from '../src/collect.js'
import { resolveConfig, DEFAULTS } from '../src/settings.js'
import { sendJson } from '../src/route.js'

let passed = 0
let failed = 0

async function check(label, body) {
  try {
    await body()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${label}\n     ${error instanceof Error ? error.message : String(error)}`)
  }
}

await check('envelope round-trips a manifest', async () => {
  const manifest = { schemaVersion: 2, items: { config: { 'ui-theme': { preference: 'system' } } } }
  const sealed = await seal(manifest, 'correct horse battery staple')
  assert.equal(isEnvelope(sealed), true)
  assert.equal(sealed.includes('ui-theme'), false, 'ciphertext must not leak plaintext')
  assert.deepEqual(await openSealed(sealed, 'correct horse battery staple'), manifest)
})

await check('envelope rejects a wrong passphrase', async () => {
  const sealed = await seal({ a: 1 }, 'right')
  await assert.rejects(() => openSealed(sealed, 'wrong'), /Wrong passphrase/)
})

await check('envelope rejects a tampered body', async () => {
  const sealed = await seal({ a: 1 }, 'right')
  const parts = sealed.split('.')
  parts[4] = `${parts[4].slice(0, -4)}AAAA`
  await assert.rejects(() => openSealed(parts.join('.'), 'right'), /Wrong passphrase|modified/)
})

await check('envelope refuses an empty passphrase', async () => {
  await assert.rejects(() => seal({ a: 1 }, ''), /passphrase is required/)
})

await check('isEnvelope ignores plain JSON', async () => {
  assert.equal(isEnvelope('{"a":1}'), false)
  assert.equal(isEnvelope(undefined), false)
})

await check('config falls back to defaults and filters items', async () => {
  const resolved = resolveConfig({ include: ['config', 'nonsense'], keepHistory: -3 })
  assert.equal(resolved.endpoint, DEFAULTS.endpoint)
  assert.deepEqual(resolved.include, ['config'])
  assert.equal(resolved.keepHistory, DEFAULTS.keepHistory)
  assert.deepEqual(resolveConfig(undefined).include, DEFAULTS.include)
})

/** A fetch double that records calls and answers from a scripted table. */
function mockFetch(routes) {
  const calls = []
  const impl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ method, url })
    for (const [key, handler] of Object.entries(routes)) {
      const space = key.indexOf(' ')
      const routeMethod = key.slice(0, space)
      const fragment = key.slice(space + 1)
      if (routeMethod !== method) continue
      if (fragment.length > 0 && !url.endsWith(fragment)) continue
      return handler(url, init)
    }
    return new Response('', { status: 404 })
  }
  return { impl, calls }
}

await check('webdav encodes the folder chain but not the file name dots', async () => {
  const client = new WebDavClient({ baseUrl: 'https://dav.example.com/dav/', username: 'a@b.c', password: 'pw' })
  assert.equal(client.url('DSH Sync/v1/manifest.json', false), 'https://dav.example.com/dav/DSH%20Sync/v1/manifest.json')
  assert.equal(client.url('DSH-Sync/v1', true), 'https://dav.example.com/dav/DSH-Sync/v1')
})

await check('webdav rejects a non-http endpoint and empty credentials', async () => {
  assert.throws(() => new WebDavClient({ baseUrl: 'ftp://x', username: 'a', password: 'b' }), /http/)
  assert.throws(() => new WebDavClient({ baseUrl: 'https://x/', username: '', password: 'b' }), /account is required/)
  assert.throws(() => new WebDavClient({ baseUrl: 'https://x/', username: 'a', password: '' }), /application password is required/)
})

await check('webdav ensureDir walks every level and tolerates 405', async () => {
  const { impl, calls } = mockFetch({
    'MKCOL DSH-Sync': () => new Response('', { status: 201 }),
    'MKCOL DSH-Sync/v1': () => new Response('', { status: 405 }),
  })
  const client = new WebDavClient({ baseUrl: 'https://x/', username: 'a', password: 'b', fetchImpl: impl })
  await client.ensureDir('DSH-Sync/v1')
  assert.deepEqual(calls.map((call) => call.url), ['https://x/DSH-Sync', 'https://x/DSH-Sync/v1'])
})

await check('webdav reports an authentication failure as guidance', async () => {
  const { impl } = mockFetch({ 'GET ': () => new Response('', { status: 401 }) })
  const client = new WebDavClient({ baseUrl: 'https://x/', username: 'a', password: 'b', fetchImpl: impl })
  await assert.rejects(() => client.getText('m.json'), /application password/)
})

await check('webdav treats a missing manifest as nothing uploaded', async () => {
  const { impl } = mockFetch({})
  const client = new WebDavClient({ baseUrl: 'https://x/', username: 'a', password: 'b', fetchImpl: impl })
  assert.equal(await client.getText('m.json'), undefined)
})

await check('webdav lists children without the collection itself', async () => {
  const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">'
    + '<d:response><d:href>/dav/DSH-Sync/v1/history/</d:href><d:resourcetype><d:collection/></d:resourcetype></d:response>'
    + '<d:response><d:href>/dav/DSH-Sync/v1/history/2026-01-01.json</d:href><d:getcontentlength>42</d:getcontentlength><d:getlastmodified>Thu, 01 Jan 2026 00:00:00 GMT</d:getlastmodified></d:response>'
    + '</d:multistatus>'
  const { impl } = mockFetch({ 'PROPFIND ': () => new Response(xml, { status: 207 }) })
  const client = new WebDavClient({ baseUrl: 'https://x/', username: 'a', password: 'b', fetchImpl: impl })
  const entries = await client.list('DSH-Sync/v1/history')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, '2026-01-01.json')
  assert.equal(entries[0].size, 42)
})

await check('webdav retries a transient failure once', async () => {
  let attempts = 0
  const { impl } = mockFetch({
    'PUT ': () => {
      attempts += 1
      return attempts === 1 ? new Response('', { status: 503 }) : new Response('', { status: 201 })
    },
  })
  const client = new WebDavClient({ baseUrl: 'https://x/', username: 'a', password: 'b', fetchImpl: impl })
  await client.putText('m.json', '{}')
  assert.equal(attempts, 2)
})

await check('plan reports package, selection, and config differences', async () => {
  const local = {
    items: {
      bundles: { packages: { alpha: '1.0.0', beta: '2.0.0' }, selected: ['alpha', 'beta'] },
      config: { 'ui-theme': { preference: 'system' } },
      workspaces: [{ path: 'D:/work' }],
    },
  }
  const remote = {
    items: {
      bundles: { packages: { alpha: '1.1.0', gamma: '3.0.0' }, selected: ['alpha', 'gamma'] },
      config: { 'ui-theme': { preference: 'dark' }, 'ui-chat': { transcriptView: 'verbose' } },
      workspaces: [{ path: 'D:\\work\\', title: 'work' }, { path: 'E:/other', title: 'other' }],
    },
  }
  const { changes, notes } = plan(local, remote, { include: ['bundles', 'config', 'workspaces'] })
  const summary = changes.map((row) => `${row.area}:${row.action}:${row.name}`).sort()
  assert.deepEqual(summary, [
    'bundles:disable:beta',
    'bundles:enable:gamma',
    'bundles:install:gamma',
    'bundles:version:alpha',
    'config:add:ui-chat',
    'config:update:ui-theme',
  ])
  // One note for the workspace the other machine knows, one for the order shift
  // an enable causes.
  assert.deepEqual(notes.map((row) => row.action).sort(), ['candidate', 'order'])
  assert.equal(notes.find((row) => row.action === 'candidate').path, 'E:/other')
})

await check('plan treats a trailing separator and case as the same path', async () => {
  const local = { items: { workspaces: [{ path: 'D:/Work/' }] } }
  const remote = { items: { workspaces: [{ path: 'd:\\work', title: 'work' }] } }
  const { notes } = plan(local, remote, { include: ['workspaces'] })
  assert.equal(notes.length, 0)
})

await check('redaction hides a real credential but keeps numeric settings', () => {
  const found = []
  const input = {
    apiKey: 'sk-live-abcdefghijklmnop',
    refreshToken: 'rt-0123456789abcdef',
    maxTokens: 64000,
    probeInputTokens: 120,
    apiKeyEnv: 'HJM_API_KEY',
    model: 'deepseek-v4.1-flash',
    nested: { clientSecret: 'shhh', tokenLimit: 10 },
  }
  const result = redact(input, ['e'], found)
  assert.equal(result.apiKey, REDACTED)
  assert.equal(result.refreshToken, REDACTED)
  assert.equal(result.nested.clientSecret, REDACTED)
  // A number is a setting, and an environment-variable name is not a secret.
  assert.equal(result.maxTokens, 64000)
  assert.equal(result.probeInputTokens, 120)
  assert.equal(result.apiKeyEnv, 'HJM_API_KEY')
  assert.equal(result.model, 'deepseek-v4.1-flash')
  assert.equal(result.nested.tokenLimit, 10)
  assert.deepEqual(found.sort(), ['e.apiKey', 'e.nested.clientSecret', 'e.refreshToken'])
})

await check('a manifest without secrets redacts nothing', () => {
  const found = []
  const input = { preference: 'system', lastCatalog: [{ maxTokens: 128000 }] }
  const result = redact(input, ['ui-theme'], found)
  assert.equal(found.length, 0)
  assert.deepEqual(result, input)
})

await check('an expression is recognised wherever it sits', () => {
  assert.equal(hasExpression({ preference: { __jsExpr: 'mode()' } }), true)
  assert.equal(hasExpression({ list: [{ ok: 1 }, { deep: { __jsExpr: 'x' } }] }), true)
  // A literal field that merely happens to be named this way is not an
  // expression; the runtime only produces the exact single-key shape.
  assert.equal(hasExpression({ __jsExpr: 'x', other: 1 }), false)
  assert.equal(hasExpression({ preference: 'system' }), false)
})

await check('an entry with an expression is reported instead of exported', () => {
  const rows = [
    { entry: { options: { id: 'ui-theme' } }, override: { preference: 'system' } },
    { entry: { options: { id: 'dynamic' } }, override: { path: { __jsExpr: "home() + '/x'" } } },
  ]
  const configEditor = { configuration: () => rows }
  const found = []
  const expressions = []
  const config = collectConfig(configEditor, found, expressions)
  assert.deepEqual(Object.keys(config), ['ui-theme'])
  assert.deepEqual(expressions, ['dynamic'])
})

await check('a masked value keeps what this machine already has', () => {
  const missing = []
  const merged = keepLocalSecrets(
    { apiKey: REDACTED, model: 'deepseek-v4.1-flash', nested: { secret: REDACTED } },
    { apiKey: 'sk-local', model: 'old', nested: { secret: 'here' } },
    [],
    missing,
  )
  assert.equal(merged.apiKey, 'sk-local')
  assert.equal(merged.nested.secret, 'here')
  assert.equal(merged.model, 'deepseek-v4.1-flash')
  assert.deepEqual(missing, [])
})

await check('a masked value with no local counterpart is reported, not written', () => {
  const missing = []
  const merged = keepLocalSecrets({ apiKey: REDACTED }, {}, [], missing)
  assert.equal(merged.apiKey, undefined)
  assert.deepEqual(missing, ['apiKey'])
})

await check('an expression on either side blocks the config change', () => {
  const local = {
    items: { config: { dynamic: { a: 1 }, 'ui-theme': { preference: 'system' } } },
    notSynced: ['dynamic'],
  }
  const remote = {
    items: { config: { dynamic: { a: 2 }, 'ui-theme': { preference: 'light' } } },
    notSynced: [],
  }
  const result = plan(local, remote, { include: ['config'] })
  assert.deepEqual(result.changes.map((row) => row.name), ['ui-theme'])
  assert.equal(result.notes.some((row) => row.name === 'dynamic'), true)
})

await check('the sync plugin never disables or replaces itself', () => {
  const mk = (selected, packages) => ({
    items: { bundles: { packages, selected }, config: {}, workspaces: [] },
    notSynced: [],
  })
  const local = mk(['dsh-nutstore-sync', 'other'], {
    'dsh-nutstore-sync': { version: '0.1.0' },
    other: { version: '1.0.0' },
  })
  const remote = mk(['other'], {
    'dsh-nutstore-sync': { version: '0.2.0' },
    other: { version: '1.0.0' },
  })
  const result = plan(local, remote, { include: ['bundles'] })
  assert.deepEqual(result.changes, [])
  // Both differences collapse into one note instead of two complaints.
  assert.deepEqual(result.notes.map((row) => row.name), ['dsh-nutstore-sync'])
  assert.match(result.notes[0].reason, /0\.1\.0 here, 0\.2\.0 remote/)
})

// The page kept dying with "Failed to fetch" after sitting idle, which is the
// signature of a browser handoff to a socket the Host had already closed. The
// answer has to tell the browser not to keep the connection.
await check('plan never reports a downgrade as an instruction', async () => {
  const local = { items: { bundles: { packages: { alpha: { version: '1.1.0' } }, selected: [] } } }
  const remote = { items: { bundles: { packages: { alpha: { version: '1.0.0', spec: 'alpha@1.0.0' } }, selected: [] } } }
  const { changes } = plan(local, remote, { include: ['bundles'] })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].action, 'downgrade-skipped')
  assert.equal(changes[0].from, '1.1.0')
  assert.equal(changes[0].to, '1.0.0')
})

await check('a downgrade row is skipped without touching the plugin manager', async () => {
  const touched = []
  const services = {
    pluginManager: {
      setBundleEnabled: async () => { touched.push('enabled'); return { application: 'applied' } },
      installBundle: async () => { touched.push('installed'); return { application: 'applied' } },
      listBundles: async () => [],
    },
    configEditor: {},
    workspaceRegistry: {},
  }
  const change = { area: 'bundles', action: 'downgrade-skipped', name: 'alpha', from: '1.1.0', to: '1.0.0', spec: 'alpha@1.0.0' }
  const result = await applyChanges(services, [change], {})
  assert.equal(result.applied.length, 0)
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0].reason, /older than 1\.1\.0 here/)
  assert.deepEqual(touched, [])
})

await check('an upgrade is still applied', async () => {
  const local = { items: { bundles: { packages: { alpha: { version: '1.0.0' } }, selected: [] } } }
  const remote = { items: { bundles: { packages: { alpha: { version: '1.1.0', spec: 'alpha@1.1.0' } }, selected: [] } } }
  const { changes } = plan(local, remote, { include: ['bundles'] })
  assert.equal(changes[0].action, 'version')
})

await check('the Host closes the connection after answering', async () => {
  const written = { headers: undefined, body: '' }
  const response = {
    writeHead(status, headers) { written.status = status; written.headers = headers },
    end(body) { written.body = body },
  }
  sendJson(response, 200, { ok: true })
  assert.equal(written.headers.connection, 'close')
  assert.equal(written.headers['content-type'], 'application/json; charset=utf-8')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
