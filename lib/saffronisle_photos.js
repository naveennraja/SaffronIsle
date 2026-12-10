// @ts-check
/**
 * Photos Nethra adds to a draft on the review page.
 *
 * Each is saved as /images/articles/<slug>/photo-<hash>.jpg and placed in the
 * article as an <ArticleImage /> block. The file name is what marks a photo
 * as hers, so nothing else has to be stored, and a revision from Claude can
 * be checked for leaving one out (missingPhotos).
 */

const crypto = require('crypto')

const MAX_PHOTOS = 8
/** The browser shrinks photos to well under this before sending them. */
const MAX_BYTES = 1_000_000

const PHOTO_TAG = /<ArticleImage\b[^>]*?\bsrc="(\/images\/articles\/[a-z0-9-]+\/photo-[0-9a-f]{12}\.jpg)"[^>]*\/>/g

class PhotoError extends Error {}

/** @param {string} text */
const oneLine = (text) => text.replace(/\s+/g, ' ').trim()

/** @param {string} text */
const escapeAttribute = (text) =>
  oneLine(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** @param {string} text */
const unescapeAttribute = (text) =>
  text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/**
 * The body's ## and ### headings, skipping code blocks.
 *
 * @param {string[]} lines the whole .mdx file
 * @returns {{ line: number, text: string, level: number }[]}
 */
function findHeadings(lines) {
  const out = []
  let fence = ''
  let i = 0
  if (lines[0]?.trim() === '---') {
    i = lines.findIndex((l, n) => n > 0 && l.trim() === '---') + 1
  }
  for (; i < lines.length; i++) {
    const mark = /^\s*(```|~~~)/.exec(lines[i])?.[1]
    if (mark && (!fence || fence === mark)) fence = fence ? '' : mark
    if (fence) continue
    const m = /^(#{2,3})\s+(.+)$/.exec(lines[i])
    if (m) out.push({ line: i, text: m[2].replace(/[#*`]/g, '').trim(), level: m[1].length })
  }
  return out
}

const split = (/** @type {string} */ mdx) => mdx.split(/\r?\n/)

/** @param {string} mdx */
const listHeadings = (mdx) => findHeadings(split(mdx)).map(({ text, level }) => ({ text, level }))

/**
 * Nethra's photos in an article, in order, with the heading each is under
 * ('' before the first heading).
 *
 * @param {string} mdx
 */
function listPhotos(mdx) {
  const headings = findHeadings(split(mdx))
  return [...mdx.matchAll(PHOTO_TAG)].map((m) => {
    const line = split(mdx.slice(0, m.index)).length - 1
    const attr = (/** @type {string} */ name) => unescapeAttribute(new RegExp(`\\b${name}="([^"]*)"`).exec(m[0])?.[1] ?? '')
    return {
      src: m[1],
      tag: m[0],
      alt: attr('alt'),
      caption: attr('caption'),
      under: headings.filter((h) => h.line < line).pop()?.text ?? '',
    }
  })
}

/**
 * Photos in the first version that the second leaves out.
 * @param {string} before @param {string} after
 */
function missingPhotos(before, after) {
  const kept = new Set(listPhotos(after).map((p) => p.src))
  return listPhotos(before).filter((p) => !kept.has(p.src))
}

/**
 * Places a photo right below a heading, after any photos already there. With
 * heading -1 it goes at the end of the introduction, above the first heading.
 *
 * @param {string} mdx
 * @param {{ heading: number, src: string, width: number, height: number, alt: string, caption?: string }} photo
 */
