import { describe, expect, it } from 'vitest'
import {
  DRAFT_PREFIX,
  LABELS,
  approveDraft,
  buildPullBody,
  getDraftFeedback,
  listDrafts,
  liveChangedSinceDraft,
  loadDraft,
  parsePullMeta,
  rejectDraft,
  requestChanges,
  reviseDraft,
  saveDraft,
  scheduledLiveDate,
  setPublishDate,
} from '../lib/saffronisle_drafts.js'
import { createFakeGitHub } from './helpers/fake-github.js'

const COVER = 'public/images/articles/stamp-1g-renewal.jpg'

const article = ({ title = 'How to renew your Stamp 1G', category = 'visa', date = '2026-12-08', extra = '' } = {}) =>
  [
    '---',
    `title: ${JSON.stringify(title)}`,
    'description: "What to do before your graduate permission runs out."',
    `date: ${JSON.stringify(date)}`,
    `category: ${JSON.stringify(category)}`,
    'author: "Nethra Bhaskar"',
    'coverImage: "/images/articles/stamp-1g-renewal.jpg"',
    'coverAlt: "A passport on a desk"',
    'lastVerified: "2026-12-08"',
    '---',
    '',
    'Stamp 1G lets graduates stay and look for work.',
    '',
    'The rules are on [Irish Immigration](https://www.irishimmigration.ie/third-level-graduate-programme/).',
    '',
    'This is not legal advice.',
    extra,
  ].join('\n')

const jpeg = Buffer.from('fake-jpeg').toString('base64')
const withCover = [{ path: '/images/articles/stamp-1g-renewal.jpg', base64: jpeg, credit: 'Aoife M.', licence: 'Unsplash' }]
const LOG = 'drafts/publish-log.md'
// What saveDraft writes for article(): the cover's credit is added to the frontmatter.
const credited = (mdx) => mdx.replace('\n---\n\n', '\ncoverCredit: "Aoife M."\n---\n\n')

const repo = (files = {}) =>
  createFakeGitHub({ [LOG]: '# Publish Log\n\n| Date | Title | Category | Slug |\n|---|---|---|---|\n', ...files })

describe('pull request details', () => {
  it('round-trip through the description, whatever the note contains', () => {
    const meta = { version: 1, slug: 's', title: 'T', category: 'visa', note: 'contains --> and "quotes"', sources: [], images: [], replaces: null, revision: 1, articlePath: 'p', savedAt: 'x', validation: { ok: true, errors: [], warnings: [] } }
    expect(parsePullMeta(buildPullBody(meta))).toEqual(meta)
    expect(parsePullMeta('no details here')).toBeNull()
  })

  it('setPublishDate changes only the date line', () => {
    const mdx = article()
    const out = setPublishDate(mdx, '2027-01-15')
    expect(out).toContain('date: "2027-01-15"')
    expect(out.replace('date: "2027-01-15"', 'date: "2026-12-08"')).toBe(mdx)
    expect(() => setPublishDate(mdx, '15/01/2027')).toThrow(/YYYY-MM-DD/)
  })
})

