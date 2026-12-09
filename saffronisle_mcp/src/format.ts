/**
 * Plain-English versions of each tool's result.
 *
 * Every tool returns two things: this text, which is what a person sees when
 * they open a tool result in Claude Desktop or the MCP Inspector, and the same
 * data as JSON in structuredContent, for Claude and other programs. The text
 * is written for Nethra, who should never need to read JSON to understand what
 * a tool found.
 */

import type { LocalArticle, UnreadableArticle } from './articles.ts'
import type { FetchedSource } from './fetch_source.ts'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const bullets = (lines: string[]) => lines.map((l) => `  • ${l}`).join('\n')

export function formatArticleList(
  articles: (Omit<LocalArticle, 'frontmatter' | 'body'> & { words: number })[],
  counts: Record<string, number>,
  unreadable: UnreadableArticle[],
  filter: string | undefined,
  today: string
): string {
  const lines: string[] = []
  if (!filter) {
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    lines.push(`The site has ${plural(total, 'article')} (as of ${today}).`, '')
    lines.push('Articles per category:')
    lines.push(bullets(Object.entries(counts).map(([c, n]) => `${c}: ${n}${n === 0 ? '  ← empty' : ''}`)))
    lines.push('')
  }
  lines.push(filter ? `Articles in ${filter} (${articles.length}):` : 'All articles, newest first:')
  if (!articles.length) lines.push('  (none yet)')
  for (const a of articles) {
    const flags = [a.status === 'scheduled' ? `scheduled for ${a.date}` : `published ${a.date}`]
    if (a.featured) flags.push('featured')
    if (!filter) flags.push(a.category)
    lines.push(`  • ${a.title}`, `    ${flags.join(' · ')} · ${a.words} words · slug: ${a.slug}`)
  }
  if (unreadable.length) {
    lines.push('', 'These files could not be read and need fixing:')
    lines.push(bullets(unreadable.map((u) => `${u.path}: ${u.error}`)))
  }
  return lines.join('\n')
}

export function formatArticle(article: LocalArticle): string {
  const fm = article.frontmatter
  const facts = [
    `Category: ${article.category}`,
    `${article.status === 'scheduled' ? 'Scheduled for' : 'Published'}: ${article.date}`,
    `Author: ${fm.author ?? 'not set'}`,
    article.lastVerified ? `Facts last checked: ${article.lastVerified}` : null,
    article.tags.length ? `Tags: ${article.tags.join(', ')}` : null,
    `File: ${article.path}`,
  ].filter(Boolean) as string[]
  return [`${article.title}`, `${article.description}`, '', ...facts, '', '─'.repeat(40), '', article.body.trim()].join('\n')
}

interface CoverageMatch {
  slug: string
  category: string
  title: string
  score: number
  checkedOn: string
  monthsSinceChecked: number
  reasons: string[]
}

export function formatCoverage(topic: string, result: { verdict: string; matches: CoverageMatch[] }): string {
  const advice: Record<string, string> = {
    new: 'Nothing on the site covers this yet. It is safe to write a new article.',
    related:
      'Some existing articles touch on this. A new article is fine, but link to the ones below rather than repeating them.',
    update:
      'The site already has an article on this. Update that article instead of writing a second one on the same subject.',
  }
  const lines = [`Topic: "${topic}"`, '', advice[result.verdict] ?? result.verdict]
  if (result.matches.length) {
    lines.push('', 'Closest existing articles:')
    for (const m of result.matches) {
      const strength = m.score >= 0.6 ? 'strong match' : m.score >= 0.3 ? 'partial match' : 'weak match'
      lines.push(`  • ${m.title} (${m.category}, ${strength})`)
      // The staleness reason already says when it was last checked.
      if (!m.reasons.some((r) => r.startsWith('Last checked'))) {
        lines.push(`    Last checked ${m.checkedOn}${m.monthsSinceChecked ? `, ${plural(m.monthsSinceChecked, 'month')} ago` : ''}`)
      }
      for (const r of m.reasons) lines.push(`    ⚠ ${r}`)
    }
  }
  return lines.join('\n')
}

export function formatSource(page: FetchedSource): string {
  const lines = [
    page.title || page.finalUrl,
    page.finalUrl,
    page.isGovernment
      ? '✔ Government source: can be cited for visa and immigration facts.'
      : '✘ Not a government source: do not use it for visa or immigration facts.',
    `Read on ${page.fetchedOn}. Use this date as "last verified" if the article relies on it.`,
  ]
  if (page.finalUrl !== page.url) lines.push(`(Redirected from ${page.url})`)
  lines.push('', '─'.repeat(40), '', page.text)
  if (page.truncated) lines.push('', '[The page was long, so only the first part is shown.]')
  return lines.join('\n')
}

export function formatValidation(
  slug: string,
  report: { ok: boolean; errors: string[]; warnings: string[]; governmentLinks: string[]; immigrationTerms: string[] }
): string {
  const lines = [
    report.ok
      ? `✔ "${slug}" passes the checks and can be saved as a draft.`
      : `✘ "${slug}" cannot be saved yet. Fix the ${plural(report.errors.length, 'problem')} below first.`,
  ]
  if (report.errors.length) lines.push('', 'Must fix:', ...report.errors.map((e, i) => `  ${i + 1}. ${e}`))
  if (report.warnings.length) {
    lines.push('', 'Worth a look (Nethra decides):', ...report.warnings.map((w) => `  • ${w}`))
  }
  if (report.immigrationTerms.length) {
    lines.push(
      '',
      `Immigration topics mentioned: ${report.immigrationTerms.join(', ')}.`,
      report.governmentLinks.length
        ? `Government sources linked: ${report.governmentLinks.length}.`
        : 'Government sources linked: none.'
    )
  }
  return lines.join('\n')
}
