import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { resolveAutoqsarHome } from './bootstrap.js'
import { redact } from './research-store.js'
import { privateFreeKnowledge, privateFreeCatalog, privateFreeKnowledgeState } from './knowledge-privacy.js'

const stores = new Map()
const clone = value => structuredClone(value)
const timestamp = () => new Date().toISOString()
const USER_ID = /^knowledge_[a-f0-9]{32}$/
const BUILTIN_ID = /^[a-z0-9][a-z0-9_-]{0,119}$/
const KINDS = ['knowledge', 'recipe']
const TEXT_FIELDS = ['title', 'summary']
const OPTIONAL_TEXT_FIELDS = ['body']
const LIST_FIELDS = ['whenToUse', 'limitations']
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)

function problem(message, status = 400) { return Object.assign(new Error(message), { status }) }
function text(value, label, { max = 24_000, required = false } = {}) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw problem(`${label} must be ${required ? 'non-empty ' : ''}text of at most ${max} characters.`)
  return redact(value.trim())
}
function strings(value, label, maxItems = 40) {
  if (!Array.isArray(value) || value.length > maxItems) throw problem(`${label} must be a list of at most ${maxItems} text entries.`)
  return value.map(entry => text(entry, label, { max: 4_000, required: true }))
}
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problem(`${label} must be an object.`)
  return value
}
function atomicWrite(file, state) {
  const temporary = `${file}.${randomUUID()}.tmp`
  let fd
  try {
    fd = fs.openSync(temporary, 'wx', 0o600)
    fs.writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd); fd = undefined
    fs.renameSync(temporary, file)
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd)
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

/** One manually maintained library per application home, shared across projects. */
export class KnowledgeStore {
  constructor({ home = resolveAutoqsarHome(), researchStore, catalog, retired } = {}) {
    this.home = path.resolve(home)
    this.directory = path.join(this.home, 'autoqsar')
    this.file = path.join(this.directory, 'knowledge.json')
    this.builtin = clone(catalog ?? JSON.parse(fs.readFileSync(new URL('./knowledge/catalog.json', import.meta.url), 'utf8')))
    if (!Array.isArray(this.builtin.items)) throw problem('Invalid built-in knowledge catalog.')
    this.builtin = privateFreeCatalog(this.builtin)
    // Retired package entries are lookup-only. A caller-supplied catalog is
    // isolated from the shipped legacy package unless explicitly requested.
    const legacy = retired ?? (catalog === undefined ? JSON.parse(fs.readFileSync(new URL('./knowledge/retired-candidates.json', import.meta.url), 'utf8')) : [])
    if (!Array.isArray(legacy)) throw problem('Invalid retired knowledge catalog.')
    const retiredIds = new Set()
    this.retired = legacy.map(item => {
      if (!BUILTIN_ID.test(item?.id) || retiredIds.has(item.id) || typeof item.title !== 'string' || typeof item.summary !== 'string') throw problem('Invalid or duplicate retired knowledge item.')
      retiredIds.add(item.id)
      return privateFreeKnowledge(item)
    })
    // Active entries win if a later package restores an ID. This combined
    // lookup is never returned by catalog/search and does not create overlays.
    this.packaged = new Map([...this.retired, ...this.builtin.items].map(item => [item.id, item]))
    this.migrationCatalog = { ...this.builtin, items: [...this.packaged.values()] }
  }

