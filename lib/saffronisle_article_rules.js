// @ts-check
/**
 * The rules a Saffron Isle article must meet: the build-breaking frontmatter
 * rules, and the editorial rules a draft must meet before Nethra sees it.
 *
 * Two layers, deliberately kept apart:
 *
 *   frontmatterErrors()  The rules the site's build enforces. lib/articles.ts
 *                        throws with exactly these messages, so a draft that
 *                        passes here cannot break the deploy on frontmatter.
 *                        One copy, used by both, for the reason given in
 *                        lib/category-slugs.js: a writer that accepted what
 *                        the reader rejects would take the whole site down.
 *
 *   validateDraft()      Everything above, plus the MDX compile check and the
 *                        editorial rules from saffronisle_mcp_todo.md: visa and
 *                        immigration claims must cite a government site, visa
 *                        articles say they are not legal advice, and so on.
 *                        Errors block saving a draft; warnings are shown to
 *                        Nethra on the review page and left to her judgement.
 *
 * CommonJS, matching the other shared modules, so the saffronisle_mcp server
 * can import it without a build step.
 */

const matter = require('gray-matter')
const { isValidCategory, isValidSlug, CATEGORY_SLUGS } = require('./category-slugs.js')
const { checkMdx } = require('./mdx-check.js')
const { GOVERNMENT_DOMAINS, extractLinks, findImmigrationTerms, isGovernmentUrl } = require('./saffronisle_sources.js')

const REQUIRED_FIELDS = Object.freeze([
  'title',
  'description',
  'date',
  'category',
  'author',
  'coverImage',
  'coverAlt',
])

const TITLE_MAX = 80
const DESCRIPTION_MAX = 160

/**
 * Every frontmatter problem, each worded to follow "The article …".
 *
 * @param {Record<string, unknown>} data
 * @returns {string[]}
 */
function frontmatterErrors(data) {
  /** @type {string[]} */
  const errors = []
  for (const field of REQUIRED_FIELDS) {
    const value = data[field]
    if (value && typeof value === 'string') continue
    // Unquoted dates and numbers are not text to YAML.
    const hint = value ? ' (it must be text in quotes)' : field === 'category' ? ` (one of: ${CATEGORY_SLUGS.join(', ')})` : ''
    errors.push(`is missing required frontmatter field: ${field}${hint}`)
  }
  const { category, title, description } = data
  if (category && typeof category === 'string' && !isValidCategory(category)) {
    errors.push(`has invalid category "${category}". Must be one of: ${CATEGORY_SLUGS.join(', ')}`)
  }
  if (typeof title === 'string' && title.length > TITLE_MAX) {
    errors.push(`title exceeds ${TITLE_MAX} characters (it has ${title.length})`)
  }
  if (typeof description === 'string' && description.length > DESCRIPTION_MAX) {
    errors.push(`description exceeds ${DESCRIPTION_MAX} characters (it has ${description.length})`)
  }
  return errors
}

/**
 * The first of those, as the build reports it: the build stops at the first
 * problem it meets.
 *
 * @param {Record<string, unknown>} data
 * @param {string} filePath
 * @returns {string | null}
 */
function frontmatterError(data, filePath) {
  const [first] = frontmatterErrors(data)
  return first ? `Article "${filePath}" ${first}` : null
}

/**
 * @typedef {{
 *   ok: boolean,
 *   errors: string[],
 *   warnings: string[],
 *   frontmatter: Record<string, unknown>,
 *   immigrationTerms: string[],
 *   governmentLinks: string[],
 *   otherLinks: string[],
 * }} DraftReport
 */

/**
 * Checks a complete .mdx file (frontmatter and body) before it is saved as a
 * draft.
 *
 * @param {string} raw the whole file
 * @param {{ slug: string }} where
 * @returns {Promise<DraftReport>}
 */
