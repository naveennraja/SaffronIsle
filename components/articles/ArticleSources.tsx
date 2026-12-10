import { ExternalLink } from 'lucide-react'
import sourcesLib from '@/lib/saffronisle_sources.js'
import type { ArticleSource } from '@/lib/types'

/**
 * The sources an article's facts come from, from its `sources` frontmatter.
 * Government pages are marked, since those are the ones visa and immigration
 * facts must rest on.
 */
export function ArticleSources({ sources }: { sources?: ArticleSource[] }) {
  const list = (sources ?? []).filter((s) => /^https?:\/\//.test(s.url))
  if (!list.length) return null
  return (
    <section aria-labelledby="article-sources" className="mx-auto mt-10 max-w-2xl border-t border-mist pt-6">
      <h2 id="article-sources" className="mb-3 font-serif text-h3 text-forest">
        Sources
      </h2>
      <ul className="space-y-2 text-small">
        {list.map((s) => {
          let host = s.url
          try {
            host = new URL(s.url).hostname.replace(/^www\./, '')
          } catch {}
          return (
            <li key={s.url} className="flex items-start gap-2">
              <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden />
              <span>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-emerald underline hover:text-emerald-dark"
                >
                  {s.title || host}
                </a>
                {s.title && <span className="text-gray-500"> · {host}</span>}
                {sourcesLib.isGovernmentUrl(s.url) && (
                  <span className="ml-2 rounded-full bg-emerald/10 px-2 py-0.5 text-label uppercase tracking-widest text-emerald-dark">
                    Official
                  </span>
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
