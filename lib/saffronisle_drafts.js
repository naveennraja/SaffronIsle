// @ts-check
/**
 * The draft-and-review flow: Claude saves and revises drafts, Nethra approves,
 * asks for changes or rejects them on /admin/saffronisle_review.
 *
 * WHERE A DRAFT LIVES
 *
 * Each draft is a branch, saffronisle_draft/<slug>, with an open pull request
 * against main. The branch holds the article and its images exactly as they
 * will be published; the pull request holds everything around them, which the
 * review page shows Nethra:
 *
 *   - the PR description carries the draft's details (sources, image credits,
 *     validation results, Claude's note) as a hidden JSON block, under a
 *     readable summary for anyone who opens it on GitHub
 *   - a label carries the status: waiting for review, or changes requested
 *   - comments carry Nethra's change requests and Claude's replies
 *
 * Nobody involved has to use GitHub. Nethra uses the review page; Claude uses
 * the MCP tools. GitHub is only the store, as it already is for articles.
 *
 * HOW APPROVAL PUBLISHES
 *
 * Approval does not merge the pull request. It reads the draft's files from the
 * branch and writes them to main as one commit, the same atomic way the admin
 * publish form does (lib/github-repo.ts), then closes the pull request. A merge
 * could conflict once main had moved on (the publish log changes with every
 * article), and a conflict is not something Nethra can resolve from her phone.
 *
 * WHAT THE MCP SERVER CANNOT DO
 *
 * saveDraft and reviseDraft write only to saffronisle_draft/ branches. The
 * functions that write to main or close a draft are called only from the
 * admin review route, behind Nethra's login. The MCP server never imports
 * them into a tool.
 */

const crypto = require('crypto')
const matter = require('gray-matter')
const { validateDraft } = require('./saffronisle_article_rules.js')
const { isGovernmentUrl } = require('./saffronisle_sources.js')
const { isValidSlug } = require('./category-slugs.js')
const { PUBLISH_LOG_PATH, PUBLISH_LOG_HEADER, publishLogRow } = require('./publish-log.js')
const { todayInSiteZone } = require('./publish-date.js')
const { checkMdx } = require('./mdx-check.js')
const photos = require('./saffronisle_photos.js')

const DRAFT_PREFIX = 'saffronisle_draft/'

const LABELS = Object.freeze({
  pending: 'saffronisle: waiting for review',
  changes: 'saffronisle: changes requested',
})

/** Comment markers, so notes can be told apart from anything else on the PR. */
const MARK = Object.freeze({
  feedback: '<!-- saffronisle:feedback -->',
  revision: '<!-- saffronisle:revision -->',
  decision: '<!-- saffronisle:decision -->',
})

/** Only these parts of the repo can be published from a draft. */
const PUBLISHABLE = [/^content\/articles\/[a-z0-9-]+\/[a-z0-9-]+\.mdx$/, /^public\/images\/articles\/[A-Za-z0-9._/-]+$/]
const isPublishable = (/** @type {string} */ p) => !p.includes('..') && PUBLISHABLE.some((re) => re.test(p))

const IMAGE_EXT = /\.(jpe?g|png|webp|avif|gif)$/i

/**
 * @typedef {{ url: string, title?: string, fetchedOn?: string, isGovernment?: boolean }} Source
 * @typedef {{ path: string, credit?: string, creditUrl?: string, licence?: string, sourceUrl?: string }} ImageCredit
 * @typedef {{ path: string, base64: string } & Omit<ImageCredit, 'path'>} ImageFile
 *   path is the site path, e.g. /images/articles/stamp-1g.jpg
 * @typedef {{
 *   version: 1,
 *   slug: string,
 *   category: string,
 *   title: string,
 *   articlePath: string,
 *   replaces: string | null,
 *   baseHash: string | null,
 *   revision: number,
 *   savedAt: string,
 *   note: string,
 *   sources: Source[],
 *   images: ImageCredit[],
 *   validation: { ok: boolean, errors: string[], warnings: string[] },
 * }} DraftMeta
 * @typedef {ReturnType<typeof import('./saffronisle_github.js').createGitHub>} GitHub
 */