describe('saveDraft', () => {
  it('creates a branch and a pull request waiting for review, leaving main alone', async () => {
    const gh = repo()
    const sources = [
      { url: 'https://www.irishimmigration.ie/third-level-graduate-programme/', title: 'Graduate programme', fetchedOn: '2026-12-08' },
      { url: 'https://www.reddit.com/r/ireland/x' },
      { url: 'javascript:alert(1)' },
    ]
    const { number, meta } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover, sources, note: 'First draft' })

    expect(gh._files('main')).not.toHaveProperty('content/articles/visa/stamp-1g-renewal.mdx')
    const files = gh._files(`${DRAFT_PREFIX}stamp-1g-renewal`)
    const sourcesLine = 'sources: [{"url":"https://www.irishimmigration.ie/third-level-graduate-programme/","title":"Graduate programme"},{"url":"https://www.reddit.com/r/ireland/x"}]'
    expect(files['content/articles/visa/stamp-1g-renewal.mdx']).toBe(credited(article()).replace('\n---\n\n', `\n${sourcesLine}\n---\n\n`))
    expect(files[COVER]).toBe('fake-jpeg')

    const pull = gh._pulls[0]
    expect(pull.number).toBe(number)
    expect(pull.labels).toEqual([{ name: LABELS.pending }])
    expect(meta.sources.map((s) => s.isGovernment)).toEqual([true, false])
    expect(meta.images).toEqual([{ path: '/images/articles/stamp-1g-renewal.jpg', credit: 'Aoife M.', licence: 'Unsplash' }])
    expect(meta.replaces).toBeNull()
  })

  it('refuses a draft that fails validation, and leaves nothing behind', async () => {
    const gh = repo()
    const bad = article().replace(/\[Irish Immigration\]\([^)]+\)/, 'Irish Immigration')
    await expect(saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: bad, images: withCover })).rejects.toThrow(/links no government source/)
    expect(gh._branches.has(`${DRAFT_PREFIX}stamp-1g-renewal`)).toBe(false)
  })

  it('refuses a missing cover image and a second draft for the same slug', async () => {
    const gh = repo()
    await expect(saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article() })).rejects.toThrow(/cover image/)
    await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    await expect(saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })).rejects.toThrow(/already a draft/)
  })

  it('refuses images outside /images/articles/', async () => {
    const gh = repo()
    const images = [{ path: '/../../app/page.tsx', base64: jpeg }]
    await expect(saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images })).rejects.toThrow(/Image path/)
  })

  it('notes when it updates an existing article, including one in another category', async () => {
    const gh = repo({ 'content/articles/student-life/stamp-1g-renewal.mdx': 'old', [COVER]: 'old-cover' })
    const { meta } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article() })
    expect(meta.replaces).toBe('content/articles/student-life/stamp-1g-renewal.mdx')
    expect(gh._files(`${DRAFT_PREFIX}stamp-1g-renewal`)).not.toHaveProperty('content/articles/student-life/stamp-1g-renewal.mdx')
  })
})

describe('the review loop', () => {
  it('changes requested -> feedback for Claude -> revision -> waiting again', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    const opened = await loadDraft(gh, number)

    await requestChanges(gh, { number, expectedSha: opened.headSha, note: 'Add my tip about booking in September.' })
    expect((await listDrafts(gh))[0].status).toBe('changes requested')

    const feedback = await getDraftFeedback(gh, 'stamp-1g-renewal')
    expect(feedback.conversation).toEqual([expect.objectContaining({ kind: 'nethra', text: 'Add my tip about booking in September.' })])

    const revised = article({ extra: '\nBook early: September slots go fast.' })
    const { meta } = await reviseDraft(gh, { slug: 'stamp-1g-renewal', mdx: revised, note: 'Added the September tip.' })
    expect(meta.revision).toBe(2)
    expect(meta.images).toHaveLength(1)

    const drafts = await listDrafts(gh)
    expect(drafts).toEqual([expect.objectContaining({ number, slug: 'stamp-1g-renewal', status: 'waiting for review', revision: 2 })])
    const reloaded = await loadDraft(gh, number)
    expect(reloaded.mdx).toBe(credited(revised))
    expect(reloaded.conversation.map((c) => c.kind)).toEqual(['nethra', 'claude'])
  })

  it('refuses a decision on a version Nethra has not seen', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    const seen = (await loadDraft(gh, number)).headSha
    await reviseDraft(gh, { slug: 'stamp-1g-renewal', mdx: article({ extra: 'More.' }), note: 'x' })
    await expect(approveDraft(gh, { number, expectedSha: seen })).rejects.toThrow(/changed this draft/)
    await expect(requestChanges(gh, { number, expectedSha: seen, note: 'x' })).rejects.toThrow(/changed this draft/)
  })

  it('requires a note when asking for changes', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    const { headSha } = await loadDraft(gh, number)
    await expect(requestChanges(gh, { number, expectedSha: headSha, note: '  ' })).rejects.toThrow(/Say what should change/)
  })
})