  _state() {
    if (!fs.existsSync(this.file)) return { schemaVersion: 1, items: [], revisions: [] }
    let state
    try { state = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { throw problem('Knowledge storage cannot be read; restore valid JSON before continuing.') }
    if (state?.schemaVersion !== 1 || !Array.isArray(state.items) || !Array.isArray(state.revisions)) throw problem('Unsupported knowledge storage schema.')
    const ids = new Set()
    const builtinIds = new Set()
    for (const item of state.items) {
      const builtin = item?.origin === 'builtin'
      if (!(builtin ? BUILTIN_ID : USER_ID).test(item?.id) || ids.has(item.id) || !Number.isSafeInteger(item.revision) || item.revision < 1 || typeof item.archived !== 'boolean' || !KINDS.includes(item.kind)) throw problem('Invalid or duplicate stored knowledge item.')
      ids.add(item.id)
      if (builtin) builtinIds.add(item.id)
    }
    const versions = new Set()
    for (const item of state.revisions) {
      const key = `${item?.id}:${item?.revision}`
      if (!ids.has(item?.id) || !Number.isSafeInteger(item.revision) || item.revision < (builtinIds.has(item.id) ? 0 : 1) || versions.has(key)) throw problem('Invalid stored knowledge revision.')
      versions.add(key)
    }
    for (const item of state.items) if (!versions.has(`${item.id}:${item.revision}`)) throw problem('Knowledge current revision is missing from history.')
    for (const id of builtinIds) {
      const baseline = state.revisions.find(item => item.id === id && item.revision === 0)
      if (!baseline || baseline.origin !== 'builtin' || baseline.packId !== state.items.find(item => item.id === id).packId) throw problem('The original built-in knowledge snapshot is missing or inconsistent.')
    }
    if (state.builtinBases !== undefined) {
      if (!Array.isArray(state.builtinBases)) throw problem('Invalid built-in knowledge upgrade baseline.')
      const baselines = new Set()
      for (const item of state.builtinBases) {
        if (!builtinIds.has(item?.id) || baselines.has(item.id) || typeof item.title !== 'string' || typeof item.summary !== 'string' || !KINDS.includes(item.kind)) throw problem('Invalid or duplicate built-in knowledge upgrade baseline.')
        baselines.add(item.id)
      }
      if (baselines.size !== builtinIds.size) throw problem('A stored built-in knowledge upgrade baseline is missing.')
    } else if (state.builtinContentVersion !== undefined && builtinIds.size) {
      throw problem('The stored built-in knowledge upgrade baselines are missing.')
    }
    return state
  }

  _mutate(callback) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const lock = path.join(this.directory, '.knowledge-write-lock')
    let fd
    try { fd = fs.openSync(lock, 'wx', 0o600) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      // Only one process may reclaim a dead owner's lock. Re-read the owner
      // after taking the guard: another reclaimer may already have a live lock.
      const recoveryLock = `${lock}.recovery`
      let guard
      try { guard = fs.openSync(recoveryLock, 'wx', 0o600) } catch (recoveryError) {
        if (recoveryError.code !== 'EEXIST') throw recoveryError
        throw problem('Knowledge lock recovery is busy or was interrupted; retry or inspect the recovery lock.', 409)
      }
      try {
        fs.writeFileSync(guard, String(process.pid))
        let owner
        try { owner = Number(fs.readFileSync(lock, 'utf8')) } catch (readError) { if (readError.code !== 'ENOENT') throw readError }
        if (owner !== undefined) {
          if (!Number.isSafeInteger(owner) || owner <= 0) throw problem('Knowledge storage has an invalid lock; inspect it before retrying.', 409)
          try { process.kill(owner, 0); throw problem('Knowledge storage is busy; retry the operation.', 409) } catch (probe) { if (probe.code !== 'ESRCH') throw probe }
          fs.unlinkSync(lock)
        }
        try { fd = fs.openSync(lock, 'wx', 0o600) } catch (openError) {
          if (openError.code !== 'EEXIST') throw openError
          throw problem('Knowledge storage is busy; retry the operation.', 409)
        }
      } finally { fs.closeSync(guard); fs.unlinkSync(recoveryLock) }
    }
    try {
      fs.writeFileSync(fd, String(process.pid))
      const state = privateFreeKnowledgeState(this._state(), this.migrationCatalog)
      const result = callback(state)
      Object.assign(state, privateFreeKnowledgeState(state, this.migrationCatalog))
      atomicWrite(this.file, state)
      return this._public(result, false)
    } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
  }

  _baseline(item) {
    return { ...clone(item), origin: 'builtin', packId: this.builtin.packId, kind: item.kind ?? 'knowledge', revision: 0, archived: false, source: 'builtin-package' }
  }

  _public(item, builtin = false) {
    const result = privateFreeKnowledge(item)
    result.origin = builtin || item.origin === 'builtin' ? 'builtin' : 'user'
    if (builtin && this.builtin.packId) result.packId = this.builtin.packId
    result.readOnly = false
    result.kind = result.kind ?? 'knowledge'
    result.revision = builtin ? 0 : result.revision
    result.archived = builtin ? false : result.archived
    result.modified = result.origin === 'builtin' && result.revision > 0
    for (const key of [...TEXT_FIELDS, ...LIST_FIELDS]) {
      if (result[key] === undefined) result[key] = LIST_FIELDS.includes(key) ? [] : ''
      if (result[`${key}_en`] === undefined) result[`${key}_en`] = clone(result[key])
    }
    for (const key of OPTIONAL_TEXT_FIELDS) {
      if (result[key] !== undefined && result[`${key}_en`] === undefined) result[`${key}_en`] = clone(result[key])
    }
    if (result.recipe) for (const key of ['steps', 'inputs', 'outputs', 'purpose']) {
      if (result.recipe[key] !== undefined && result.recipe[`${key}_en`] === undefined) result.recipe[`${key}_en`] = clone(result.recipe[key])
    }
    return result
  }

