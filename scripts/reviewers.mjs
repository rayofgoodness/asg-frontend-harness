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
// `min` is the lowest effective complexity at which it may run. `requires` names a project feature (see `features`)
// without which it never runs, unless forced by `always`. `base` reviewers ignore project `disable`.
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
    key: 'i18n',
    agent: 'task-harness:i18n-reviewer',
    requires: 'i18n',
    files: [
      { ext: ['.vue', '.html', '.jsx', '.tsx', '.svelte', '.astro'] },
      { paths: ['resources/views/', 'app/Mail/', 'app/Notifications/'], ext: ['.php'] },
      { paths: ['locales/', 'lang/', 'i18n/', 'translations/', 'i18n.config'] }
    ],
    diff: [
      '\\$t\\(', '\\$tc\\(', '\\$d\\(', '\\$n\\(', '\\bt\\([\'"`]', 'useI18n\\b', '<i18n-t\\b', '\\b__\\(', '\\btrans(?:_choice)?\\(', '@lang\\b',
      'localePath', 'NuxtLinkLocale', 'Intl\\.', 'toLocale(?:Date|Time)?String\\(', 'translatedFormat'
    ],
    keywords: ['i18n', 'l10n', 'translations?', 'locali[sz]ation', 'locales?', 'переклад\\p{L}*', 'локаліз\\p{L}*', 'мовн\\p{L}* версі\\p{L}*', 'англійськ\\p{L}*', 'українськ\\p{L}* мов\\p{L}*', 'мультимовн\\p{L}*', 'багатомовн\\p{L}*']
  },
  {
    key: 'performance',
    agent: 'task-harness:performance-reviewer',
    min: 'S',
    files: [
      { paths: ['app/Models/', 'app/Repositories/', 'app/Services/', 'app/Http/Controllers/', 'app/Http/Resources/', 'app/Jobs/', 'app/Console/', 'database/migrations/'], ext: ['.php'] },
      { paths: ['server/api/', 'server/routes/', 'server/utils/', 'stores/', 'store/', 'composables/'], ext: ['.ts', '.js', '.mts', '.mjs'] },
      { paths: ['nuxt.config', 'vite.config', 'webpack.config', 'package.json', 'composer.json'] }
    ],
    diff: [
      '::all\\(\\)', '->get\\(\\)', '->each\\(', '->chunk', '->lazy\\(', '->cursor\\(', 'whereHas\\(', '->with\\(', 'DB::(?:select|table|raw|statement)', 'Cache::',
      'Schema::(?:create|table)', '->index\\(', 'Http::', 'dispatch\\(',
      'v-for=', '<img\\b', '<video\\b', 'setInterval\\(', 'addEventListener\\([\'"](?:scroll|resize|mousemove|input)',
      'from [\'"](?:lodash|moment|date-fns|rxjs|chart\\.js|swiper)[\'"]', 'defineAsyncComponent', 'Promise\\.all', 'routeRules', 'defineCachedEventHandler'
    ],
    keywords: ['performance', 'perf', 'slow', 'speed', 'lighthouse', 'core web vitals', 'lcp', 'cls', 'inp', 'ttfb', 'n\\+1', 'timeouts?', 'продуктивн\\p{L}*', 'швидкод\\p{L}*', 'повільн\\p{L}*', 'гальму\\p{L}*', 'оптиміз\\p{L}*', 'навантаженн\\p{L}*', 'довго вантаж\\p{L}*'],
    risk: ['high']
  },
  {
    key: 'security',
    agent: 'task-harness:security-reviewer',
    files: [
      { paths: ['routes/', 'app/Http/Controllers/', 'app/Http/Requests/', 'app/Http/Middleware/', 'app/Policies/', 'app/Providers/', 'config/', 'bootstrap/app'], ext: ['.php'] },
      { paths: ['server/api/', 'server/routes/', 'server/middleware/', 'middleware/'], ext: ['.ts', '.js', '.mts', '.mjs'] },
      { paths: ['nuxt.config', '.env', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'composer.json', 'composer.lock'] }
    ],
    diff: [
      'v-html', '\\{!!', 'innerHTML', '\\beval\\(', 'new Function\\(', 'DB::raw', '(?:where|select|orderBy|having|group)Raw\\(', '\\$request->all\\(\\)', '\\$guarded\\s*=\\s*\\[\\s*\\]',
      '\\$fillable', 'Auth::', 'Gate::', '->authorize\\(', '@can\\b', 'withoutMiddleware', 'VerifyCsrfToken', '\\bcors\\b', '->file\\(', '->store(?:As)?\\(',
      '\\b(?:shell_)?exec\\(', 'Process::', 'unserialize\\(', 'withoutVerifying', '[\'"]verify[\'"]\\s*=>\\s*false', 'Hash::', 'Crypt::', 'localStorage\\.setItem',
      'document\\.cookie', 'runtimeConfig', 'redirect\\(\\s*\\$request', 'navigateTo\\([^)]*(?:query|params)', '(?:api_?key|secret|password|token)\\s*[:=]\\s*[\'"][^\'"]{8,}'
    ],
    keywords: ['security', 'vulnerabilit\\p{L}*', 'xss', 'csrf', 'cors', 'sql injection', 'idor', 'owasp', 'permissions?', 'roles?', 'tokens?', 'passwords?', 'uploads?', 'безпек\\p{L}*', 'вразлив\\p{L}*', 'уразлив\\p{L}*', 'прав(?:а|о) доступу', 'рол(?:ь|і|ей|ями)', 'токен\\p{L}*', 'парол\\p{L}*', 'авториз\\p{L}*', 'автентиф\\p{L}*', 'завантаженн\\p{L}* файл\\p{L}*'],
    risk: ['high']
  },
  {
    key: 'testing',
    agent: 'task-harness:testing-reviewer',
    min: 'S',
    requires: 'tests',
    files: [
      { ext: ['.php', '.ts', '.js', '.mts', '.mjs', '.vue', '.tsx', '.jsx'] },
      { paths: ['tests/', '__tests__/', 'spec/', 'e2e/', 'phpunit.xml', 'vitest.config', 'jest.config', 'playwright.config'] }
    ],
    keywords: ['tests?', 'testing', 'coverage', 'regression', 'тест(?:и|ів|ами|ах|ом|у|а)?', '(?:авто|юніт-?|e2e-?)тест\\p{L}*', 'покритт\\p{L}* тест\\p{L}*', 'регрес\\p{L}*']
  },
  {
    key: 'api',
    agent: 'task-harness:api-contract-reviewer',
    files: [
      { paths: ['routes/api', 'app/Http/Resources/', 'app/Http/Requests/', 'app/Http/Controllers/Api/', 'app/Http/Controllers/API/'], ext: ['.php'] },
      { paths: ['server/api/', 'server/routes/'], ext: ['.ts', '.js', '.mts', '.mjs'] },
      { paths: ['openapi', 'swagger', 'api-docs', 'types/api', 'api/types', 'graphql/', 'schema.graphql'] }
    ],
    diff: [
      'JsonResource', 'ResourceCollection', 'response\\(\\)->json', '->json\\(', 'Route::(?:get|post|put|patch|delete|apiResource|resource)\\(', 'whenLoaded\\(',
      'defineEventHandler', 'readBody\\(', 'getQuery\\(', 'readValidatedBody', '\\$fetch\\(', 'useFetch\\(', 'axios\\.', 'interface \\w*(?:Response|Request|Dto|Payload)\\b',
      'type \\w*(?:Response|Request|Dto|Payload)\\b', 'z\\.object\\('
    ],
    keywords: ['api', 'endpoints?', 'ендпо[іи]нт\\p{L}*', 'контракт\\p{L}*', 'swagger', 'openapi', 'graphql', 'мобільн\\p{L}* застосун\\p{L}*', 'mobile app', 'інтеграц\\p{L}*', 'integrations?', 'webhooks?', 'вебхук\\p{L}*']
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
//     { "key": "analytics", "agent": "analytics-reviewer", "diff": ["dataLayer", "gtag\\("], "min": "S" }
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

// Project features a reviewer may require: detected once per run from the repo
const features = {
  tests: (repoRoot) => {
    const pkg = readJson(resolve(repoRoot, 'package.json')) || {}
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    const js = ['vitest', 'jest', '@playwright/test', 'cypress', '@vue/test-utils', '@testing-library/vue', '@nuxt/test-utils']
    if (js.some((l) => l in deps)) return true
    const composer = readJson(resolve(repoRoot, 'composer.json')) || {}
    const php = { ...composer.require, ...composer['require-dev'] }
    if (['pestphp/pest', 'phpunit/phpunit'].some((l) => l in php)) return true
    return ['phpunit.xml', 'phpunit.xml.dist', 'tests', '__tests__'].some((f) => existsSync(resolve(repoRoot, f)))
  },
  i18n: (repoRoot) => {
    const pkg = readJson(resolve(repoRoot, 'package.json')) || {}
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    const libs = ['vue-i18n', '@nuxtjs/i18n', 'i18next', 'react-i18next', 'react-intl', '@formatjs/intl', 'svelte-i18n', 'laravel-vue-i18n']
    if (libs.some((l) => l in deps)) return true
    const dirs = ['lang', 'resources/lang', 'locales', 'i18n', 'src/locales', 'src/i18n', 'app/locales', 'app/i18n']
    return dirs.some((d) => existsSync(resolve(repoRoot, d)))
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
    if (r.requires && !always.has(r.key) && !features[r.requires]?.(repoRoot)) continue
    const reason = r.base ? 'base' : why(r)
    if (reason) review.push({ key: r.key, agent: r.agent, reason })
  }
  return review
}