describe('approveDraft', () => {
  it('publishes the article, its images and a publish-log row to main in one commit, then closes the draft', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    const { headSha } = await loadDraft(gh, number)
    const before = gh._branches.get('main')

    const result = await approveDraft(gh, { number, expectedSha: headSha })

    const main = gh._files('main')
    expect(main['content/articles/visa/stamp-1g-renewal.mdx']).toBe(credited(article()))
    expect(main[COVER]).toBe('fake-jpeg')
    expect(main[LOG]).toContain('| 2026-12-08 | How to renew your Stamp 1G | visa | stamp-1g-renewal |')
    expect(gh._branches.get('main')).toBe(result.commitSha)
    expect(gh._branches.get('main')).not.toBe(before)
    expect(gh._pulls[0].state).toBe('closed')
    expect(gh._branches.has(`${DRAFT_PREFIX}stamp-1g-renewal`)).toBe(false)
  })

  it('schedules with a publish date, and still publishes after main has moved on', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    // Someone publishes another article through the admin form meanwhile.
    await gh.commitFiles({ branch: 'main', files: [{ path: LOG, text: gh._files('main')[LOG] + '| 2026-12-09 | Other | food-groceries | other |\n' }] })

    const { headSha } = await loadDraft(gh, number)
    const result = await approveDraft(gh, { number, expectedSha: headSha, publishDate: '2027-01-15' })

    expect(result.date).toBe('2027-01-15')
    const main = gh._files('main')
    expect(main['content/articles/visa/stamp-1g-renewal.mdx']).toContain('date: "2027-01-15"')
    expect(main[LOG]).toContain('| Other |')
    expect(main[LOG]).toContain('| 2027-01-15 | How to renew your Stamp 1G |')
  })

  it('moves an article between categories without leaving the old copy', async () => {
    const gh = repo({ 'content/articles/student-life/stamp-1g-renewal.mdx': article({ category: 'student-life', date: '2025-06-01' }), [COVER]: 'old-cover' })
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article() })
    const { headSha } = await loadDraft(gh, number)
    await approveDraft(gh, { number, expectedSha: headSha, today: '2026-12-09' })
    const main = gh._files('main')
    expect(main).not.toHaveProperty('content/articles/student-life/stamp-1g-renewal.mdx')
    expect(main['content/articles/visa/stamp-1g-renewal.mdx']).toContain('date: "2025-06-01"')
  })

  it('cannot approve twice', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    const { headSha } = await loadDraft(gh, number)
    await approveDraft(gh, { number, expectedSha: headSha })
    await expect(approveDraft(gh, { number, expectedSha: headSha })).rejects.toThrow(/already been approved or rejected/)
  })
})

describe('rejectDraft', () => {
  it('closes the draft and publishes nothing', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    const { headSha } = await loadDraft(gh, number)
    const mainBefore = gh._branches.get('main')
    await rejectDraft(gh, { number, expectedSha: headSha, note: 'We covered this already.' })
    expect(gh._branches.get('main')).toBe(mainBefore)
    expect(gh._pulls[0].state).toBe('closed')
    expect(await listDrafts(gh)).toEqual([])
  })
})

