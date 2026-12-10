// @ts-check
/**
 * Licensed cover photos for drafts, from Pexels.
 *
 * Pexels photos may be downloaded and used on the site for free under the
 * Pexels licence; crediting the photographer is asked for, and the article
 * page shows it under the cover (coverCredit / coverCreditUrl).
 *
 * Unsplash is not searched here: its API terms require apps to hotlink
 * Unsplash's own image URLs, and the site serves a copy from
 * public/images/articles/. A photo Nethra picks on unsplash.com by hand can
 * still be used, credited the same way.
 *
 * Needs a free Pexels API key (https://www.pexels.com/api/) in
 * SAFFRONISLE_PEXELS_KEY, set in the Claude Desktop config's "env" block.
 */

const API = 'https://api.pexels.com/v1'
const LICENCE = 'Pexels License (free to use, credit appreciated)'
/** Cover size the site expects: 1200 x 630. */
const COVER = { width: 1200, height: 630 }

class ImageSearchError extends Error {}

/**
 * @typedef {{
 *   id: number,
 *   width: number,
 *   height: number,
 *   url: string,
 *   alt?: string,
 *   photographer: string,
 *   photographer_url?: string,
 *   src: { original: string, medium?: string, large?: string },
 * }} PexelsPhoto
 *
 * @typedef {{
 *   id: number,
 *   description: string,
 *   width: number,
 *   height: number,
 *   pageUrl: string,
 *   previewUrl: string,
 *   coverUrl: string,
 *   photographer: string,
 *   credit: string,
 *   creditUrl: string,
 *   licence: string,
 * }} ImageCandidate
 */

/**
 * @param {string | undefined} key
 * @returns {string}
 */
function requireKey(key) {
  const k = key?.trim()
  if (!k) {
    throw new ImageSearchError(
      'Image search is not set up: SAFFRONISLE_PEXELS_KEY is missing. Get a free key at https://www.pexels.com/api/ ' +
        'and add it to the "env" block of the Claude Desktop config, next to SAFFRONISLE_GITHUB_TOKEN. ' +
        'Until then, ask for a photo with a licence that allows use (Unsplash or Pexels) and its credit.'
    )
  }
  return k
}

/**
 * The photo cropped to the site's cover size by Pexels' own image service.
 * @param {PexelsPhoto} photo
 */
function coverUrl(photo) {
  const u = new URL(photo.src.original)
  u.search = new URLSearchParams({ auto: 'compress', cs: 'tinysrgb', fit: 'crop', w: String(COVER.width), h: String(COVER.height) }).toString()
  return u.toString()
}

/**
 * @param {PexelsPhoto} photo
 * @returns {ImageCandidate}
 */
function toCandidate(photo) {
  return {
    id: photo.id,
    description: photo.alt?.trim() || '',
    width: photo.width,
    height: photo.height,
    pageUrl: photo.url,
    previewUrl: photo.src.medium ?? photo.src.large ?? photo.src.original,
    coverUrl: coverUrl(photo),
    photographer: photo.photographer,
    credit: `${photo.photographer} on Pexels`,
    creditUrl: photo.url,
    licence: LICENCE,
  }
}

/**
 * @param {string} path
 * @param {{ key?: string, fetch?: typeof fetch }} options
 */
async function pexels(path, { key, fetch: fetchImpl = fetch }) {
  const res = await fetchImpl(`${API}${path}`, {
    headers: { Authorization: requireKey(key), 'User-Agent': 'saffronisle-research/0.1' },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 401 || res.status === 403) {
    throw new ImageSearchError('Pexels refused the API key. Check SAFFRONISLE_PEXELS_KEY in the Claude Desktop config.')
  }
  if (res.status === 404) throw new ImageSearchError('Pexels has no photo with that id.')
  if (res.status === 429) throw new ImageSearchError('Pexels rate limit reached. Try again later.')
  if (!res.ok) throw new ImageSearchError(`Pexels answered ${res.status}.`)
  return res.json()
}

/**
 * Landscape photos for a search, ready to choose a cover from.
 *
 * @param {string} query
 * @param {{ key?: string, fetch?: typeof fetch, perPage?: number }} options
 * @returns {Promise<ImageCandidate[]>}
 */
async function searchImages(query, { key, fetch: fetchImpl, perPage = 8 }) {
  const q = query.trim()
  if (!q) throw new ImageSearchError('Say what the photo should show.')
  const params = new URLSearchParams({ query: q, orientation: 'landscape', per_page: String(Math.min(Math.max(perPage, 1), 20)) })
  const data = await pexels(`/search?${params}`, { key, fetch: fetchImpl })
  return (data.photos ?? [])
    // Too small to crop to 1200 x 630 without blurring.
    .filter((/** @type {PexelsPhoto} */ p) => p.width >= COVER.width && p.height >= COVER.height)
    .map(toCandidate)
}

/**
 * One photo by id, for downloading the one chosen from a search.
 *
 * @param {number} id
 * @param {{ key?: string, fetch?: typeof fetch }} options
 * @returns {Promise<ImageCandidate>}
 */
async function getImage(id, { key, fetch: fetchImpl }) {
  if (!Number.isInteger(id) || id <= 0) throw new ImageSearchError('Use the photo id from saffronisle_find_images.')
  return toCandidate(await pexels(`/photos/${id}`, { key, fetch: fetchImpl }))
}

/**
 * Downloads the cover-sized JPEG. Only Pexels' image host is accepted, so a
 * candidate's URL can never point the download somewhere else.
 *
 * @param {ImageCandidate} candidate
 * @param {{ fetch?: typeof fetch, maxBytes?: number }} [options]
 * @returns {Promise<Buffer>}
 */
async function downloadImage(candidate, { fetch: fetchImpl = fetch, maxBytes = 5 * 1024 * 1024 } = {}) {
  const url = new URL(candidate.coverUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'images.pexels.com') {
    throw new ImageSearchError(`Refusing to download from ${url.hostname}: only images.pexels.com.`)
  }
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'saffronisle-research/0.1' } })
  if (!res.ok) throw new ImageSearchError(`Downloading the photo failed (${res.status}).`)
  const type = res.headers.get('content-type') ?? ''
  if (!/^image\/jpe?g/.test(type)) throw new ImageSearchError(`Expected a JPEG, got ${type || 'an unknown type'}.`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > maxBytes) throw new ImageSearchError('The photo is larger than 5 MB.')
  return bytes
}

module.exports = { COVER, LICENCE, ImageSearchError, coverUrl, searchImages, getImage, downloadImage }
