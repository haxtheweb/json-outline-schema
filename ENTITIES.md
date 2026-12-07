# HAXcms entity storage: scopes, the storage resolver, config entities and the site write lock

This is the contract both HAXcms backends (haxcms-nodejs and haxcms-php) implement for the entity layer. It lives here, next to the site folder contract, until the HAXcms contract repo exists ([haxtheweb/issues#3450](https://github.com/haxtheweb/issues/issues/3450)). Design and landing order: [haxtheweb/issues#3447](https://github.com/haxtheweb/issues/issues/3447), [haxtheweb/issues#3055](https://github.com/haxtheweb/issues/issues/3055) (Phase 4), [haxtheweb/issues#3467](https://github.com/haxtheweb/issues/issues/3467), [haxtheweb/issues#3465](https://github.com/haxtheweb/issues/issues/3465) (Phase 1B).

Machine-readable parts:

- [`schema/entity-registry.schema.json`](schema/entity-registry.schema.json): the format of each backend's `entities.yaml`.
- [`conformance/entities/`](conformance/entities): cases both backends run. Each backend carries an identical copy and runs every case in its own test suite.

## The rule

- **A site's `_config/` folder is public.** It is cloned with the site, committed and copied by static builds. It holds the portable site definition: regions, templates, theme settings.
- **Secrets, plugin enablement and private records never go in a site folder.** They live in the HAXcms-level `_config/`, keyed by site UUID where they belong to one site, so a rename cannot orphan them and a clone cannot carry them.
- **Public means safe to publish, not served raw.** A HAXcms server still answers 404 for any request path with a `_config` segment, because in single-site mode the HAXcms-level `_config` can sit under the served root. Readers get site config through rendered pages (regions are stamped in by SSR) and the site API. A static build copies the site `_config/` as is.
- **One function decides where data lives.** The storage resolver is the only code that turns a scope into a folder. Features never build these paths themselves.

## Scopes

| Scope | Folder | Public | On clone | Published |
| --- | --- | --- | --- | --- |
| `site` | `<siteDirectory>/_config` | yes | comes along | yes |
| `siteData` | `<systemConfig>/siteData/<siteUuid>` | no | stays behind | never |
| `system` | `<systemConfig>` | no | n/a | never |
| `user` | `<systemConfig>/user` | no | n/a | never |

`<systemConfig>` is the HAXcms-level `_config` folder: `<HAXCMS_ROOT>/_config` for a multi-site install, and the discovered config folder (for example `~/.haxcmsconfig`) for haxcms-nodejs serving a single site. haxcms-browser and haxcms-desktop give it their own saved location. `user` is one folder today (single-user installs and desktop are one user); HAXiam resolves it per user later without changing callers. Its `files/` subfolder already holds the user's public uploads (HAXcms serves `_config/user/files/`), so entity storage at `user` scope never uses a location under `files/`.

`<siteUuid>` is the site's `site.json` `id`. It must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; anything else is refused (`invalid-site-uuid`), so it can never name a folder outside `siteData/`.

## The storage resolver

`resolve(scope, { site, user })` returns `{ scope, directory, public }`. `pathIn(scope, relativePath, { site, user })` returns the file at `relativePath` under that folder.

- `site` and `siteData` need a site; without one the call is refused (`site-required`).
- An unknown scope is refused (`unknown-scope`).
- **Invariant:** a private scope (`siteData`, `system`, `user`) never resolves to a folder inside the site folder. The resolver compares real paths and refuses (`private-inside-site`) when the system config folder sits inside the site, which can happen when a standalone site's config was discovered from its own folder. Nothing private is then ever written under `<site>/`.
- The resolver creates nothing. Storage creates the folders it writes to. A folder made for a private scope is made for the owner only (mode `0700` where the platform has modes).
- **Invariant: a path under the site scope stays in the site.** `pathIn(scope, relativePath, { site })` is the only way storage turns a location into a file. A location is a plain relative path (no empty, `.` or `..` segment); anything else is refused (`unsafe-path`). At `site` scope it also refuses (`unsafe-path`) when the site's `_config`, any folder under it on the way to the file, or the file itself is a symbolic link. A site folder arrives from a clone, an import or an upload, so nothing in it is trusted to point where its name says: a link in a site's `_config/` can never make a read return a private file or a write land outside the site. The private scopes belong to whoever runs HAXcms; links there are theirs to make.

## Storage types

| `storage.type` | Writable | What it is |
| --- | --- | --- |
| `datastore` | yes | Files and their `files.json` records (the `file` entity). |
| `config` | yes | One JSON document per key (CMI). |
| `jos.items` | no (for now) | Pages in `site.json`. |
| `jos.index` | yes (Phase 3) | A JSON Outline Schema index in `<scope>/entities/<type>s.json` whose items point by `location` to one file each, relative to the scope folder. Regions and templates. |
| `jos` | no | A `site.json` manifest (the `site` entity). |
| `webcomponent`, `file` | no | Theme and skeleton listings. |

## Read-only adapters

`theme`, `skeleton`, `site`, `item` and `system` have `storage.enabled: true` with read-only adapters ([haxtheweb/issues#3055](https://github.com/haxtheweb/issues/issues/3055)). Each wraps the code that already lists those things for their own routes, so nothing moves and nothing is written: listing themes or skeletons applies defaults for newly detected ones in memory only. `load` answers one record or nothing, and `save` and `delete` refuse (`read-only`).

- `theme`: the visible themes with `enabled`, keyed by `element`;
- `skeleton`: the skeletons with `enabled`, keyed by `name` (the machine name);
- `site`: what the site list answers (`site.json` without `items`), keyed by `metadata.site.name`; a key that is not a plain folder name finds nothing;
- `item`: one site's pages; `load` takes an id or a slug;
- `system`: one record, `{ name: "haxcms", backend, version }`, never configuration, keys or paths.

`GET /system/api/v1/entities/{type}` lists the records of an enabled type whose default scope is `system`, and `GET /system/api/v1/entities/{type}/{key}` loads one. Secret and internal entities, and site-level types (`item`, `file`, which have their own site routes), answer 404. Filters and the site-side `/x/api/v1/entities/{type}` come with the query API in Phase 3.

## Config entities (`storage.type: config`)

A config entity is a small document identified by a key, stored at `storage.location` under its scope's folder, with `{key}` replaced: for `media` at system scope with `location: settings/{key}.json`, `<systemConfig>/settings/media.json`. That is the file HAXcms already used, so moving a setting onto the config entity changes nothing on disk.

- **Keys are safe names.** Either `storage.keys` lists the keys the entity knows (`media`), or `storage.keyPattern: machine-name` accepts any key of the plugin id form, `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, up to 128 characters (core plugins are known ahead of time, custom ones are not). Any other key is refused (`unknown-key`), so a key can never be a path. `{key}` sits in the last segment of `storage.location`, and `list` with a key pattern returns the documents in that folder whose names match, in key order.
- **Format.** JSON, two-space indent, one trailing newline. A file that does not parse loads as an empty document, never as an error the caller must handle; the next save replaces it.
- **Same bytes from both backends.** A document loaded and saved again without a change is written back byte for byte, whichever backend does it: an empty object stays `{}` and an empty list stays `[]` at any depth, `/` and non-ASCII characters are written as they are. Object keys keep their order, except keys that are whole numbers (`"2"`, `"10"`), which JavaScript always orders first; do not use them in a config document.
- **Atomic writes.** Every save writes a temporary file in the same folder and renames it over the target. A failed save leaves the previous file and no temporary file.
- **Atomic updates.** `update(key, change)` loads the document, passes it to `change` (null when there is none) and saves what `change` returns, all inside the scope's write lock. Anything that changes part of a document uses `update`; a separate `load` then `save` can lose another writer's change.
- **Secrets.** When `storage.secret` is true, files are written with mode `0600` (where the platform has modes) and the entity is never listed or loaded through an HTTP route: the registry schema requires `auth: internal` and no `endpoints`. The temporary file has mode `0600` before the first byte is written to it.
- **Scope.** `storage.scope` is the scope the documents live in. An entity whose records exist at more than one level lists them in `storage.scopes` (it must include `storage.scope`, the default), and a caller picks one; any other is refused (`scope-not-allowed`). The entity's own `scope` only says where it is listed; storage reads `storage.scope` and `storage.scopes`. A config entity at `site` scope is public by the rule above, so a definition with `secret: true` must not use `site` scope; the registry schema refuses it.
- **Locations stay out of each other's way.** A config `location` has no segment that starts with a dot and never starts with `entities/` (the entity indexes). At `system` scope it never starts with `siteData/` or `user/` (the other scopes' folders), and at `user` scope never with `files/` (the public uploads). Two config entities never share a scope and location; the registry test in each backend checks it.

## What a config document may hold

Every `save` and `update` checks the document before anything is written; a refused document leaves the file as it was.

- **An object, of a sane size.** A config document is a JSON object. A list or a single value at the top, nesting deeper than 32 levels, or an object key that is a whole number (`"2"`, `"10"`) is refused (`invalid-document`); use a list for numbered things. A document over 262144 bytes as written is refused (`document-too-large`).
- **A value schema.** `storage.valueSchema` describes every document of the entity, and `storage.valueSchemas.<key>` the document of one declared key. It is a small subset of JSON Schema, the same idea as HAXSchema: enough to stand on, short enough that both backends implement all of it and the conformance cases pin every keyword. The keywords are `type` (`object`, `array`, `string`, `number`, `integer`, `boolean`, `null`, or a list of them, as in `[integer, null]` for a field that may be empty), `properties`, `required`, `additionalProperties` (`false` or a schema), `items`, `enum` (strings, numbers, booleans, null), `minimum`, `maximum`, `minLength`, `maxLength` (counted in characters, not bytes), `minItems` and `maxItems`. A keyword only applies to the kind of value it is about, as in JSON Schema. The registry schema refuses any other keyword, so a schema can never mean one thing in one backend and another in the other. A document that does not follow its schema is refused (`invalid-document`). Loading never validates: a file edited by hand still loads.
- **A version.** `storage.version` (a whole number, 1 or more) is the version of the entity's documents. Storage owns the top-level `schemaVersion` field: every save stamps it, and a value schema never lists it. A document with no `schemaVersion` is version 1. `load` returns an older document upgraded in memory, one registered step per version (`registerUpgrade(type, fromVersion, change)`; a missing step changes nothing), and the file is only rewritten by the next save. A file with a newer version than the code knows still loads as it is, and `save` and `update` refuse to write over it (`newer-version`), so an older HAXcms beside a newer one never takes data back a version.

## The plugin entity

`plugin` is a config entity with `keyPattern: machine-name` and `scopes: [system, siteData]`, one JSON document per plugin at `plugins/{key}.json`:

- **system:** `<systemConfig>/plugins/<id>.json`, the record for the whole HAXcms install;
- **per site:** `<systemConfig>/siteData/<siteUuid>/plugins/<id>.json`. It is private and keyed by UUID, so a rename can't orphan it and a clone doesn't carry it.

One document per plugin means enabling one plugin never rewrites another's record, and every write is atomic and inside a write lock. Non-secret plugin settings go in the same scope. Secrets stay with the API keys. A plugin's data that is portable and publishable is the only plugin data that goes in the site `_config/`.

A record has this shape, and the entity's `valueSchema` refuses any other ([haxtheweb/issues#3465](https://github.com/haxtheweb/issues/issues/3465); the plugin spec's `schema/plugin-record.schema.json`):

```json
{
  "enabled": true,
  "version": "26.11.1",
  "enabledAt": "2026-11-16T21:00:00.000Z",
  "by": "btopro",
  "settings": { "question": "Which era next?" }
}
```

- `enabled`: `true` when the plugin is on in that scope; `false` once it was turned off. Its `settings` stay, so enabling it again finds them. A record with no `enabled: true` is not enabled.
- `version`, `enabledAt`, `by`: what core recorded on the last enable.
- `settings`: the plugin's non-secret settings for that scope. Secret fields are never in a record; they keep their own owner-only file (`plugins/secrets/<id>.json` at system scope, `plugins/<id>.secrets.json` under the site's `siteData` folder), which is not a key because it is not a machine name.

The deployment's plugin policy, which plugins are locked on and which are blocked, is not a record: it is `<systemConfig>/plugins/plugins.yaml`, beside the system records, written by the deployment and only read by core. Nothing else in `plugins/` is a key either: only `<machine-name>.json` files are records, so a dot file kept there (haxcms-php's anonymous call counts, `.rate.json`) is never listed as a plugin.

## Private site data belongs to one site folder

`siteData/<siteUuid>/` is keyed by the id in `site.json`, and that id is public and authored. An id alone is therefore never enough to reach private data.

- The first writer to take a site's lock records the site folder in `<systemConfig>/siteData/<siteUuid>/.haxcms-owner.json`.
- `resolve('siteData', { site })`, and so every load, save and lock for that site, refuses (`site-id-claimed`) when the record names another site folder that still exists. A copied or imported site that carries an id already in use gets nothing of the other site's private data until it has an id of its own; whatever brings a site in gives it a new id when its id is claimed.
- A site folder that was renamed or moved keeps its data: when the folder in the record is gone, the next site with that id takes the record over.

## The write locks

Every entity `save`, `update` and `delete` at `site` or `siteData` scope runs inside the site's write lock ([haxtheweb/issues#2928](https://github.com/haxtheweb/issues/issues/2928)). At `system` or `user` scope it runs inside the system write lock, which works the same way.

- **Lock files:** `<systemConfig>/siteData/<siteUuid>/.haxcms-write.lock` for a site, outside the site folder so a static build or commit never picks it up; `<systemConfig>/.haxcms-write.lock` for the system.
- **Exclusive.** Two writers are never inside the same lock at once, including two that both find a lock left behind.
- **Never stuck.** A lock left by a process that died must not block the next writer. haxcms-php holds an exclusive `flock` on the file, which the operating system releases. haxcms-nodejs has no `flock`, so it creates the file exclusively, writes its process id and a token made when the process started, and refreshes the file's modified time every 5 seconds while it holds the lock. A lock file is left behind, and taken over, when its process is no longer running, when it names this process's id with another token (a restart that got the same id, as a container does), or when it has not been refreshed for 60 seconds. Only one writer takes over a lock that was left behind; the others wait for that writer.
- **One backend, one system config.** A site is served by one backend at a time, so the two never share a lock file. The lock lives in the system config folder, so it covers every writer that uses that folder; a second tool working on the same site folder with its own system config (a CLI beside a running server) is not held back by it.
- **Timeout:** 10 seconds by default. A writer that cannot get the lock in time fails with `site-locked` (`system-locked` for the system lock), which routes answer with HTTP 503. Waiting for a lock never keeps a process running after its work is done.
- **Nesting:** `transaction(site, work)` inside another transaction for the same site runs `work` without taking the lock again.
- **Release:** the lock is released when `work` returns or throws.

This first step covers entity writes. Core site writes (saveOutline, page saves) join the same lock once the regression suites in [haxtheweb/issues#3293](https://github.com/haxtheweb/issues/issues/3293) exist, as #2928 says.

## Conformance cases

[`conformance/entities/`](conformance/entities) holds one JSON file per area. Every case has an `id` (stable, shared by both backends) and a `title`. Paths in expectations use `{system}`, `{site}` and `{siteUuid}` for the folders a backend's test makes.

- `resolver.json`: scope to folder, public flag, refusals.
- `config.json`: save, load, update, list and delete on a config entity; atomic write; key allowlist; secret file mode; private folder mode; byte format; links in a scope folder; a second site folder with the same id.
- `document.json`: the document checks (shape, size), every value schema keyword, versions and upgrades.
- `lock.json`: nesting, timeout, release after an error, locks left behind, the system lock.

A backend runs every case. One it cannot pass yet runs as a known bug (skipped, with the case id), the same convention as the fault-injection tests.
