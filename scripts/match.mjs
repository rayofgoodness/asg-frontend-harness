// Path and keyword matching shared by risk.mjs and reviewers.mjs.
// Path rules:
// - with "/" → a path fragment starting at a segment boundary ("config/" hits "config/app.php", "nuxt.config.ts" does not);
// - with "." and no "/" → the start of the file name ("nuxt.config" hits "nuxt.config.ts", "app.vue" hits "app.vue");
// - otherwise → a whole token of the path; tokens come from splitting on / . - _ and camelCase
//   ("cart" hits "components/cart/cart-item.vue", "sync" does not hit "useAsync.ts"). Plural forms (+s / +es) also match.
// Keyword rules: case-insensitive regex matched as a whole word ("склад" does not hit "складний"; use "оплат\\p{L}*" for a stem).

export const tokensOf = (file) =>
  file
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\/\\._\-\s]+/)
    .filter(Boolean)

export const pathMatches = (rule, file, tokens = tokensOf(file)) => {
  const r = rule.toLowerCase()
  const f = file.toLowerCase().replace(/\\/g, '/')
  if (r.includes('/')) return `/${f}`.includes(`/${r.replace(/^\//, '')}`)
  if (r.includes('.')) return (f.split('/').pop() || '').startsWith(r)
  return tokens.some((t) => t === r || t === `${r}s` || t === `${r}es`)
}

export const keywordRegex = (k) => {
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${k})(?![\\p{L}\\p{N}_])`, 'iu')
  } catch {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu')
  }
}
