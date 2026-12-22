// One-time: fill in SEO text (page seo.title / seo.description, seoSettings defaultDescription and
// siteUrl). Same client setup and token as migrate-builder-data.mjs.
//
//   node scripts/fill-seo-text.mjs            dry run: prints every doc, field, current and new value
//   node scripts/fill-seo-text.mjs --confirm  writes (needs SANITY_WRITE_TOKEN)
//
// Rules:
// - Docs are found by _type. A type with no doc or more than one is skipped and reported.
//   A draft and its published version count as one doc. Never creates docs.
// - Patches only the listed fields (set on a path, never a whole-doc replace).
// - Fills a field only if it is empty or a template leftover. Real text is kept and both versions
//   are shown.
// - An unpublished draft gets the same patch, so publishing it later does not undo this. The draft
//   is not published.
// - Old values are saved to scripts/backups/ before writing. All writes go in one transaction,
//   guarded by each doc's _rev, so nothing is written if a doc changed since it was read.

import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CMS_ROOT = path.resolve(HERE, '..')

const PROJECT_ID = 'vx4e4v7t'
const DATASET = 'production'

const TITLE_MAX = 60
const DESCRIPTION_MAX = 160

// Template leftovers from the starter: count as empty.
const LEFTOVER = /default description|acme\s*cleaning/i

const SETTINGS = {
  type: 'seoSettings',
  fields: {
    defaultDescription:
      'Handcrafted custom fishing rods for ice and open water. Shop one-of-a-kind in-stock rods or build your own online.',
    siteUrl: 'https://candjcustomrods.com',
  },
}

const PAGES = {
  homePage: [
    'Custom Fishing Rods for Ice & Open Water',
    'Handcrafted ice fishing and open water rods. Shop one-of-a-kind in-stock rods, or build your own with the series, colors and grip you want.',
  ],
  inStockRodsPage: [
    'In-Stock Ice & Open Water Rods',
    'Handcrafted ice fishing and open water rods, ready to buy. Built for panfish, walleye and bass. Each one is one of a kind.',
  ],
  customBuilderPage: [
    'Build Your Custom Fishing Rod',
    'Build your own ice fishing or open water rod. Pick the series, blank color, thread and grip, see the price as you go, and order online.',
  ],
  reelsPage: [
    'Fishing Reels',
    'Shop fishing reels from C & J Custom Rods. Compare the specs, find the right match for your rod, and order online.',
  ],
  apparelPage: [
    'Shirts, Hoodies & Hats',
    'C & J Custom Rods shirts, hoodies and hats for the ice, the boat and everywhere in between. Pick your size and order online.',
  ],
  aboutPage: [
    'Who We Are',
    'Meet the people behind C & J Custom Rods. See how two friends set out to build a better fishing rod, and what goes into every one.',
  ],
  reviewsPage: [
    'Customer Reviews',
    'See what anglers say about their C & J custom rods. Read real reviews from customers who fish them on the ice and open water.',
  ],
  contactPage: [
    'Contact Us',
    "Questions about a custom build, an in-stock rod or an order? Send C & J Custom Rods a message and we'll help you find the right rod.",
  ],
}

// app/page.js is in the same route segment as app/layout.js, where titleTemplate is set. Next.js
// does not apply a layout's template to the page.js of its own segment, so the home page's
// <title> is the bare seo.title. og:title and twitter:title do get the template (seoMetadata).
const NO_TEMPLATE_IN_TITLE_TAG = new Set(['homePage'])

// ---------- helpers ----------

async function getClient() {
  const envFile = path.join(CMS_ROOT, '.env.local')
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile)
  const token = process.env.SANITY_WRITE_TOKEN
  if (!token) throw new Error('SANITY_WRITE_TOKEN not found in the environment or cms/.env.local')
  const {createClient} = await import('@sanity/client')
  return createClient({
    projectId: PROJECT_ID,
    dataset: DATASET,
    apiVersion: '2025-02-19',
    token,
    useCdn: false,
    perspective: 'raw',
  })
}

const baseId = (id) => id.replace(/^drafts\./, '').replace(/^versions\.[^.]+\./, '')
const isEmpty = (v) => v === undefined || v === null || String(v).trim() === ''
const show = (v) => (isEmpty(v) ? '(empty)' : JSON.stringify(v))

// Returns {ok, docs} where docs = the published and/or draft copies of the one doc of this type.
async function findDoc(client, type, projection, problems) {
  const all = await client.fetch(`*[_type == $type]{_id, _rev, ${projection}}`, {type})
  const groups = new Map()
  for (const d of all) {
    const key = baseId(d._id)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(d)
  }
  if (groups.size !== 1) {
    const ids = all.map((d) => d._id).join(', ') || 'none'
    problems.push(`${type}: expected 1 doc, found ${groups.size} (${ids}). Skipped.`)
    return null
  }
  const docs = [...groups.values()][0]
  const versions = docs.filter((d) => d._id.startsWith('versions.'))
  if (versions.length) {
    problems.push(
      `${type}: release versions not patched: ${versions.map((d) => d._id).join(', ')}`,
    )
  }
  // Published first, then the draft.
  return docs
    .filter((d) => !d._id.startsWith('versions.'))
    .sort((a, b) => Number(a._id.startsWith('drafts.')) - Number(b._id.startsWith('drafts.')))
}

