import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { SESSION_COOKIE, verifySessionToken } from '@/lib/admin-auth.js'
import { loadDraftPreview } from '@/lib/saffronisle_review'
import { ArticleHeader } from '@/components/articles/ArticleHeader'
import { ArticleBody } from '@/components/articles/ArticleBody'
import { ArticleSources } from '@/components/articles/ArticleSources'

/**
 * A draft rendered exactly as the article will look once published: the same
 * header and body components as /articles/[slug], fed from the draft's branch.
 *
 * Signed-in only. Checked here rather than in a client gate because this is a
 * server-rendered page: the article text must never reach a browser that has
 * not signed in.
 */

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Draft preview',
  robots: { index: false, follow: false },
}

interface PageProps {
  params: Promise<{ number: string }>
}

export default async function DraftPreviewPage({ params }: PageProps) {
  const store = await cookies()
  if (!verifySessionToken(store.get(SESSION_COOKIE)?.value)) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <p className="mb-4 text-gray-700">Sign in to see this draft.</p>
        <Link href="/admin/saffronisle_review" className="text-emerald underline hover:text-emerald-dark">
          Go to the admin sign-in
        </Link>
      </main>
    )
  }

  const { number } = await params
  const n = Number(number)
  if (!Number.isInteger(n) || n <= 0) notFound()

  const draft = await loadDraftPreview(n).catch(() => null)
  if (!draft) notFound()

  return (
    <>
      <div className="sticky top-0 z-50 border-b border-saffron/40 bg-saffron/10 px-4 py-2.5 text-center text-small text-forest backdrop-blur">
        <strong>Draft preview.</strong> This is not live yet.{' '}
        <Link href={`/admin/saffronisle_review?draft=${n}`} className="text-emerald underline hover:text-emerald-dark">
          Back to the review
        </Link>
      </div>
      <article className="mx-auto max-w-4xl px-4 py-8 lg:py-12">
        <ArticleHeader article={draft.meta} />
        {draft.meta.affiliate && (
          <p className="mb-6 rounded-xl border border-saffron/25 bg-saffron/5 px-4 py-3 text-small text-gray-700">
            This article contains affiliate links. We may earn a commission at no extra cost to you.
          </p>
        )}
        <div className="mx-auto max-w-2xl">
          <ArticleBody content={draft.content} />
        </div>
        <ArticleSources sources={draft.meta.sources} />
      </article>
    </>
  )
}
