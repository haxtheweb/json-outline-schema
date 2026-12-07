#!/usr/bin/env node
/**
 * Self-test: every valid example must pass and every file in
 * examples/invalid must fail with the expected messages.
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const {
  buildValidators,
  detectType,
  validateDoc,
  validateContract,
  validateSiteFolder,
  loadContract,
  compileContract,
  compareBoilerplate
} = require('./validate.js')

const root = path.join(__dirname, '..')
const validators = buildValidators()
let failures = 0

const check = (file, expectValid, expectMessages = [], expectWarnings = []) => {
  const doc = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
  const { errors, warnings } = validateDoc(doc, detectType(doc), validators)
  const text = errors.map((e) => e.message).join('\n')
  const warnText = warnings.map((w) => w.message).join('\n')
  const okValid = expectValid ? errors.length === 0 : errors.length > 0
  const missing = expectMessages.filter((m) => !text.includes(m))
    .concat(expectWarnings.filter((m) => !warnText.includes(m)).map((m) => `warning: ${m}`))
  if (!okValid || missing.length) {
    failures++
    console.log(`FAIL ${file}`)
    if (!okValid) console.log(`  expected ${expectValid ? 'valid' : 'invalid'}; errors:\n    ${text.split('\n').join('\n    ')}`)
    for (const m of missing) console.log(`  missing expected error containing "${m}"`)
  } else {
    console.log(`ok   ${file}`)
  }
}

check('example.json', true)
check('examples/minimal.json', true)
check('examples/skeleton.json', true)
check('examples/legacy-values.json', true, [], [
  'top-level parent should be null',
  '"1" should be a boolean',
  '"" should be a boolean',
  '0 should be a boolean',
  'timestamp should be an integer',
  'tags should be an array',
  'relatedItems should be an array',
  'indent/order should be integers',
  'build should be an object'
])
check('examples/invalid/missing-parent.json', false, ['does not match any item id'])
check('examples/invalid/cycle-and-duplicates.json', false, ['duplicate id', 'duplicate slug', 'cycle'])
check('examples/invalid/haxcms-unknown-item-key.json', false, ['"content"', 'novice, expert'])
check('examples/invalid/skeleton-bad-plugin-id.json', false, ['must match pattern'])
check('examples/invalid/haxcms-bad-plugin-values.json', false, ['must match pattern', 'must be object'])
check('examples/invalid/skeleton-bad-choices.json', false, ['must have required property \'options\'', 'duplicate choice id', 'does not match any build.items id', 'is not one of the choice\'s option values', 'placeholder {{choices.unitIntro}} has no matching choice'])

if (fs.readdirSync(path.join(root, 'examples', 'invalid')).length !== 6) {
  failures++
  console.log('FAIL examples/invalid has files without an expectation in scripts/test.js')
}

// ---- site folder contract ----
const expect = (name, condition, detail = '') => {
  if (condition) {
    console.log(`ok   ${name}`)
  } else {
    failures++
    console.log(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`)
  }
}
const messages = (list) => list.map((e) => `${e.path}: ${e.message}`).join('\n')

const contract = loadContract()
const contractErrors = validateContract(contract)
expect('schema/haxcms-site-contract.json follows site-contract.schema.json', contractErrors.length === 0, messages(contractErrors))
expect('contract check catches a duplicate path and an unknown level', (() => {
  const broken = JSON.parse(JSON.stringify(contract))
  broken.entries.push(Object.assign({}, broken.entries[0], { level: 'nowhere' }))
  broken.entries.push({ path: 'uploads/*', kind: 'folder', status: 'optional', owner: 'authored', note: 'a folder entry cannot be a pattern' })
  const text = messages(validateContract(broken))
  return text.includes('duplicate path') && text.includes('unknown level') && text.includes('must match pattern')
})())

const { classify } = compileContract(contract)
const owners = {
  'site.json': 'authored',
  'pages/a/index.html': 'authored',
  'pages/a/index.md': 'generated',
  'pages/a/notes/draft.txt': 'authored',
  'files/photos/cat.jpg': 'authored',
  'files/.htaccess': 'managed',
  'files/.gitkeep': 'scaffold',
  'robots.txt': 'partly-managed',
  build: 'deployment',
  'build/es6/node_modules/x.js': 'deployment',
  'custom/src/custom.js': 'scaffold',
  'custom/src/my-theme.js': 'authored',
  'assets/babel-top.js': 'deployment',
  'assets/logo.svg': 'authored',
  '_config/entities/regions.json': 'authored',
  '_config/regions/footer.html': 'authored'
}
for (const [file, owner] of Object.entries(owners)) {
  const entry = classify(file)
  expect(`contract: ${file} is ${owner}`, !!entry && entry.owner === owner, `got ${entry ? entry.owner : 'no entry'}`)
}
expect('contract: theme/ is retired at any depth', classify('theme/theme.css').status === 'retired' && classify('theme/a/b.css').status === 'retired')
expect('contract: * does not cross a folder', classify('pages/a/b/index.html').path === 'pages/**')
expect('contract: an unknown root file has no entry', classify('notes.txt') === null)
expect('contract: a folder entry never classifies a file', classify('files') === null)
expect('contract: site _config is public', classify('_config/regions/footer.html').public === true && classify('_config/entities/regions.json').public === true)
expect('contract: an entity index is checked as a jos-index', classify('_config/entities/regions.json').rule === 'jos-index' && classify('_config/regions/x.json').rule === undefined)

const exampleSite = path.join(root, 'examples', 'site-folder')
const atContent = validateSiteFolder(exampleSite, { validators })
expect('examples/site-folder reaches the content level', atContent.valid && atContent.reached === 'content', messages(atContent.errors))
const atRunnable = validateSiteFolder(exampleSite, { level: 'runnable', validators })
expect('examples/site-folder is not runnable without the loader files', !atRunnable.valid && ['index.html', 'build.js', 'build-haxcms.js'].every((f) => messages(atRunnable.errors).includes(`${f}: required at the runnable level`)), messages(atRunnable.errors))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jos-site-folder-'))
const copyOfExample = (name, change) => {
  const dir = path.join(scratch, name)
  fs.cpSync(exampleSite, dir, { recursive: true })
  change(dir)
  return dir
}
const editManifest = (dir, change) => {
  const file = path.join(dir, 'site.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  change(doc)
  fs.writeFileSync(file, JSON.stringify(doc))
}
try {
  let r = validateSiteFolder(copyOfExample('missing-page', (dir) => fs.rmSync(path.join(dir, 'pages', 'about', 'index.html'))), { validators })
  expect('site folder: a missing page file fails the content level', !r.valid && r.reached === null && messages(r.errors).includes('page file for item "about" is missing'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('escaping-location', (dir) => editManifest(dir, (doc) => { doc.items[1].location = '../outside/index.html' })), { validators })
  expect('site folder: a location outside the site is refused', !r.valid && messages(r.errors).includes('must be a relative path inside the site'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('bad-manifest', (dir) => editManifest(dir, (doc) => { doc.items[1].parent = 'nobody' })), { validators })
  expect('site folder: site.json errors are reported', !r.valid && messages(r.errors).includes('site.json#/items/1/parent'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('broken-json', (dir) => fs.writeFileSync(path.join(dir, 'site.json'), '{')), { validators })
  expect('site folder: unreadable site.json fails', !r.valid && messages(r.errors).includes('cannot read JSON'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('no-manifest', (dir) => fs.rmSync(path.join(dir, 'site.json'))), { validators })
  expect('site folder: site.json is required', !r.valid && messages(r.errors).includes('site.json: required at the content level'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('no-files-folder', (dir) => fs.rmSync(path.join(dir, 'files'), { recursive: true })), { validators })
  expect('site folder: files/ is required even when empty', !r.valid && r.reached === null && messages(r.errors).includes('files/: folder required at the content level'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('files-is-a-file', (dir) => {
    fs.rmSync(path.join(dir, 'files'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'files'), '')
  }), { validators })
  expect('site folder: a file named files is not the files/ folder', !r.valid && messages(r.errors).includes('files/: folder required'), messages(r.errors))

  r = validateSiteFolder(copyOfExample('empty-files-folder', (dir) => fs.rmSync(path.join(dir, 'files', '.gitkeep'))), { exhaustive: true, validators })
  expect('site folder: an empty files/ folder is enough', r.valid, messages(r.errors))

  const withRetired = copyOfExample('retired', (dir) => {
    fs.mkdirSync(path.join(dir, 'theme'))
    fs.writeFileSync(path.join(dir, 'theme', 'theme.css'), '')
  })
  r = validateSiteFolder(withRetired, { validators })
  expect('site folder: a retired path only warns on an existing site', r.valid && r.retired.includes('theme/theme.css') && messages(r.warnings).includes('replaced by custom/'), messages(r.warnings))
  r = validateSiteFolder(withRetired, { isNew: true, validators })
  expect('site folder: a retired path fails a new site', !r.valid && messages(r.errors).includes('theme/theme.css: retired'), messages(r.errors))

  const withStray = copyOfExample('stray', (dir) => fs.writeFileSync(path.join(dir, 'notes.txt'), ''))
  r = validateSiteFolder(withStray, { validators })
  expect('site folder: an uncovered file is listed, not failed', r.valid && r.unclassified.join() === 'notes.txt')
  r = validateSiteFolder(withStray, { exhaustive: true, validators })
  expect('site folder: an uncovered file fails when exhaustive', !r.valid && messages(r.errors).includes('notes.txt: not covered by any contract entry'), messages(r.errors))

  const ignored = copyOfExample('ignored', (dir) => {
    fs.mkdirSync(path.join(dir, '.git'))
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), '')
    fs.mkdirSync(path.join(dir, 'node_modules'))
    fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), '')
  })
  r = validateSiteFolder(ignored, { exhaustive: true, validators })
  expect('site folder: .git and node_modules are not walked', r.valid, messages(r.errors))

  r = validateSiteFolder(path.join(scratch, 'does-not-exist'), { validators })
  expect('site folder: a missing folder fails', !r.valid && messages(r.errors).includes('not a folder'))

  const withConfig = (name, index, files = {}) => copyOfExample(name, (dir) => {
    fs.mkdirSync(path.join(dir, '_config', 'entities'), { recursive: true })
    fs.writeFileSync(path.join(dir, '_config', 'entities', 'regions.json'), typeof index === 'string' ? index : JSON.stringify(index))
    for (const [file, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, '_config', file)), { recursive: true })
      fs.writeFileSync(path.join(dir, '_config', file), body)
    }
  })
  r = validateSiteFolder(withConfig('config-ok', { items: [{ id: 'footer', location: 'regions/footer.html' }] }, { 'regions/footer.html': '<p>hi</p>' }), { exhaustive: true, validators })
  expect('site folder: a _config entity index whose files exist passes', r.valid, messages(r.errors))
  r = validateSiteFolder(withConfig('config-missing', { items: [{ id: 'footer', location: 'regions/footer.html' }] }), { validators })
  expect('site folder: an entity index item without its file fails', !r.valid && messages(r.errors).includes('_config/regions/footer.html: file for "footer" is missing'), messages(r.errors))
  r = validateSiteFolder(withConfig('config-escape', { items: [{ id: 'footer', location: '../site.json' }] }), { validators })
  expect('site folder: an entity index location outside the scope is refused', !r.valid && messages(r.errors).includes('inside the scope root'), messages(r.errors))
  r = validateSiteFolder(withConfig('config-dup', { items: [{ id: 'a', location: 'regions/a.html' }, { id: 'a', location: 'regions/a.html' }] }, { 'regions/a.html': '' }), { validators })
  expect('site folder: an entity index id listed twice fails', !r.valid && messages(r.errors).includes('listed twice'), messages(r.errors))
  r = validateSiteFolder(withConfig('config-bad-json', '{'), { validators })
  expect('site folder: an unreadable entity index fails', !r.valid && messages(r.errors).includes('_config/entities/regions.json: cannot read JSON'), messages(r.errors))
  r = validateSiteFolder(withConfig('config-no-items', {}), { validators })
  expect('site folder: an entity index needs items', !r.valid && messages(r.errors).includes('needs an "items" list'), messages(r.errors))

  const boilerplate = path.join(scratch, 'boilerplate')
  fs.mkdirSync(path.join(boilerplate, 'theme'), { recursive: true })
  for (const entry of contract.entries) {
    if (entry.boilerplate !== true || entry.path.includes('*') || entry.path === 'README.md') continue
    fs.mkdirSync(path.dirname(path.join(boilerplate, entry.path)), { recursive: true })
    fs.writeFileSync(path.join(boilerplate, entry.path), '')
  }
  fs.writeFileSync(path.join(boilerplate, 'new-file.txt'), '')
  fs.writeFileSync(path.join(boilerplate, 'theme', 'theme.css'), '')
  const drift = compareBoilerplate(boilerplate, contract)
  expect('boilerplate comparison reports missing, extra and retired paths', drift.missing.join() === 'README.md' && drift.extra.join() === 'new-file.txt' && drift.retired.join() === 'theme/theme.css', JSON.stringify(drift))
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}

// ---- entity registry and conformance cases (ENTITIES.md) ----
{
  const Ajv2020 = require('ajv/dist/2020')
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  const validateRegistry = ajv.compile(JSON.parse(fs.readFileSync(path.join(root, 'schema', 'entity-registry.schema.json'), 'utf8')))
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'examples', 'entities.json'), 'utf8'))
  expect('examples/entities.json follows entity-registry.schema.json', validateRegistry(registry), JSON.stringify(validateRegistry.errors))
  const withEntity = (entity) => ({ schema: registry.schema, entities: { x: entity } })
  const config = registry.entities.config
  expect('registry: a config entity needs declared keys', !validateRegistry(withEntity(Object.assign({}, config, { storage: Object.assign({}, config.storage, { keys: undefined }) }))))
  expect('registry: a config location cannot leave its scope', !validateRegistry(withEntity(Object.assign({}, config, { storage: Object.assign({}, config.storage, { location: '../{key}.json' }) }))))
  expect('registry: a config location names {key}', !validateRegistry(withEntity(Object.assign({}, config, { storage: Object.assign({}, config.storage, { location: 'settings/media.json' }) }))))
  expect('registry: a secret entity cannot live in the public site scope', !validateRegistry(withEntity(Object.assign({}, config, { storage: Object.assign({}, config.storage, { scope: 'site', secret: true }) }))))
  const withStorage = (extra, drop = []) => {
    const storage = Object.assign({}, config.storage, extra)
    for (const key of drop) delete storage[key]
    return withEntity(Object.assign({}, config, { storage }))
  }
  expect('registry: a config entity takes keyPattern instead of keys', validateRegistry(withStorage({ keyPattern: 'machine-name' }, ['keys'])), JSON.stringify(validateRegistry.errors))
  expect('registry: keys and keyPattern together are refused', !validateRegistry(withStorage({ keyPattern: 'machine-name' })))
  expect('registry: an unknown keyPattern is refused', !validateRegistry(withStorage({ keyPattern: 'anything' }, ['keys'])))
  expect('registry: {key} only in the last segment', !validateRegistry(withStorage({ location: '{key}/settings.json' })))
  expect('registry: a secret entity cannot list the site scope', !validateRegistry(withStorage({ secret: true, scopes: ['system', 'site'] })))
  expect('registry: a value schema takes the subset keywords', validateRegistry(withStorage({ version: 2, valueSchema: { type: 'object', required: ['a'], additionalProperties: false, properties: { a: { type: ['string', 'null'], minLength: 1, maxLength: 5 }, b: { type: 'array', items: { enum: ['x', 1, true, null] }, minItems: 0, maxItems: 2 }, c: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 1 } } } }, valueSchemas: { alpha: { required: ['b'] } } })), JSON.stringify(validateRegistry.errors))
  for (const keyword of [{ pattern: '^a' }, { oneOf: [] }, { $ref: '#' }, { format: 'uri' }, { type: 'date' }, { type: ['string', 'date'] }, { type: [] }, { properties: { a: { const: 1 } } }]) {
    expect(`registry: a value schema refuses ${JSON.stringify(keyword)}`, !validateRegistry(withStorage({ valueSchema: keyword })))
  }
  expect('registry: storage.version is a whole number from 1', !validateRegistry(withStorage({ version: 0 })) && !validateRegistry(withStorage({ version: 1.5 })) && validateRegistry(withStorage({ version: 1 })))
  expect('registry: a config location has no dot segment', !validateRegistry(withStorage({ location: '.hidden/{key}.json' })) && !validateRegistry(withStorage({ location: 'settings/.{key}.json' })))
  expect('registry: a config location stays out of entities/', !validateRegistry(withStorage({ location: 'entities/{key}.json' })))
  expect('registry: a system config location stays out of siteData/ and user/', !validateRegistry(withStorage({ location: 'siteData/{key}.json' })) && !validateRegistry(withStorage({ location: 'user/{key}.json' })))
  expect('registry: a user config location stays out of files/', !validateRegistry(withStorage({ scope: 'user', location: 'files/{key}.json' })) && validateRegistry(withStorage({ scope: 'user', location: 'settings/{key}.json' })))
  expect('registry: a reserved folder counts for every scope the entity lists', !validateRegistry(withStorage({ scope: 'siteData', scopes: ['siteData', 'system'], location: 'user/{key}.json' })) && validateRegistry(withStorage({ scope: 'siteData', location: 'user/{key}.json' })))
  const secretEntity = (entity) => withEntity(Object.assign({}, config, entity, { storage: Object.assign({}, config.storage, { secret: true }) }))
  expect('registry: a secret entity is internal and has no endpoints', !validateRegistry(secretEntity({})) && !validateRegistry(secretEntity({ auth: 'internal' })) && validateRegistry(secretEntity({ auth: 'internal', endpoints: undefined })))
  for (const [type, entity] of Object.entries(registry.entities)) {
    const s = entity.storage
    if (s.scopes) expect(`registry: ${type} storage.scopes includes storage.scope`, s.scopes.includes(s.scope))
  }
  expect('registry: an unknown scope is refused', !validateRegistry(withEntity(Object.assign({}, config, { scope: 'everywhere' }))))

  const caseDir = path.join(root, 'conformance', 'entities')
  const ids = new Set()
  for (const name of fs.readdirSync(caseDir).sort()) {
    const doc = JSON.parse(fs.readFileSync(path.join(caseDir, name), 'utf8'))
    const okShape = typeof doc.title === 'string' && Array.isArray(doc.cases) && doc.cases.length > 0 &&
      doc.cases.every((c) => /^[A-Z]+-\d{2}$/.test(c.id) && typeof c.title === 'string' && (c.expect || Array.isArray(c.steps)))
    expect(`conformance/entities/${name} has titled cases with ids`, okShape)
    for (const c of doc.cases || []) {
      expect(`conformance id ${c.id} is unique`, !ids.has(c.id))
      ids.add(c.id)
    }
    if (doc.definition) expect(`conformance/entities/${name} definition follows the registry schema`, validateRegistry(withEntity(doc.definition)), JSON.stringify(validateRegistry.errors))
    if (doc.patternDefinition) expect(`conformance/entities/${name} patternDefinition follows the registry schema`, validateRegistry(withEntity(doc.patternDefinition)), JSON.stringify(validateRegistry.errors))
  }
}

process.exitCode = failures ? 1 : 0
