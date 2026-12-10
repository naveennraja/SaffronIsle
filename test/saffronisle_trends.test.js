import { describe, expect, it } from 'vitest'
import { TREND_FEEDS, getTrendingTopics, isAboutIreland, parseFeed } from '../lib/saffronisle_trends.js'

const rss = (items) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>${items
    .map(
      (i) =>
        `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><pubDate>${i.date}</pubDate>${
          i.source ? `<source url="https://x.ie">${i.source}</source>` : ''
        }</item>`
    )
    .join('')}</channel></rss>`

const articles = [
  {
    slug: 'irp-appointment-dublin',
    category: 'visa',
    title: 'How to book an IRP appointment in Dublin',
    description: 'Registering your Irish Residence Permit',
    tags: ['IRP', 'Dublin'],
    body: 'Book your IRP registration appointment online.',
    date: '2026-06-01',
  },
]

describe('parseFeed', () => {
  it('reads RSS items, CDATA titles, entities and dates, and splits off the publisher', () => {
    const items = parseFeed(
      rss([
        { title: 'Travel on expired IRP cards &amp; more - The Irish Times', link: 'https://news.google.com/a?x=1&amp;y=2', date: 'Thu, 26 Nov 2026 13:23:48 +0000', source: 'The Irish Times' },
        { title: 'No link', link: 'javascript:alert(1)', date: '' },
      ])
    )
    expect(items).toEqual([
      { title: 'Travel on expired IRP cards & more', url: 'https://news.google.com/a?x=1&y=2', publishedOn: '2026-11-26', publisher: 'The Irish Times', summary: '' },
    ])
  })

  it('reads Atom entries', () => {
    const xml = '<feed><entry><title>Stamp 4 changes</title><link href="https://gov.ie/x"/><updated>2026-12-01T10:00:00Z</updated></entry></feed>'
    expect(parseFeed(xml)).toEqual([{ title: 'Stamp 4 changes', url: 'https://gov.ie/x', publishedOn: '2026-12-01', publisher: '', summary: '' }])
  })
})

describe('getTrendingTopics', () => {
  const feeds = [
    { id: 'gov', name: 'Immigration Service', url: 'https://gov.test/feed', official: true },
    { id: 'news', name: 'News', url: 'https://news.test/feed', official: false },
    { id: 'down', name: 'Broken feed', url: 'https://down.test/feed', official: false },
  ]
  const fakeFetch = async (url) => {
    if (url.startsWith('https://down.test')) return { ok: false, status: 429, text: async () => '' }
    const body = url.startsWith('https://gov.test')
      ? rss([
          { title: 'Citizenship ceremony dates announced', link: 'https://www.irishimmigration.ie/c', date: 'Thu, 03 Dec 2026 19:47:13 +0000' },
          { title: 'Old notice', link: 'https://www.irishimmigration.ie/o', date: 'Mon, 01 Jun 2026 10:00:00 +0000' },
        ])
      : rss([
          { title: 'IRP appointment booking in Dublin changes - RTÉ', link: 'https://news.test/1', date: 'Mon, 07 Dec 2026 09:00:00 +0000', source: 'RTÉ' },
          { title: 'Citizenship ceremony dates announced', link: 'https://news.test/dup', date: 'Mon, 07 Dec 2026 09:00:00 +0000' },
          { title: 'Football results from the weekend', link: 'https://news.test/2', date: 'Mon, 07 Dec 2026 09:00:00 +0000' },
        ])
    return { ok: true, status: 200, text: async () => body }
  }

  it('keeps recent, relevant, unique stories, official first, with the closest existing article', async () => {
    const { items, failures } = await getTrendingTopics({ articles, today: '2026-12-09', feeds, fetch: fakeFetch })
    expect(items.map((i) => i.title)).toEqual(['Citizenship ceremony dates announced', 'IRP appointment booking in Dublin changes'])
    expect(items[1]).toMatchObject({ publisher: 'RTÉ', official: false, coverage: { verdict: 'update', article: { slug: 'irp-appointment-dublin' } } })
    expect(items[0]).toMatchObject({ official: true, coverage: { verdict: 'new' } })
    expect(failures).toEqual([{ feed: 'Broken feed', reason: 'the site refused automated requests (429)' }])
  })

  it('reports every feed failing without throwing', async () => {
    const boom = async () => {
      throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    }
    const { items, failures } = await getTrendingTopics({ articles, today: '2026-12-09', feeds, fetch: boom })
    expect(items).toEqual([])
    expect(failures[0].reason).toBe('fetch failed (ENOTFOUND)')
  })

  it('ships with the official immigration feed first', () => {
    expect(TREND_FEEDS[0]).toMatchObject({ official: true, url: 'https://www.irishimmigration.ie/feed/' })
  })
})

describe('isAboutIreland', () => {
  it('keeps headlines that name Ireland or an Irish place', () => {
    for (const title of ['Ireland and UK agree visa rules', 'Growth in student housing pushes Dublin rents up', 'Big day as ceremonies celebrated in Kerry', 'Taoiseach defends citizenship bill']) {
      expect(isAboutIreland({ title }), title).toBe(true)
    }
  })

  it('keeps an Irish newsroom that leaves Ireland out, unless it names another country', () => {
    expect(isAboutIreland({ title: 'Government approves changes to citizenship rules', publisher: 'The Journal' })).toBe(true)
    expect(isAboutIreland({ title: 'Germany changes its citizenship rules', publisher: 'The Irish Times' })).toBe(false)
  })

  it('drops other countries, Northern Ireland and lookalike words', () => {
    for (const [title, publisher] of [
      ['Cost of Studying In New Zealand For Indian Students', 'Shiksha.com'],
      ['Part-Time Jobs in UK for International Students', 'Shiksha.com'],
      ['Belfast student accommodation: 4,805 beds await delivery', 'Planning Geek'],
      ['Northern Ireland student rents rise', 'BBC'],
      ['Student jobs at a cork factory', 'BBC'],
      ['Mayo Clinic hires international students', 'CNN'],
    ]) {
      expect(isAboutIreland({ title, publisher }), title).toBe(false)
    }
  })
})

describe('grouping', () => {
  const run = async (gov, news) => {
    const feeds = [
      { id: 'news', name: 'News', url: 'https://news.test', official: false },
      { id: 'gov', name: 'Immigration Service', url: 'https://gov.test', official: true },
    ]
    const fetch = async (url) => ({ ok: true, status: 200, text: async () => (url.includes('gov') ? gov : rss(news)) })
    return (await getTrendingTopics({ articles, today: '2026-12-10', feeds, fetch })).items
  }
  const story = (title, day) => ({ title, link: 'https://news.test/' + encodeURIComponent(title), date: `2026-12-${day}T09:00:00Z` })

  it('combines stories on one topic, and an official notice leads its group and the list', async () => {
    const gov =
      '<rss><item><title>ISD initiative for customers travelling at Christmas</title><link>https://www.irishimmigration.ie/n</link>' +
      '<pubDate>2026-11-20T09:00:00Z</pubDate><description><![CDATA[<p>Use an expired Irish Residence Permit (IRP) card.</p>]]></description></item></rss>'
    const items = await run(gov, [
      story('Ireland approves changes to citizenship rules', '09'),
      story('Irish citizenship to need eight years under new bill', '10'),
      story('Ireland allows travel on expired IRP cards', '08'),
    ])
    expect(items.map((i) => [i.official, i.storyCount])).toEqual([[true, 2], [false, 2]])
    expect(items[0].title).toMatch(/^ISD/)
    expect(items[1].title).toMatch(/eight years/)
  })

  it('keeps different news about one subject apart', async () => {
    const items = await run('<rss></rss>', [
      story('Ireland changes citizenship rules', '09'),
      story('Citizenship ceremony held in Dublin', '09'),
      story('Irish visa fees rise', '09'),
    ])
    expect(items).toHaveLength(3)
  })
})

describe('real headlines', () => {
  /** [title, publisher][], newest first. */
  const run = async (list, gov = '<rss></rss>') => {
    const feeds = [
      { id: 'gov', name: 'Immigration Service', url: 'https://gov.test', official: true },
      { id: 'news', name: 'News', url: 'https://news.test', official: false },
    ]
    const items = list.map(([title, source], i) => ({ title, source, link: `https://news.test/${i}`, date: `2026-12-10T10:${59 - i}:00Z` }))
    const fetch = async (url) => ({ ok: true, status: 200, text: async () => (url.includes('gov') ? gov : rss(items)) })
    return (await getTrendingTopics({ articles: [], today: '2026-12-10', feeds, fetch })).items
  }

  it('puts every expired-card travel story under the official notice', async () => {
    const gov =
      '<rss><item><title>ISD announces initiative to facilitate customers travelling during the Christmas and new-year period</title>' +
      '<link>https://www.irishimmigration.ie/n</link><pubDate>2026-11-26T09:00:00Z</pubDate>' +
      '<description><![CDATA[<p>It may take 15 business days to receive an Irish Residence Permit (IRP) card.</p>]]></description></item></rss>'
    const items = await run([
      ['Ireland Issues Travel Notice Allowing Expired Cards for Christmas and New Year Travel', 'A'],
      ['Ireland Allows Foreign Residents to Travel With Expired Permits Under 2 Conditions', 'B'],
      ['Ireland Issues Urgent Travel Notice to Foreigners: What Ghanaians Should Know', 'C'],
      ['Ireland is Allowing Expired IRP Cards Till January 2027', 'D'],
      ['Irish airports expect record Christmas travel', 'E'],
    ], gov)
    expect(items.map((i) => [i.official, i.storyCount])).toEqual([[true, 5], [false, 1]])
  })

  it('makes one topic of work permits', async () => {
    const items = await run([
      ["Ireland's General Employment Permit needs a €36,605 salary", 'A'],
      ['Ireland Stops Accepting Work Permit Applications from Foreigners in 1 Occupation', 'B'],
      ["Ireland's critical skills employment permit: Full list of available jobs", 'C'],
      ['Ireland Makes More Jobs Eligible for Foreign Workers', 'D'],
      ['Ireland Opens 300 Seasonal Employment Permits for 2027', 'E'],
    ])
    expect(items.map((i) => i.storyCount)).toEqual([5])
  })

  it('drops sport, crime and blocked outlets', async () => {
    const items = await run([
      ['Carla Ward reveals Ireland citizenship hopes after World Cup qualification', 'The Irish Sun'],
      ['Visa assistance from Ireland, the main burden is on these countries', 'Bota Sot'],
      ['Indian student killed in Dublin crash', 'RTE.ie'],
      ['Dublin rents rise again', 'RTE.ie'],
    ])
    expect(items.map((i) => i.title)).toEqual(['Dublin rents rise again'])
  })

  it('ranks an outlet that floods the results last, and lists it once per topic', async () => {
    const items = await run([
      ['Ireland Shuts Work Permit Route in 4 Occupations', 'Legit.ng'],
      ['Ireland Stops Work Permit Applications', 'Legit.ng'],
      ['Ireland passport news', 'Legit.ng'],
      ['Ireland tax refunds explained', 'Legit.ng'],
      ['Ireland housing shortage figures', 'Legit.ng'],
      ['Ireland employment permit fees', 'Fragomen'],
      ['Dublin rents rise again', 'RTE.ie'],
    ])
    expect(items.slice(0, 2).map((i) => [i.publisher, i.sources.length, i.storyCount])).toEqual([['Fragomen', 2, 3], ['RTE.ie', 1, 1]])
    expect(items.slice(2).map((i) => i.publisher)).toEqual(['Legit.ng', 'Legit.ng'])
  })
})
