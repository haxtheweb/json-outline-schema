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

`<systemConfig>` is the HAXcms-level `_config` folder: `<HAXCMS_ROOT>/_config` for a multi-site install, and the discovered config folder (for example `~/.haxcmsconfig`) for haxcms-nodejs serving a single site. haxcms-browser and haxcms-desktop give it their own saved location.

**A site's own `_config` is never `<systemConfig>`.** A `_config` folder that sits beside a `site.json` belongs to that site and is public, even when it holds the `.isHAXcmsConfig` marker (a cloned or imported site can carry one). Config discovery skips it and keeps looking, so a standalone site (haxcms-nodejs or the `hax` CLI started inside the site folder, with no HAXcms root above it) uses the home directory's `~/.haxcmsconfig`, and a site under a HAXcms root uses the root's `_config`. Otherwise starting HAXcms in a site would write the seeded admin credentials into the site, and every private scope would be refused. haxcms-php never discovers config from the working folder: a site's `config.php` bootstraps from the HAXcms root by a fixed path.

`user` is one folder today (single-user installs and desktop are one user); HAXiam resolves it per user later without changing callers. Its `files/` subfolder already holds the user's public uploads (HAXcms serves `_config/user/files/`), so entity storage at `user` scope never uses a location under `files/`.

`<siteUuid>` is the site's `site.json` `id`. It must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; anything else is refused (`invalid-site-uuid`), so it can never name a folder outside `siteData/`.

## The storage resolver

`resolve(scope, { site, user })` returns `{ scope, directory, public }`. `pathIn(scope, relativePath, { site, user })` returns the file at `relativePath` under that folder.

- `site` and `siteData` need a site; without one the call is refused (`site-required`).
- An unknown scope is refused (`unknown-scope`).
- **Invariant:** a private scope (`siteData`, `system`, `user`) never resolves to a folder inside the site folder. The resolver compares real paths and refuses (`private-inside-site`) when the system config folder sits inside the site, which discovery is built to prevent (above) and the resolver still refuses if it happens. Nothing private is then ever written under `<site>/`.
- The resolver creates nothing. Storage creates the folders it writes to. A folder made for a private scope is made for the owner only (mode `0700` where the platform has modes).
- **Invariant: a path under the site scope stays in the site.** `pathIn(scope, relativePath, { site })` is the only way storage turns a location into a file. A location is a plain relative path (no empty, `.` or `..` segment); anything else is refused (`unsafe-path`). At `site` scope it also refuses (`unsafe-path`) when the site's `_config`, any folder under it on the way to the file, or the file itself is a symbolic link. A site folder arrives from a clone, an import or an upload, so nothing in it is trusted to point where its name says: a link in a site's `_config/` can never make a read return a private file or a write land outside the site. The private scopes belong to whoever runs HAXcms; links there are theirs to make.

## Storage types