function insertPhoto(mdx, { heading, src, width, height, alt, caption = '' }) {
  const lines = split(mdx)
  const headings = findHeadings(lines)
  const tag =
    `<ArticleImage src="${src}" alt="${escapeAttribute(alt)}" width="${width}" height="${height}"` +
    `${oneLine(caption) ? ` caption="${escapeAttribute(caption)}"` : ''} />`

  let at
  if (heading === -1) {
    at = headings[0]?.line ?? lines.length
  } else {
    if (!headings[heading]) throw new PhotoError('That heading is no longer in the article. Reload and try again.')
    at = headings[heading].line + 1
    // Past photos already placed here, so several keep the order they were added in.
    for (let i = at; i < lines.length; i++) {
      if (!lines[i].trim()) continue
      if (!lines[i].trim().startsWith('<ArticleImage ')) break
      at = i + 1
    }
  }
  const before = lines.slice(0, at)
  const after = lines.slice(at)
  while (before.length && !before[before.length - 1].trim()) before.pop()
  while (after.length && !after[0].trim()) after.shift()
  return [...before, '', tag, '', ...after].join('\n')
}

/** @param {string} mdx @param {string} src */
function removePhoto(mdx, src) {
  const photo = listPhotos(mdx).find((p) => p.src === src)
  if (!photo) throw new PhotoError('That photo is no longer in the draft. Reload to see the latest version.')
  // A function, so "$" in the surrounding text is never read as a pattern.
  return mdx.split(photo.tag).join('').replace(/\n{3,}/g, () => '\n\n')
}

/**
 * A JPEG without its metadata, and its size in pixels.
 *
 * Phone photos carry where they were taken, and drafts are public on GitHub
 * before anyone approves them. The browser's re-encoding already drops this;
 * here it is dropped again, so it never depends on the browser.
 *
 * @param {Buffer} input
 * @returns {{ bytes: Buffer, width: number, height: number }}
 */
function cleanJpeg(input) {
  const bad = () => new PhotoError('That photo could not be read. Try a different one.')
  if (input.length < 4 || input.readUInt16BE(0) !== 0xffd8) throw bad()
  const keep = [input.subarray(0, 2)]
  let width = 0
  let height = 0
  let i = 2
  while (i < input.length) {
    if (input[i] !== 0xff) throw bad()
    const marker = input[i + 1]
    if (marker === 0xff) {
      i++
      continue
    }
    // End of image: anything after it (a phone's second, hidden picture) goes.
    if (marker === 0xd9) {
      keep.push(input.subarray(i, i + 2))
      if (!width || !height) throw bad()
      return { bytes: Buffer.concat(keep), width, height }
    }
    if (i + 4 > input.length) throw bad()
    const length = input.readUInt16BE(i + 2)
    let end = i + 2 + length
    if (length < 2 || end > input.length) throw bad()

    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (isFrame) {
      if (length < 7) throw bad()
      height = input.readUInt16BE(i + 5)
      width = input.readUInt16BE(i + 7)
    }
    if (marker === 0xda) {
      // Picture data runs until a marker that is not padding or a restart.
      while (end + 1 < input.length && !(input[end] === 0xff && input[end + 1] !== 0 && !(input[end + 1] >= 0xd0 && input[end + 1] <= 0xd7))) end++
      if (end + 1 >= input.length) throw bad()
    }
    const isMetadata = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe
    const isColour = marker === 0xe2 && input.subarray(i + 4, i + 15).toString('latin1') === 'ICC_PROFILE'
    if (!isMetadata || isColour) keep.push(input.subarray(i, end))
    i = end
  }
  throw bad()
}

/**
 * @param {string} base64
 * @param {string} slug
 */
function preparePhoto(base64, slug) {
  const raw = Buffer.from(base64, 'base64')
  if (raw.length > MAX_BYTES) throw new PhotoError('That photo is too large. Try a different one.')
  const { bytes, width, height } = cleanJpeg(raw)
  if (Math.min(width, height) < 200 || Math.max(width, height) > 4000) {
    throw new PhotoError('That photo is too small or too large to show well. Try a different one.')
  }
  const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  return { src: `/images/articles/${slug}/photo-${hash}.jpg`, base64: bytes.toString('base64'), width, height }
}

module.exports = { MAX_PHOTOS, MAX_BYTES, PhotoError, listHeadings, listPhotos, missingPhotos, insertPhoto, removePhoto, cleanJpeg, preparePhoto }
