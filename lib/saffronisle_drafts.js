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
 * @param {{ slug: string, mdx: string, images?: ImageFile[], repoPaths: string[] }} args
 *   repoPaths: every file on the branch the draft starts from, to check the
 *   cover exists and to find an older copy of the article.
 */
async function prepareDraft({ slug, mdx, images, repoPaths }) {
  if (!isValidSlug(slug)) throw new DraftError(`Slug "${slug}" may only use lower-case letters, digits and hyphens.`)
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
  const draft = await prepareDraft({ slug, mdx, images, repoPaths: basePaths })
  const live = await liveArticle(gh, baseSha, slug, basePaths)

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
  const draft = await prepareDraft({ slug, mdx, images, repoPaths: await gh.listPaths(headSha) })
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
  return {
    number: pull.number,
    status: statusOf(pull),
    meta: parsePullMeta(pull.body),
    conversation: await draftConversation(gh, pull.number),
  }
}

// ---------------------------------------------------------------------------
// Used only by the admin review route, behind Nethra's login
// ---------------------------------------------------------------------------

/**
 * One draft as the review page shows it: the article text from the branch,
 * plus its details and conversation.
 *
 * @param {GitHub} gh
 * @param {number} number
 */
async function loadDraft(gh, number) {
  const pull = await gh.getPull(number)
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
  const pull = await gh.getPull(number)
  if (!pull.head?.ref?.startsWith(DRAFT_PREFIX)) throw new DraftError(`#${number} is not a Saffron Isle draft.`, 404)
  if (pull.state !== 'open') throw new DraftError('This draft has already been approved or rejected.', 409)
  if (expectedSha && pull.head.sha !== expectedSha) {
    throw new DraftError('Claude has changed this draft since you opened it. Reload to see the latest version.', 409)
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
  if (live && publishDate) {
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

  if (live) {
    const liveDate = matter(live.text).data.date
    const original = typeof liveDate === 'string' ? liveDate : liveDate instanceof Date ? liveDate.toISOString().slice(0, 10) : ''
    if (original) mdx = setPublishDate(mdx, original)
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
    .addComment(number, `${MARK.decision}\nApproved by Nethra${!live && publishDate ? ` for ${date}` : ''}. Published in ${commitSha}.`)
    .catch(() => {})
  await gh.updatePull(number, { state: 'closed' }).catch(() => {})
  await gh.deleteBranch(pull.head.ref).catch(() => {})

  return {
    commitSha,
    date,
    lastUpdated: typeof data.lastUpdated === 'string' ? data.lastUpdated : null,
    slug: meta.slug,
    isUpdate: Boolean(live),
    logRowAdded: !live,
  }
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
  cleanSources,
  prepareDraft,
  saveDraft,
  reviseDraft,
  listDrafts,
  getDraftFeedback,
  loadDraft,
  approveDraft,
  requestChanges,
  rejectDraft,
}