async function validateDraft(raw, { slug }) {
  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const warnings = []

  /** @type {Record<string, unknown>} */
  let data = {}
  let body = ''
  let readable = true
  try {
    const parsed = matter(raw)
    data = parsed.data
    body = parsed.content
  } catch (err) {
    readable = false
    errors.push(`The frontmatter is not valid YAML: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!isValidSlug(slug)) {
    errors.push(`Slug "${slug}" may only use lower-case letters, digits and hyphens.`)
  }

  const category = typeof data.category === 'string' ? data.category : ''
  // All of them at once, so a draft can be fixed in one go. When the YAML
  // could not be read, "missing title" and so on would only be noise.
  if (readable) errors.push(...frontmatterErrors(data).map((e) => `The article ${e}.`))

  if (typeof data.date === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
    errors.push(`date must be YYYY-MM-DD, got "${data.date}".`)
  }
  if (data.lastVerified !== undefined && !(typeof data.lastVerified === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.lastVerified))) {
    errors.push('lastVerified must be a YYYY-MM-DD string.')
  }
  if (data.coverCredit !== undefined && (typeof data.coverCredit !== 'string' || !data.coverCredit.trim())) {
    errors.push('coverCredit must be text, e.g. "Clément Bonnet on Unsplash".')
  }
  if (data.coverCreditUrl !== undefined && !(typeof data.coverCreditUrl === 'string' && /^https:\/\//.test(data.coverCreditUrl))) {
    errors.push('coverCreditUrl must be an https:// link to the photo\'s page.')
  }
  if (data.coverCreditUrl !== undefined && data.coverCredit === undefined) {
    errors.push('coverCreditUrl needs coverCredit too: the name shown under the photo.')
  }
  if (
    data.sources !== undefined &&
    !(
      Array.isArray(data.sources) &&
      data.sources.every(
        (/** @type {any} */ s) =>
          s && typeof s === 'object' && typeof s.url === 'string' && /^https?:\/\//.test(s.url) &&
          (s.title === undefined || typeof s.title === 'string')
      )
    )
  ) {
    errors.push('sources must be a list of { url, title } with http(s) links.')
  }
  if (typeof data.coverImage === 'string' && !data.coverImage.startsWith('/images/articles/')) {
    errors.push('coverImage must be a path under /images/articles/, not an external URL.')
  }
  if (data.author !== undefined && data.author !== 'Nethra Bhaskar') {
    warnings.push(`author is "${data.author}". Site articles are normally credited to Nethra Bhaskar.`)
  }

  if (body.trim()) {
    const mdx = await checkMdx(body)
    if (!mdx.ok) errors.push(`The article body does not compile: ${mdx.detail}`)
  } else if (readable) {
    errors.push('The article body is empty.')
  }

  // The government-source rule. Title and description count too: a visa
  // headline over a body that never says "visa" is still a visa article.
  const subject = [data.title, data.description, body].filter((s) => typeof s === 'string').join('\n')
  const immigrationTerms = findImmigrationTerms(subject)
  const links = extractLinks(body)
  const governmentLinks = links.filter(isGovernmentUrl)
  const otherLinks = links.filter((l) => !isGovernmentUrl(l))

  if (immigrationTerms.length && !governmentLinks.length) {
    errors.push(
      `The article mentions ${immigrationTerms.slice(0, 5).map((t) => `"${t}"`).join(', ')} ` +
        `but links no government source. Link the official page (${GOVERNMENT_DOMAINS.join(', ')}) ` +
        'for every visa or immigration fact.'
    )
  }

  if (category === 'visa') {
    if (!/not (legal|immigration) advice/i.test(body)) {
      warnings.push('Visa articles should say they are not legal advice.')
    }
    if (typeof data.lastVerified !== 'string') {
      warnings.push('Add lastVerified (YYYY-MM-DD): the date the facts were last checked against the government pages.')
    }
    if (otherLinks.length) {
      warnings.push(
        `Visa article links non-government sites: ${otherLinks.join(', ')}. ` +
          'These must not be the source for any immigration fact.'
      )
    }
  }

  // The page's own title is the only <h1>. Body headings written with "#"
  // become extra page titles, and the table of contents (built from ## and
  // ###) comes out empty.
  const h1s = (body.match(/^# \S/gm) ?? []).length
  if (h1s) {
    warnings.push(`${h1s} heading(s) use "#". Use "##" for sections and "###" below them, so the table of contents works.`)
  }
  if (/^\s*[☐☑✓✔]\s/m.test(body)) {
    warnings.push('The checklist uses typed boxes (☐). Use <ChecklistItem id="unique-id">…</ChecklistItem> so readers can tick them.')
  }

  if (data.affiliate === true && !/<AffiliateCTA\b/.test(body)) {
    warnings.push('affiliate is true but the body has no <AffiliateCTA>, which carries the disclosure.')
  }
  if (/<AffiliateCTA\b/.test(body) && data.affiliate !== true) {
    errors.push('The body has an <AffiliateCTA> but affiliate is not true, so the disclosure banner would be missing.')
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    frontmatter: data,
    immigrationTerms,
    governmentLinks,
    otherLinks,
  }
}

module.exports = {
  REQUIRED_FIELDS,
  TITLE_MAX,
  DESCRIPTION_MAX,
  frontmatterError,
  validateDraft,
}
