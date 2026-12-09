/**
 * Reads the articles in this checkout of the repo.
 *
 * The site's own reader (lib/articles.ts) imports `server-only` and uses the
 * `@/` path alias, so it cannot run outside Next. This is the same walk over
 * content/articles/<category>/<slug>.mdx, but it keeps scheduled articles
 * (marked as such) because Claude needs to know about them to avoid writing a
 * duplicate, and it does not throw on a bad file: one broken draft should be
 * reported, not stop every tool.
 *
 * It reads the local disk, so it reflects whatever branch is checked out.
 * Pull main first for an up-to-date answer.
 */

import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import categorySlugs from '../../lib/category-slugs.js'
import publishDate from '../../lib/publish-date.js'

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const CONTENT_DIR = path.join(REPO_ROOT, 'content/articles')

export interface LocalArticle {
  slug: string
  category: string
  path: string
  title: string
  description: string
  tags: string[]
  date: string
  lastUpdated?: string
  lastVerified?: string
  featured: boolean
  status: 'published' | 'scheduled'
  frontmatter: Record<string, unknown>
  body: string
}

export interface UnreadableArticle {
  path: string
  error: string
}

const str = (v: unknown) => (typeof v === 'string' ? v : v instanceof Date ? v.toISOString().slice(0, 10) : '')

export function readLocalArticles(): { articles: LocalArticle[]; unreadable: UnreadableArticle[] } {
  const articles: LocalArticle[] = []
  const unreadable: UnreadableArticle[] = []

  for (const category of categorySlugs.CATEGORY_SLUGS) {
    const dir = path.join(CONTENT_DIR, category)
    if (!fs.existsSync(dir)) continue
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.mdx'))) {
      const full = path.join(dir, file)
      const rel = path.relative(REPO_ROOT, full)
      try {
        const { data, content } = matter(fs.readFileSync(full, 'utf-8'))
        const date = str(data.date)
        articles.push({
          slug: file.replace(/\.mdx$/, ''),
          category,
          path: rel,
          title: str(data.title),
          description: str(data.description),
          tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
          date,
          lastUpdated: str(data.lastUpdated) || undefined,
          lastVerified: str(data.lastVerified) || undefined,
          featured: data.featured === true,
          status: publishDate.isPublished(date) ? 'published' : 'scheduled',
          frontmatter: data,
          body: content,
        })
      } catch (err) {
        unreadable.push({ path: rel, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  articles.sort((a, b) => b.date.localeCompare(a.date))
  return { articles, unreadable }
}
