// @ts-check
/**
 * Topic ideas: recent news that Indians moving to or living in Ireland may
 * need an article about, each checked against what Saffron Isle has already
 * published.
 *
 * Sources, all read as public RSS feeds with an honest User-Agent:
 * - the Irish Immigration Service's news feed (official), and
 * - Google News searches on immigration, students and the Indian community.
 *
 * Not included: Reddit (refuses automated feed requests; its API needs an
 * app registration) and gov.ie / citizensinformation.ie (block automated
 * requests). News is a prompt for a topic, never a source for an immigration
 * fact: those still come from the government pages.
 */

const { findCoverage } = require('./saffronisle_coverage.js')
const { decodeEntities, isGovernmentUrl } = require('./saffronisle_sources.js')

const news = (/** @type {string} */ q) =>
  `https://news.google.com/rss/search?${new URLSearchParams({ q: `${q} when:14d`, hl: 'en-IE', gl: 'IE', ceid: 'IE:en' })}`

/** @typedef {{ id: string, name: string, url: string, official: boolean }} TrendFeed */

/** @type {TrendFeed[]} */
const TREND_FEEDS = [
  { id: 'immigration-service', name: 'Irish Immigration Service news', url: 'https://www.irishimmigration.ie/feed/', official: true },
  {
    id: 'news-immigration',
    name: 'News: visas, permits and IRP',
    url: news('Ireland (visa OR "work permit" OR "employment permit" OR IRP OR "Stamp 1G" OR "Stamp 4" OR citizenship)'),
    official: false,
  },
  {
    id: 'news-indian-community',
    name: 'News: Indians in Ireland',
    url: news('("Indians in Ireland" OR "Indian community" OR "Indian students" OR "Indian nationals") Ireland'),
    official: false,
  },
  {
    id: 'news-students-housing',
    name: 'News: students, rent and jobs',
    url: news('Ireland ("international students" OR "student accommodation" OR "critical skills" OR "rent pressure zone")'),
    official: false,
  },
]

/** @typedef {{ title: string, url: string, publishedOn: string, publisher: string }} FeedItem */

/**
 * @param {string} block
 * @param {string} tag
 */
function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'))
  if (!m) return ''
  const raw = m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')
  return decodeEntities(raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
}

/** @param {string} value */
function isoDay(value) {
  const t = Date.parse(value)
  return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10)
}

/**
 * Items from an RSS 2.0 or Atom feed. Google News titles end in
 * " - Publisher"; that is split off into publisher.
 *
 * @param {string} xml
 * @returns {FeedItem[]}
 */
function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? []
  return blocks
    .map((b) => {
      let title = tagText(b, 'title')
      let publisher = tagText(b, 'source')
      if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3))
      const link = tagText(b, 'link') || (b.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? '')
      const date = tagText(b, 'pubDate') || tagText(b, 'updated') || tagText(b, 'published')
      return { title, url: decodeEntities(link), publishedOn: isoDay(date), publisher }
    })
    .filter((i) => i.title && /^https?:\/\//.test(i.url))
}

/**
 * Words that make a story relevant to the site's readers. Google News
 * searches are broad; a story must mention one of these to be kept.
 */
const RELEVANT = /\b(visa|visas|permit|permits|irp|stamp|immigra\w*|citizenship|naturalis\w*|residen\w*|india\w*|student\w*|rent\w*|housing|accommodation|ppsn?|tax|jobs?|employ\w*|work\w*|travel\w*|passport\w*)\b/i

/** @param {string} title */
const normalise = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * @typedef {{
 *   title: string, url: string, publishedOn: string, publisher: string,
 *   feed: string, official: boolean,
 *   coverage: { verdict: string, article?: { slug: string, title: string, score: number } },
 * }} TrendItem
 */

/**
 * Recent stories from every feed, newest first, each with the closest
 * existing article. A feed that fails is reported, not fatal.
 *
 * @param {{
 *   articles: any[],
 *   today: string,
 *   days?: number,
 *   perFeed?: number,
 *   feeds?: TrendFeed[],
 *   fetch?: typeof fetch,
 * }} options
 * @returns {Promise<{ items: TrendItem[], failures: { feed: string, reason: string }[] }>}
 */
async function getTrendingTopics({ articles, today, days = 14, perFeed = 10, feeds = TREND_FEEDS, fetch: fetchImpl = fetch }) {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)
  /** @type {{ feed: string, reason: string }[]} */
  const failures = []
  /** @type {TrendItem[]} */
  const items = []
  const seen = new Set()

  const results = await Promise.all(
    feeds.map(async (feed) => {
      try {
        const res = await fetchImpl(feed.url, {
          signal: AbortSignal.timeout(15_000),
          headers: { 'User-Agent': 'saffronisle-research/0.1 (topic ideas)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
        })
        if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? `the site refused automated requests (${res.status})` : `answered ${res.status}`)
        return { feed, list: parseFeed((await res.text()).slice(0, 2_000_000)) }
      } catch (err) {
        const cause = /** @type {{ cause?: { code?: string } }} */ (err).cause?.code
        failures.push({ feed: feed.name, reason: `${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause})` : ''}` })
        return { feed, list: [] }
      }
    })
  )

  for (const { feed, list } of results) {
    let kept = 0
    for (const item of list) {
      if (kept >= perFeed) break
      if (item.publishedOn && item.publishedOn < since) continue
      if (!feed.official && !RELEVANT.test(item.title)) continue
      const key = normalise(item.title)
      if (seen.has(key)) continue
      seen.add(key)
      kept++
      const found = findCoverage(item.title, articles, { today, limit: 1 })
      const best = found.matches[0]
      items.push({
        ...item,
        feed: feed.name,
        official: feed.official || isGovernmentUrl(item.url),
        coverage: {
          verdict: found.verdict,
          ...(best && found.verdict !== 'new' ? { article: { slug: best.slug, title: best.title, score: best.score } } : {}),
        },
      })
    }
  }

  items.sort((a, b) => (b.publishedOn || '').localeCompare(a.publishedOn || ''))
  return { items, failures }
}

module.exports = { TREND_FEEDS, parseFeed, getTrendingTopics }