| `storage.type` | Writable | What it is |
| --- | --- | --- |
| `datastore` | yes | Files and their `files.json` records (the `file` entity). |
| `config` | yes | One JSON document per key (CMI). |
| `jos.items` | through the page operations | Pages in `site.json`. See [Saving one page](#saving-one-page). |
| `jos.index` | yes | A JSON Outline Schema index in `<scope>/entities/<type>s.json` whose items point by `location` to one HTML file each, relative to the scope folder. Regions and templates. See [JOS index entities](#jos-index-entities-storagetype-josindex). |
| `jos` | see entity | A `site.json` manifest: read only as the `site` entity, writable by name as [`site-settings`](#site-settings-the-site-settings-entity). |
| `webcomponent`, `file` | no | Theme and skeleton listings. |

## Read-only adapters

`theme`, `skeleton`, `site`, `item` and `system` have `storage.enabled: true` with read-only adapters ([haxtheweb/issues#3055](https://github.com/haxtheweb/issues/issues/3055)). Each wraps the code that already lists those things for their own routes, so nothing moves and nothing is written: listing themes or skeletons applies defaults for newly detected ones in memory only. `load` answers one record or nothing, and `save` and `delete` refuse (`read-only`).

- `theme`: the visible themes with `enabled`, keyed by `element`;
- `skeleton`: the skeletons with `enabled`, keyed by `name` (the machine name);
- `site`: what the site list answers (`site.json` without `items`), keyed by `metadata.site.name`; a key that is not a plain folder name finds nothing;
- `item`: one site's pages; `load` takes an id or a slug;
- `system`: one record, `{ name: "haxcms", backend, version }`, never configuration, keys or paths.

`GET /system/api/v1/entities/{type}` lists the records of an enabled type whose default scope is `system`, and `GET /system/api/v1/entities/{type}/{key}` loads one. Secret and internal entities, and site-level types (`item`, `file`, which have their own site routes), answer 404. The type listings (`GET /system/api/v1/entities`, `GET /x/api/v1/entities`) leave out every type whose `auth` is `internal`: a secret store is not reachable through an HTTP route, so it is not listed either. The site-side `/x/api/v1/entities/{type}` routes read and write `jos.index` records ([Routes](#routes)).

## JOS index entities (`storage.type: jos.index`)

Regions ([haxtheweb/issues#3408](https://github.com/haxtheweb/issues/issues/3408)) and templates ([haxtheweb/issues#3052](https://github.com/haxtheweb/issues/issues/3052)) are JSON Outline Schema items kept outside `site.json`: an index of items, and one HTML file per item. A page is a JOS item listed in `site.json`, a region one listed in `entities/regions.json`, a template one listed in `entities/templates.json`; the index a record is in decides what it is, so no record carries a type field.

| Entity | Scopes | Index | HTML |
| --- | --- | --- | --- |
| `region` | `site` | `<site>/_config/entities/regions.json` | `<site>/_config/regions/<id>.html` |
| `template` | `site` (this site's), `user` (mine) | `<scope>/entities/templates.json` | `<scope>/templates/<id>.html` |

A template's `metadata` ([haxtheweb/issues#3052](https://github.com/haxtheweb/issues/issues/3052)) may hold `templateType` (`page` for a whole page, `area` for a group of blocks; missing reads as `area`), `description`, `tags`, `designSystem` (the design system active when it was saved, or `null`), `author`, and `files`, the list of files it carries, which only the backend writes ([Templates carry the files they use](#templates-carry-the-files-they-use)). Nothing else: the editor works out where a template came from by the scope it listed it from, so no record stores its own source.

`storage.location` names the HTML file with `{key}` (`regions/{key}.html`); the index is always `entities/<type>s.json` in the same scope folder. A `jos.index` location never starts with `entities/` and has no segment that starts with a dot, and at `user` scope never starts with `files/`. `storage.scopes` lists the scopes a caller may pick, as for config entities; any other is refused (`scope-not-allowed`).

### The index

```json
{
  "items": [
    {
      "id": "region-4a1f0c2e-6b0d-4c1e-9a55-2f3e8d7c6b10",
      "title": "Call us",
      "location": "regions/region-4a1f0c2e-6b0d-4c1e-9a55-2f3e8d7c6b10.html",
      "order": 0,
      "metadata": { "region": "footer", "visibility": "everywhere" }
    }
  ]
}
```

- Every item has exactly `id`, `title`, `location`, `order` and `metadata`, in that order. Storage sets `location`; a caller never does.
- The file is written like a config document: JSON, two-space indent, one trailing newline, `/` and non-ASCII characters as they are. A new item goes at the end; an item saved again keeps its place.
- An index that does not parse, or that is not an object with an `items` list, reads as empty; the next save replaces it. An item in it without a string `id` that is a key is skipped.

### Records

A record is the index item plus `content`, the HTML:

- **`id`** is the key: `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`, so it can never be a path. Any other id is refused (`unknown-key`). Saving with no `id` makes a new record with `<type>-` and a random UUID, and returns it.
- **`title`**: a string of 1 to 200 characters. Required.
- **`order`**: a whole number from 0. Missing means 0.
- **`metadata`**: an object that follows the document rules for config entities ([What a config document may hold](#what-a-config-document-may-hold)) and the entity's `storage.valueSchema`. Missing means `{}`.
- **`content`**: a string, at most 1048576 bytes (`content-too-large`). It is sanitized before it is written, by the same code that sanitizes page content in that backend, so a region or template can never hold more than a page can. Missing means `""`.
- A record with any other field, or a field of the wrong kind, is refused (`invalid-document`). A refused record writes nothing.

### Operations

- **`save(record, { scope })`** writes the HTML, then the index, inside the scope's write lock (the site lock at `site`, the system lock at `user`), and returns the record as stored (sanitized `content`, the `id` it was given, its `location`). **A failed save leaves both files as they were**: the HTML file it was replacing is put back, and a new HTML file is removed. With `create: true` it only adds: an `id` already in the index is refused (`key-exists`), checked inside the lock, and nothing is written.
- **`load(id, { scope })`** returns the record, or `null`. An index item whose HTML file is missing loads with `content: ""`.
- **`delete(id, { scope })`** takes the item out of the index, then removes its HTML file, inside the lock. Deleting an id that is not there changes nothing and is not an error. Nothing else is deleted: a region whose page was deleted is held, not removed ([haxtheweb/issues#3408](https://github.com/haxtheweb/issues/issues/3408)).
- **`list(query, { scope })`** answers the records without `content`, through the shared query (below).
- Every path goes through `pathIn`, so a link inside a site's `_config/` is never read, listed or written through (`unsafe-path`), and nothing private is written under the site folder.

### Querying a list

`item`, `region` and `template` lists all go through one query, so the same filters mean the same thing on pages, regions and templates. A query is:

- **`filter`**: `{ field: value }` or `{ field: [values] }`. A record matches when, for every field, the field's value (or, for a list field, any of its values) equals one of the values given, compared as text: `true`, `false` and `null` as those words, numbers as JSON writes them. A field is a top-level name (`title`, `order`) or `metadata.<name>`.
- **`sort`**: one field, `-field` for descending. Two numbers compare as numbers; anything else compares as text, by Unicode code point (never by locale). A missing or `null` value is lower than any other. Records with the same value fall back to the default order: `order`, then `id`, both ascending. Without `sort`, records are in that default order.
- **`offset`** (from 0) and **`limit`** (1 to 500, 50 when not given).
- **`fields`**: the fields to return; the primary key is always returned. Without it, every field but `content`.

Only fields the entity lists in `filterableFields`, `sortableFields` and `selectableFields` may be used; any other is refused (`unknown-field`), and so is a bad `offset`, `limit` or `sort` (`invalid-query`). The answer is `{ items, total }`, where `total` counts every match before paging.

### Routes

A site reads and writes the records of its `jos.index` types at `/x/api/v1/entities/{type}` and `/x/api/v1/entities/{type}/{key}`. A type is served when it is enabled, its storage is `jos.index` and enabled, it is not secret, and its `auth` is not `internal`; any other type answers 404. Writes, and reads at any scope other than `site`, need a signed-in caller with this site's `X-HAXCMS-Site-Token` (`authenticated-site`). Reads at `site` scope are open to anyone: a site's `_config/` is public and published ([Site `_config`](#scopes)), so these are the same records a static host serves as files. A HAXcms server never serves `_config/` as files, so on a live server these routes are how the front end, and visitors, read them.

- **An anonymous caller** may `GET` the list or one record at `site` scope only. `?scope=` naming any other scope is 401; so is `POST`, `PUT` and `DELETE`. Its answers are the same as a signed-in caller's.
- **A signed-in caller** must send a valid `X-HAXCMS-Site-Token` for this site on every method, reads included; one without it, or with a token for another user or site, is 403.

| Method | Path | Does | Answers |
| --- | --- | --- | --- |
| `GET` | `/entities/{type}` | lists through the [query](#querying-a-list) | 200, `{ type, scope, total, items }` |
| `POST` | `/entities/{type}` | saves a new record (`create: true`) | 201, the record as stored; 409 `key-exists` when its `id` is taken |
| `GET` | `/entities/{type}/{key}` | loads | 200, the record with `content`; 404 when there is none |
| `PUT` | `/entities/{type}/{key}` | saves the record at `key`, new or replaced | 200, the record as stored |
| `DELETE` | `/entities/{type}/{key}` | deletes | 200, `{ type, scope, id }`, also when there was nothing to delete |

- **`?scope=`** picks one of the type's `storage.scopes`; without it, `storage.scope`. Any other is 400 (`scope-not-allowed`). `GET /x/api/v1/entities/template?scope=user` lists the signed-in user's own templates.
- **A `user` scope that is not per user is refused.** Until a multi-user host (HAXiam) resolves `user` to the signed-in user's own folder ([haxtheweb/issues#2479](https://github.com/haxtheweb/issues/issues/2479)), every user there would share one folder. On such a host the routes answer `?scope=user` with 400 (`scope-not-allowed`) and write nothing, so one person's records never show up as another's. A host with one set of users per install (a self-hosted HAXcms, the desktop app, haxcms-browser) is unaffected. Clients read the refusal as "this scope isn't available here" and offer the others.
- **The list query** comes from the address: `filter[<field>]=<value>`, `filter[<field>][]=<value>` once per value for any of several, `sort`, `offset`, `limit` and `fields` (names separated by commas). Anything else in the address is not part of the query.
- **The body** of a `POST` or `PUT` is the record as JSON (`id`, `title`, `order`, `metadata`, `content`). A `site` member is ignored: the address names the site. A body that is not an object, or with any other field, is 400 (`invalid-document`). On `PUT` the record takes its `id` from the address; an `id` in the body that differs is 400 (`invalid-document`).
- **A `{key}` that is not an id** is 404 on `GET` and `DELETE` and 400 (`unknown-key`) on `PUT`.
- **Refusals** answer `{ status, data: { message, reason } }`, with the refusal's code as `reason` (`data.code` is kept for the shared API message codes): 401 for `sign-in-required`; 400 for `invalid-document`, `unknown-key`, `scope-not-allowed`, `unknown-field` and `invalid-query`; 413 for `content-too-large`; 409 for `key-exists`; 503 with `Retry-After` for `site-locked` and `system-locked`. Anything else is 500 with a fixed message, so no path or internal detail reaches the caller.
- Both backends answer through one function shared by the route and the conformance cases (`routes.json`), so the cases check the answers the routes give.

### Regions on a page

A theme marks where regions go with `<site-region name="...">`, using the standard names (`header`, `sidebarFirst`, `sidebarSecond`, `contentTop`, `contentBottom`, `footerPrimary`, `footerSecondary`). Which regions it draws is the theme's choice; a region the theme has no tag for shows nowhere. A region record ([haxtheweb/issues#3408](https://github.com/haxtheweb/issues/issues/3408)) shows on page `P` when all of these hold:

- its `metadata.region` is the tag's `name`;
- its `metadata.visibility` is `everywhere`; or `page` and its `metadata.page` is `P`'s id; or `pageAndChildren` and its `metadata.page` is `P`'s id or the id of a page above `P` in `site.json` (following `parent`, stopping at a loop).

A record whose visibility is `page` or `pageAndChildren` and whose `metadata.page` is missing, `null` or not the id of a page in `site.json` is an **orphan**: it shows nowhere and is kept until someone re-scopes or deletes it. A page that is not in the outline (the 404 page, search) shows only `everywhere` records. The records in a region show in the default list order: `order`, then `id`.

Each record is drawn as the light DOM of its `site-region`, in that order, one wrapper per record:

```html
<div class="site-region-wrapper" part="site-region-wrapper-footerPrimary" data-region-entity="<id>">…the record's content…</div>
```

- **The front end** (`site-region`) reads the records from the site API on a live server (`GET /x/api/v1/entities/region`, then each record with its content), signed in or not, and from `_config/entities/regions.json` and the HTML files next to it on a static host. It sanitizes content before it inserts it, as it does page content.
- **A drawn page** ([haxtheweb/issues#3431](https://github.com/haxtheweb/issues/issues/3431)) has the wrappers stamped into every `<site-region name="...">` in the theme's drawn shadow root, so region content is in the HTML at first paint with no request. The tag gets `data-haxcms-ssr`. When the front end resolves the same ids in the same order, it keeps the stamped wrappers; otherwise it replaces them.
- Region records are never pages: they are not in the menu, the sitemap, the search index, RSS or `llms.txt`.

### Moving page-based regions to region records

Sites made before region records put whole pages into regions: `site.json` `metadata.theme.regions` maps a region name to page ids, and those pages render in the region and are left out of `llms.txt`, static pages and the site's public tools. A site with page-based regions is moved over **inside the site write lock, before the first site API write** that reaches it, and by nothing else; a site with an empty or missing map is never touched. For each region name in the map, in order, and each page id under it (a string, or the values of an object or list), in order:

- a page id that is not a page in `site.json` is skipped;
- a region record is saved with `id` `region-` plus the first 32 hex digits of the SHA-256 of `<name>`, a newline and `<page id>` (so a second run writes the same record), `title` the page's title (its first 200 characters; the region name when it is empty), `order` its place in that region's list (from 0), `metadata` `{ "region": <name>, "visibility": "everywhere", "page": null }` and `content` the page's HTML;
- the page stays in `site.json` and keeps its content, and is set `metadata.published: false` and `metadata.hideInMenu: true`, because once the map is gone nothing else keeps it out of the menu and the published site.

Then `metadata.theme.regions` is set to `{}` and `site.json` is saved. A name that is not a string of 1 to 64 characters is dropped from the map with nothing saved for it. If any record cannot be saved, nothing in `site.json` changes, so the next write tries again.

### Templates carry the files they use

A template that shows a site's images or links its PDFs can carry copies of those files, so inserting it into another site brings them along ([haxtheweb/issues#3499](https://github.com/haxtheweb/issues/issues/3499)).

- **Which files.** Every `files/<path>` (or `./files/<path>`) the template's HTML names in an attribute value, a whole value or one `srcset` candidate, that is a regular file inside this site's `files/` folder. A name with a `..` segment, an absolute path, a link or a folder is never read, and a name that isn't a file there is skipped.
- **Carry them: `POST /x/api/v1/templates/{id}/files`** (`carryTemplateFiles`, `?scope=` as for the entity routes, authenticated-site). Copies those files from this site into `<scope>/templates/<id>.files/<path under files/>`, replacing what the template carried before, and sets its `metadata.files` to `[{ "path": "files/<path>", "size": <bytes> }]` in the order the HTML names them. At most 50 files (`too-many-files`, 400) and 25 MB together (`files-too-large`, 413); when refused nothing is copied and what it carried stays. 404 for a template that doesn't exist. Answers `{ type: "template", scope, id, files }`.
- **Use one: `POST /x/api/v1/templates/{id}/use`** (`useTemplate`, `?scope=`, authenticated-site). Puts each carried file into this site's `files/` at its path; when a different file is already there it goes to the first free `<name>-2.<ext>`, `<name>-3.<ext>`, and a file with the same bytes is used as it is. Answers `{ content, files: [{ "from": "files/<path>", "to": "files/<path>", "copied": true|false }] }`, with every reference to a file that moved rewritten to where it went. A template that carries no files answers its content as stored and `files: []`, and writes nothing.
- **Kept with the record.** Deleting a template removes its `.files` folder. `metadata.files` is written only by `carryTemplateFiles`: a create starts without it and a save keeps the stored list, whatever the body sends.
- A `site`-scope template's files are in the site's public `_config`, so they are cloned and published with it, as the files it names already are. Kits and site zip imports carry a template's HTML, not its files.

## Config entities (`storage.type: config`)

A config entity is a small document identified by a key, stored at `storage.location` under its scope's folder, with `{key}` replaced: for `media` at system scope with `location: settings/{key}.json`, `<systemConfig>/settings/media.json`. That is the file HAXcms already used, so moving a setting onto the config entity changes nothing on disk.

- **Keys are safe names.** Either `storage.keys` lists the keys the entity knows (`media`, `enabledBlocks`), or `storage.keyPattern: machine-name` accepts any key of the plugin id form, `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, up to 128 characters (core plugins are known ahead of time, custom ones are not). Any other key is refused (`unknown-key`), so a key can never be a path. `{key}` sits in the last segment of `storage.location`, and `list` with a key pattern returns the documents in that folder whose names match, in key order.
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

## Blocks the install offers (the `enabledBlocks` config key)

Which blocks the editor offers on every site is a document of the `config` entity, key `enabledBlocks`, at `<systemConfig>/settings/enabledBlocks.json` ([haxtheweb/issues#2818](https://github.com/haxtheweb/issues/issues/2818)). It replaces editing `appStore.autoloader` in `config.json` by hand.

```json
{ "enabled": ["grid-plate", "video-player"], "schemaVersion": 1 }
```

- **What can be chosen.** The blocks in `config.json`'s `appStore.autoloader`, then the blocks HAXcms ships (its boilerplate `config.json`) that it leaves out, as `{ tag: import }`. A block someone took out of `config.json` by hand can be turned back on. Imports come only from the autoloaders: the document holds tags, never a path or address.
- **No document, no change.** With none saved, the editor gets `config.json`'s autoloader exactly as before. With one, it gets the chosen blocks, in `config.json`'s order then the shipped order. An autoloader that is a list of tags stays a list.
- **Saving** (`PATCH /system/api/v1/blocks`, `{ enabledBlocks }`) keeps custom element tags only, lowercased, without repeats, sorted. A tag that cannot be chosen is refused (`unknown-block`), an empty list (`no-blocks`) and anything that is not a list of tags (`invalid-blocks`), all with 400 and nothing written. `null` removes the document.
- **Reading.** `GET /system/api/v1/blocks` answers `{ autoloader, enabledBlocks, chosen }`: every block that can be chosen, the blocks that are on (the saved choice, or `config.json`'s autoloader when `chosen` is false) and whether a choice is saved. The site blocks API (`/x/api/v1/blocks`) marks each block with the same `enabled`.
- An older file that is a bare list of tags is still read; the next save writes the object.
- Under HAXiam, which has no super admin role yet, nobody saves it (403); System settings is not shown there.

## The system settings stores (config keys and `secret-config`)

The settings files under `<systemConfig>/settings/` are config entity documents, read and written through the one config adapter ([haxtheweb/issues#3467](https://github.com/haxtheweb/issues/issues/3467)): the same path from the storage resolver, an atomic write inside the system write lock, and owner-only files for secrets. The files and their shapes did not change.

| File | Entity, key | Document |
| --- | --- | --- |
| `settings/media.json` | `config`, `media` | upload settings |
| `settings/enabledBlocks.json` | `config`, `enabledBlocks` | `{ "enabled": [tag, ...] }` ([above](#blocks-the-install-offers-the-enabledblocks-config-key)) |
| `settings/enabledThemes.json` | `config`, `enabledThemes` | `{ "enabledThemes": { "<theme>": true or false } }` |
| `settings/enabledSkeletons.json` | `config`, `enabledSkeletons` | `{ "enabledSkeletons": { "<skeleton>": true or false } }` |
| `settings/lockedWaypoints.json` | `config`, `lockedWaypoints` | `{ "lockedWaypoints": ["<supplier>#<id>", ...] }` ([below](#publishing-the-publishing-entity)) |
| `settings/apiKeys.json` | `secret-config`, `api` | `{ "<provider>": "<key>" }` |

- `secret-config` is `secret: true` and `auth: internal`: written `0600` from the temp file's first byte, never listed or served. Its location is `settings/{key}Keys.json`, so it never shares a location with `config`.
- Reads stay lenient: a missing file is no document and one that does not parse is empty, and each backend normalizes what it reads as before (an older enabled list that is a bare array of names still reads as all on).
- The localization block of `config.json` is written the same way (atomic, inside the system write lock), keeping every other key. A `config.json` that does not parse is never written over; the save is refused.
- The private records `settings/magicLinks.json` and `settings/refreshSessions.json` use the same atomic owner-only write. They are records, not entities, and no route serves them.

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
  "settings": { "question": "Which era next?" },
  "options": { "region": "footerSecondary" }
}
```

- `enabled`: `true` when the plugin is on in that scope; `false` once it was turned off. Its `settings` stay, so enabling it again finds them. A record with no `enabled: true` is not enabled.
- `version`, `enabledAt`, `by`: what core recorded on the last enable.
- `options`: the enable choices the plugin was turned on with in that scope (the plugin spec's `enableOptions`, asked once at enable; [haxtheweb/haxcms-plugins#70](https://github.com/haxtheweb/haxcms-plugins/pull/70)). Choices left out take their defaults. Core hands them back to the plugin's disable hooks so it can undo what they set up, and a disable clears them; `settings` stay. A plugin with no choices, or enabled without any, has no `options`.
- `settings`: the plugin's non-secret settings for that scope. Secret fields are never in a record; they keep their own owner-only file (`plugins/secrets/<id>.json` at system scope, `plugins/<id>.secrets.json` under the site's `siteData` folder), which is not a key because it is not a machine name.

The deployment's plugin policy, which plugins are locked on and which are blocked, is not a record: it is `<systemConfig>/plugins/plugins.yaml`, beside the system records, written by the deployment and only read by core. Nothing else in `plugins/` is a key either: only `<machine-name>.json` files are records, so a dot file kept there (haxcms-php's anonymous call counts, `.rate.json`) is never listed as a plugin.

## Theme settings (the `theme-settings` entity)

A theme can ask for settings of its own: a tagline, whether to show a hit counter, which of two layouts to use ([haxtheweb/issues#3467](https://github.com/haxtheweb/issues/issues/3467)). The theme declares a form, a person fills it in under Appearance, and the values are a site config document, so they are cloned, committed and published with the site like regions and templates.

`theme-settings` is a config entity at `site` scope with `keyPattern: machine-name`, one document per theme at `themes/{key}.json`, where the key is the theme's element name: `<site>/_config/themes/clean-one.json`. Values are kept per theme. Switching themes keeps the old theme's document, and switching back finds it; only the active theme's document is read when pages render.

### The form

A theme names its form with `settings`, a path to a JSON file holding `{ "configure": [ ...fields ] }`, the same file a plugin's `settings` names (HAXSchema `configure` fields). Defaults go in `settings.defaults.json` in the same folder, as for plugins: an object of property names to values. Both files are optional reads; a missing or unreadable defaults file is no defaults.

- **A registry theme** (an entry in `themes.json`, `path` starting with a package name such as `@haxtheweb/clean-one/clean-one.js`) puts `settings` in its registry entry. It is relative to the theme's package folder (`@haxtheweb/clean-one`; `my-theme` for an unscoped `my-theme/my-theme.js`) in the build's `node_modules`.
- **A site's own theme** (`site.json` `metadata.theme` with a site-relative `path`, such as `./custom/build/custom.es6.js`) puts `settings` beside `element` and `path` in `metadata.theme`. It is relative to the site folder.
- A registry theme's form comes only from its registry entry: a `settings` in `site.json` is ignored for it, so a site cannot point a shared theme at a different form. When an element is both in the registry and the site's own theme, the registry wins.
- **The path stays inside its folder.** A leading `./` is dropped. Every remaining segment matches `^[A-Za-z0-9_][A-Za-z0-9._-]*$` (no empty, `.`, `..` or hidden segment, no backslash) and the path ends in `.json`; anything else means the theme has no form. A link on the way to the file that leaves the folder also means no form.
- A form file over 262144 bytes, or one that does not parse, means no form.

Which fields a form keeps, in the order the file lists them, at most 64:

| `inputMethod` | Value | Value schema |
| --- | --- | --- |
| `textfield`, `url`, `email`, `colorpicker` | string | `{ "type": ["string", "null"], "maxLength": 2000 }` |
| `textarea` | string | `{ "type": ["string", "null"], "maxLength": 10000 }` |
| `number` | number | `{ "type": ["number", "null"] }` |
| `boolean` | boolean | `{ "type": ["boolean", "null"] }` |
| `select` | one of the keys of `options` | `{ "enum": [ ...keys, null ] }` |

A field is dropped when its `inputMethod` is anything else, when its `property` is missing or does not match `^[A-Za-z][A-Za-z0-9_]{0,63}$`, when an earlier field has the same `property`, or when it has `x-secret` (a site's `_config` is public, so a theme setting is never a secret). A `select` without an `options` object with at least one key is dropped too.

### The document

```json
{
  "values": {
    "tagline": "Welcome to my homepage",
    "counter": true,
    "wonk": "wild"
  },
  "schemaVersion": 1
}
```

`values` holds every setting's value as it was when the document was saved, defaults included, in form order. A static host has no API, so the published file is all the front end has; keeping the defaults in it means a page shows the same thing on a static host as on the server. A default that a theme release changes later reaches a site the next time its settings are saved.

The entity's `valueSchema` says only that a document is `{ "values": { ... } }`. Each save is also checked against the schema built from the theme's form (the table above), with `additionalProperties: false` for `values`.

### Reading and saving

- **Values in effect** are the defaults, then the saved document's `values`, keeping only the form's properties and only values the form's schema accepts, in form order. With no document they are the defaults.
- **Saving** takes an object of submitted values and refuses (`invalid-document`, nothing written) anything that is not an object. A submitted property that is not in the form is refused (`unknown-setting`, nothing written). A `boolean` field turns `true`, `1`, `"1"`, `"true"`, `"yes"` and `"on"` (any case) into `true` and anything else into `false`; a `number` field turns a numeric string into a number. Other values are taken as they are. The next values are the values in effect, then the submitted values over them; a submitted `null` or `""` drops that setting back to its default. The result, in form order, is checked against the form's schema (`invalid-document` on failure, nothing written) and saved with `update`, inside the site write lock.
- A theme without a form has no settings: reading or saving them is not found.

### Routes

| Method | Path | Who | Answer |
| --- | --- | --- | --- |
| `GET` | `/x/api/v1/themes/{themeName}/settings` | anyone | `{ theme, fields, values, saved }`: the kept fields, the values in effect, and whether a document exists |
| `POST` | `/x/api/v1/themes/{themeName}/settings` | a site editor | body `{ values }`; answers like `GET` with what was saved |

`{themeName}` is a theme element name: one in the registry or the site's own theme. Anything else, or a theme without a form, is 404. A refused save is 400 with the refusal as `data.reason`. The settings are as public as the published file, which is why anyone may read them.

- **The front end** (`HAXCMSLitElementTheme`'s `themeSettings`) reads the active theme's values from this route on a live server and from `_config/themes/<element>.json` on a static host, where a theme with no document falls back to its own defaults.
- **The editor** shows the form under Appearance, below the theme picker, for the theme picked there, and saves it with the rest of Appearance.

## Jobs (the `job` entity)

A job is work that takes too long for one request: a site download, a whole-site export, a Waypoint beam, later an AI task ([haxtheweb/issues#3460](https://github.com/haxtheweb/issues/issues/3460)). The route that does the work starts a job and answers with it at once; the client polls the job until it is finished. No sockets.

`job` is a config entity at `system` scope with `keyPattern: machine-name`, one document per job at `jobs/{key}.json`. A job is private to the person who started it, so it never lives in a site folder.

### The record

```json
{
  "kind": "site-download",
  "owner": "btopro",
  "state": "working",
  "steps": ["collect", "zip"],
  "step": "zip",
  "progress": { "done": 12, "total": 40 },
  "input": { "siteName": "ist256" },
  "result": null,
  "error": null,
  "cancelRequested": false,
  "timeLimitSeconds": 1800,
  "createdAt": "2026-12-08T22:00:00.000Z",
  "startedAt": "2026-12-08T22:00:00.000Z",
  "heartbeatAt": "2026-12-08T22:00:41.000Z",
  "finishedAt": null
}
```

- **Id.** `job-` and 20 lowercase hex characters, made from random bytes when the job starts. A request for anything else is answered as not found.
- **Kind.** What the job does. A backend registers each kind with its named `steps`, its `timeLimitSeconds` (default 1800) and the code that runs it. Starting a kind that is not registered is refused (`unknown-kind`), and so is a start with no owner (`owner-required`).
- **State.** `queued`, `working`, `done`, `failed` or `cancelled`. The last three are finished: `finishedAt` is set and the job never changes again.
- **Steps, not spinners.** The runner reports each step by name (`step`, which must be one of the kind's `steps`, otherwise `unknown-step`) with optional `progress` (`done` of `total`, `total` null when unknown). Every report writes `heartbeatAt`. That is how a client can say "Building PDF: page 12 of 40".
- **Input and result.** `input` is what the job was started with, so a queued job can run later from its record alone. `result` is what the runner returned (for a download, its URL).
- **Errors are for people.** A runner stops a job with a message meant for the person (a job error); that message is `error`. Any other exception is logged and `error` is `The job stopped because of an error.`, so a path or stack trace never reaches the client.

### Running

- **One slot per job, two per owner.** A job starts `working` when its owner has fewer than 2 working jobs, otherwise `queued`. When a job finishes, that owner's oldest queued job moves to `working` and runs, in the process that finished the first one.
- **Node** runs the job in the server process after answering.
- **PHP under PHP-FPM** answers the start request, calls `fastcgi_finish_request()`, raises its own time limit to the job's, keeps running when the client goes away, and runs the job in the same process. Each running job holds one FPM worker until it finishes, which is why there is a per-owner limit.
- **PHP without FPM** (`fastcgi_finish_request` does not exist, as under mod_php) runs the job inside the start request, still writing every step, and answers when it is finished. The client sees a finished job in the start answer.
- **Cancel.** A queued job is cancelled at once. A working job gets `cancelRequested: true`; its next step report stops it as `cancelled`. Cancelling a finished job is refused (`job-finished`).
- **Stalled.** A working job whose last heartbeat (or start, before its first step) is more than 300 seconds old is failed with `error: "stalled"` the next time it is read: the process running it died or was killed. A queued job never stalls.
- **Time limit.** A step report more than `timeLimitSeconds` after `startedAt` stops the job as failed with `error: "time-limit"`, and so does a read of a working job past its limit.
- **Retention.** Finished jobs are removed 24 hours after `finishedAt`, at the next start or list. A kind whose result is a file removes the file with the record.

### Routes

The routes are the same in both backends ([`system-spec.yaml`](https://github.com/haxtheweb/haxcms-nodejs/blob/main/src/openapi/system-spec.yaml)). Every route needs a signed-in person and only ever shows that person's jobs; another person's job is answered as not found (404), never as forbidden, so a job's existence is not given away.

- `GET /system/api/v1/jobs`: the person's jobs, newest first.
- `GET /system/api/v1/jobs/{jobId}`: one job, read as above (a stalled or late job is failed by this read).
- `POST /system/api/v1/jobs/{jobId}/cancel`: cancel; 409 for a finished job.

Starting a job is not a route of its own: the route that does the work (site download first) starts it. A job as the client sees it is the record without `owner`, `input` and `heartbeatAt`, plus its `id`.

### Kinds

Both backends register the same kinds, with the same steps and result.

| Kind | Started by | Steps | Result |
| --- | --- | --- | --- |
| `site-download` | `POST /system/api/v1/sites/{siteName}/download` with `"job": true` | `collect`, `zip` | `{ link, name }`: the zip and `<site>.zip` |
| `site-export` | `GET /x/api/v1/site/export/{format}?job=true` for `pdf`, `docx` or `epub` | `collect`, `pages`, `convert`, `save` | `{ link, name, format }`: the file and `<site file name>.<format>` |

- **Without the job flag** both routes answer as they always did (the zip link, the file itself), for the CLI, MCP and older front ends.
- **`site-export` reports pages.** `pages` starts at `{ done: 0, total: null }` and then counts each page of the export, `{ done: n, total: pages }`, so a client can say "Building PDF: page 12 of 40". `convert` follows the last page. The export holds the same pages and bytes as the route's direct answer, and anonymous callers are refused (401) before any job starts.
- **Its errors.** An unknown format is `This export format is not supported.`, a missing site `This site could not be found.`, and a conversion that fails `Export conversion failed` (haxcms-nodejs passes a refusal the route itself would have given, such as no PDF renderer, as the message).
- **Files.** Both kinds write to the published directory under an unguessable name, `<site>-<32 hex>.<zip|pdf|docx|epub>`. Only names of that shape are ever turned back into a path, the 15-minute download sweep removes them, and removing the job removes its file.

## Kits carry site config

A Kit (a skeleton, [README, Skeleton API](README.md#skeleton-api)) carries the parts of a site's `_config` that make it what it is: its region records, its templates and its theme settings ([haxtheweb/issues#3465](https://github.com/haxtheweb/issues/issues/3465) Phase 4). They travel in the skeleton's `build.config`, so a Kit stays one JSON document.

```json
"build": {
  "items": [ ... ],
  "config": {
    "regions": [ { "id": "region-footer", "title": "Footer", "order": 0, "metadata": { "region": "footerPrimary", "visibility": "everywhere", "page": null }, "content": "<p>...</p>" } ],
    "templates": [ { "id": "template-intro", "title": "Lesson intro", "order": 0, "metadata": { "templateType": "area" }, "content": "<h2>...</h2>" } ],
    "themeSettings": { "clean-one": { "values": { "tagline": "Welcome" } } }
  }
}
```

### Saving a site as a Kit

- `regions` and `templates` are the site's `site`-scope records, each with its content, in index order. Templates at `user` scope are a person's own and never go into a Kit.
- `themeSettings` holds the document of the site's active theme only, when it has one: `{ "<element>": { "values": { ... } } }`. Settings the site kept for other themes stay behind.
- Anything empty is left out, and a site with nothing to carry gets no `config`.
- Lineage (`_config/lineage.json`) is never part of a Kit: it belongs to the site it describes. Private scopes (`siteData`, `system`, `user`) never are either.

### Making a site from a Kit

`config` is read only from a Kit the backend resolved itself (one it ships or one saved to its Kits), never from the request. After the pages exist and the theme is set, and before the first commit:

- Each region and template record is saved through its `jos.index` entity at `site` scope, so it is checked and its content sanitized exactly as a save through the entity routes would be. A record storage refuses is skipped, and the rest are still saved.
- A region record whose `visibility` is `page` or `pageAndChildren` is skipped when its `page` is not a page of the new site (a Kit choice left it out). An `everywhere` record is always kept.
- At most 500 records of each type are read; the rest are skipped.
- `themeSettings` is applied only for the new site's theme, and only when that theme has a settings form there. The values are saved as a submission over the theme's defaults (Theme settings, above), so a value or setting the form refuses skips the whole document. Entries for other themes are ignored.
- Every skipped record or document adds a warning to the create answer (`data.warnings`), `{ type, id, reason }` with `type` `region`, `template` or `themeSettings`, `id` the record id or theme element, and `reason` the refusal code (`invalid-document`, `page-not-in-site`, `too-many`, `no-form`, `unknown-setting`, ...). The site is still made.

The cases are in `conformance/entities/kits.json`.

### Importing a site zip carries its site config

A site zip (what Download site gives) has the site's public `_config`, so the import brings it back rather than leaving a remixed or restored site without its regions, templates, theme settings and attribution ([haxtheweb/issues#2743](https://github.com/haxtheweb/issues/issues/2743)).

- **Read.** `POST /system/api/v1/site/import/haxcms` with a zip also answers `data.config` and `data.lineage`. Only these files, beside the `site.json` the zip is read from, are read: `_config/entities/regions.json`, `_config/entities/templates.json`, `_config/regions/<id>.html`, `_config/templates/<id>.html` (`<id>` the `jos.index` key pattern), `_config/themes/<element>.json` (`<element>` a machine name) and `_config/lineage.json`. Anything else in `_config`, and every private scope, is never read.
- **`config`** is what saving that site as a Kit would carry (above): its `site`-scope regions and templates and its active theme's settings document. `null` when there is none.
- **`lineage`** is the zip's lineage entries when they keep the lineage rules (Lineage, below), otherwise `null`.
- **Saved.** `POST /system/api/v1/sites` with `build.structure` `import` takes them back as `build.config` and `build.lineage`. The person is making their own site from their own upload, so this is the same as saving each record through its route afterwards, and it goes through the same checks: `build.config` is applied exactly as a Kit's (above, same warnings), and `build.lineage` is saved as a PUT to the lineage route would save it. A lineage that is refused adds `{ "type": "lineage", "id": "lineage", "reason": "invalid-lineage" }` (or `invalid-document`) to `data.warnings`, and the site is still made. For any other structure both are ignored: a Kit's config still comes only from the Kit.

## Lineage (the `lineage` entity)

A site made from a remixed Kit carries its **lineage**: where each version it was built on came from, who made it and under which license ([haxtheweb/issues#2743](https://github.com/haxtheweb/issues/issues/2743); the lineage format is [kit-schema's](https://github.com/haxtheweb/kit-schema/blob/main/SPEC.md#lineage)). Keeping it, and the attribution notice built from it, is core: a remix that lands on a HAXcms without the remix plugin still keeps its attribution.

`lineage` is a config entity at `site` scope with one key, `lineage`, at `{key}.json`: `<site>/_config/lineage.json`. It is public, so it is cloned, exported and published with the site.

```json
{
  "entries": [
    {
      "title": "Intro to the Web",
      "source": "https://course.example.edu/intro-to-the-web/",
      "author": { "name": "Example University", "url": "https://example.edu/" },
      "license": { "id": "CC-BY-SA-4.0", "url": "https://creativecommons.org/licenses/by-sa/4.0/" },
      "modified": false,
      "date": "2026-09-01"
    }
  ]
}
```

- **The document** is `{ "entries": [...] }`, because a config document is an object. `entries` is a kit-schema lineage: 1 to 100 entries, oldest first, the last one the site this one was made from.
- **Checked before it is written.** Beyond the value schema, a save is refused (`invalid-lineage`) unless every address (`source`, `license.url`, any `author.url`, `assembledBy.url`, `generator.url`, `kit.supplier`) is an `http` or `https` URL, `license.id` matches `^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$`, `date` is `YYYY-MM-DD`, the first entry has `modified: false`, and no entry follows one whose license allows no derivatives (an id with an `ND` part, `(^|-)ND(-|$)`, ignoring case).
- **Written on import, and only ever extended.** The Workbench writes it when it makes a site from an offer or a zip that carried a lineage: as `build.lineage` when it creates the site (Importing a site zip carries its site config, above), or later with `PUT /x/api/v1/lineage` (`{ entries }`, a signed-in caller with this site's token). A save must keep every stored entry, unchanged and in order, at the start of the new list; anything else is refused (`lineage-not-extended`, 409), so attribution can be added to but never edited or removed. A zip that already carried a `_config/lineage.json` is extended by the offer's lineage, which repeats it and adds the sender's entry: the Workbench saves the offer's lineage when it extends the zip's, and the zip's otherwise. Clone, export and static builds copy it with the rest of `_config/`.
- **Remixing is refused** (`license-forbids-remix`) when the offered lineage's last license allows no derivatives, before the payload is taken.
- **ShareAlike** is communicated, not enforced: a lineage is ShareAlike when any entry's license id has an `SA` part (`(^|-)SA(-|$)`, ignoring case). The Workbench says so when asking the person, and again when they change the site's license or publish it.
- **Read** at `GET /x/api/v1/lineage`, open to anyone like the site's other public config: `{ entries }`, with `entries: []` when the site has no lineage.

### Attribution is opt in

Attribution is a site setting, **off by default**: `metadata.site.settings.attribution` in `site.json`, `true` when on. Most sites never remix or get remixed, so a site with it off costs nothing: no page ever asks for its lineage.

- **Turned on** in the site's license settings: `author.attribution` in the SEO settings save (`PATCH /x/api/v1/site/seo`), or `setAttribution` (`attribution: true | false`) in `PATCH /x/api/v1/site/details`. It is an author setting, so a platform that turns author settings off (`authorManifest: false`) refuses it.
- **On by itself when a lineage is saved.** A lineage exists only because its source opted in, so `PUT /x/api/v1/lineage` and `build.lineage` at import turn the setting on.
- **Enforced while the site holds a lineage.** It stays on: the SEO settings save keeps it on whatever is sent, and `setAttribution` with `false` is refused (409). Credit that came with a remix can't be switched off.
- **Only an opted-in site is asked.** On a live server `site-region` reads the lineage only when the site's setting is on, and never on a page that already carries a stamped notice. Kits leave the lineage behind; a download or a remix offer carries one only when the site has one, which means it opted in.

### The attribution notice

Every drawn page of a site with a lineage carries this notice, built only from the stored entries, with every text and attribute escaped (`&`, `<`, `>`, `"`):

```html
<aside class="haxcms-attribution" data-haxcms-attribution aria-label="Attribution"><p>This site is a remix of:</p><ul><li><a href="SOURCE">TITLE</a> by AUTHOR, <a href="LICENSE_URL" rel="license">LICENSE_ID</a>, changed</li></ul></aside>
```

- One `<li>` per entry, oldest first. `AUTHOR` is `<a href="AUTHOR_URL">AUTHOR_NAME</a>` when the author has a `url`, otherwise the name. `, changed` is there only when the entry's `modified` is true.
- It is **stamped, not a region record**, so it cannot be deleted or edited away: as the last child of the drawn theme's `<site-region name="footerPrimary">` (after its records), or, when the theme draws no `footerPrimary`, just before `</body>`.
- Live servers do not stamp regions; there `site-region` reads `GET /x/api/v1/lineage` (a static host: `_config/lineage.json`) and adds the same markup, only when the site has attribution turned on (Attribution is opt in, above) and the page has no `[data-haxcms-attribution]` element yet, so a site that never opted in is never asked and a stamped page never shows it twice. Static builds (both backends' static pages and `site:build-static` in create) stamp it into the files. The site status page shows it too.

## Redirects (the `redirects` entity)

When a page's address changes, its old address should keep working ([haxtheweb/issues#3580](https://github.com/haxtheweb/issues/issues/3580)). `redirects` is a config entity at `site` scope with one key, `redirects`, at `settings/{key}.json`: `<site>/_config/settings/redirects.json`. It is public, so it is cloned, exported and published with the site, and it is not in `site.json`, which every visitor loads.

```json
{
  "redirects": [
    { "from": "old/lesson-one", "item": "item-1", "source": "auto" },
    { "from": "node/42", "item": "item-2", "source": "import" },
    { "from": "apply", "url": "https://example.org/apply", "source": "manual" }
  ]
}
```

- **A list, oldest first**, not an object keyed by path: a page's address can be a whole number (`2024`), which a config document's keys can't be (above).
- **An entry** has `from`, one target (`item`, a page's id, or `url`) and `source`: `auto` (a page moved), `import` (an importer knew the old address) or `manual` (someone set it). It says nothing about who or when. An `auto` entry always leads to a page.
- **To the page, not its address.** An entry names the page's id, so renaming A to B to C never makes a chain and the redirect survives later moves.
- **`from` is a path** as page slugs are stored: no outer slashes, case as given, 1 to 512 characters. Refused: an empty, `.` or `..` segment (so a leading `//` too), `\`, control characters, `?`, `#`, `<`, `>`, `"`, a segment `x` (the site API), and a first segment that is `files` or starts with `.` or `_`. Each `from` is there once.
- **`url`** is `http` or `https` with a plain host, no sign-in part, and no spaces, quotes, angle brackets or backslashes. It is only ever stored by someone who can edit the site, never built from a request.
- **Checked before it is written** (`invalid-redirects`). A file edited by hand still loads, without the entries that break a rule.

**Looking a path up.** The requested path is percent-decoded once and held to the rules above. Then, in order: a page has that address (published or not), so there is no redirect; no entry has it, so there is none; a `url` entry leads there; an `item` entry leads to the page's address now. A page that is unpublished, gone or has no address gives the same answer as no redirect, so a redirect never says that an unpublished page exists.

**Bringing old addresses in.** A page of an import can name the addresses it had where it came from, in `oldAddresses`: paths from the root of the old site, the one visitors used most first, percent-decoded. The list is read when the site is made and is not kept on the page. Each address becomes an `import` entry that leads to the new page, unless:

- it breaks a rule for `from` above (outer slashes are dropped first), so an old home page needs none;
- a page of the new site has that address, its own page included;
- an earlier entry has it;
- the page came in unpublished, so visitors never had its address.

Every page's first address is taken before any page's second one, and what does not fit in 1000 entries or a config document is left out. A list that can't be stored never stops the site from being made. This is not a move, so a private site keeps them too: they were public where they came from. The cases are in `conformance/entities/redirects-import.json`.

**Recording a move.** Given every page's address and published state before and after a change, each page that was published before and has another address now leaves an `auto` entry for its old one, in the order the pages are in.

- A new `auto` entry replaces an older `auto` or `import` one for the same path, and goes to the end. A `manual` one is never replaced.
- An `auto` or `import` entry that leads a page to the address it now has is dropped.
- A page that is new, deleted, or was not published leaves nothing.
- At most 1000 entries, and no more than fit in a config document. The oldest `auto` entries go first. `manual` and `import` entries are never dropped to make room, so with 1000 of those a move records nothing.

**When nothing is recorded.** A private site records no moves, and neither does a site whose `recordRedirects` [setting](#site-settings-the-site-settings-entity) is `false`. A site without the setting records. Redirects it already has still answer.

**Adding one by hand.** Given the site's pages, its redirects and an entry with `from` and one target, the entry is stored as `manual`, at the end. Outer slashes of `from` are dropped first. Each refusal has its own code, checked in this order:

| Code | Why |
| --- | --- |
| `invalid-redirects` | `from`, the page id or the address breaks a rule above |
| `unknown-page` | `item` is not a page of this site |
| `page-has-address` | a page has that address now, so the redirect would never be used |
| `redirect-exists` | the address has a redirect already |
| `redirect-loop` | `url` is an address on the site's own `domain` that leads back to `from`, on its own or through other redirects |
| `too-many-redirects` | there is no room once every `auto` entry has gone |

**Taking them away.** One redirect by its `from`, whatever its source, or every `auto` one at once.

The site API: `GET /x/api/v1/redirects` answers `{ "redirects": [...], "recording": true }`; `POST` adds one; `DELETE` with `?from=` takes one away and with `?source=auto` takes the automatic ones. Every change answers the list as it is then.

The cases are in `conformance/entities/redirects.json`. Answering a request and static output are not specified yet.

## Publishing (the `publishing` entity)

A site's **publishing settings** are its Waypoint wiring ([haxtheweb/issues#3483](https://github.com/haxtheweb/issues/issues/3483), [#3422](https://github.com/haxtheweb/issues/issues/3422)): which Waypoints it is set up with, whether each is locked by the install or optional, whether an optional one is on, and what each last reported. Waypoints are named as [waypoint-schema](https://github.com/haxtheweb/waypoint-schema/blob/main/SPEC.md) names them, `<supplier machineName>#<id>`. A git remote or GitHub Pages is a Waypoint like any other, so there is no separate git record.

`publishing` is a config entity whose storage is at `siteData` scope with one key, `publishing`, at `{key}.json`: `<systemConfig>/siteData/<siteUuid>/publishing.json`. It is private: never in the site folder, `site.json` or the site's public `_config`, so it is never cloned, exported, published or served as a file.

```json
{
  "waypoints": [
    {
      "waypoint": "sites.example.edu#oer",
      "mode": "locked",
      "setBy": "install",
      "on": true,
      "status": "live",
      "address": "https://my-course.sites.example.edu/",
      "job": "job-1",
      "updated": "2026-12-19T15:00:00Z"
    },
    {
      "waypoint": "github#pages",
      "mode": "optional",
      "setBy": "kit",
      "on": false,
      "status": null,
      "address": null,
      "job": null,
      "updated": null
    }
  ],
  "canonical": "sites.example.edu#oer"
}
```

- **No credentials, no labels.** Sign-ins stay with each Waypoint supplier (one sign-in per supplier), so nothing here is a token. A Waypoint's name, icon, destination and access label are not stored: they come from the supplier when shown, so they can't go stale. Fields outside the schema are refused (`invalid-document`).
- **Checked before it is written.** Beyond the value schema, a save is refused (`invalid-publishing`) unless every `waypoint` is a waypoint-schema supplier `machineName`, `#` and a Waypoint `id` (`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?#[a-z0-9][a-z0-9-]{0,62}$`) and is listed once, a `locked` Waypoint is `on` and set by `install` or `kit` (never `site`), every `address` is a plain `http` or `https` URL with no user name or password, every `job` is a waypoint-schema job id (`^[A-Za-z0-9_-]{1,128}$`), every `updated` is an RFC 3339 date-time that names a real day, and `canonical`, when set, names a listed Waypoint that is on. Up to 32 Waypoints.
- **Stored whole.** Both backends store every field, `null` where a caller left a reported field out, in the order shown, so the two write the same bytes.
- **Locked is the install's.** The site API (`PUT /x/api/v1/publishing`, a signed-in caller with this site's token) can add, remove and turn optional Waypoints on and off and record what any Waypoint reported (`status`, `address`, `job`, `updated`). It can't add, change (`waypoint`, `mode`, `setBy`, `on`) or remove a locked Waypoint, or lock one: that's `waypoint-locked`, 409. Locked Waypoints are written by the install side (HAXiam, a Waypoint supplier) with `setLocked`, which replaces the locked list and keeps the optional Waypoints and every reported field; an optional Waypoint the install now locks becomes locked.
- **Reported fields** are what the Workbench last heard from the supplier: `status` is waypoint-schema's site status (`reserved`, `stored`, `live`, `private`, `taken-down`), `address` the job result URL, `job` the last job id. They are shown, not acted on. Once the supplier's site endpoint has been read, its status wins over what a job reported, because a site can change there without a job. A launch that syndicates keeps the host's own address (`result.url`); the others come from the supplier when shown.
- **`canonical` is the site owner's choice** of main Waypoint, by default the first public one they launch to. The Workbench turns it into the canonical address it sets in the site before sending, as waypoint-schema asks.
- **What the install locks for every new site** is the `lockedWaypoints` [system setting](#the-system-settings-stores-config-keys-and-secret-config), a list of names. `createSite` locks them with `setBy: install` once the site is made. A name that breaks the rules is left out and reported in the answer's `data.warnings` as `{ "type": "waypoint", "id": "<name>", "reason": "invalid-name" }`; the others are still locked. No setting, no record.
- **Read** at `GET /x/api/v1/publishing` (signed in, this site's token): the stored document, or `{ "waypoints": [], "canonical": null }`.

The Workbench's "Where it goes" step writes it after a site is made, and Site settings reads and writes it later. Listing which Waypoints an install offers, and running beam and broadcast jobs, stay with the install and the supplier.

## Saving one page

A page is more than its record: changing its title, parent or place also changes addresses, the order of other pages and the pages below it. So pages are saved through the page operations each backend already has, never written as a record ([haxtheweb/issues#3483](https://github.com/haxtheweb/issues/issues/3483)). `PATCH /x/api/v1/items/{idOrSlug}` takes one operation, or `{ "item": { "<name>": <value> } }` with any of the page's values, which `src/lib/itemSave.js` (haxcms-nodejs) and `lib/ItemSave.php` (haxcms-php) turn into operations.

| Value | Operation | Accepts |
| --- | --- | --- |
| `title` | `setTitle` | text, never blank |
| `slug` | `setSlug` | an address no other page has; the page then keeps it |
| `overridePathauto` | `setOverridePathauto` | true or false |
| `description`, `icon` | `setDescription`, `setIcon` | text, or `null` or empty to remove it |
| `image` | `setImage` | a file path or web address, or `null` or empty to remove it |
| `tags`, `relatedItems` | `setTags`, `setRelatedItems` | text or a list of text, or `null` or empty to remove them |
| `published`, `hideInMenu`, `locked` | `setPublished`, `setHideInMenu`, `setLocked` | true or false |
| `parent`, `order` | `setParent` | the id of a page, or `null` for the top; the place among its siblings, counted from 0 |

- **All or nothing.** Every value is checked before anything changes. A refusal names the value in `data.field`.
- **One save.** The operations run in order in memory (unlock, move, address setting, title, address, the rest, lock), and the page is written once, as one version in its history and one page save for plugins.
- **What is already so is not a change.** Sending a page back as it was read writes nothing, and never moves it or gives it a new address.
- **Moves are checked.** The parent must be a page in the site, never the page itself or one below it, and the outline's depth limit holds. No `order` with a new parent means last.
- **Locks.** A locked page can move. Anything else is refused (423, `locked`) unless the same save unlocks it.
- **Platform features** apply as they do to the operations: `outlineDesigner` to every change, `pageBreak` to the page's details.

The page's content is saved by the content routes, and the whole outline by `saveOutline`; neither goes through this.

## Site settings (the `site-settings` entity)

What a site says about itself in `site.json` ([haxtheweb/issues#3483](https://github.com/haxtheweb/issues/issues/3483)). Every door that writes these values (the settings screens, in-place edits, and the API) uses one set of rules, in `src/lib/siteSettings.js` (haxcms-nodejs) and `lib/HAXCMSSiteSettings.php` (haxcms-php). Nothing moves: each setting has a name and stays at the key it has always had.

| Settings | In `site.json` | Rule |
| --- | --- | --- |
| `title` | `title` | plain text, never blank |
| `description` | `description` | plain text |
| `license` | `license` | a code on the license list; other spellings (`CC-BY`) are stored as the code |
| `authorName`, `authorPhone`, `authorLocation` | `metadata.author` `name`, `phone`, `location` | plain text |
| `authorEmail` | `metadata.author.email` | an email address |
| `authorImage` | `metadata.author.image` | a file path or web address |
| `authorWebsite`, `authorWebsite2`, `authorSocialLink`, `authorSocialLink2` | `metadata.author` `website`, `website2`, `socialLink`, `socialLink2` | a web address |
| `logo` | `metadata.site.logo` | a file in the site or a web address, never a path that leaves the site |
| `domain` | `metadata.site.domain` | a web address |
| `sameAs`, `keywords`, `mcp` | `metadata.site` | a list, cleaned as it is stored |
| `homePageId` | `metadata.site.homePageId` | the id of a page in the site |
| `lang`, `gaID` | `metadata.site.settings` | text |
| `private`, `canonical`, `pathauto`, `publishPagesOn`, `recordRedirects`, `sw`, `forceUpgrade`, `pageCache` | `metadata.site.settings` | true or false |
| `loginLink` | `metadata.site.settings.loginLink` | true or false, off when the site has no value: whether visitors see a "Log in" link, where the site has a backend to log in to. A static copy never shows it |
| `attribution` | `metadata.site.settings.attribution` | true or false; stays on while the site holds a [lineage](#attribution-is-opt-in) |

- **Reading never checks.** `GET /x/api/v1/site/settings` answers every setting as it is stored, whatever an old site holds, and `null` for one the site doesn't have.
- **Saving changes only what is named.** `PATCH /x/api/v1/site/settings` with `{ "settings": { "<name>": <value> } }`. Every value is checked before any is written, so a refused save changes nothing, and keys the rules don't know are kept. `null` or an empty value removes a setting; the title and license can't be removed. A refusal names the setting in `data.setting`.
- **An old value never blocks a save.** A license or email that is sent back unchanged is accepted even when it would be refused as new.
- **A web address that is not allowed** (`javascript:` and other schemes off the allow-list) is refused, not stored as empty.
- **Platform features** apply here as on the screens: settings of a form the site's platform turned off (`authorManifest`, `seoManifest`, `siteManifest`) are refused with 403, and a full settings form keeps the stored values instead.
- **Settings forms** use the same rules, more forgivingly, because they send every field they show: `null` and a blank license leave what is stored, blank text is stored as `""`, on and off may be text, and a home page that is gone is unset.

Theme values are not here: see [theme settings](#theme-settings-the-theme-settings-entity) and the appearance settings. `saveOutline` and page saves are not affected.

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
- `jos-index.json`: save, load, list and delete on a `jos.index` entity; the index bytes; generated ids; sanitized content; rollback of a failed save; links in a scope folder; the `user` scope.
- `routes.json`: the `/x/api/v1/entities/{type}` answers for a `jos.index` type: status codes, bodies, scopes, the address query, refusals and which types are served.
- `regions.json`: which region records a page shows (names, the three visibilities, the parent chain, loops, orphans, order) and moving page-based regions to records.
- `item-save.json`: saving one page by its values: the operations that run, what the pages hold afterwards, and refusals.
- `jobs.json`: starting, running, failing, cancelling and reading jobs; the per-owner limit; stalls, time limits and retention. The cases describe a kind's runner as a script of step reports, so both backends run the same jobs.
- `lineage.json`: the lineage document checks, remix refusal, ShareAlike, and the attribution notice markup (exact bytes).
- `redirects.json`: the redirects document checks, which paths are addresses, where a path leads, and what a move records.
- `publishing.json`: where a site's publishing settings are stored, the document checks, and what the site API and the install side may each change (locked Waypoints), and what a new site gets from the install.
- `site-settings.json`: reading, saving and refusing site settings through the API and through a settings form.
- `theme-settings.json`: which fields a theme settings form keeps and the value schema built from them, values in effect, saving (merge, defaults, coercion, refusals, exact bytes) and where a theme's form file may be.
- `kits.json`: what saving a site as a Kit collects into `build.config`, and what making a site from a Kit writes and skips.
- `query.json`: the shared query (filters, list fields, sort, paging, field selection and refusals), run against plain records in each backend's query function and through `jos.index` and `item` lists.

A backend runs every case. One it cannot pass yet runs as a known bug (skipped, with the case id), the same convention as the fault-injection tests.
