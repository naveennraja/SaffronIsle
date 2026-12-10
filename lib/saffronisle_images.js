// @ts-check
/**
 * Licensed cover photos for drafts.
 *
 * Two libraries:
 * - Openverse (Creative Commons photos, mostly Wikimedia Commons and Flickr).
 *   Needs no key, so it is what search uses by default. Only CC0, public
 *   domain and CC BY are searched: they allow commercial use and cropping.
 *   CC BY requires naming the photographer and licence and saying the photo
 *   was changed, so the credit does all three.
 * - Pexels, used instead when SAFFRONISLE_PEXELS_KEY is set. Pexels had paused
 *   new keys when this was written (2026-12-10).
 *
 * Unsplash is not searched: its API terms require hotlinking, and the site
 * serves its own copy of each photo.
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
 *   id: string,
 *   library: 'Pexels' | 'Openverse',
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

const USER_AGENT = 'article-image-search/0.1'

/** The only places photos are downloaded from. */
const PHOTO_HOSTS = ['images.pexels.com', 'upload.wikimedia.org', 'live.staticflickr.com']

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
    id: String(photo.id),
    library: 'Pexels',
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
    headers: { Authorization: key ?? '', 'User-Agent': USER_AGENT },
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

// ---------------------------------------------------------------------------
// Openverse
// ---------------------------------------------------------------------------

/**
 * @param {string} path
 * @param {typeof fetch} [fetchImpl]
 */
async function openverse(path, fetchImpl = fetch) {
  const res = await fetchImpl(`https://api.openverse.org/v1/images/${path}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000),
  })
  if (res.status === 404) throw new ImageSearchError('Openverse has no photo with that id.')
  if (res.status === 429) throw new ImageSearchError('Openverse is limiting searches. Try again in a few minutes.')
  if (!res.ok) throw new ImageSearchError(`Openverse answered ${res.status}.`)
  return res.json()
}

const OPEN_LICENCES = ['cc0', 'pdm', 'by']

/** @param {string} url */
function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/**
 * Null when the photo cannot be used: wrong licence, too small, no
 * photographer to credit, or hosted somewhere downloads are not allowed from.
 *
 * @param {any} photo
 * @returns {ImageCandidate | null}
 */
function fromOpenverse(photo) {
  const { license, width, height, creator } = photo
  if (!OPEN_LICENCES.includes(license)) return null
  if (license === 'by' && !creator) return null
  // Flickr copies are 1024 wide, close enough to 1200 to enlarge cleanly.
  if (!(width >= 1024 && height >= 538)) return null
  if (!PHOTO_HOSTS.includes(hostOf(photo.url)) || !/^https:/.test(photo.foreign_landing_url ?? '')) return null
  const licence = license === 'by' ? `CC BY ${photo.license_version}` : license === 'cc0' ? 'CC0' : 'public domain'
  const photographer = creator || 'Unknown photographer'
  return {
    id: photo.id,
    library: 'Openverse',
    description: String(photo.title ?? '').replace(/^File:/, '').trim(),
    width,
    height,
    pageUrl: photo.foreign_landing_url,
    previewUrl: photo.thumbnail ?? photo.url,
    coverUrl: photo.url,
    photographer,
    credit: license === 'by' ? `${photographer}, ${licence} (cropped)` : `${photographer}, ${licence}`,
    creditUrl: photo.foreign_landing_url,
    licence: photo.license_url ? `${licence} (${photo.license_url})` : licence,
  }
}

// ---------------------------------------------------------------------------
// Either library
// ---------------------------------------------------------------------------

/**
 * Landscape photos for a search, ready to choose a cover from.
 *
 * @param {string} query
 * @param {{ key?: string, fetch?: typeof fetch, perPage?: number }} options
 * @returns {Promise<ImageCandidate[]>}
 */
async function searchImages(query, { key: rawKey, fetch: fetchImpl, perPage = 8 }) {
  const key = rawKey?.trim()
  const q = query.trim()
  if (!q) throw new ImageSearchError('Say what the photo should show.')
  const count = Math.min(Math.max(perPage, 1), 20)
  if (key) {
    const params = new URLSearchParams({ query: q, orientation: 'landscape', per_page: String(count) })
    const data = await pexels(`/search?${params}`, { key, fetch: fetchImpl })
    return (data.photos ?? [])
      // Too small to crop to 1200 x 630 without blurring.
      .filter((/** @type {PexelsPhoto} */ p) => p.width >= COVER.width && p.height >= COVER.height)
      .map(toCandidate)
  }
  const params = new URLSearchParams({
    q,
    license: OPEN_LICENCES.join(','),
    source: 'wikimedia,flickr',
    aspect_ratio: 'wide',
    mature: 'false',
    page_size: '20',
  })
  const data = await openverse(`?${params}`, fetchImpl)
  return (data.results ?? []).map(fromOpenverse).filter(Boolean).slice(0, count)
}

/**
 * One photo by id, for downloading the one chosen from a search. Pexels ids
 * are numbers; Openverse ids are UUIDs.
 *
 * @param {string} id
 * @param {{ key?: string, fetch?: typeof fetch }} options
 * @returns {Promise<ImageCandidate>}
 */
async function getImage(id, { key: rawKey, fetch: fetchImpl }) {
  const key = rawKey?.trim()
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    const photo = fromOpenverse(await openverse(`${id}/`, fetchImpl))
    if (!photo) throw new ImageSearchError('That photo cannot be used: its licence, size or source does not fit.')
    return photo
  }
  if (!/^[1-9]\d*$/.test(id)) throw new ImageSearchError('Use the photo id from saffronisle_find_images.')
  if (!key) throw new ImageSearchError('That is a Pexels photo id, and SAFFRONISLE_PEXELS_KEY is not set.')
  return toCandidate(await pexels(`/photos/${id}`, { key, fetch: fetchImpl }))
}

/**
 * Downloads the photo. Only the hosts above are accepted, and redirects are
 * refused, so a search result can never point the download somewhere else.
 *
 * @param {ImageCandidate} candidate
 * @param {{ fetch?: typeof fetch, maxBytes?: number }} [options]
 * @returns {Promise<Buffer>}
 */
async function downloadImage(candidate, { fetch: fetchImpl = fetch, maxBytes = 30 * 1024 * 1024 } = {}) {
  const url = new URL(candidate.coverUrl)
  if (url.protocol !== 'https:' || !PHOTO_HOSTS.includes(url.hostname)) {
    throw new ImageSearchError(`Refusing to download from ${url.hostname}: only ${PHOTO_HOSTS.join(', ')}.`)
  }
  const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': USER_AGENT } })
  if (!res.ok) throw new ImageSearchError(`Downloading the photo failed (${res.status}).`)
  const type = res.headers.get('content-type') ?? ''
  if (!/^image\/(jpe?g|png|webp)/.test(type)) throw new ImageSearchError(`Expected a photo, got ${type || 'an unknown type'}.`)
  const tooBig = `The photo is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) throw new ImageSearchError(tooBig)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > maxBytes) throw new ImageSearchError(tooBig)
  return bytes
}

module.exports = { COVER, LICENCE, ImageSearchError, coverUrl, searchImages, getImage, downloadImage }
