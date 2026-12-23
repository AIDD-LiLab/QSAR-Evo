const contentFields = ['title', 'title_en', 'summary', 'summary_en', 'body', 'body_en', 'whenToUse', 'whenToUse_en', 'limitations', 'limitations_en', 'tags', 'recipe']
const itemFields = [...contentFields, 'id', 'kind', 'origin', 'revision', 'archived', 'created_at', 'updated_at']
const recipeFields = ['purpose', 'purpose_en', 'steps', 'steps_en', 'inputs', 'inputs_en', 'outputs', 'outputs_en', 'commandTemplate', 'path', 'executesTraining']
export const PRIOR_PACK_ID = 'autoqsar-priors-v1'
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value ?? {}, key)).map(key => [key, structuredClone(value[key])]))
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
const equal = (left, right) => canonical(left) === canonical(right)
const assignField = (target, source, key) => { if (Object.hasOwn(source ?? {}, key)) target[key] = structuredClone(source[key]); else delete target[key] }

// The package identity is stable. These content-only snapshots track which
// package values a local overlay last inherited, independently of revision 0.
function contentSnapshot(item) {
  const content = pick(privateFreeKnowledge(item), [...contentFields, 'kind'])
  content.kind ??= 'knowledge'
  for (const key of ['whenToUse', 'limitations', 'tags']) content[key] ??= []
  if (content.recipe) for (const key of ['steps', 'inputs', 'outputs']) content.recipe[key] ??= []
  return content
}

function mergePackageContent(item, baseline, packaged) {
  const result = structuredClone(item)
  const before = contentSnapshot(item), oldPackage = contentSnapshot(baseline), nextPackage = contentSnapshot(packaged)
  for (const key of [...contentFields.filter(key => key !== 'recipe'), 'kind']) {
    // Missing English after a changed base field is intentional fallback to
    // the user's content, not permission to attach an unrelated translation.
    if (key.endsWith('_en') && before[key] === undefined && !equal(before[key.slice(0, -3)], oldPackage[key.slice(0, -3)])) continue
    if (equal(before[key], oldPackage[key])) assignField(result, nextPackage, key)
  }
  if (equal(before.recipe, oldPackage.recipe)) assignField(result, nextPackage, 'recipe')
  else if (before.recipe && oldPackage.recipe) {
    // Preserve edited instructions, but remove inherited commands/paths when
    // the new package no longer supplies them. An explicit recipe deletion stays.
    for (const key of recipeFields) {
      if (key.endsWith('_en') && before.recipe[key] === undefined && !equal(before.recipe[key.slice(0, -3)], oldPackage.recipe[key.slice(0, -3)])) continue
      if (equal(before.recipe[key], oldPackage.recipe[key])) assignField(result.recipe, nextPackage.recipe, key)
    }
    if (!Object.keys(result.recipe).length) delete result.recipe
  }
  return result
}

// The shared prior library deliberately has no private provenance surface.
// Allowlisting also drops legacy metadata that was never rendered by the UI.
export function privateFreeKnowledge(item = {}) {
  const result = pick(item, itemFields)
  result.sources = []
  if (item.origin === 'builtin' || item.packId !== undefined) result.packId = PRIOR_PACK_ID
  if (['builtin-package', 'desktop-user', 'builtin-update'].includes(item.source)) result.source = item.source
  if (result.recipe) result.recipe = pick(result.recipe, recipeFields)
  return result
}

export function privateFreeCatalog(catalog) {
  const contentVersion = catalog.contentVersion ?? 1
  if (!Number.isSafeInteger(contentVersion) || contentVersion < 1) throw new Error('Invalid built-in knowledge content version.')
  return {
    schemaVersion: 1, packId: PRIOR_PACK_ID, contentVersion,
    title: 'Prior knowledge',
    description: 'General guidance on research decisions, information modalities and learning mechanisms.',
    items: catalog.items.map(privateFreeKnowledge),
  }
}

export function privateFreeKnowledgeState(state, catalog) {
  const contentVersion = catalog.contentVersion ?? 1
  const previousVersion = state.builtinContentVersion ?? 1
  if (!Number.isSafeInteger(previousVersion) || previousVersion < 1) throw new Error('Invalid stored knowledge content version.')
  if (previousVersion > contentVersion) throw Object.assign(new Error('This knowledge library was opened by a newer application. Reopen it with the updated application before continuing.'), { status: 409 })
  const privacyMigration = state.privacyVersion !== 1
  const sanitize = item => {
    const result = privateFreeKnowledge(item)
    if (privacyMigration && item.origin === 'builtin') {
      const baseline = state.revisions.find(row => row.id === item.id && row.revision === 0)
      const current = catalog.items.find(row => row.id === item.id)
      // Replace inherited package wording once; retain actual user edits.
      if (baseline && current) for (const key of contentFields.filter(key => key !== 'recipe')) {
        if (JSON.stringify(item[key]) === JSON.stringify(baseline[key])) {
          if (Object.hasOwn(current, key)) result[key] = structuredClone(current[key])
          else delete result[key]
        }
      }
      if (baseline && current && result.recipe) {
        for (const key of recipeFields) {
          if (JSON.stringify(item.recipe?.[key]) === JSON.stringify(baseline.recipe?.[key])) {
            if (Object.hasOwn(current.recipe ?? {}, key)) result.recipe[key] = structuredClone(current.recipe[key])
            else delete result.recipe[key]
          }
        }
        if (!Object.keys(result.recipe).length) delete result.recipe
      }
    }
    return result
  }
  const clean = { schemaVersion: 1, privacyVersion: 1, builtinContentVersion: contentVersion, items: state.items.map(sanitize), revisions: state.revisions.map(sanitize), builtinBases: [] }
  for (const [index, item] of clean.items.entries()) {
    if (item.origin !== 'builtin') continue
    const packaged = catalog.items.find(row => row.id === item.id)
    const previous = Array.isArray(state.builtinBases) ? state.builtinBases.find(row => row?.id === item.id) : undefined
    const zero = clean.revisions.find(row => row.id === item.id && row.revision === 0)
    // The original privacy transition may rewrite inherited private wording in
    // history. Later package upgrades never rewrite historical content.
    const baseline = privacyMigration ? packaged ?? zero : previous ?? zero
    if (packaged && baseline && !equal(contentSnapshot(baseline), contentSnapshot(packaged))) {
      if (previous && previousVersion === contentVersion && !privacyMigration) throw Object.assign(new Error('The packaged knowledge content changed without a newer content version. Update the application with a versioned knowledge package before continuing.'), { status: 409 })
      const merged = mergePackageContent(item, baseline, packaged)
      if (!equal(contentSnapshot(item), contentSnapshot(merged))) {
        merged.revision = item.revision + 1
        merged.updated_at = new Date().toISOString()
        merged.source = 'builtin-update'
        clean.items[index] = merged
        clean.revisions.push(structuredClone(merged))
      }
    }
    const nextBaseline = packaged ?? baseline
    if (nextBaseline) clean.builtinBases.push({ id: item.id, ...contentSnapshot(nextBaseline) })
  }
  return clean
}
