// @ts-check
/**
 * Which websites an article may cite for visa and immigration facts, and how a
 * fetched page is turned into text Claude can read and quote.
 *
 * Used by the saffronisle_mcp server (fetching sources, validating drafts) and
 * by its tests. CommonJS, matching the other shared modules in lib/, so the
 * server can import it without a build step.
 *
 * WHY AN ALLOWLIST
 *
 * Readers act on visa articles: they book appointments, pay fees and plan moves
 * around them. A blog, a forum thread or a consultancy page can be out of date
 * or simply wrong, and the reader cannot tell. So any visa, stamp, IRP, permit
 * or PPS claim must be backed by one of these sites, and the validator rejects
 * a draft that discusses those topics without linking at least one of them.
 *
 * citizensinformation.ie is not a government department, but it is run by the
 * state-funded Citizens Information Board and is the usual plain-English
 * summary of the official rules, so it is included.
 */

/** Hostnames, matched exactly or as a parent domain (www.gov.ie matches gov.ie). */
const GOVERNMENT_DOMAINS = Object.freeze([
  'irishimmigration.ie',
  'gov.ie',
  'enterprise.gov.ie',
  'revenue.ie',
  'dfa.ie',
  'hse.ie',
  'citizensinformation.ie',
  // Driving licences and tests: the National Driver Licence Service and the
  // Road Safety Authority, which runs it. Both are state bodies.
  'ndls.ie',
  'rsa.ie',
])

/**
 * Words that make a piece of text "about visas or immigration", and so subject
 * to the government-source rule. Whole-word, case-insensitive. Kept narrow on
 * purpose: a false positive only asks for one extra citation, but a list that
 * matched ordinary words like "permit" in "if time permits" would train the
 * writer to ignore the warning, so multi-word forms are used where needed.
 */
const IMMIGRATION_TERMS = Object.freeze([
  'visa',
  'visas',
  'stamp 0',
  'stamp 1',
  'stamp 1g',
  'stamp 2',
  'stamp 2a',
  'stamp 3',
  'stamp 4',
  'stamp 5',
  'irp',
  'gnib',
  'work permit',
  'work permits',
  'employment permit',
  'employment permits',
  'critical skills',
  'pps',
  'pps number',
  'immigration',
  'citizenship',
  'naturalisation',
  'residence permission',
])

/**
 * @param {string} url
 * @returns {URL | null}
 */
function parseUrl(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null
  } catch {
    return null
  }
}

/**
 * True when the URL is on an allowlisted government site.
 *
 * Matches the hostname exactly or as a subdomain, never as a substring, so
 * "gov.ie.example.com" and "notgov.ie" are both rejected.
 *
 * @param {string} url
 */
function isGovernmentUrl(url) {
  const parsed = parseUrl(url)
  if (!parsed) return false
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  return GOVERNMENT_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
}

/**
 * True for hosts the server must never fetch: this machine and private
 * networks. The MCP server runs on Nethra's or Naveen's Mac, so a URL like
 * http://localhost:3000/api/... would otherwise reach the dev server, or a
 * router admin page on 192.168.x.x. Only literal hostnames are checked; this
 * is a guard against an obviously wrong URL, not a network firewall.
 *
 * @param {string} hostname
 */
function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (host.includes(':')) {
    // IPv6: loopback, unspecified, unique-local (fc00::/7), link-local, and
    // IPv4-mapped addresses, which can point anywhere IPv4 can.
    return (
      host === '::1' ||
      host === '::' ||
      /^f[cd][0-9a-f]{0,2}:/.test(host) ||
      host.startsWith('fe80:') ||
      host.startsWith('::ffff:')
    )
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!v4) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/**
 * The immigration terms that appear in `text`, lower-cased and de-duplicated.
 *
 * @param {string} text
 * @returns {string[]}
 */
function findImmigrationTerms(text) {
  const lower = text.toLowerCase()
  const found = new Set()
  for (const term of IMMIGRATION_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
    if (new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(lower)) found.add(term)
  }
  return [...found]
}

/**
 * Every link in a Markdown/MDX body: [text](url), bare <https://...> autolinks
 * and href="..." attributes on JSX components such as AffiliateCTA.
 *
 * @param {string} body
 * @returns {string[]}
 */
function extractLinks(body) {
  const links = new Set()
  // Balanced brackets are allowed inside the URL, as Markdown allows them:
  // rsa.ie has paths like .../car-driving-lessons-(edt)/reduced-edt.
  for (const m of body.matchAll(/\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+"[^"]*")?\s*\)/g)) links.add(m[1])
  for (const m of body.matchAll(/<(https?:\/\/[^\s>]+)>/g)) links.add(m[1])
  for (const m of body.matchAll(/href=["'](https?:\/\/[^"']+)["']/g)) links.add(m[1])
  return [...links]
}

const NAMED_ENTITIES = /** @type {Record<string, string>} */ ({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  euro: '€',
  pound: '£',
  copy: '©',
})

/** @param {string} text */
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole
  })
}

/**
 * Turns a fetched HTML page into readable text, keeping links as
 * "text (url)" so Claude can cite the exact page section it used.
 *
 * Deliberately simple: government pages are mostly headings, paragraphs and
 * lists. It prefers <main> or <article> when the page has one, which drops the
 * cookie banner, menus and footer that otherwise bury the content.
 *
 * @param {string} html
 * @param {string} baseUrl used to make relative links absolute
 * @returns {{ title: string, text: string, links: {text: string, url: string}[] }}
 */
function htmlToText(html, baseUrl) {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : ''

  let body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, '')

  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(body) ?? /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(body)
  if (main) {
    body = main[1]
  } else {
    body = body.replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, '')
  }

  /** @type {{text: string, url: string}[]} */
  const links = []
  body = body.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    let url = decodeEntities(href)
    try {
      url = new URL(url, baseUrl).toString()
    } catch {
      return text
    }
    if (!/^https?:/.test(url) || !text) return text
    links.push({ text, url })
    return `${text} (${url})`
  })

  const text = decodeEntities(
    body
      .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${'#'.repeat(Number(level))} `)
      .replace(/<\/h[1-6]>/gi, '\n\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<(br)\b[^>]*>/gi, '\n')
      .replace(/<\/(p|div|section|ul|ol|table|tr)>/gi, '\n\n')
      .replace(/<\/t[dh]>/gi, ' | ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { title, text, links }
}

module.exports = {
  GOVERNMENT_DOMAINS,
  IMMIGRATION_TERMS,
  parseUrl,
  isGovernmentUrl,
  isPrivateHost,
  findImmigrationTerms,
  extractLinks,
  decodeEntities,
  htmlToText,
}
