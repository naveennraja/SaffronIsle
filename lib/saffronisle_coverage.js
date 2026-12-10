// @ts-check
/**
 * "Have we already written this?" for a proposed topic, and "is what we wrote
 * still right?" for the articles that match.
 *
 * Used by the saffronisle_mcp tools saffronisle_check_existing_coverage and
 * saffronisle_get_trending_topics, so that Claude proposes updating an old
 * article rather than publishing a second one on the same subject. Two
 * articles on one topic split search traffic and, worse for visa topics, can
 * disagree with each other once one is updated and the other is not.
 *
 * The matching is plain word overlap, weighted by where the word appears. It
 * only has to rank a few dozen articles for a human-sized topic string, and
 * every match is shown with its score so Claude (and Nethra) can overrule it.
 */

const { extractLinks, findImmigrationTerms, isGovernmentUrl } = require('./saffronisle_sources.js')

const STOPWORDS = new Set(
  (
    'a an and are as at be by for from guide how i in into is it its me my of on or our ' +
    'the this to what when where which who why with you your ireland irish indian indians ' +
    'india complete step steps tips best new get getting do does can'
  ).split(' ')
)

/**
 * Lower-case content words, with a light plural strip so "permits" matches
 * "permit". Not a real stemmer, and does not need to be.
 *
 * @param {string} text
 * @returns {string[]}
 */
function tokens(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOPWORDS.has(w) && (w.length > 1 || /\d/.test(w)))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
}

/**
 * How long an article in each category can go unchecked before it is flagged
 * as possibly out of date. Visa rules and fees change several times a year;
 * a grocery list or a personal story ages far more slowly.
 */
const STALE_AFTER_MONTHS = Object.freeze(
  /** @type {Record<string, number>} */ ({
    visa: 6,
    finances: 6,
    'work-careers': 9,
    housing: 9,
    'student-life': 12,
    'food-groceries': 18,
    'explore-ireland': 24,
    'community-stories': 36,
  })
)

/**
 * @typedef {{
 *   slug: string,
 *   category: string,
 *   title: string,
 *   description: string,
 *   tags?: string[],
 *   date: string,
 *   lastUpdated?: string,
 *   lastVerified?: string,
 *   body: string,
 * }} CoverageArticle
 */

/**
 * @param {string} from YYYY-MM-DD
 * @param {string} to   YYYY-MM-DD
 */
function monthsBetween(from, to) {
  const [fy, fm, fd] = from.slice(0, 10).split('-').map(Number)
  const [ty, tm, td] = to.slice(0, 10).split('-').map(Number)
  if (![fy, fm, ty, tm].every(Number.isFinite)) return 0
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0)
}

/**
 * Reasons an article may need updating. Empty when nothing stands out.
 *
 * @param {CoverageArticle} article
 * @param {string} today YYYY-MM-DD
 * @returns {{ checkedOn: string, monthsSinceChecked: number, reasons: string[], euroAmounts: string[] }}
 */
function staleness(article, today) {
  const checkedOn = article.lastVerified || article.lastUpdated || article.date
  const months = monthsBetween(checkedOn, today)
  const limit = STALE_AFTER_MONTHS[article.category] ?? 12
  /** @type {string[]} */
  const reasons = []

  if (months >= limit) {
    reasons.push(`Last checked ${checkedOn}, ${months} months ago (limit for ${article.category} is ${limit}).`)
  }

  const subject = `${article.title}\n${article.description}\n${article.body}`
  const terms = findImmigrationTerms(subject)
  if (terms.length && !extractLinks(article.body).some(isGovernmentUrl)) {
    reasons.push(`Mentions ${terms.slice(0, 3).join(', ')} but links no government source.`)
  }

  // Fees are the facts most likely to have changed. Listed so they can be
  // checked against the official page, not judged here.
  const euroAmounts = [...new Set(subject.match(/€\s?\d+(?:,\d{3})*(?:\.\d{2})?/g) ?? [])]
  if (euroAmounts.length && terms.length) {
    reasons.push(`Quotes amounts (${euroAmounts.slice(0, 5).join(', ')}); confirm they are current.`)
  }

  const currentYear = Number(today.slice(0, 4))
  const oldYears = [...new Set(subject.match(/\b20\d{2}\b/g) ?? [])].filter((y) => Number(y) < currentYear - 1)
  // Only for immigration content: in a food or travel article an old year is
  // usually history ("open since 2006"), not a rule that may have changed.
  if (terms.length && oldYears.length && /\b(from|since|as of|in|until|changed|new)\s+(january|february|march|april|may|june|july|august|september|october|november|december)?\s*20\d{2}\b/i.test(subject)) {
    reasons.push(`Refers to rules or dates from ${oldYears.join(', ')}.`)
  }

  return { checkedOn, monthsSinceChecked: months, reasons, euroAmounts }
}

/**
 * Ranks existing articles against a proposed topic.
 *
 * @param {string} topic
 * @param {CoverageArticle[]} articles
 * @param {{ today: string, limit?: number }} options
 */
function findCoverage(topic, articles, { today, limit = 5 }) {
  // A year says nothing about the subject: every "2026" guide would match.
  const wanted = [...new Set(tokens(topic))].filter((w) => !/^20\d{2}$/.test(w))
  if (!wanted.length) return { topicWords: wanted, verdict: 'new', matches: [] }

  const matches = articles
    .map((a) => {
      const title = new Set(tokens(`${a.title} ${a.slug.replace(/-/g, ' ')}`))
      const tags = new Set(tokens((a.tags ?? []).join(' ')))
      const description = new Set(tokens(a.description))
      const body = new Set(tokens(a.body))
      let score = 0
      // Words in the title, tags or description, not just somewhere in the body.
      let strong = 0
      /** @type {string[]} */
      const matched = []
      for (const w of wanted) {
        const s = title.has(w) ? 1 : tags.has(w) ? 0.8 : description.has(w) ? 0.6 : body.has(w) ? 0.25 : 0
        if (s) matched.push(w)
        if (s > 0.25) strong++
        score += s
      }
      return { article: a, score: Math.round((score / wanted.length) * 100) / 100, strong, matched }
    })
    .filter((m) => m.score >= 0.2)
    .sort((x, y) => y.score - x.score)

  // Two shared words, or the only one: one common word such as "student" in
  // a longer topic does not make an article about it.
  const about = matches.find((m) => m.strong >= Math.min(2, wanted.length))
  const best = about?.score ?? 0

  // 'update' when one article already covers most of the topic: revise it
  // rather than publish a second. 'related' when there is overlap worth
  // linking to. 'new' otherwise.
  const verdict = best >= 0.6 ? 'update' : best >= 0.3 ? 'related' : 'new'
  // The article the verdict is about goes first.
  const ranked = about ? [about, ...matches.filter((m) => m !== about)] : matches
  return {
    topicWords: wanted,
    verdict,
    matches: ranked.slice(0, limit).map(({ article, score, matched }) => ({
      slug: article.slug,
      category: article.category,
      title: article.title,
      score,
      matchedWords: matched,
      ...staleness(article, today),
    })),
  }
}

module.exports = { tokens, STALE_AFTER_MONTHS, monthsBetween, staleness, findCoverage }
