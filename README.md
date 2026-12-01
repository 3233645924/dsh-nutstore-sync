# dsh-nutstore-sync

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) bundle that keeps one
DSH profile's configuration in step across several computers through a WebDAV folder
(Nutstore / 坚果云 by default).

It does **not** copy configuration files around. It exports a small structured manifest,
compares the two machines field by field, and replays every accepted change through the
Host's own services — `pluginManager`, `configEditor`, and the settings APIs. That keeps
the target profile's YAML valid, including `!!js` expressions and rows that this machine
does not override.

## What travels

| Group | Read from | Notes |
| --- | --- | --- |
| `bundles` | `pluginManager.listBundles()` | Name, version, install spec, and whether it is enabled. The spec travels too, so a machine that never installed the package can install it. |
| `config` | `configEditor.configuration()` | Only the rows this profile actually overrides. This covers both plugin settings and global settings: the settings page exposes volatile fields only, so it cannot be read in full. |
| `workspaces` | `workspaceRegistry.list()` | Titles and paths, listed as **suggestions only**. An absolute path from one computer is meaningless on another. |

A manifest is roughly 55 KB uncompressed — the whole 2 GB profile is untouched.

Credential records, session transcripts, attachments, `node_modules`, and machine-local
caches never leave the machine. Credential *values* are never exported; the manifest only
records how many credential records exist.

## Install

From a local checkout:

```
plugin_manager({ action: "install_bundle", target: "D:/path/to/dsh-nutstore-sync" })
```

From this repository, pin a released tag:

```
plugin_manager({
  action: "install_bundle",
  target: "github:3233645924/dsh-nutstore-sync#v0.2.2",
})
```

A plugin spec is copied into the profile's `package.json`, so a branch name would silently
follow future commits. Pin a tag or a 40-character commit instead.

After installing, a restart is needed on profiles without HMR. Then either

- **Settings → 坚果云配置同步** (its own sidebar page), or
- **Settings → 插件 → dsh-nutstore-sync** (that bundle's configuration row).

Both render the same four tabs. From an agent session the same operations are available as
the `nutstore_sync` tool, with actions `status`, `connect`, `plan`, `push`, `apply`, and
`forget`.

## Connect

Nutstore requires an **application password**, not the account password. Generate one at
坚果云 → 账户设置 → 安全选项 → 添加应用密码. Free accounts support this.

Then, in the Connection tab or through the tool:

```
nutstore_sync({
  action: "connect",
  account: "you@example.com",
  appPassword: "<application password>",
  passphrase: "<a passphrase you choose>",
})
```

`passphrase` encrypts the manifest before it leaves the machine (AES-256-GCM, scrypt key
derivation). It is used in memory and never stored. Every machine that should read the
manifest has to be given the same passphrase.

Encryption is on by default, and an upload is **refused** rather than sent in plain text
when no passphrase is stored. Turning it off in the plugin settings is an explicit choice.

## Day-to-day

```
nutstore_sync({ action: "status" })   # what this machine has, what the remote has
nutstore_sync({ action: "push" })     # upload this machine's manifest
nutstore_sync({ action: "plan" })     # what applying the remote would change
nutstore_sync({ action: "apply", dryRun: true })   # same, without writing
nutstore_sync({ action: "apply" })    # replay the changes
```

`apply` snapshots the previous remote manifest into `history/` before it writes anything,
so a mistaken apply can be walked back by pushing an earlier manifest.

## Safety properties

- **No file copying.** Every write goes through `configEditor.edit()` or
  `pluginManager`, so the profile YAML stays structurally valid and higher-layer overrides
  are still refused by the editor.
- **No silent overwrite.** Machines are identified by a generated device id; the manifest
  records it, and a diff is computed before anything changes.
- **No secrets on the wire.** Credential records are counted, never exported. Values
  matching a credential-shaped field name are redacted as `<hidden>` as a second line of
  defence, and numeric settings are never redacted — a `maxTokens` count is not a secret.
- **No plaintext fallback.** With encryption on and no passphrase, uploads fail closed.
- **No downgrades.** A remote manifest is a snapshot that ages. When it names an older
  version than this machine runs, the difference is reported and skipped, never applied.
- **Loopback only.** The UI talks to the Host over a same-origin route that refuses
  cross-origin requests.

## Releasing

This bundle is distributed through git tags only; it is not published to npm. Cut a
release by committing the change, then tagging it:

```
git tag v0.2.2 && git push origin main v0.2.2
```

Readers install the tag as shown under [Install](#install). Keep the tag pointing at a
commit whose tests pass — the install example in this file must name a tag that exists.

## Limits worth knowing

- `cordis.patch.yml` rows that contain `!!js` expressions are read by `configEditor` as
  their evaluated value. Such a row cannot round-trip faithfully, so it is reported rather
  than rewritten.
- A workspace is added on the target machine only as a suggestion; this bundle never
  creates one from a path that came from another computer.
- WebDAV request volume was tuned conservatively (one `PROPFIND` per listing, exponential
  backoff on 429 and 5xx) because Nutstore's published quotas were not verified at build
  time.

## Tests

```
node test/selfcheck.mjs      # unit checks, no network
node test/e2e.mjs            # full round trip against an in-process WebDAV server
```

`test/mock-webdav.mjs` starts a minimal WebDAV server for manual experiments. Nothing in
the test suite talks to a real account.

## License

MIT