describe('approving an update to a live article', () => {
  const LIVE = 'content/articles/visa/stamp-1g-renewal.mdx'
  const liveRepo = () => repo({ [LIVE]: article({ date: '2025-06-01' }), [COVER]: 'cover' })

  it('keeps the original date, sets lastUpdated and adds no publish-log row', async () => {
    const gh = liveRepo()
    const logBefore = gh._files('main')[LOG]
    // Claude wrote today's date into the draft; it must not reach the site.
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article({ date: '2026-12-09', extra: 'New tip.' }) })
    const { headSha } = await loadDraft(gh, number)

    const result = await approveDraft(gh, { number, expectedSha: headSha, today: '2026-12-09' })

    const published = gh._files('main')[LIVE]
    expect(published).toContain('date: "2025-06-01"')
    expect(published).toContain('lastUpdated: "2026-12-09"')
    expect(published).toContain('New tip.')
    expect(gh._files('main')[LOG]).toBe(logBefore)
    expect(result).toMatchObject({ isUpdate: true, date: '2025-06-01' })
  })

  it('refuses a publish date, which would hide the live article', async () => {
    const gh = liveRepo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article() })
    const { headSha } = await loadDraft(gh, number)
    await expect(approveDraft(gh, { number, expectedSha: headSha, publishDate: '2027-01-01' })).rejects.toThrow(/Leave the date empty/)
  })

  it('will not silently replace a newer edit made with the publish form', async () => {
    const gh = liveRepo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article({ extra: 'Claude edit.' }) })
    // Nethra fixes the live article with the upload form while the draft is open.
    await gh.commitFiles({ branch: 'main', files: [{ path: LIVE, text: article({ date: '2025-06-01', extra: 'Nethra fix.' }) }] })

    const { headSha } = await loadDraft(gh, number)
    expect(await liveChangedSinceDraft(gh, gh._pulls[0].body ? parsePullMeta(gh._pulls[0].body) : null)).toBe(true)
    await expect(approveDraft(gh, { number, expectedSha: headSha })).rejects.toMatchObject({ status: 409, code: 'live-changed' })
    expect(gh._files('main')[LIVE]).toContain('Nethra fix.')

    // Only once she confirms.
    await approveDraft(gh, { number, expectedSha: headSha, overwrite: true, today: '2026-12-09' })
    expect(gh._files('main')[LIVE]).toContain('Claude edit.')
  })

  it('also warns when an article with the same address appeared after a new-article draft began', async () => {
    const gh = repo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover })
    await gh.commitFiles({ branch: 'main', files: [{ path: LIVE, text: article({ extra: 'Published by hand.' }) }] })
    const { headSha } = await loadDraft(gh, number)
    await expect(approveDraft(gh, { number, expectedSha: headSha })).rejects.toMatchObject({ code: 'live-changed' })
  })

  it('does not flag an untouched live article', async () => {
    const gh = liveRepo()
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article() })
    expect(await liveChangedSinceDraft(gh, parsePullMeta(gh._pulls[0].body))).toBe(false)
    const { headSha } = await loadDraft(gh, number)
    await expect(approveDraft(gh, { number, expectedSha: headSha })).resolves.toMatchObject({ isUpdate: true })
  })
})