  catalog({ includeArchived = false, query = '', kind, collection = 'all' } = {}) {
    this._ensurePrivacy()
    if (typeof includeArchived !== 'boolean') throw problem('includeArchived must be a boolean.')
    if (kind !== undefined && !KINDS.includes(kind)) throw problem('Unknown knowledge kind.')
    if (!['all', 'model-candidates'].includes(collection)) throw problem('Unknown knowledge collection.')
    const terms = text(query, 'query', { max: 2_000 }).toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const merged = new Map(this.builtin.items.map(item => [item.id, this._public(item, true)]))
    for (const item of this._state().items) merged.set(item.id, this._public(item))
    const items = [...merged.values()].filter(item => {
      if ((!includeArchived && item.archived) || (kind && item.kind !== kind)) return false
      if (collection === 'model-candidates' && !(item.tags ?? []).includes('model-candidate')) return false
      const searchable = JSON.stringify({ title: item.title, title_en: item.title_en, summary: item.summary, summary_en: item.summary_en, body: item.body, body_en: item.body_en, tags: item.tags, whenToUse: item.whenToUse, whenToUse_en: item.whenToUse_en, limitations: item.limitations, limitations_en: item.limitations_en, recipe: item.recipe }).toLocaleLowerCase()
      return terms.every(term => searchable.includes(term))
    })
    return { ...clone(this.builtin), items }
  }

