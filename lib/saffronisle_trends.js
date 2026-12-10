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

const { findCoverage, tokens } = require('./saffronisle_coverage.js')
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

/** @typedef {{ title: string, url: string, publishedOn: string, publisher: string, summary: string }} FeedItem */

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
      // Feeds escape HTML inside the description, so tags are stripped twice.
      const summary = tagText(b, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400)
      return { title, url: decodeEntities(link), publishedOn: isoDay(date), publisher, summary }
    })
    .filter((i) => i.title && /^https?:\/\//.test(i.url))
}

/**
 * Words that make a story relevant to the site's readers. Google News
 * searches are broad; a story must mention one of these to be kept.
 */
const RELEVANT = /\b(visa|visas|permit|permits|irp|stamp|immigra\w*|citizenship|naturalis\w*|residen\w*|india\w*|student\w*|rent\w*|housing|accommodation|ppsn?|tax|jobs?|employ\w*|workers?|working|travel\w*|passport\w*)\b/i

// ---------------------------------------------------------------------------
// Is it about Ireland?
// ---------------------------------------------------------------------------

/** Northern Ireland has UK immigration and student rules, so it does not count. */
const NORTHERN = /\b(northern ireland|northern irish|belfast|londonderry|derry)\b/gi

const IRELAND = /\b(ireland|irish|taoiseach|t[áa]naiste|oireachtas|d[áa]il|garda[íi]?|irp|isd|ppsn|eir(?:code|grid)|critical skills employment permit|stamp (?:1g?|2a?|3|4|5))\b/i

/** Case-sensitive, so "Cork" is the city and "cork" is not. */
const IRISH_PLACE =
  /\b(Dublin|Cork|Galway|Limerick|Waterford|Kilkenny|Wexford|Wicklow|Kildare|Sligo|Donegal|Tipperary|Athlone|Dundalk|Drogheda|Tralee|Killarney|Letterkenny|Maynooth|Tallaght|Roscommon|Westmeath|Leitrim|Monaghan|Offaly|Laois|Carlow|Cavan|D[úu]n Laoghaire|UCD|DCU|UCC|TCD|Trinity College)\b/

/** Also people's names or other places, so only after "in", "Co" or "County". */
const IRISH_PLACE_WITH_CONTEXT = /\b(?:in|Co\.?|County) (Kerry|Mayo|Clare|Meath|Louth|Longford|Ennis|Bray|Swords|Shannon)\b/

/** Irish newsrooms often leave "Ireland" out of a headline about Ireland. */
const IRISH_PUBLISHER = /\b(irish|ireland|rt[ée]|the journal|thejournal|university times|newstalk|dublin|cork|galway|limerick)\b|\.ie\b/i

const ELSEWHERE =
  /\b(uk|u\.k\.|us|u\.s\.|usa|britain|british|england|scotland|wales|london|america|american|canada|canadian|australia|australian|new zealand|germany|german|france|french|finland|netherlands|dutch|italy|spain|poland|sweden|norway|denmark|switzerland|austria|portugal|kyrgyzstan|china|japan|singapore|dubai|uae)\b/i

/**
 * Whether a headline is about Ireland: it names Ireland or an Irish place, or
 * an Irish newsroom published it and it names no other country.
 *
 * @param {{ title: string, publisher?: string }} item
 */
function isAboutIreland({ title, publisher = '' }) {
  const t = title.replace(NORTHERN, ' ')
  const abroad = t !== title
  // "US" is matched in capitals only, so "let us" is not America.
  const names = t.replace(/\bus\b/g, ' ')
  if (IRELAND.test(t) || IRISH_PLACE.test(t) || IRISH_PLACE_WITH_CONTEXT.test(t)) return true
  return !abroad && !ELSEWHERE.test(names) && IRISH_PUBLISHER.test(publisher.replace(NORTHERN, ' '))
}

// ---------------------------------------------------------------------------
// Are two stories the same news?
// ---------------------------------------------------------------------------

/** Things an expired-card travel story mentions; any two make it one. */
const EXPIRED_CARD_TRAVEL = [
  /\b(travel\w*)\b/i,
  /\bexpir(?:ed|y|ing)\b/i,
  /\b(irp|residen(?:ce|cy) permits?|permits?|permit cards?|foreigners|foreign residents|non-eea)\b/i,
]

/**
 * What a story is about; the first match wins. With aspects false, every
 * story on the subject is one topic. With aspects true, a subject splits into
 * separate news (a new citizenship law is not a citizenship ceremony), and a
 * story matching no aspect stands alone.
 *
 * @type {{ subject: string, match: RegExp, aspects: boolean }[]}
 */
