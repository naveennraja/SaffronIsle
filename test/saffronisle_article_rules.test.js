import { describe, expect, it } from 'vitest'
import { frontmatterError, validateDraft } from '../lib/saffronisle_article_rules.js'

const fm = (fields) =>
  [
    '---',
    ...Object.entries({
      title: 'How to renew your Stamp 1G',
      description: 'What to do before your graduate permission runs out.',
      date: '2026-12-01',
      category: 'visa',
      author: 'Nethra Bhaskar',
      coverImage: '/images/articles/stamp-1g-renewal.jpg',
      coverAlt: 'A passport on a desk',
      lastVerified: '2026-12-01',
      ...fields,
    })
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`),
    '---',
    '',
  ].join('\n')

const GOOD_BODY = [
  'Stamp 1G lets graduates stay and look for work.',
  '',
  'The rules are on [Irish Immigration](https://www.irishimmigration.ie/third-level-graduate-programme/).',
  '',
  'This is not legal advice.',
].join('\n')

describe('frontmatterError', () => {
  it('matches the messages the build throws', () => {
    expect(frontmatterError({}, 'x.mdx')).toBe('Article "x.mdx" is missing required frontmatter field: title')
    expect(
      frontmatterError(
        { title: 't', description: 'd', date: 'x', category: 'nope', author: 'a', coverImage: 'c', coverAlt: 'a' },
        'x.mdx'
      )
    ).toMatch(/has invalid category "nope"/)
  })
})

describe('validateDraft', () => {
  it('accepts a visa article that cites a government page', async () => {
    const report = await validateDraft(fm({}) + GOOD_BODY, { slug: 'stamp-1g-renewal' })
    expect(report.errors).toEqual([])
    expect(report.warnings).toEqual([])
    expect(report.governmentLinks).toHaveLength(1)
  })

  it('rejects immigration claims with no government source', async () => {
    const body = 'Stamp 1G lets graduates stay. See [this blog](https://example.com/stamp1g). This is not legal advice.'
    const report = await validateDraft(fm({}) + body, { slug: 'stamp-1g-renewal' })
    expect(report.ok).toBe(false)
    expect(report.errors.join(' ')).toMatch(/links no government source/)
    expect(report.warnings.join(' ')).toMatch(/non-government sites: https:\/\/example.com\/stamp1g/)
  })

  it('applies the rule outside the visa category too', async () => {
    const body = 'You need a PPS number before your first payslip.'
    const report = await validateDraft(fm({ category: 'work-careers' }) + body, { slug: 'first-job' })
    expect(report.ok).toBe(false)
  })

  it('warns when a visa article lacks a disclaimer or lastVerified', async () => {
    const body = 'Stamp 1G details are on [gov.ie](https://www.gov.ie/stamp1g).'
    const report = await validateDraft(fm({ lastVerified: undefined }) + body, { slug: 'stamp-1g-renewal' })
    expect(report.ok).toBe(true)
    expect(report.warnings.join(' ')).toMatch(/not legal advice/)
    expect(report.warnings.join(' ')).toMatch(/lastVerified/)
  })

  it('warns about # headings and typed checkboxes', async () => {
    const body = GOOD_BODY + '\n\n# Section\n\n☐ Do this\n'
    const report = await validateDraft(fm({}) + body, { slug: 'stamp-1g-renewal' })
    expect(report.ok).toBe(true)
    expect(report.warnings.join(' ')).toMatch(/1 heading\(s\) use "#"/)
    expect(report.warnings.join(' ')).toMatch(/ChecklistItem/)
  })

  it('rejects MDX that would break the build', async () => {
    const report = await validateDraft(fm({ category: 'food-groceries' }) + 'Rice costs <2 euro a kilo.', {
      slug: 'rice',
    })
    expect(report.ok).toBe(false)
    expect(report.errors.join(' ')).toMatch(/does not compile/)
  })

  it('rejects bad slugs, external covers and an undisclosed affiliate block', async () => {
    const body = '<AffiliateCTA name="Wise" description="d" href="https://wise.com" ctaLabel="Go" />'
    const report = await validateDraft(
      fm({ category: 'finances', coverImage: 'https://images.unsplash.com/x.jpg' }) + body,
      { slug: 'Bad Slug' }
    )
    expect(report.errors.join('\n')).toMatch(/Slug "Bad Slug"/)
    expect(report.errors.join('\n')).toMatch(/coverImage must be a path/)
    expect(report.errors.join('\n')).toMatch(/affiliate is not true/)
  })
})

describe('credit and sources fields', () => {
  const base = (extra) =>
    ['---', 'title: "T"', 'description: "D"', 'date: "2026-12-09"', 'category: "food-groceries"', 'author: "Nethra Bhaskar"',
     'coverImage: "/images/articles/x.jpg"', 'coverAlt: "A"', extra, '---', '', 'Body.'].join('\n')

  it('accepts well-formed values', async () => {
    const r = await validateDraft(base('coverCredit: "A B on Unsplash"\ncoverCreditUrl: "https://unsplash.com/photos/x"\nsources: [{"url":"https://example.com","title":"E"}]'), { slug: 'x' })
    expect(r.errors).toEqual([])
  })

  it('rejects values the article page could not show', async () => {
    for (const bad of ['coverCredit: 3', 'coverCredit: "A"\ncoverCreditUrl: "http://x"', 'coverCreditUrl: "https://x"', 'sources: ["https://x"]', 'sources: [{"url":"ftp://x"}]']) {
      expect((await validateDraft(base(bad), { slug: 'x' })).ok, bad).toBe(false)
    }
  })
})

describe('a missing or wrong category', () => {
  const draft = (line) => ['---', 'title: "T"', 'description: "D"', 'date: "2026-12-09"', line, 'author: "Nethra Bhaskar"', 'coverImage: "/images/articles/x.jpg"', 'coverAlt: "A"', '---', '', 'Body.'].join('\n')

  it('is explained without a placeholder path', async () => {
    const missing = (await validateDraft(draft(''), { slug: 'x' })).errors.join(' ')
    expect(missing).toMatch(/missing required frontmatter field: category \(one of: .*visa/)
    const wrong = (await validateDraft(draft('category: "cars"'), { slug: 'x' })).errors.join(' ')
    expect(wrong).toMatch(/invalid category "cars"/)
    expect(missing + wrong).not.toContain('?')
  })

  it('does not hide other problems: every one is listed at once', async () => {
    const bad = ['---', `title: "${'t'.repeat(81)}"`, 'date: 2026-12-09', 'coverImage: "https://x.test/a.jpg"', '---', ''].join('\n')
    const { errors } = await validateDraft(bad, { slug: 'x' })
    for (const expected of [/field: description/, /field: category/, /field: author/, /field: coverAlt/, /field: date \(it must be text in quotes\)/, /title exceeds 80/, /coverImage must be a path/, /body is empty/]) {
      expect(errors.filter((e) => expected.test(e)), String(expected)).toHaveLength(1)
    }
  })

  it('reports unreadable frontmatter on its own', async () => {
    expect((await validateDraft('---\ntitle: "unclosed\n---\n', { slug: 'x' })).errors).toHaveLength(1)
  })
})
