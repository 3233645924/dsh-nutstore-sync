# Nutstore config sync

Keeps one DSH profile's settings in step across several computers by way of a
Nutstore WebDAV folder. Everything goes through the Host's own services, so a
target machine replays changes through `pluginManager`, `configEditor`, and the
settings APIs instead of copying files over a live profile.

## What travels

| Item | Source | Notes |
| --- | --- | --- |
| `bundles` | `pluginManager.listBundles()` | Name, version, install spec, and whether each one is enabled. The spec travels too, because a target machine may not have the package at all. |
| `config` | `configEditor.configuration()` | Only the rows this profile actually overrides. This one group covers both plugin settings and global settings, because the settings page exposes only volatile fields and cannot be read in full. |
| `workspaces` | `workspaceRegistry.list()` | Titles and paths are listed as suggestions only. |

Credential records, session transcripts, attachments, `node_modules`, and
machine-local caches never leave the machine.

## Where to find it

The plugin contributes one page to **Settings → 坚果云配置同步** (order 40, right
after WorkBuddy) and the same page again as the configuration of its own row under
**Settings → 插件 → dsh-nutstore-sync**, for anyone who looks there first. Both
render the four tabs below and talk to the Host over the loopback route
`/dsh-nutstore-sync-7341`, which refuses cross-origin requests.

| Tab | What it does |
| --- | --- |
| Status | Local inventory, remote presence, warnings, and the three digests. |
| Connection | Account, application password, passphrase, and endpoint, with a save-and-test button. |
| Sync | Compare, upload, preview, apply — the same four operations as the tool. |
| Settings | The eight plugin fields, written through the settings service. |

## Setup

1. Create an **application password** for Nutstore in the Nutstore website
   account settings. The account password will not work.
2. Run the tool once:

   ```
   nutstore_sync action=connect account=<you@example.com> \
                 appPassword=<application password> \
                 passphrase=<a phrase you will reuse on the other computers>
   ```

3. On each computer, run `connect` with the same folder and passphrase, then
   `plan` to see what would change and `apply` to make it so.

## Actions

| Action | Effect |
| --- | --- |
| `status` | Local inventory, remote presence, and any warnings. Reads nothing from the cloud beyond the manifest check. |
| `connect` | Stores the account, application password, and optional passphrase in this machine's credential record, then verifies the folder. |
| `plan` | Field-level difference between this machine and the remote manifest. Writes nothing. |
| `push` | Uploads this machine's manifest, keeping the previous remote copy in `history/`. |
| `apply` | Replays the remote manifest here. Takes a snapshot first unless `dryRun` is set. |
| `forget` | Removes the stored login, passphrase, and device identifier from this machine. |

## Safety

- Uploads are encrypted with AES-256-GCM and a scrypt-derived key when a
  passphrase is set. With encryption on and no passphrase stored, the upload is
  refused rather than sent in plain text.
- Field names that look like credentials are masked before anything leaves the
  machine. Numbers, environment variable names, and paths are left alone so real
  settings survive the round trip.
- `apply` writes a snapshot into the remote `history/` folder before touching
  local state, so the state it replaced stays recoverable.
- A remote manifest that names an older version than this machine runs is
  reported and skipped, so applying it can never roll a working package back.
- Workspace paths are absolute and machine-specific, so they are reported as
  candidates and never written automatically.
- Rows that depend on `!!js` expressions are left out of the comparison instead
  of being flattened into their evaluated values.
