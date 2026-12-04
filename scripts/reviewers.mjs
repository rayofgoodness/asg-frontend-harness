// Which reviewers run on a task. Used by route.mjs; the result goes to state.json as routing.review.
// Each reviewer writes .harness/<ID>/reviews/<key>.json in the shared findings format.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { keywordRegex, pathMatches, tokensOf } from './match.mjs'

const order = ['XS', 'S', 'M', 'L', 'XL']

// A reviewer runs when `min` allows it and any of its triggers fires (no triggers = always):
// - files:    [{ paths?: [], ext?: [] }] — a changed (or planned) file matches every list given in one entry;
// - diff:     regexes matched against added lines of final.diff;
// - keywords: regexes matched as whole words in issue.md;
// - risk:     risk levels that trigger it on their own.
// `min` is the lowest effective complexity at which it may run. `base` reviewers ignore project `disable`.
const defaults = [
  { key: 'scope', agent: 'task-harness:scope-guard', base: true },
  { key: 'conventions', agent: 'task-harness:conventions-reviewer', base: true },
  { key: 'code', agent: 'task-harness:code-reviewer', min: 'S' },
  {
    key: 'business',
    agent: 'task-harness:business-logic-reviewer',
    min: 'S'
  },
  {
    key: 'vue',
    agent: 'task-harness:vue-reviewer',
    files: [
      { ext: ['.vue'] },
      { paths: ['composables/', 'stores/', 'store/', 'plugins/', 'middleware/', 'directives/'], ext: ['.ts', '.js', '.mts', '.mjs'] },
      { paths: ['nuxt.config', 'app.config'] }
    ]
  },
  {
    key: 'a11y',
    agent: 'task-harness:a11y-reviewer',
    files: [
      { ext: ['.vue', '.html', '.jsx', '.tsx', '.svelte', '.astro'] },
      { paths: ['resources/views/'], ext: ['.php'] }
    ],
    diff: [
      'aria-', '\\brole=', 'tabindex', '\\balt=', '<img\\b', '<button\\b', '<input\\b', '<label\\b', '<dialog\\b',
      'outline\\s*:\\s*(?:none|0)\\b', ':focus', 'prefers-reduced-motion', '\\bautoplay\\b'
    ],
    keywords: ['a11y', 'accessibility', 'accessible', 'wcag', 'aria', 'screen ?readers?', 'доступність', 'доступності', 'інклюзивн\\p{L}*', 'скрінрідер\\p{L}*', 'екранн\\p{L}* читач\\p{L}*', 'клавіатур\\p{L}*', 'контраст\\p{L}*']
  },
  {
    key: 'seo',
    agent: 'task-harness:seo-reviewer',
    files: [
      { paths: ['pages/', 'layouts/', 'app.vue', 'error.vue', 'nuxt.config', 'app.config', 'sitemap', 'robots', 'routes/web', 'server/routes/'] },
      { paths: ['resources/views/'], ext: ['.php'] }
    ],
    diff: [
      'useHead\\b', 'useSeoMeta\\b', 'useServerSeoMeta\\b', 'definePageMeta\\b', 'defineOgImage', 'useSchemaOrg\\b',
      '<title\\b', '<meta\\b', '<link[^>]+rel=["\']?(?:canonical|alternate)', 'hreflang', '\\bog:(?:title|description|image|url|type|locale)', '\\btwitter:(?:card|title|description|image)',
      'application/ld\\+json', 'noindex', 'nofollow', '<h1\\b', 'redirectCode', 'redirect\\([^)]*,\\s*30[178]\\b'
    ],
    keywords: ['seo', 'sitemap', 'robots', 'canonical', 'hreflang', 'meta[- ]?(?:tags?|description|title)', 'мета-?(?:тег\\p{L}*|опис\\p{L}*)', 'schema\\.org', 'json-ld', 'мікророзмітк\\p{L}*', 'редірект\\p{L}*', 'redirects?', 'індексац\\p{L}*']
  }
]

// .harness-reviewers.json in the repo:
// {
//   "disable": ["seo"],                    // keys of default reviewers never to run (scope and conventions always run)
//   "always":  ["vue"],                    // keys to run whatever the triggers say (still respects "min")
//   "ignore":  { "files": ["pages/admin/"] }, // file path prefixes the triggers never look at
//   "custom":  [                           // project reviewers: an agent in the project's .claude/agents/
//     { "key": "i18n", "agent": "i18n-reviewer", "files": [{ "ext": [".vue"] }], "diff": ["\\$t\\("], "min": "S" }
//   ]
// }
const readText = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '')
const readJson = (p) => {
  try {
    return JSON.parse(readText(p) || 'null')
  } catch {
    return null
  }
}

const regex = (s) => {
  try {
    return new RegExp(s, 'iu')
  } catch {
    return null
  }
}

export const selectReviewers = ({ stateDir, repoRoot, effective, risk }) => {
  const custom = readJson(resolve(repoRoot, '.harness-reviewers.json')) || {}
  const disabled = new Set(custom.disable || [])
  const always = new Set(custom.always || [])
  const ignored = (custom.ignore?.files || []).map((f) => String(f).toLowerCase().replace(/\\/g, '/'))

  const analysis = readJson(resolve(stateDir, 'analysis.json'))
  const triage = readJson(resolve(stateDir, 'triage.json'))
  const finalFiles = readText(resolve(stateDir, 'final.files'))
    .split('\n')
    .map((l) => l.split('\t').pop().trim())
    .filter(Boolean)
  // Once the diff exists, only the real change counts
  const fileSource = finalFiles.length ? finalFiles : [...(analysis?.files || []), ...(triage?.likely_files || [])]
  const files = [...new Set(fileSource.map((f) => String(f).replace(/\\/g, '/')))]
    .filter((f) => !ignored.some((p) => f.toLowerCase().startsWith(p)))
    .map((f) => ({ file: f, tokens: tokensOf(f) }))
  const added = readText(resolve(stateDir, 'final.diff'))
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .join('\n')
  const issue = readText(resolve(stateDir, 'issue.md'))

  const fileHit = (cond) =>
    files.find(
      (f) =>
        (!cond.paths?.length || cond.paths.some((p) => pathMatches(p, f.file, f.tokens))) &&
        (!cond.ext?.length || cond.ext.some((e) => f.file.toLowerCase().endsWith(e.toLowerCase())))
    )

  const why = (r) => {
    if (always.has(r.key)) return 'always (.harness-reviewers.json)'
    const triggers = [r.files, r.diff, r.keywords, r.risk].filter((t) => t?.length)
    if (!triggers.length) return 'default'
    for (const cond of r.files || []) {
      const f = fileHit(cond)
      if (f) return `file:${f.file}`
    }
    for (const d of r.diff || []) {
      const m = regex(d) && added.match(regex(d))
      if (m) return `diff:${m[0].trim().slice(0, 60)}`
    }
    for (const k of r.keywords || []) {
      const m = issue.match(keywordRegex(k))
      if (m) return `keyword:${m[0]}`
    }
    if ((r.risk || []).includes(risk)) return `risk:${risk}`
    return null
  }

  const all = [
    ...defaults.filter((r) => r.base || !disabled.has(r.key)),
    ...(custom.custom || []).filter((r) => r?.key && r?.agent && !defaults.some((d) => d.key === r.key))
  ]
  const review = []
  for (const r of all) {
    if (r.min && order.indexOf(effective) < order.indexOf(r.min)) continue
    const reason = r.base ? 'base' : why(r)
    if (reason) review.push({ key: r.key, agent: r.agent, reason })
  }
  return review
}
