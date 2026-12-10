/**
 * Topic ideas and cover photos, for the start of writing an article.
 * The logic is in lib/saffronisle_trends.js and lib/saffronisle_images.js;
 * this file adds what only the MCP server does (reading the key, saving the
 * photo to disk) and the plain-English results.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// Already installed: Next.js uses it to resize the site's images.
import sharp from 'sharp'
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
export async function downloadCover(photoId: string, slug: string) {
  if (!categorySlugs.isValidSlug(slug)) throw new Error(`Slug "${slug}" may only use lower-case letters, digits and hyphens.`)
  const photo = await images.getImage(photoId, { key: pexelsKey() })
  const original = await images.downloadImage(photo)
  const { width, height } = images.COVER
  // rotate() applies the camera's orientation; 'attention' keeps the busiest part in frame.
  const bytes = await sharp(original).rotate().resize(width, height, { fit: 'cover', position: 'attention' }).jpeg({ quality: 82 }).toBuffer()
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
    lines.push(`${found.items.length} topics in the news in Ireland (last ${days} days), official notices first, then newest:`, '')
    for (const t of found.items) {
      const cov = t.coverage.article
        ? `${VERDICT[t.coverage.verdict]} "${t.coverage.article.title}" (slug: ${t.coverage.article.slug})`
        : VERDICT.new
      lines.push(
        `  • ${t.official ? 'OFFICIAL: ' : ''}${t.title}`,
        `    ${[t.publishedOn, t.sources.length > 1 ? `${t.storyCount} stories from ${t.sources.length} outlets` : t.publisher].filter(Boolean).join(' · ')}`,
        `    Saffron Isle: ${cov}`,
        ...(t.sources.length > 1 ? t.sources.slice(0, 5).map((s) => `      - ${s.publisher}: ${s.title} (${s.publishedOn})\n        ${s.url}`) : [`    ${t.url}`]),
        ...(t.sources.length > 5 ? [`      … and ${t.sources.length - 5} more`] : []),
        ''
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
    `${list.length} photo(s) for "${query}" (${list[0].library}, free to use; the photographer is credited under the photo):`,
    '',
    ...list.flatMap((p) => [
      `  • Photo ${p.id}: ${p.description || '(no description)'}`,
      `    by ${p.photographer} · ${p.width}×${p.height} · ${p.pageUrl}`,
      `    licence: ${p.licence}`,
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