// Decides one field. Returns the value to set, or undefined to leave it.
function decide(label, current, next, kept) {
  if (current === next) {
    console.log(`    ${label}: already set, no change`)
    return undefined
  }
  if (isEmpty(current) || LEFTOVER.test(String(current))) {
    const why = isEmpty(current) ? 'empty' : 'template leftover'
    console.log(`    ${label}: ${why}, will fill`)
    console.log(`      current: ${show(current)}`)
    console.log(`      new:     ${show(next)}`)
    return next
  }
  console.log(`    ${label}: HAS REAL TEXT, skipped`)
  console.log(`      current:  ${show(current)}`)
  console.log(`      proposed: ${show(next)}`)
  kept.push({label, current, proposed: next})
  return undefined
}

const tag = (d) => (d._id.startsWith('drafts.') ? `${d._id} [unpublished draft]` : d._id)

// ---------- main ----------

const confirm = process.argv.includes('--confirm')
const client = await getClient()

const problems = []
const warnings = []
const kept = []
const plan = [] // {id, rev, set: {path: value}, before: {...}}

// seoSettings
console.log(`\n== ${SETTINGS.type}`)
const settingsDocs = await findDoc(
  client,
  SETTINGS.type,
  'siteName, titleTemplate, defaultTitle, defaultDescription, siteUrl',
  problems,
)
let titleTemplate = null
if (settingsDocs) {
  for (const d of settingsDocs) {
    console.log(`  ${tag(d)}`)
    console.log(
      `    (read only) siteName: ${show(d.siteName)}, titleTemplate: ${show(d.titleTemplate)}, defaultTitle: ${show(d.defaultTitle)}`,
    )
    const set = {}
    for (const [field, value] of Object.entries(SETTINGS.fields)) {
      const v = decide(field, d[field], value, kept)
      if (v !== undefined) set[field] = v
    }
    if (Object.keys(set).length) {
      plan.push({
        id: d._id,
        rev: d._rev,
        set,
        before: {defaultDescription: d.defaultDescription ?? null, siteUrl: d.siteUrl ?? null},
      })
    }
  }
  // The live site reads the published doc.
  const live = settingsDocs.find((d) => !d._id.startsWith('drafts.')) ?? settingsDocs[0]
  titleTemplate = live.titleTemplate || null
  if (!titleTemplate || !titleTemplate.includes('%s')) {
    warnings.push(`seoSettings.titleTemplate is ${show(titleTemplate)}: page titles get no suffix.`)
  } else if (/site name|acme/i.test(titleTemplate)) {
    warnings.push(`seoSettings.titleTemplate looks like a leftover: ${show(titleTemplate)}`)
  }
  const desc = SETTINGS.fields.defaultDescription
  if (desc.length > DESCRIPTION_MAX) {
    warnings.push(`seoSettings.defaultDescription is ${desc.length} chars (max ${DESCRIPTION_MAX}).`)
  }
}

// Pages
for (const [type, [title, description]] of Object.entries(PAGES)) {
  console.log(`\n== ${type}`)
  const docs = await findDoc(client, type, 'seo{title, description}', problems)
  if (!docs) continue

  const templated = titleTemplate?.includes('%s') ? titleTemplate.replace('%s', title) : title
  const tagTitle = NO_TEMPLATE_IN_TITLE_TAG.has(type) ? title : templated
  console.log(`  <title> will be: ${JSON.stringify(tagTitle)} (${tagTitle.length} chars)`)
  if (tagTitle !== templated) {
    console.log(`  og:title will be: ${JSON.stringify(templated)} (${templated.length} chars)`)
  }
  console.log(`  description: ${description.length} chars`)
  if (templated.length > TITLE_MAX) {
    warnings.push(`${type}: full title is ${templated.length} chars (max ${TITLE_MAX}): ${templated}`)
  }
  if (description.length > DESCRIPTION_MAX) {
    warnings.push(`${type}: description is ${description.length} chars (max ${DESCRIPTION_MAX}).`)
  }

  for (const d of docs) {
    console.log(`  ${tag(d)}`)
    const set = {}
    const t = decide('seo.title', d.seo?.title, title, kept)
    if (t !== undefined) set['seo.title'] = t
    const ds = decide('seo.description', d.seo?.description, description, kept)
    if (ds !== undefined) set['seo.description'] = ds
    if (Object.keys(set).length) {
      plan.push({
        id: d._id,
        rev: d._rev,
        set,
        nested: true,
        before: {seo: {title: d.seo?.title ?? null, description: d.seo?.description ?? null}},
      })
    }
  }
}

// ---------- report ----------

console.log('\n== Summary')
console.log(`Docs to patch: ${plan.length}`)
for (const p of plan) console.log(`  ${p.id}: ${Object.keys(p.set).join(', ')}`)
if (kept.length) console.log(`Fields kept because they hold real text: ${kept.length} (shown above)`)
if (problems.length) {
  console.log('\nSkipped or not handled:')
  for (const m of problems) console.log(`  ${m}`)
}
if (warnings.length) {
  console.log('\nWarnings:')
  for (const m of warnings) console.log(`  ${m}`)
}

if (!plan.length) {
  console.log('\nNothing to write.')
} else if (!confirm) {
  console.log('\nDry run. Nothing written. Re-run with --confirm to write.')
} else {
  const dir = path.join(HERE, 'backups')
  fs.mkdirSync(dir, {recursive: true})
  const file = path.join(dir, `seo-text-before-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  const backup = plan.map(({id, rev, before}) => ({_id: id, _rev: rev, ...before}))
  fs.writeFileSync(file, JSON.stringify(backup, null, 2))
  console.log(`\nOld values saved to ${file}`)

  const tx = client.transaction()
  for (const p of plan) {
    tx.patch(p.id, (patch) => {
      let next = patch.ifRevisionId(p.rev)
      if (p.nested) next = next.setIfMissing({seo: {}})
      return next.set(p.set)
    })
  }
  await tx.commit()
  console.log(`Written: ${plan.length} doc(s). Drafts were patched, not published.`)
}