const SUBJECTS = [
  { subject: 'work-permit', match: /\b(work permits?|employment permits?|critical skills|foreign workers?)\b/i, aspects: false },
  { subject: 'student-housing', match: /\bstudent (?:accommodation|housing|beds?|rents?)\b/i, aspects: false },
  { subject: 'citizenship', match: /\b(citizenship|naturali[sz]ation)\b/i, aspects: true },
  { subject: 'irp', match: /\b(irp|residen(?:ce|cy) permits?|registration renewal)\b/i, aspects: true },
  { subject: 'visa', match: /\bvisas?\b/i, aspects: true },
  { subject: 'rent', match: /\b(rents?|rental|renters?|tenants?)\b/i, aspects: true },
]

const ASPECTS = /** @type {[string, RegExp][]} */ ([
  ['granted', /\b(ceremon(?:y|ies)|grants?|granted|receiv\w+|nationalit\w+|approves (?:irish )?citizenship)\b/i],
  ['refusal', /\b(refusals?|rejections?)\b/i],
  ['fees', /\b(fees?|costs?|price\w*)\b/i],
  ['rules', /\b(rules?|bill|laws?|changes?|changed|reforms?|requirements?|clause)\b/i],
  ['delays', /\b(delays?|backlogs?|waiting times?|processing times?)\b/i],
])

/** @param {{ title: string, summary?: string }} item */
function topicKey({ title, summary = '' }) {
  // Official notices often name their subject in the text, not the headline.
  // Only they carry a summary worth reading; see getTrendingTopics.
  const text = `${title} ${summary}`
  if (EXPIRED_CARD_TRAVEL.filter((re) => re.test(text)).length >= 2) return 'expired-card-travel'
  const found = SUBJECTS.find((x) => x.match.test(title)) ?? SUBJECTS.find((x) => x.match.test(summary))
  if (!found) return ''
  if (!found.aspects) return found.subject
  const aspect = ASPECTS.find(([, re]) => re.test(title))?.[0]
  return aspect ? `${found.subject}:${aspect}` : ''
}

// ---------------------------------------------------------------------------
// Noise
// ---------------------------------------------------------------------------

/** Outlets that are never useful here. Add to this list as they turn up. */
const BLOCKED_PUBLISHERS = ['Bota Sot']

/** Sport and crime: they mention Ireland and visas or students, but are not topics for a guide. */
const BLOCKED_WORDS =
  /\b(football\w*|soccer|world cup|rugby|gaa|hurling|cricket|premier league|olympic\w*|striker|midfielder|died|dies|killed|murder\w*|stabb\w*|assault\w*|jailed|manslaughter)\b/i

/** "Visit Ukraine Today" and "Visit Ukraine.Today" are one outlet. */
const publisherId = (/** @type {string} */ name) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

const BLOCKED_IDS = new Set(BLOCKED_PUBLISHERS.map(publisherId))

/** @param {{ title: string, publisher: string }} item */
const isNoise = ({ title, publisher }) => BLOCKED_IDS.has(publisherId(publisher)) || BLOCKED_WORDS.test(title)

/**
 * An outlet with this many stories in one search is usually rewriting the
 * same news for search engines. Its stories rank below other outlets', and
 * it gets few topics to itself. Irish outlets and official sites are exempt.
 */
const REPEATER_STORIES = 4
const REPEATER_TOPICS = 2

/** Headlines that are nearly word for word the same. */
function sameHeadline(/** @type {string} */ a, /** @type {string} */ b) {
  const x = new Set(tokens(a))
  const y = new Set(tokens(b))
  if (!x.size || !y.size) return normalise(a) === normalise(b)
  const shared = [...x].filter((w) => y.has(w)).length
  return shared / (x.size + y.size - shared) >= 0.5
}

/** @param {string} title */
const normalise = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * @typedef {TrendSource & { key: string, repeater: boolean }} Story
 */

/**
 * @typedef {{ title: string, url: string, publishedOn: string, publisher: string, official: boolean }} TrendSource
 *
 * One piece of news. The first five fields are its lead story: the official
 * one if there is one, otherwise the newest from an outlet that does not
 * flood the results. sources has one story per outlet; storyCount counts all.
 * @typedef {TrendSource & {
 *   sources: TrendSource[],
 *   storyCount: number,
 *   coverage: { verdict: string, article?: { slug: string, title: string, score: number } },
 * }} TrendItem
 */

