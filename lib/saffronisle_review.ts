import 'server-only'

import matter from 'gray-matter'
// Plain CommonJS modules, shared with the saffronisle_mcp server
import github from '@/lib/saffronisle_github.js'
import drafts from '@/lib/saffronisle_drafts.js'
import rules from '@/lib/saffronisle_article_rules.js'
import demo from '@/lib/saffronisle_demo.js'
import photos from '@/lib/saffronisle_photos.js'
import { readTime } from '@/lib/utils'
import type { ArticleMeta } from '@/lib/types'

/**
 * The site's side of the draft review flow (/admin/saffronisle_review).
 *
 * Uses the site's own GITHUB_TOKEN and GITHUB_REPO, the same credentials the
 * admin publish form uses, so approving a draft needs no new secret on Vercel.
 * The token must be able to read pull requests and comment on them; the
 * current one can.
 */

export async function reviewGitHub() {
  // Local only: sample drafts in memory, see lib/saffronisle_demo.js.
  if (demo.isDemoMode()) return demo.demoGitHub()
  // Trimmed: a pasted value can carry an invisible tab or line break.
  const token = process.env.GITHUB_TOKEN?.trim()
  const repo = process.env.GITHUB_REPO?.trim()
  if (!token || !repo) throw new Error('Missing env var(s) on the server: GITHUB_TOKEN, GITHUB_REPO')
  return github.createGitHub({ token, repo })
}

export const baseBranch = () => process.env.GITHUB_BRANCH?.trim() || 'main'

/** Local demo mode (sample drafts in memory). Never true in production. */
export const isDemo = () => demo.isDemoMode()

/**
 * A draft as the review page shows it, with the checks run again now rather
 * than trusting what was stored when it was saved.
 */
export async function loadDraftForReview(number: number) {
  const gh = await reviewGitHub()
  const draft = await drafts.loadDraft(gh, number)
  const report = await rules.validateDraft(draft.mdx, { slug: draft.meta.slug })
  const { data } = matter(draft.mdx)
  const liveChanged = draft.open ? await drafts.liveChangedSinceDraft(gh, draft.meta, baseBranch()) : false
  const scheduledFor = draft.meta.replaces ? await drafts.scheduledLiveDate(gh, draft.meta, baseBranch()) : ''
  return {
    number: draft.number,
    open: draft.open,
    status: draft.status,
    headSha: draft.headSha,
    title: String(data.title ?? draft.meta.title),
    description: String(data.description ?? ''),
    date: String(data.date ?? ''),
    category: draft.meta.category,
    slug: draft.meta.slug,
    replaces: draft.meta.replaces,
    /** Updates an article already on the site: keeps its date, publishes at once. */
    isUpdate: Boolean(draft.meta.replaces),
    /** For an update: the date the article is scheduled for, if it is not live yet, else ''. */
    scheduledFor,
    /** The live article changed after this draft began; approving would replace that edit. */
    liveChanged,
    revision: draft.meta.revision,
    savedAt: draft.meta.savedAt,
    note: draft.meta.note,
    sources: draft.meta.sources,
    images: draft.meta.images,
    /** Where a photo can go, and the ones Nethra has added. */
    headings: photos.listHeadings(draft.mdx),
    photos: photos.listPhotos(draft.mdx).map(({ src, alt, caption, under }) => ({ src, alt, caption, under })),
    checks: { ok: report.ok, errors: report.errors, warnings: report.warnings },
    conversation: draft.conversation as { kind: 'nethra' | 'claude' | 'decision'; at: string; text: string }[],
  }
}

export type DraftForReview = Awaited<ReturnType<typeof loadDraftForReview>>

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
}

/**
 * The draft prepared for rendering with the site's own article components.
 *
 * Images the draft adds exist only on its branch, not on the live site, so
 * they are swapped for data: URLs read from the branch. next/image renders a
 * data: URL as-is, and the preview stays behind the admin login with no image
 * route of its own to protect.
 */
export async function loadDraftPreview(number: number): Promise<{ meta: ArticleMeta; content: string } | null> {
  const gh = await reviewGitHub()
  const draft = await drafts.loadDraft(gh, number)
  let mdx = draft.mdx

  const added = (await gh.changedFiles(baseBranch(), draft.headSha))
    .filter((f) => f.status !== 'removed' && /^public\/images\/articles\/.+\.(jpe?g|png|webp|avif|gif)$/i.test(f.filename))
    .map((f) => f.filename)
  for (const repoPath of added) {
    const file = await gh.readFile(repoPath, draft.headSha)
    if (!file) continue
    const ext = repoPath.split('.').pop()!.toLowerCase()
    const sitePath = repoPath.slice('public'.length)
    mdx = mdx.split(sitePath).join(`data:${MIME[ext]};base64,${file.base64}`)
  }

  const { data, content } = matter(mdx)
  const fm = data as Record<string, unknown>
  return {
    meta: {
      ...(fm as unknown as ArticleMeta),
      slug: draft.meta.slug,
      category: draft.meta.category,
      readTime: typeof fm.readTime === 'number' ? fm.readTime : readTime(content),
    },
    content,
  }
}
