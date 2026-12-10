import { describe, expect, it } from 'vitest'
import { findCoverage, monthsBetween, staleness, tokens } from '../lib/saffronisle_coverage.js'

const article = (fields) => ({
  slug: 'irp-appointment-dublin',
  category: 'visa',
  title: 'How to book your IRP appointment in Dublin',
  description: 'Booking and attending your Irish Residence Permit appointment.',
  tags: ['IRP', 'Stamp 2', 'Dublin'],
  date: '2025-05-28',
  body: 'Pay the €300 registration fee. Book at irishimmigration.ie.',
  ...fields,
})

describe('tokens', () => {
  it('drops stopwords and strips plurals', () => {
    expect(tokens('How to get work permits in Ireland')).toEqual(['work', 'permit'])
  })
})

describe('monthsBetween', () => {
  it('counts whole months', () => {
    expect(monthsBetween('2025-05-28', '2026-12-08')).toBe(18)
    expect(monthsBetween('2026-11-09', '2026-12-08')).toBe(0)
  })
})

describe('staleness', () => {
  it('flags an old visa article with fees and no government link', () => {
    const s = staleness(article({}), '2026-12-08')
    expect(s.checkedOn).toBe('2025-05-28')
    expect(s.reasons.join(' ')).toMatch(/18 months ago/)
    expect(s.reasons.join(' ')).toMatch(/links no government source/)
    expect(s.reasons.join(' ')).toMatch(/€300/)
  })

  it('uses lastVerified and passes a fresh, cited article', () => {
    const s = staleness(
      article({ lastVerified: '2026-11-01', body: 'Fees are on [the IRP page](https://www.irishimmigration.ie/irp).' }),
      '2026-12-08'
    )
    expect(s.reasons).toEqual([])
  })
})

describe('findCoverage', () => {
  const groceries = article({
    slug: 'indian-groceries-dublin',
    category: 'food-groceries',
    title: 'Where to find Indian groceries in Dublin',
    description: 'Shops for spices and rice.',
    tags: [],
    body: 'Spices, rice and lentils.',
  })

  it('says update when an article already covers the topic', () => {
    const result = findCoverage('Booking an IRP appointment in Dublin', [article({}), groceries], { today: '2026-12-08' })
    expect(result.verdict).toBe('update')
    expect(result.matches[0].slug).toBe('irp-appointment-dublin')
  })

  it('is not fooled by a shared year or one common word', () => {
    const guide = article({ slug: 'guide', title: 'Student guide 2026', description: 'Moving here.', tags: [], body: 'Studying in Dublin and what it will cost.' })
    expect(findCoverage('Cost of studying in Finland for Indian students 2026', [guide], { today: '2026-12-08' }).verdict).toBe('new')
    expect(findCoverage('Student guide', [guide], { today: '2026-12-08' }).verdict).toBe('update')
  })

  it('says new when nothing matches', () => {
    const result = findCoverage('Hiking the Wicklow Way', [article({}), groceries], { today: '2026-12-08' })
    expect(result.verdict).toBe('new')
    expect(result.matches).toEqual([])
  })
})

describe('staleness details', () => {
  it('reads euro amounts without trailing punctuation', () => {
    const s = staleness(article({ body: 'The fee is €300, or €1,500.50 for families.' }), '2026-12-08')
    expect(s.euroAmounts).toEqual(['€300', '€1,500.50'])
  })

  it('does not treat old years in non-immigration articles as old rules', () => {
    const s = staleness(
      article({ category: 'food-groceries', title: 'Spice shops', description: 'Shops', tags: [], date: '2026-11-01', body: 'Open since 2006.' }),
      '2026-12-08'
    )
    expect(s.reasons).toEqual([])
  })
})