/** Official first, outlets that flood the results last, then newest. @type {(a: Story, b: Story) => number} */
const byImportance = (a, b) =>
  Number(b.official) - Number(a.official) || Number(a.repeater) - Number(b.repeater) || b.publishedOn.localeCompare(a.publishedOn)

/**
 * Recent news about Ireland, official items first and then newest, with
 * stories on the same topic combined and the closest existing article named.
 * A feed that fails is reported, not fatal.
 *
 * @param {{
 *   articles: any[],
 *   today: string,
 *   days?: number,
 *   limit?: number,
 *   feeds?: TrendFeed[],
 *   fetch?: typeof fetch,
 * }} options
 * @returns {Promise<{ items: TrendItem[], failures: { feed: string, reason: string }[] }>}
 */
async function getTrendingTopics({ articles, today, days = 14, limit = 20, feeds = TREND_FEEDS, fetch: fetchImpl = fetch }) {
  const daysAgo = (/** @type {number} */ n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
  // Official notices are few and stay in force for weeks, so they are kept longer.
  const since = daysAgo(days)
  const officialSince = daysAgo(Math.max(days, 30))
  /** @type {{ feed: string, reason: string }[]} */
  const failures = []

  const results = await Promise.all(
    feeds.map(async (feed) => {
      try {
        const res = await fetchImpl(feed.url, {
          signal: AbortSignal.timeout(15_000),
          headers: { 'User-Agent': 'article-topic-research/0.1', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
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

  /** @type {Story[]} */
  const stories = []
  const seen = new Set()
  for (const { feed, list } of results) {
    for (const item of list) {
      if (item.publishedOn && item.publishedOn < (feed.official ? officialSince : since)) continue
      if (!feed.official && !(RELEVANT.test(item.title) && isAboutIreland(item) && !isNoise(item))) continue
      const id = `${normalise(item.title)}|${item.publisher.toLowerCase()}`
      if (seen.has(id)) continue
      seen.add(id)
      stories.push({
        title: item.title,
        url: item.url,
        publishedOn: item.publishedOn,
        publisher: item.publisher || feed.name,
        official: feed.official || isGovernmentUrl(item.url),
        // Google News summaries only repeat the headline and the outlet's name.
        key: topicKey(feed.official ? item : { title: item.title }),
        repeater: false,
      })
    }
  }

  /** @type {Map<string, number>} */
  const perPublisher = new Map()
  for (const story of stories) {
    const id = publisherId(story.publisher)
    perPublisher.set(id, (perPublisher.get(id) ?? 0) + 1)
  }
  for (const story of stories) {
    const count = perPublisher.get(publisherId(story.publisher)) ?? 0
    story.repeater = count >= REPEATER_STORIES && !story.official && !IRISH_PUBLISHER.test(story.publisher)
  }

  /** @type {Story[][]} */
  const groups = []
  for (const story of stories.sort(byImportance)) {
    const group = groups.find((g) => g.some((s) => (s.key && s.key === story.key) || sameHeadline(s.title, story.title)))
    if (group) group.push(story)
    else groups.push([story])
  }

  // Stories were sorted before grouping, so each group's first is its lead and
  // the groups are already in order. A group led by a repeater has no other
  // kind of outlet in it.
  /** @type {Map<string, number>} */
  const ownTopics = new Map()
  const kept = groups.filter(([lead]) => {
    if (!lead.repeater) return true
    const id = publisherId(lead.publisher)
    const n = (ownTopics.get(id) ?? 0) + 1
    ownTopics.set(id, n)
    return n <= REPEATER_TOPICS
  })

  const items = kept.slice(0, limit).map((group) => {
    /** @type {Map<string, TrendSource>} */
    const outlets = new Map()
    for (const { key: _key, repeater: _repeater, ...source } of group) {
      const id = publisherId(source.publisher)
      if (!outlets.has(id)) outlets.set(id, source)
    }
    const sources = [...outlets.values()]
    const found = findCoverage(sources[0].title, articles, { today, limit: 1 })
    const best = found.matches[0]
    return {
      ...sources[0],
      sources,
      storyCount: group.length,
      coverage: {
        verdict: found.verdict,
        ...(best && found.verdict !== 'new' ? { article: { slug: best.slug, title: best.title, score: best.score } } : {}),
      },
    }
  })
  return { items, failures }
}

module.exports = { TREND_FEEDS, parseFeed, isAboutIreland, getTrendingTopics }