  search({ query = '', kind, collection = 'all', limit = 20 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw problem('Search limit must be 1–100.')
    return this.catalog({ query, kind, collection }).items.slice(0, limit)
  }

  read(id, { revision } = {}) {
    this._ensurePrivacy()
    const state = this._state()
    if (state.items.some(item => item.id === id)) {
      const item = (revision === undefined ? state.items : state.revisions).find(item => item.id === id && (revision === undefined || item.revision === revision))
      if (!item) throw problem('Knowledge item or revision was not found.', 404)
      return this._public(item)
    }
    const builtin = this.packaged.get(id)
    if (builtin) {
      if (revision !== undefined && revision !== 0) throw problem('Built-in knowledge has no local revision history.', 404)
      return this._public(builtin, true)
    }
    throw problem('Knowledge item or revision was not found.', 404)
  }

  history(id) {
    this._ensurePrivacy()
    const state = this._state()
    if (!state.items.some(item => item.id === id)) {
      const builtin = this.packaged.get(id)
      if (builtin) return [this._public(builtin, true)]
      throw problem('Knowledge item was not found.', 404)
    }
    return state.revisions.filter(item => item.id === id).map(item => this._public(item, false))
  }

  _ensurePrivacy() {
    const state = this._state()
    if (canonical(state) !== canonical(privateFreeKnowledgeState(state, this.migrationCatalog)) && fs.existsSync(this.file)) {
      this._mutate(() => ({}))
    }
  }

  _content(input, previous) {
    const merged = { ...previous, ...input }
    const kind = merged.kind ?? 'knowledge'
    if (!KINDS.includes(kind)) throw problem('Unknown knowledge kind.')
    // Only already stored/package metadata is inherited; input cannot invent
    // evidence levels, validation claims, pack identity or authorship.
    const result = { ...clone(previous ?? {}), kind }
    for (const key of TEXT_FIELDS) {
      result[key] = text(merged[key], key, { max: key === 'title' ? 300 : 24_000, required: true })
      const changed = Object.hasOwn(input, key) && input[key] !== previous?.[key]
      const english = Object.hasOwn(input, `${key}_en`) ? input[`${key}_en`] : changed ? undefined : previous?.[`${key}_en`]
      delete result[`${key}_en`]
      if (english !== undefined) result[`${key}_en`] = text(english, `${key}_en`, { max: key === 'title' ? 300 : 24_000, required: true })
    }
    // Article text is optional. An explicit empty string clears that language;
    // changing the base text without an English replacement drops stale English.
    for (const key of OPTIONAL_TEXT_FIELDS) {
      if (merged[key] !== undefined) result[key] = text(merged[key], key, { max: 48_000 })
      else delete result[key]
      const changed = Object.hasOwn(input, key) && input[key] !== previous?.[key]
      const english = Object.hasOwn(input, `${key}_en`) ? input[`${key}_en`] : changed ? undefined : previous?.[`${key}_en`]
      delete result[`${key}_en`]
      if (english !== undefined) result[`${key}_en`] = text(english, `${key}_en`, { max: 48_000 })
    }
    for (const key of LIST_FIELDS) {
      result[key] = strings(merged[key] ?? [], key)
      const changed = Object.hasOwn(input, key) && canonical(input[key]) !== canonical(previous?.[key])
      const english = Object.hasOwn(input, `${key}_en`) ? input[`${key}_en`] : changed ? undefined : previous?.[`${key}_en`]
      delete result[`${key}_en`]
      if (english !== undefined) result[`${key}_en`] = strings(english, `${key}_en`)
    }
    result.tags = [...new Set(strings(merged.tags ?? [], 'tags', 30))]
    result.sources = []
    if (input.recipe === null) delete result.recipe
    else if (Object.hasOwn(input, 'recipe') || (kind === 'recipe' && !previous?.recipe)) {
      const recipe = object(input.recipe ?? {}, 'recipe')
      result.recipe = clone(previous?.recipe ?? {})
      for (const key of ['steps', 'inputs', 'outputs']) {
        if (Object.hasOwn(recipe, key)) {
          result.recipe[key] = strings(recipe[key], key)
          if (!Object.hasOwn(recipe, `${key}_en`) && canonical(recipe[key]) !== canonical(previous?.recipe?.[key])) delete result.recipe[`${key}_en`]
        } else if (!Object.hasOwn(result.recipe, key)) result.recipe[key] = []
        if (recipe[`${key}_en`] !== undefined) result.recipe[`${key}_en`] = strings(recipe[`${key}_en`], `${key}_en`)
      }
      for (const key of ['commandTemplate', 'path', 'purpose', 'purpose_en']) if (recipe[key] !== undefined) result.recipe[key] = text(recipe[key], key, { max: key === 'path' ? 4_000 : 16_000 })
      if (Object.hasOwn(recipe, 'purpose') && recipe.purpose !== previous?.recipe?.purpose && !Object.hasOwn(recipe, 'purpose_en')) delete result.recipe.purpose_en
    }
    if (JSON.stringify(result).length > 250_000) throw problem('Knowledge item is too large.')
    return result
  }

  _editable(state, id, revision) {
    const packaged = this.packaged.get(id)
    const item = state.items.find(item => item.id === id) ?? (packaged ? this._baseline(packaged) : undefined)
    if (!item) throw problem('Knowledge item was not found.', 404)
    if (revision !== item.revision) throw problem('Knowledge revision changed; reload before editing.', 409)
    return item
  }

  save(input) {
    object(input, 'Knowledge input')
    return this._mutate(state => {
      const previous = input.id === undefined ? undefined : this._editable(state, input.id, input.expect_revision)
      if (!previous && Object.hasOwn(input, 'expect_revision')) throw problem('A new item cannot specify an expected revision.')
      const when = timestamp()
      const content = this._content(input, previous)
      const item = {
        ...content, id: previous?.id ?? `knowledge_${randomUUID().replaceAll('-', '')}`,
        revision: (previous?.revision ?? 0) + 1, archived: previous?.archived ?? false,
        created_at: previous?.created_at ?? when, updated_at: when, source: 'desktop-user',
      }
      if (previous?.origin === 'builtin' && previous.revision === 0) state.revisions.push(clone(previous))
      state.items = state.items.filter(existing => existing.id !== item.id).concat(item)
      state.revisions.push(clone(item))
      return item
    })
  }

  archive({ id, expect_revision, archived }) {
    if (typeof archived !== 'boolean') throw problem('archived must be a boolean.')
    return this._mutate(state => {
      const old = this._editable(state, id, expect_revision)
      if (old.archived === archived) return old
      const when = timestamp()
      const item = { ...old, archived, revision: old.revision + 1, created_at: old.created_at ?? when, updated_at: when, source: 'desktop-user' }
      if (old.origin === 'builtin' && old.revision === 0) state.revisions.push(clone(old))
      state.items = state.items.filter(existing => existing.id !== id).concat(item)
      state.revisions.push(clone(item))
      return item
    })
  }
}

export function getKnowledgeStore(options = {}) {
  const home = path.resolve(options.home ?? resolveAutoqsarHome())
  if (!stores.has(home)) stores.set(home, new KnowledgeStore({ ...options, home }))
  return stores.get(home)
}
