/**
 * Topic ideas and cover photos, for the start of writing an article.
 * The logic is in lib/saffronisle_trends.js and lib/saffronisle_images.js;
 * this file adds what only the MCP server does (reading the key, saving the
 * photo to disk) and the plain-English results.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import trends from '../../lib/saffronisle_trends.js'
import images from '../../lib/saffronisle_images.js'
import categorySlugs from '../../lib/category-slugs.js'

type TrendResult = Awaited<ReturnType<typeof trends.getTrendingTopics>>
type Candidate = Awaited<ReturnType<typeof images.searchImages>>[number]

const pexelsKey = () => process.env.SAFFRONISLE_PEXELS_KEY?.trim()

export const findImages = (query: string, perPage?: number) => images.searchImages(query, { key: pexelsKey(), perPage })

/**
 * Downloads a chosen photo, cropped to the site's 1200 x 630 cover size, into
 * a folder outside the repo, and returns the image entry to pass to
 * saffronisle_save_draft as it is.
 */
export async function downloadCover(photoId: number, slug: string) {
  if (!categorySlugs.isValidSlug(slug)) throw new Error(`Slug "${slug}" may only use lower-case letters, digits and hyphens.`)
  const photo = await images.getImage(photoId, { key: pexelsKey() })
  const bytes = await images.downloadImage(photo)
  const dir = path.join(os.tmpdir(), 'saffronisle_images')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${slug}.jpg`)
  fs.writeFileSync(file, bytes)
  return {
    photo,
    image: {
      file,
      saveAs: `/images/articles/${slug}.jpg`,
      credit: photo.credit,
      creditUrl: photo.creditUrl,
      licence: photo.licence,
      sourceUrl: photo.pageUrl,
    },
  }
}

const VERDICT: Record<string, string> = {
  new: 'not covered yet',
  related: 'related to',
  update: 'already covered by',
}

export function formatTrends(found: TrendResult, days: number): string {
  const lines: string[] = []
  if (!found.items.length) {
    lines.push(`No relevant stories in the last ${days} days.`)
  } else {
    lines.push(`${found.items.length} recent stories (last ${days} days), newest first:`, '')
    for (const t of found.items) {
      const cov = t.coverage.article
        ? `${VERDICT[t.coverage.verdict]} "${t.coverage.article.title}" (slug: ${t.coverage.article.slug})`
        : VERDICT.new
      lines.push(
        `  • ${t.title}`,
        `    ${[t.publishedOn, t.publisher || t.feed, t.official ? 'OFFICIAL' : ''].filter(Boolean).join(' · ')}`,
        `    Saffron Isle: ${cov}`,
        `    ${t.url}`
      )
    }
  }
  if (found.failures.length) {
    lines.push('', 'Could not read:', ...found.failures.map((f) => `  • ${f.feed}: ${f.reason}`))
  }
  lines.push(
    '',
    'These are ideas, not sources. Facts about visas, permits and other immigration rules must still come from the government pages (saffronisle_fetch_source with requireGovernment).',
    '"Already covered" usually means: update that article rather than write a second one.'
  )
  return lines.join('\n')
}

export function formatImages(query: string, list: Candidate[]): string {
  if (!list.length) return `No landscape photos big enough for a cover were found for "${query}". Try other words.`
  return [
    `${list.length} photo(s) for "${query}" (Pexels, free to use; credit the photographer):`,
    '',
    ...list.flatMap((p) => [
      `  • Photo ${p.id}: ${p.description || '(no description)'}`,
      `    by ${p.photographer} · ${p.width}×${p.height} · ${p.pageUrl}`,
      `    preview: ${p.previewUrl}`,
    ]),
    '',
    'Look at the previews before choosing. Avoid readable number plates, faces of private people and other brands\' logos.',
    'Then call saffronisle_download_image with the photo id and the article slug.',
  ].join('\n')
}

export function formatDownloaded(d: Awaited<ReturnType<typeof downloadCover>>): string {
  return [
    `✔ Downloaded photo ${d.photo.id} by ${d.photo.photographer}, cropped to 1200×630.`,
    `Saved at: ${d.image.file}`,
    '',
    'Pass this as the image in saffronisle_save_draft (it is in the JSON result as "image"), and set in the frontmatter:',
    `  coverImage: "${d.image.saveAs}"`,
    `  coverAlt: (describe what the photo shows)`,
    `The credit "${d.image.credit}" is added under the photo automatically.`,
  ].join('\n')
}
