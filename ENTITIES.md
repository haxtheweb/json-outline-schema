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

`resolve(scope, { site, user })` returns `{ scope, directory, public }`.

- `site` and `siteData` need a site; without one the call is refused (`site-required`).
- An unknown scope is refused (`unknown-scope`).
- **Invariant:** a private scope (`siteData`, `system`, `user`) never resolves to a folder inside the site folder. The resolver compares real paths and refuses (`private-inside-site`) when the system config folder sits inside the site, which can happen when a standalone site's config was discovered from its own folder. Nothing private is then ever written under `<site>/`.
- The resolver creates nothing. Storage creates the folders it writes to.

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
- **Atomic writes.** Every save writes a temporary file in the same folder and renames it over the target. A failed save leaves the previous file and no temporary file.
- **Secrets.** When `storage.secret` is true, files are written with mode `0600` (where the platform has modes) and the entity is never listed or loaded through an HTTP route.
- **Scope.** `storage.scope` is the scope the documents live in. An entity whose records exist at more than one level lists them in `storage.scopes` (it must include `storage.scope`, the default), and a caller picks one; any other is refused (`scope-not-allowed`). A config entity at `site` scope is public by the rule above, so a definition with `secret: true` must not use `site` scope; the registry schema refuses it.

## The plugin entity

`plugin` is a config entity with `keyPattern: machine-name` and `scopes: [system, siteData]`, one JSON document per plugin at `plugins/{key}.json`:

- **system:** `<systemConfig>/plugins/<id>.json`, the record for the whole HAXcms install;
- **per site:** `<systemConfig>/siteData/<siteUuid>/plugins/<id>.json`. It is private and keyed by UUID, so a rename can't orphan it and a clone doesn't carry it.

One document per plugin means enabling one plugin never rewrites another's record, and every write is atomic and inside the site lock. Non-secret plugin settings go in the same scope. Secrets stay with the API keys. A plugin's data that is portable and publishable is the only plugin data that goes in the site `_config/`.

## The site write lock

Every entity `save` and `delete` at `site` or `siteData` scope runs inside the site's write lock ([haxtheweb/issues#2928](https://github.com/haxtheweb/issues/issues/2928)).

- **Lock file:** `<systemConfig>/siteData/<siteUuid>/.haxcms-write.lock`, outside the site folder so a static build or commit never picks it up.
- **Exclusive, and never stuck.** A lock left by a process that died must not block the next writer. haxcms-php holds an exclusive `flock` on the file, which the operating system releases. haxcms-nodejs has no `flock`, so it creates the file exclusively with its process id in it and takes over a file whose process is no longer running. A site is served by one backend at a time, so the two never share a lock file.
- **Timeout:** 10 seconds by default. A writer that cannot get the lock in time fails with `site-locked`, which routes answer with HTTP 503.
- **Nesting:** `transaction(site, work)` inside another transaction for the same site runs `work` without taking the lock again.
- **Release:** the lock is released when `work` returns or throws.

This first step covers entity writes. Core site writes (saveOutline, page saves) join the same lock once the regression suites in [haxtheweb/issues#3293](https://github.com/haxtheweb/issues/issues/3293) exist, as #2928 says.

## Conformance cases

[`conformance/entities/`](conformance/entities) holds one JSON file per area. Every case has an `id` (stable, shared by both backends) and a `title`. Paths in expectations use `{system}`, `{site}` and `{siteUuid}` for the folders a backend's test makes.

- `resolver.json`: scope to folder, public flag, refusals.
- `config.json`: save, load, list and delete on a config entity; atomic write; key allowlist; secret file mode; byte format.
- `lock.json`: nesting, timeout, release after an error.

A backend runs every case. One it cannot pass yet runs as a known bug (skipped, with the case id), the same convention as the fault-injection tests.