describe("updating an article that is scheduled but not live yet", () => {
  const LIVE = "content/articles/visa/stamp-1g-renewal.mdx"
  const ROW = "| 2027-01-20 | How to renew your Stamp 1G | visa | stamp-1g-renewal |\n"
  const scheduledRepo = () =>
    createFakeGitHub({
      [LOG]: "# Publish Log\n\n| Date | Title | Category | Slug |\n|---|---|---|---|\n" + ROW,
      [LIVE]: article({ date: "2027-01-20" }),
      [COVER]: "cover",
    })

  it("is recognised as scheduled, not live", async () => {
    const gh = scheduledRepo()
    await saveDraft(gh, { slug: "stamp-1g-renewal", mdx: article() })
    const meta = parsePullMeta(gh._pulls[0].body)
    expect(await scheduledLiveDate(gh, meta, "main", "2026-12-09")).toBe("2027-01-20")
    expect(await scheduledLiveDate(gh, meta, "main", "2027-01-20")).toBe("")
  })

  it("keeps its scheduled date, gets no lastUpdated, and leaves the log alone", async () => {
    const gh = scheduledRepo()
    const logBefore = gh._files("main")[LOG]
    const { number } = await saveDraft(gh, { slug: "stamp-1g-renewal", mdx: article({ extra: "New tip." }) + "\n" })
    const { headSha } = await loadDraft(gh, number)

    const result = await approveDraft(gh, { number, expectedSha: headSha, today: "2026-12-09" })

    const published = gh._files("main")[LIVE]
    expect(published).toContain("date: \"2027-01-20\"")
    expect(published).not.toContain("lastUpdated")
    expect(published).toContain("New tip.")
    expect(gh._files("main")[LOG]).toBe(logBefore)
    expect(result).toMatchObject({ isUpdate: true, scheduled: true, date: "2027-01-20", logRowAdded: false })
  })

  it("drops a lastUpdated Claude wrote, since the article was never live", async () => {
    const gh = scheduledRepo()
    const mdx = article().replace("lastVerified:", "lastUpdated: \"2026-12-09\"\nlastVerified:")
    const { number } = await saveDraft(gh, { slug: "stamp-1g-renewal", mdx })
    const { headSha } = await loadDraft(gh, number)
    await approveDraft(gh, { number, expectedSha: headSha, today: "2026-12-09" })
    expect(gh._files("main")[LIVE]).not.toContain("lastUpdated")
  })

  it("can move to a new date, which moves its publish-log row too", async () => {
    const gh = scheduledRepo()
    const { number } = await saveDraft(gh, { slug: "stamp-1g-renewal", mdx: article() })
    const { headSha } = await loadDraft(gh, number)

    const result = await approveDraft(gh, { number, expectedSha: headSha, publishDate: "2027-02-01", today: "2026-12-09" })

    expect(gh._files("main")[LIVE]).toContain("date: \"2027-02-01\"")
    const log = gh._files("main")[LOG]
    expect(log).toContain("| 2027-02-01 | How to renew your Stamp 1G | visa | stamp-1g-renewal |")
    expect(log).not.toContain("2027-01-20")
    expect(log.match(/stamp-1g-renewal/g)).toHaveLength(1)
    expect(result).toMatchObject({ scheduled: true, date: "2027-02-01" })
  })

  it("is a normal live update once its day has come", async () => {
    const gh = scheduledRepo()
    const { number } = await saveDraft(gh, { slug: "stamp-1g-renewal", mdx: article() })
    const { headSha } = await loadDraft(gh, number)
    const result = await approveDraft(gh, { number, expectedSha: headSha, today: "2027-01-21" })
    expect(gh._files("main")[LIVE]).toContain("lastUpdated: \"2027-01-21\"")
    expect(result).toMatchObject({ scheduled: false, date: "2027-01-20" })
  })
})

describe('cover credit and sources on the published page', () => {
  const GOV = 'https://www.irishimmigration.ie/third-level-graduate-programme/'

  it('fills coverCredit, coverCreditUrl and sources from what Claude attached', async () => {
    const gh = repo()
    const images = [{ ...withCover[0], credit: 'Clément Bonnet on Unsplash', creditUrl: 'https://unsplash.com/photos/abc' }]
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images, sources: [{ url: GOV, title: 'Stamp 1G' }, { url: 'nope' }] })
    const { mdx } = await loadDraft(gh, number)
    expect(mdx).toContain('coverCredit: "Clément Bonnet on Unsplash"')
    expect(mdx).toContain('coverCreditUrl: "https://unsplash.com/photos/abc"')
    expect(mdx).toContain(`sources: [{"url":"${GOV}","title":"Stamp 1G"}]`)
    // Still valid frontmatter the site can read.
    const matter = (await import('gray-matter')).default
    expect(matter(mdx).data.sources).toEqual([{ url: GOV, title: 'Stamp 1G' }])
  })

  it('leaves values the article already sets', async () => {
    const gh = repo()
    const mdx = article().replace('lastVerified:', 'coverCredit: "Nethra Bhaskar"\nlastVerified:')
    const { number } = await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx, images: withCover })
    expect((await loadDraft(gh, number)).mdx).toContain('coverCredit: "Nethra Bhaskar"')
    expect((await loadDraft(gh, number)).mdx).not.toContain('Aoife')
  })

  it('keeps the earlier credit and sources when a revision does not attach them again', async () => {
    const gh = repo()
    await saveDraft(gh, { slug: 'stamp-1g-renewal', mdx: article(), images: withCover, sources: [{ url: GOV }] })
    const { number } = await reviseDraft(gh, { slug: 'stamp-1g-renewal', mdx: article({ extra: 'Revised.' }), note: 'shorter' })
    const { mdx } = await loadDraft(gh, number)
    expect(mdx).toContain('coverCredit: "Aoife M."')
    expect(mdx).toContain(GOV)
    expect(mdx).toContain('Revised.')
  })
})