class DraftError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 400) {
    super(message)
    this.name = 'DraftError'
    this.status = status
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const META_RE = /<!-- saffronisle:meta:([A-Za-z0-9+/=]+) -->/

/**
 * The pull request description: a summary a person can read on GitHub, and
 * the full details as base64 JSON in an HTML comment (base64 so that nothing
 * in a title or note can close the comment early).
 *
 * @param {DraftMeta} meta
 */
function buildPullBody(meta) {
  const lines = [
    `**${meta.title}** (${meta.category})`,
    '',
    'Draft written with Claude for Nethra to review on the Saffron Isle admin page. ' +
      'Please review it there rather than merging here: approving on the review page is what publishes it.',
    '',
    meta.replaces ? `Updates the existing article \`${meta.replaces}\`.` : 'New article.',
  ]
  if (meta.note) lines.push('', `> ${meta.note.replace(/\n/g, '\n> ')}`)
  if (meta.sources.length) {
    lines.push('', 'Sources:')
    for (const s of meta.sources) lines.push(`- ${s.isGovernment ? '🏛 ' : ''}${s.title ? `${s.title}: ` : ''}${s.url}`)
  }
  const json = Buffer.from(JSON.stringify(meta), 'utf-8').toString('base64')
  lines.push('', `<!-- saffronisle:meta:${json} -->`)
  return lines.join('\n')
}

/**
 * @param {string | null | undefined} body
 * @returns {DraftMeta | null}
 */
function parsePullMeta(body) {
  const m = META_RE.exec(body ?? '')
  if (!m) return null
  try {
    return JSON.parse(Buffer.from(m[1], 'base64').toString('utf-8'))
  } catch {
    return null
  }
}

/** @param {{ labels?: { name: string }[] }} pull */
function statusOf(pull) {
  const names = (pull.labels ?? []).map((l) => l.name)
  return names.includes(LABELS.changes) ? 'changes requested' : 'waiting for review'
}

/**
 * Sets one YYYY-MM-DD frontmatter field. Edits the one line rather than
 * re-serialising the frontmatter, so nothing else in the file changes under
 * the author.
 *
 * @param {string} mdx
 * @param {'date' | 'lastUpdated'} key
 * @param {string} value YYYY-MM-DD
 */
function setDateField(mdx, key, value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DraftError(`${key} must be YYYY-MM-DD, got "${value}".`)
  const end = mdx.indexOf('\n---', 3)
  if (!mdx.startsWith('---') || end === -1) throw new DraftError('The article has no frontmatter.')
  const head = mdx.slice(0, end)
  const line = `${key}: ${JSON.stringify(value)}`
  const re = new RegExp(`^${key}:.*$`, 'm')
  const newHead = re.test(head) ? head.replace(re, line) : `${head}\n${line}`
  return newHead + mdx.slice(end)
}

/**
 * Sets the frontmatter `date`, the field that schedules an article.
 * @param {string} mdx
 * @param {string} date YYYY-MM-DD
 */
const setPublishDate = (mdx, date) => setDateField(mdx, 'date', date)

/**
 * A fingerprint of the live article's text, taken when a draft starts. At
 * approval it is compared with the live article again: a difference means
 * someone changed the live article in the meantime (with the upload form,
 * say), and approving would silently replace that edit.
 *
 * @param {string | null | undefined} text
 */
const fingerprint = (text) => (text == null ? null : crypto.createHash('sha256').update(text).digest('hex'))

/**
 * The live copy of an article on a ref, in whatever category it is in.
 *
 * @param {GitHub} gh
 * @param {string} ref
 * @param {string} slug
 * @param {string[]} [paths] the ref's file list, if already read
 * @returns {Promise<{ path: string, text: string } | null>}
 */
async function liveArticle(gh, ref, slug, paths) {
  const all = paths ?? (await gh.listPaths(ref))
  const path = all.find((p) => p.startsWith('content/articles/') && p.endsWith(`/${slug}.mdx`) && p.split('/').length === 4)
  if (!path) return null
  const file = await gh.readFile(path, ref)
  return file ? { path, text: file.text } : null
}

/**
 * Normalises sources: drops anything that is not a web URL and marks which
 * are on the government allowlist, so the review page can show it.
 *
 * @param {Source[] | undefined} sources
 * @returns {Source[]}
 */
function cleanSources(sources) {
  return (sources ?? [])
    .filter((s) => /^https?:\/\//.test(s.url))
    .map((s) => ({
      url: s.url,
      ...(s.title ? { title: s.title } : {}),
      ...(s.fetchedOn ? { fetchedOn: s.fetchedOn } : {}),
      isGovernment: isGovernmentUrl(s.url),
    }))
}

/**
 * Checks image files a draft wants to add and turns them into commit entries.
 *
 * @param {ImageFile[] | undefined} images
 */
function imageCommitFiles(images) {
  return (images ?? []).map((img) => {
    if (!img.path.startsWith('/images/articles/') || img.path.includes('..') || !IMAGE_EXT.test(img.path)) {
      throw new DraftError(`Image path "${img.path}" must be under /images/articles/ and end in .jpg, .png, .webp, .avif or .gif.`)
    }
    return { path: `public${img.path}`, base64: img.base64 }
  })
}

/** @param {ImageFile[] | undefined} images @returns {ImageCredit[]} */
function imageCredits(images) {
  return (images ?? []).map(({ base64: _b, ...credit }) => credit)
}

/**
 * Validates the draft and works out where it goes. Throws when it must not be
 * saved, so a broken draft never reaches Nethra.
 *
 * @param {{ slug: string, mdx: string, images?: ImageFile[], sources?: Source[], credits?: ImageCredit[], repoPaths: string[] }} args
 *   repoPaths: every file on the branch the draft starts from, to check the
 *   cover exists and to find an older copy of the article.
 */
async function prepareDraft({ slug, mdx: given, images, sources, credits = images, repoPaths }) {
  if (!isValidSlug(slug)) throw new DraftError(`Slug "${slug}" may only use lower-case letters, digits and hyphens.`)
  const mdx = fillCreditsAndSources(given, credits, sources)
  const report = await validateDraft(mdx, { slug })
  if (!report.ok) {
    throw new DraftError(`The draft has problems that must be fixed first:\n- ${report.errors.join('\n- ')}`)
  }
  const fm = report.frontmatter
  const category = String(fm.category)
  const articlePath = `content/articles/${category}/${slug}.mdx`
  const imageFiles = imageCommitFiles(images)

  const cover = `public${fm.coverImage}`
  if (!repoPaths.includes(cover) && !imageFiles.some((f) => f.path === cover)) {
    throw new DraftError(
      `The cover image ${fm.coverImage} is not in the repo and was not attached. Attach it, or point coverImage at an existing image.`
    )
  }

  const older = repoPaths.filter((p) => p !== articlePath && p.endsWith(`/${slug}.mdx`) && p.startsWith('content/articles/'))
  return {
    report,
    category,
    title: String(fm.title),
    articlePath,
    replaces: repoPaths.includes(articlePath) ? articlePath : older[0] ?? null,
    deletions: older,
    files: [{ path: articlePath, text: mdx }, ...imageFiles],
  }
}

// ---------------------------------------------------------------------------
// Used by the MCP server (writes only to saffronisle_draft/ branches)
// ---------------------------------------------------------------------------

/**
 * Saves a new draft: a branch off main with the article, and a pull request
 * marked "waiting for review".
 *
 * @param {GitHub} gh
 * @param {{ slug: string, mdx: string, sources?: Source[], images?: ImageFile[], note?: string, base?: string, now?: Date }} args
 */
async function saveDraft(gh, { slug, mdx, sources, images, note = '', base = 'main', now = new Date() }) {
  const branch = DRAFT_PREFIX + slug
  if (await gh.branchSha(branch)) {
    throw new DraftError(`There is already a draft for "${slug}". Use saffronisle_revise_draft to change it.`, 409)
  }
  const baseSha = await gh.branchSha(base)
  if (!baseSha) throw new DraftError(`Branch ${base} not found.`, 404)

  const basePaths = await gh.listPaths(baseSha)
  const draft = await prepareDraft({ slug, mdx, images, sources, repoPaths: basePaths })
  const live = await liveArticle(gh, baseSha, slug, basePaths)
  if (live) keepsPhotos(live.text, mdx)

  await gh.createBranch(branch, baseSha)
  try {
    await gh.commitFiles({
      branch,
      files: draft.files,
      deletions: draft.deletions,
      message: `Draft: ${draft.title}`,
    })
    /** @type {DraftMeta} */
    const meta = {
      version: 1,
      slug,
      category: draft.category,
      title: draft.title,
      articlePath: draft.articlePath,
      replaces: draft.replaces,
      baseHash: fingerprint(live?.text),
      revision: 1,
      savedAt: now.toISOString(),
      note,
      sources: cleanSources(sources),
      images: imageCredits(images),
      validation: { ok: true, errors: [], warnings: draft.report.warnings },
    }
    const pull = await gh.createPull({ title: `Draft: ${draft.title}`, head: branch, base, body: buildPullBody(meta) })
    await gh.setLabels(pull.number, [LABELS.pending])
    return { number: pull.number, branch, meta }
  } catch (err) {
    // Don't leave a half-made draft behind: it would block the next attempt.
    await gh.deleteBranch(branch).catch(() => {})
    throw err
  }
}

/**
 * Pushes a new version of an existing draft and sends it back to Nethra.
 *
 * @param {GitHub} gh
 * @param {{ slug: string, mdx: string, sources?: Source[], images?: ImageFile[], note: string, now?: Date }} args
 *   sources and images: omitted keeps the previous ones; given replaces them
 *   (images are added to what the branch already has).
 */
async function reviseDraft(gh, { slug, mdx, sources, images, note, now = new Date() }) {
  const branch = DRAFT_PREFIX + slug
  const pull = await gh.findOpenPull(branch)
  if (!pull) throw new DraftError(`No open draft for "${slug}". Use saffronisle_save_draft to start one.`, 404)
  const previous = parsePullMeta(pull.body)
  if (!previous) throw new DraftError(`Draft #${pull.number} has no Saffron Isle details; it was not made by these tools.`)

  const headSha = pull.head.sha
  const current = await gh.readFile(previous.articlePath, headSha)
  if (current) keepsPhotos(current.text, mdx)
  // A revision may not re-attach the cover, so its earlier credit still counts.
  const draft = await prepareDraft({
    slug,
    mdx,
    images,
    sources: sources ?? previous.sources,
    credits: [...(images ?? []), ...previous.images],
    repoPaths: await gh.listPaths(headSha),
  })
  await gh.commitFiles({
    branch,
    files: draft.files,
    deletions: draft.deletions,
    message: `Revise draft: ${draft.title}`,
    expectedSha: headSha,
  })

  /** @type {DraftMeta} */
  const meta = {
    ...previous,
    category: draft.category,
    title: draft.title,
    articlePath: draft.articlePath,
    revision: previous.revision + 1,
    savedAt: now.toISOString(),
    note,
    sources: sources ? cleanSources(sources) : previous.sources,
    images: images ? [...previous.images.filter((i) => !images.some((n) => n.path === i.path)), ...imageCredits(images)] : previous.images,
    validation: { ok: true, errors: [], warnings: draft.report.warnings },
  }
  await gh.updatePull(pull.number, { title: `Draft: ${draft.title}`, body: buildPullBody(meta) })
  await gh.setLabels(pull.number, [LABELS.pending])
  await gh.addComment(pull.number, `${MARK.revision}\n**Revision ${meta.revision}** from Claude:\n\n${note}`)
  return { number: pull.number, branch, meta }
}

/**
 * Refuses a new version that drops a photo Nethra added. Only Nethra takes
 * those out, on the review page.
 *
 * @param {string} before
 * @param {string} after
 */
function keepsPhotos(before, after) {
  const missing = photos.missingPhotos(before, after)
  if (!missing.length) return
  throw new DraftError(
    'This version leaves out photos Nethra added. Keep these lines exactly as they are, on a line of their own:\n' +
      missing.map((p) => `- ${p.under ? `under "${p.under}"` : 'before the first heading'}: ${p.tag}`).join('\n') +
      '\nOnly Nethra can remove them, on the review page.'
  )
}

/**
 * Open drafts, newest first.
 * @param {GitHub} gh
 */
async function listDrafts(gh) {
  const pulls = await gh.listOpenPulls()
  return pulls
    .filter((/** @type {any} */ p) => p.head?.ref?.startsWith(DRAFT_PREFIX))
    .map((/** @type {any} */ p) => {
      const meta = parsePullMeta(p.body)
      return {
        number: p.number,
        slug: p.head.ref.slice(DRAFT_PREFIX.length),
        title: meta?.title ?? p.title.replace(/^Draft: /, ''),
        category: meta?.category ?? '',
        status: statusOf(p),
        revision: meta?.revision ?? 1,
        updatedAt: p.updated_at,
        isUpdate: Boolean(meta?.replaces),
        warnings: meta?.validation.warnings.length ?? 0,
      }
    })
}

/**
 * Everything said on a draft, oldest first: Nethra's change requests, Claude's
 * revision notes, and the final decision.
 *
 * @param {GitHub} gh
 * @param {number} number
 */
async function draftConversation(gh, number) {
  const comments = await gh.listComments(number)
  return comments
    .map((/** @type {any} */ c) => {
      const body = String(c.body ?? '')
      const kind = body.startsWith(MARK.feedback)
        ? 'nethra'
        : body.startsWith(MARK.revision)
          ? 'claude'
          : body.startsWith(MARK.decision)
            ? 'decision'
            : null
      if (!kind) return null
      return { kind, at: c.created_at, text: body.replace(/^<!-- saffronisle:\w+ -->\n?/, '').trim() }
    })
    .filter(Boolean)
}

/**
 * A draft by slug, with Nethra's notes, for Claude to revise from.
 * @param {GitHub} gh
 * @param {string} slug
 */
async function getDraftFeedback(gh, slug) {
  const pull = await gh.findOpenPull(DRAFT_PREFIX + slug)
  if (!pull) return null
  const meta = parsePullMeta(pull.body)
  const file = meta && (await gh.readFile(meta.articlePath, pull.head.sha))
  return {
    number: pull.number,
    status: statusOf(pull),
    meta,
    /** The draft as it is now, with any photos Nethra added. */
    mdx: file?.text ?? '',
    conversation: await draftConversation(gh, pull.number),
  }
}

// ---------------------------------------------------------------------------
// Used only by the admin review route, behind Nethra's login
// ---------------------------------------------------------------------------

/**
 * A draft's pull request, with head.sha read from the branch itself. GitHub
 * updates a pull request a moment after its branch, so right after a photo is
 * added the pull request can still name the version before it.
 *
 * @param {GitHub} gh
 * @param {number} number
 */
async function pullAtLatest(gh, number) {
  const pull = await gh.getPull(number)
  if (pull.state !== 'open' || !pull.head?.ref?.startsWith(DRAFT_PREFIX)) return pull
  const sha = await gh.branchSha(pull.head.ref)
  return sha ? { ...pull, head: { ...pull.head, sha } } : pull
}

/**
 * One draft as the review page shows it: the article text from the branch,
 * plus its details and conversation.
 *
 * @param {GitHub} gh
 * @param {number} number
 */
async function loadDraft(gh, number) {
  const pull = await pullAtLatest(gh, number)
  if (!pull.head?.ref?.startsWith(DRAFT_PREFIX)) throw new DraftError(`#${number} is not a Saffron Isle draft.`, 404)
  const meta = parsePullMeta(pull.body)
  if (!meta) throw new DraftError(`Draft #${number} has no Saffron Isle details.`, 404)
  const file = await gh.readFile(meta.articlePath, pull.head.sha)
  if (!file) throw new DraftError(`The article file is missing from draft #${number}.`, 404)
  return {
    number,
    open: pull.state === 'open',
    status: pull.state === 'open' ? statusOf(pull) : 'closed',
    headSha: pull.head.sha,
    meta,
    mdx: file.text,
    conversation: await draftConversation(gh, number),
  }
}

/**
 * @param {GitHub} gh
 * @param {number} number
 * @param {string} expectedSha
 */
async function openDraftAt(gh, number, expectedSha) {
  const pull = await pullAtLatest(gh, number)
  if (!pull.head?.ref?.startsWith(DRAFT_PREFIX)) throw new DraftError(`#${number} is not a Saffron Isle draft.`, 404)
  if (pull.state !== 'open') throw new DraftError('This draft has already been approved or rejected.', 409)
  if (expectedSha && pull.head.sha !== expectedSha) {
    throw new DraftError('Someone has changed this draft since you opened it. Reload to see the latest version.', 409)
  }
  return pull
}

/**
 * Whether the live article has changed since the draft was started, so that
 * approving would replace someone else's newer edit. Also true when an
 * article with this slug has appeared on the site since a new-article draft
 * began.
 *
 * @param {GitHub} gh
 * @param {DraftMeta} meta
 * @param {string} [base]
 */
async function liveChangedSinceDraft(gh, meta, base = 'main') {
  const live = await liveArticle(gh, base, meta.slug)
  // Drafts saved before baseHash existed have nothing to compare with.
  if (meta.baseHash === undefined) return false
  return fingerprint(live?.text) !== meta.baseHash
}

/**
 * The live article's `date` as YYYY-MM-DD, or '' when it has none.
 * gray-matter turns an unquoted date into a Date, so both forms are read.
 *
 * @param {string} text
 */
function articleDate(text) {
  const value = matter(text).data.date
  if (typeof value === 'string') return value
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10)
  return ''
}

/**
 * The date an article on main is scheduled for, when it is not live yet
 * (its date is after today), else ''. Such an article is on main but hidden
 * from readers, so an update to it must stay scheduled rather than be
 * treated as a live update.
 *
 * @param {GitHub} gh
 * @param {DraftMeta} meta
 * @param {string} [base]
 * @param {string} [today]
 */
async function scheduledLiveDate(gh, meta, base = 'main', today = todayInSiteZone()) {
  const live = await liveArticle(gh, base, meta.slug)
  const date = live ? articleDate(live.text) : ''
  return date > today ? date : ''
}

/**
 * Writes a frontmatter field as JSON, which is valid YAML, replacing any
 * existing line for it. Only for single-line values.
 *
 * @param {string} mdx
 * @param {string} key
 * @param {unknown} value
 */
function setField(mdx, key, value) {
  const end = mdx.indexOf('\n---', 3)
  if (!mdx.startsWith('---') || end === -1) return mdx
  const head = mdx.slice(0, end)
  const line = `${key}: ${JSON.stringify(value)}`
  const re = new RegExp(`^${key}:.*$`, 'm')
  return (re.test(head) ? head.replace(re, () => line) : `${head}\n${line}`) + mdx.slice(end)
}

/**
 * Fills the article's coverCredit / coverCreditUrl from the attached cover
 * image's credit, and its sources list from the sources given with the
 * draft, so the published page shows them. Anything the article already
 * sets is left alone.
 *
 * @param {string} mdx
 * @param {ImageCredit[] | undefined} images
 * @param {Source[] | undefined} sources
 */
function fillCreditsAndSources(mdx, images, sources) {
  let data
  try {
    data = matter(mdx).data
  } catch {
    return mdx // validation reports the broken frontmatter
  }
  let out = mdx
  const cover = (images ?? []).find((i) => typeof data.coverImage === 'string' && i.path === data.coverImage)
  if (cover?.credit && data.coverCredit === undefined) {
    out = setField(out, 'coverCredit', cover.credit)
    if (cover.creditUrl && /^https:\/\//.test(cover.creditUrl) && data.coverCreditUrl === undefined) {
      out = setField(out, 'coverCreditUrl', cover.creditUrl)
    }
  }
  const list = cleanSources(sources).map((s) => (s.title ? { url: s.url, title: s.title } : { url: s.url }))
  if (list.length && data.sources === undefined) out = setField(out, 'sources', list)
  return out
}

/**
 * Removes a frontmatter field, if present.
 *
 * @param {string} mdx
 * @param {string} key
 */
function removeField(mdx, key) {
  const end = mdx.indexOf('\n---', 3)
  if (!mdx.startsWith('---') || end === -1) return mdx
  const head = mdx.slice(0, end).replace(new RegExp(`\\n${key}:.*(?=\\n|$)`), '')
  return head + mdx.slice(end)
}

/**
 * Moves an article's publish-log row to a new date. The log has one row per
 * article, written when it was first scheduled; rescheduling changes that
 * row rather than adding a second one.
 *
 * @param {string} log
 * @param {string} slug
 * @param {string} date
 */
function redateLogRow(log, slug, date) {
  return log
    .split('\n')
    .map((line) => {
      const cells = line.split(/(?<!\\)\|/)
      // | date | title | category | slug |  ->  ['', date, title, category, slug, '']
      if (cells.length === 6 && cells[4].trim() === slug) {
        cells[1] = ` ${date} `
        return cells.join('|')
      }
      return line
    })
    .join('\n')
}

/**
 * Publishes a draft: its files go to main in one commit, then the draft is
 * closed.
 *
 * A new article gets today's date, or publishDate to schedule it, exactly as
 * the admin publish form schedules (lib/publish-date.js hides it until then),
 * and a row in the publish log.
 *
 * An update to an article already on the site behaves like the publish form's
 * replace: it keeps the article's original date, so it does not jump to the
 * top of the site as if it were new, and adds no second publish-log row. It
 * sets lastUpdated to today instead, which the article page shows. Updates go
 * live at once; a publishDate is refused, because it would hide the live
 * article until then.
 *
 * An update to an article that is on main but scheduled (its date is after
 * today, so readers cannot see it yet) stays scheduled: it keeps that date,
 * or moves to publishDate if one is given, gets no lastUpdated (it has never
 * been live), and its existing publish-log row is moved to the new date.
 *
 * If the live article changed after the draft was started, approval is
 * refused (status 409, code 'live-changed') unless overwrite is set: the
 * review page asks Nethra first.
 *
 * @param {GitHub} gh
 * @param {{ number: number, expectedSha: string, publishDate?: string, overwrite?: boolean, base?: string, today?: string }} args
 */
async function approveDraft(gh, { number, expectedSha, publishDate, overwrite = false, base = 'main', today = todayInSiteZone() }) {
  const pull = await openDraftAt(gh, number, expectedSha)
  const meta = parsePullMeta(pull.body)
  if (!meta) throw new DraftError(`Draft #${number} has no Saffron Isle details.`)
  const headSha = pull.head.sha

  const baseSha = await gh.branchSha(base)
  if (!baseSha) throw new DraftError(`Branch ${base} not found.`, 404)
  const basePathList = await gh.listPaths(baseSha)
  const basePaths = new Set(basePathList)
  const live = await liveArticle(gh, baseSha, meta.slug, basePathList)

  if (!overwrite && meta.baseHash !== undefined && fingerprint(live?.text) !== meta.baseHash) {
    throw Object.assign(
      new DraftError(
        live
          ? 'The live article has been changed since Claude started this draft. Approving would replace that newer version.'
          : 'This article was removed from the site after Claude started this draft.',
        409
      ),
      { code: 'live-changed' }
    )
  }
  const liveDate = live ? articleDate(live.text) : ''
  const stillScheduled = Boolean(live && liveDate > today)
  if (live && !stillScheduled && publishDate) {
    throw new DraftError('This updates an article that is already live, so it is published straight away. Leave the date empty.')
  }

  /** @type {{ path: string, text?: string, base64?: string }[]} */
  const files = []
  /** @type {string[]} */
  const deletions = []
  let mdx = ''
  for (const f of await gh.changedFiles(base, headSha)) {
    if (f.status === 'renamed' && f.previous_filename && isPublishable(f.previous_filename) && basePaths.has(f.previous_filename)) {
      deletions.push(f.previous_filename)
    }
    if (!isPublishable(f.filename)) continue
    if (f.status === 'removed') {
      if (basePaths.has(f.filename)) deletions.push(f.filename)
      continue
    }
    const content = await gh.readFile(f.filename, headSha)
    if (!content) continue
    if (f.filename === meta.articlePath) {
      mdx = content.text
    } else {
      files.push({ path: f.filename, base64: content.base64 })
    }
  }
  if (!mdx) throw new DraftError('The draft has no article file to publish.')

  if (stillScheduled) {
    mdx = setPublishDate(mdx, publishDate || liveDate)
    mdx = removeField(mdx, 'lastUpdated')
  } else if (live) {
    if (liveDate) mdx = setPublishDate(mdx, liveDate)
    mdx = setDateField(mdx, 'lastUpdated', today)
  } else if (publishDate) {
    mdx = setPublishDate(mdx, publishDate)
  }
  // Checked again at the moment of publishing: the rules may have changed
  // since the draft was saved, and nothing broken should reach main.
  const report = await validateDraft(mdx, { slug: meta.slug })
  if (!report.ok) throw new DraftError(`This draft cannot be published yet:\n- ${report.errors.join('\n- ')}`)
  const { data } = matter(mdx)

  files.push({ path: meta.articlePath, text: mdx })
  // One row per article, written when it first appears, as the publish form
  // does: an update is not a second publication.
  if (!live) {
    const log = (await gh.readFile(PUBLISH_LOG_PATH, baseSha))?.text ?? PUBLISH_LOG_HEADER
    files.push({
      path: PUBLISH_LOG_PATH,
      text: log + publishLogRow({ date: String(data.date), title: String(data.title), category: meta.category, slug: meta.slug }),
    })
  } else if (stillScheduled && String(data.date) !== liveDate) {
    const log = (await gh.readFile(PUBLISH_LOG_PATH, baseSha))?.text
    const moved = log && redateLogRow(log, meta.slug, String(data.date))
    if (moved && moved !== log) files.push({ path: PUBLISH_LOG_PATH, text: moved })
  }

  const commitSha = await gh.commitFiles({
    branch: base,
    files,
    deletions,
    message: `${live ? 'Update' : 'Publish'} article: ${data.title}\n\nApproved on the Saffron Isle review page (draft #${number}).`,
    expectedSha: baseSha,
  })

  // The article is live (or scheduled) at this point. Tidying the draft up is
  // best-effort: a failure here must not make Nethra think publishing failed.
  const date = String(data.date)
  await gh
    .addComment(number, `${MARK.decision}\nApproved by Nethra${date > today ? ` for ${date}` : ''}. Published in ${commitSha}.`)
    .catch(() => {})
  await gh.updatePull(number, { state: 'closed' }).catch(() => {})
  await gh.deleteBranch(pull.head.ref).catch(() => {})

  return {
    commitSha,
    date,
    lastUpdated: typeof data.lastUpdated === 'string' ? data.lastUpdated : null,
    slug: meta.slug,
    isUpdate: Boolean(live),
    /** Not visible to readers until `date`. */
    scheduled: date > today,
    logRowAdded: !live,
  }
}

/**
 * Opens a draft's article, changes it, and commits the result to the draft's
 * branch. Never touches main.
 *
 * @param {GitHub} gh
 * @param {number} number
 * @param {string} expectedSha
 * @param {(mdx: string, slug: string) => { mdx: string, message: string, files?: { path: string, base64: string }[], deletions?: string[] }} change
 */
async function editDraft(gh, number, expectedSha, change) {
  if (!expectedSha) throw new DraftError('Reload the page and try again.')
  const pull = await openDraftAt(gh, number, expectedSha)
  const meta = parsePullMeta(pull.body)
  const file = meta && (await gh.readFile(meta.articlePath, pull.head.sha))
  if (!meta || !file) throw new DraftError(`The article file is missing from draft #${number}.`, 404)
  let edited
  try {
    edited = change(file.text, meta.slug)
  } catch (err) {
    if (err instanceof photos.PhotoError) throw new DraftError(err.message)
    throw err
  }
  const compiled = await checkMdx(matter(edited.mdx).content)
  if (!compiled.ok) throw new DraftError('The photo could not be placed there. Try another place in the article.')
  return gh.commitFiles({
    branch: pull.head.ref,
    files: [{ path: meta.articlePath, text: edited.mdx }, ...(edited.files ?? [])],
    deletions: edited.deletions ?? [],
    message: edited.message,
    expectedSha: pull.head.sha,
  })
}

/**
 * Adds a photo to a draft, below one of its headings.
 *
 * @param {GitHub} gh
 * @param {{ number: number, expectedSha: string, base64: string, heading: number, headingText: string, alt: string, caption?: string }} args
 *   heading is an index into listHeadings, or -1 for the introduction;
 *   headingText is what that heading said when it was chosen.
 * @returns {Promise<string>} the new commit
 */
function addPhoto(gh, { number, expectedSha, base64, heading, headingText, alt, caption = '' }) {
  return editDraft(gh, number, expectedSha, (mdx, slug) => {
    if (!alt.trim()) throw new photos.PhotoError('Say what the photo shows, for readers who cannot see it.')
    if (heading !== -1 && photos.listHeadings(mdx)[heading]?.text !== headingText) {
      throw new photos.PhotoError('That heading is no longer in the article. Reload and try again.')
    }
    const existing = photos.listPhotos(mdx)
    if (existing.length >= photos.MAX_PHOTOS) throw new photos.PhotoError(`A draft can have up to ${photos.MAX_PHOTOS} photos.`)
    const photo = photos.preparePhoto(base64, slug)
    if (existing.some((p) => p.src === photo.src)) throw new photos.PhotoError('That photo is already in the article.')
    return {
      mdx: photos.insertPhoto(mdx, { ...photo, heading, alt: alt.slice(0, 200), caption: caption.slice(0, 200) }),
      files: [{ path: `public${photo.src}`, base64: photo.base64 }],
      message: 'Add a photo to the draft',
    }
  })
}

/**
 * @param {GitHub} gh
 * @param {{ number: number, expectedSha: string, src: string }} args
 * @returns {Promise<string>} the new commit
 */
function removePhoto(gh, { number, expectedSha, src }) {
  return editDraft(gh, number, expectedSha, (mdx) => ({
    mdx: photos.removePhoto(mdx, src),
    deletions: [`public${src}`],
    message: 'Remove a photo from the draft',
  }))
}

/**
 * @param {GitHub} gh
 * @param {{ number: number, expectedSha: string, note: string }} args
 */
async function requestChanges(gh, { number, expectedSha, note }) {
  if (!note.trim()) throw new DraftError('Say what should change, so Claude knows what to do.')
  await openDraftAt(gh, number, expectedSha)
  await gh.addComment(number, `${MARK.feedback}\n${note.trim()}`)
  await gh.setLabels(number, [LABELS.changes])
}

/**
 * @param {GitHub} gh
 * @param {{ number: number, expectedSha: string, note?: string }} args
 */
async function rejectDraft(gh, { number, expectedSha, note = '' }) {
  const pull = await openDraftAt(gh, number, expectedSha)
  await gh.addComment(number, `${MARK.decision}\nRejected by Nethra.${note.trim() ? `\n\n${note.trim()}` : ''}`)
  await gh.updatePull(number, { state: 'closed' })
  await gh.deleteBranch(pull.head.ref).catch(() => {})
}

module.exports = {
  DRAFT_PREFIX,
  LABELS,
  MARK,
  DraftError,
  isPublishable,
  buildPullBody,
  parsePullMeta,
  statusOf,
  setPublishDate,
  setDateField,
  fingerprint,
  liveChangedSinceDraft,
  scheduledLiveDate,
  articleDate,
  cleanSources,
  prepareDraft,
  saveDraft,
  reviseDraft,
  listDrafts,
  getDraftFeedback,
  loadDraft,
  approveDraft,
  addPhoto,
  removePhoto,
  requestChanges,
  rejectDraft,
}
