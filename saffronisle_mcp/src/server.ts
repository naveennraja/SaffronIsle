#!/usr/bin/env node
/**
 * saffronisle_mcp: drafts Saffron Isle articles for Nethra to review.
 *
 * This server can read, research and validate. It cannot publish: merging a
 * draft and posting to Instagram are actions on the admin review page, behind
 * Nethra's login, and no tool here will ever do either. See
 * saffronisle_mcp_todo.md for the full flow.
 *
 * Runs over stdio, launched by Claude Desktop or Claude Code from this repo.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import categorySlugs from '../../lib/category-slugs.js'
import publishDate from '../../lib/publish-date.js'
import coverage from '../../lib/saffronisle_coverage.js'
import rules from '../../lib/saffronisle_article_rules.js'
import sources from '../../lib/saffronisle_sources.js'
import { readLocalArticles } from './articles.ts'
import { fetchSource } from './fetch_source.ts'
import trends from '../../lib/saffronisle_trends.js'
import { downloadCover, findImages, formatDownloaded, formatImages, formatTrends } from './research.ts'
import {
  config,
  formatDraftList,
  formatFeedback,
  formatSaved,
  getDraftFeedback,
  listDrafts,
  readImages,
  reviewUrl,
  reviseDraft,
  saveDraft,
} from './drafts.ts'
import { formatArticle, formatArticleList, formatCoverage, formatSource, formatValidation } from './format.ts'

const server = new McpServer({ name: 'saffronisle_mcp', version: '0.1.0' })

// Readable text for people (what Claude Desktop and the Inspector show), plus
// the same data as JSON for Claude and other programs. See format.ts.
const result = (text: string, data: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text }],
  structuredContent: data,
})

const failure = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true,
})

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const
const category = z.enum(categorySlugs.CATEGORY_SLUGS as [string, ...string[]])

server.registerTool(
  'saffronisle_list_articles',
  {
    title: 'List Saffron Isle articles',
    description:
      'Lists the articles in the local checkout of the site, newest first: slug, category, title, ' +
      'description, tags, dates and whether each is published or scheduled. Use it before proposing ' +
      'a topic, to see what already exists.',
    inputSchema: {
      category: category.optional().describe('Only this category'),
    },
    annotations: READ_ONLY,
  },
  async ({ category }) => {
    const { articles, unreadable } = readLocalArticles()
    const counts: Record<string, number> = Object.fromEntries(
      categorySlugs.CATEGORY_SLUGS.map((c: string) => [c, articles.filter((a) => a.category === c).length])
    )
    const today = publishDate.todayInSiteZone()
    const listed = articles
      .filter((a) => !category || a.category === category)
      .map(({ frontmatter: _f, body, ...meta }) => ({ ...meta, words: body.split(/\s+/).filter(Boolean).length }))
    return result(formatArticleList(listed, counts, unreadable, category, today), {
      today,
      countsByCategory: counts,
      articles: listed,
      unreadable,
    })
  }
)

server.registerTool(
  'saffronisle_get_article',
  {
    title: 'Get a Saffron Isle article',
    description: 'Returns one article from the local checkout: its full frontmatter and MDX body.',
    inputSchema: {
      slug: z.string().describe('The article slug, e.g. irp-appointment-dublin'),
    },
    annotations: READ_ONLY,
  },
  async ({ slug }) => {
    const article = readLocalArticles().articles.find((a) => a.slug === slug)
    if (!article) return failure(`No article with slug "${slug}". Use saffronisle_list_articles to see them.`)
    return result(formatArticle(article), {
      slug,
      category: article.category,
      path: article.path,
      status: article.status,
      frontmatter: article.frontmatter,
      body: article.body,
    })
  }
)

server.registerTool(
  'saffronisle_check_existing_coverage',
  {
    title: 'Check whether a topic is already covered',
    description:
      'Ranks existing articles against a proposed topic and says whether to write a new article ' +
      '("new"), link to related ones ("related"), or update an existing one instead ("update"). ' +
      'Each match lists reasons it may be out of date: not checked recently, no government source, ' +
      'or fees and dates that should be re-checked.',
    inputSchema: {
      topic: z.string().min(3).describe('The proposed topic or headline, e.g. "Stamp 1G renewal after graduation"'),
    },
    annotations: READ_ONLY,
  },
  async ({ topic }) => {
    const { articles } = readLocalArticles()
    const found = coverage.findCoverage(topic, articles, { today: publishDate.todayInSiteZone() })
    return result(formatCoverage(topic, found), found)
  }
)

server.registerTool(
  'saffronisle_fetch_source',
  {
    title: 'Fetch a source page',
    description:
      'Fetches a web page and returns its readable text, with links as "text (url)" so they can be ' +
      'cited. For anything about visas, stamps, IRP, permits, PPS or citizenship, set ' +
      `requireGovernment: only these sites are accepted: ${sources.GOVERNMENT_DOMAINS.join(', ')}. ` +
      'Record the URL and fetchedOn date of every page an article relies on.',
    inputSchema: {
      url: z.string().url(),
      requireGovernment: z
        .boolean()
        .default(false)
        .describe('Refuse the fetch unless the URL is on the government allowlist. Use for every immigration fact.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ url, requireGovernment }) => {
    try {
      const page = await fetchSource(url, requireGovernment)
      return result(formatSource(page), { ...page })
    } catch (err) {
      return failure(err instanceof Error ? err.message : String(err))
    }
  }
)

server.registerTool(
  'saffronisle_validate_article',
  {
    title: 'Validate an article draft',
    description:
      'Checks a complete .mdx file (frontmatter and body) before it is saved as a draft: the frontmatter ' +
      'rules the site build enforces, that the MDX compiles, and the editorial rules. Any mention of ' +
      'visas, stamps, IRP, permits, PPS or immigration must link a government source or the draft is ' +
      'rejected. Errors must be fixed; warnings are shown to Nethra.',
    inputSchema: {
      slug: z.string().describe('The slug the article will be saved under'),
      mdx: z.string().describe('The whole file, starting with the --- frontmatter block'),
    },
    annotations: READ_ONLY,
  },
  async ({ slug, mdx }) => {
    const report = await rules.validateDraft(mdx, { slug })
    const existing = readLocalArticles().articles.find((a) => a.slug === slug)
    if (existing) {
      report.warnings.push(
        `An article with slug "${slug}" already exists (${existing.path}). Saving would replace it; make sure that is intended.`
      )
    }
    return result(formatValidation(slug, report), report)
  }
)

// ---------------------------------------------------------------------------
// Drafts. These write only to saffronisle_draft/ branches; publishing is the
// review page's Approve button and is not available here.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Topic ideas and cover photos
// ---------------------------------------------------------------------------

server.registerTool(
  'saffronisle_get_trending_topics',
  {
    title: 'Find topic ideas',
    description:
      'Recent news that Indians moving to or living in Ireland may need an article about: the Irish Immigration ' +
      'Service news feed (official) and Google News searches on visas, permits, students and the Indian community. ' +
      'Only news about Ireland, official notices first, with stories on the same topic combined. ' +
      'Each topic says whether Saffron Isle already covers it (new / related / already covered). These are ideas, ' +
      'not sources: immigration facts must still come from government pages.',
    inputSchema: {
      days: z.number().int().min(1).max(60).default(14).describe('How far back to look'),
    },
    annotations: { ...READ_ONLY, openWorldHint: true },
  },
  async ({ days }) => {
    const { articles } = readLocalArticles()
    const found = await trends.getTrendingTopics({ articles, today: publishDate.todayInSiteZone(), days })
    return result(formatTrends(found, days), found)
  }
)

server.registerTool(
  'saffronisle_find_images',
  {
    title: 'Find a cover photo',
    description:
      'Searches for free-to-use landscape photos big enough for a 1200×630 cover: Creative Commons photos from ' +
      'Openverse, or Pexels if SAFFRONISLE_PEXELS_KEY is set. Simple words work best. The photographer is credited ' +
      'under the photo. Check that the photo really shows the place it should. Look at the previews ' +
      'before choosing: no readable number plates, private people\'s faces or brand logos.',
    inputSchema: {
      query: z.string().min(2).describe('What the photo should show, e.g. "Dublin street rain" or "learner driver car"'),
      perPage: z.number().int().min(1).max(20).default(8),
    },
    annotations: { ...READ_ONLY, openWorldHint: true },
  },
  async ({ query, perPage }) => {
    try {
      const list = await findImages(query, perPage)
      return result(formatImages(query, list), { photos: list })
    } catch (err) {
      return failure(err instanceof Error ? err.message : String(err))
    }
  }
)

server.registerTool(
  'saffronisle_download_image',
  {
    title: 'Download the chosen cover photo',
    description:
      'Downloads a photo chosen with saffronisle_find_images, cropped to 1200×630, to a folder on this ' +
      'computer (not the repo). Returns the image entry to pass to saffronisle_save_draft unchanged, with the ' +
      'credit, link and licence filled in.',
    inputSchema: {
      photoId: z.string().describe('The photo id from saffronisle_find_images'),
      slug: z.string().describe('The article slug; the photo is saved as /images/articles/<slug>.jpg'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ photoId, slug }) => {
    try {
      const downloaded = await downloadCover(photoId, slug)
      return result(formatDownloaded(downloaded), downloaded)
    } catch (err) {
      return failure(err instanceof Error ? err.message : String(err))
    }
  }
)

const sourceSchema = z.object({
  url: z.string().url(),
  title: z.string().optional(),
  fetchedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD the page was read'),
})

const imageSchema = z.object({
  file: z.string().describe('Absolute path to the image on this computer'),
  saveAs: z
    .string()
    .describe('Where the site serves it, e.g. /images/articles/stamp-1g-renewal.jpg for the cover (1200x630)'),
  credit: z.string().optional().describe('Photographer or owner, e.g. "Aoife Murphy on Unsplash"'),
  creditUrl: z.string().url().optional(),
  licence: z.string().optional().describe('e.g. "Unsplash Licence". Never use an image without a licence that allows it.'),
  sourceUrl: z.string().url().optional(),
})

const draftError = (err: unknown) => failure(err instanceof Error ? err.message : String(err))

server.registerTool(
  'saffronisle_save_draft',
  {
    title: 'Save a draft for Nethra to review',
    description:
      'Saves a new article draft for review. It is validated first and refused if it breaks any rule. ' +
      'It does NOT publish: the draft appears on the admin review page, and only Nethra approving it there ' +
      'makes it live. List every page the article relies on in sources. Attach the cover image unless ' +
      'coverImage already points at an image on the site.',
    inputSchema: {
      slug: z.string().describe('URL name, lower-case words with hyphens, e.g. stamp-1g-renewal'),
      mdx: z.string().describe('The whole .mdx file, starting with the --- frontmatter block'),
      sources: z.array(sourceSchema).default([]).describe('Every page the facts came from'),
      images: z.array(imageSchema).default([]),
      note: z.string().default('').describe('A short note to Nethra: what this is, and anything she should check'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ slug, mdx, sources, images, note }) => {
    try {
      const { gh, siteUrl } = config()
      const { number, meta } = await saveDraft(gh, { slug, mdx, sources, images: readImages(images), note })
      return result(formatSaved('saved', siteUrl, number, meta), { number, reviewUrl: reviewUrl(siteUrl, number), meta })
    } catch (err) {
      return draftError(err)
    }
  }
)

server.registerTool(
  'saffronisle_revise_draft',
  {
    title: 'Send a revised draft back to Nethra',
    description:
      'Replaces the article in an open draft with a new version, usually after Nethra asked for changes ' +
      '(see saffronisle_get_review_feedback), and sends it back to her for review. Give the whole new .mdx ' +
      'file and a note saying what changed. Start from the text in saffronisle_get_review_feedback and keep the photos Nethra added. sources: omit to keep the previous list. images: only new or replaced ones.',
    inputSchema: {
      slug: z.string(),
      mdx: z.string().describe('The whole revised .mdx file'),
      note: z.string().min(1).describe('What changed, in a sentence or two, for Nethra'),
      sources: z.array(sourceSchema).optional(),
      images: z.array(imageSchema).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ slug, mdx, note, sources, images }) => {
    try {
      const { gh, siteUrl } = config()
      const { number, meta } = await reviseDraft(gh, { slug, mdx, note, sources, images: images && readImages(images) })
      return result(formatSaved('revised', siteUrl, number, meta), { number, reviewUrl: reviewUrl(siteUrl, number), meta })
    } catch (err) {
      return draftError(err)
    }
  }
)

server.registerTool(
  'saffronisle_list_drafts',
  {
    title: 'List drafts under review',
    description: 'Lists open drafts and where each one stands: waiting for Nethra, or changes requested.',
    inputSchema: {},
    annotations: { ...READ_ONLY, openWorldHint: true },
  },
  async () => {
    try {
      const { gh, siteUrl } = config()
      const list = await listDrafts(gh)
      return result(formatDraftList(siteUrl, list), { drafts: list })
    } catch (err) {
      return draftError(err)
    }
  }
)

server.registerTool(
  'saffronisle_get_review_feedback',
  {
    title: "Read Nethra's notes on a draft",
    description:
      "Returns a draft's status and the conversation on it: Nethra's change requests and earlier revision notes. " +
      'It also gives the current text of the draft, which may include photos Nethra added. Read this before revising a draft.',
    inputSchema: { slug: z.string() },
    annotations: { ...READ_ONLY, openWorldHint: true },
  },
  async ({ slug }) => {
    try {
      const { gh } = config()
      const fb = await getDraftFeedback(gh, slug)
      if (!fb) return failure(`There is no open draft for "${slug}". It may have been approved or rejected already.`)
      return result(formatFeedback(slug, fb), fb)
    } catch (err) {
      return draftError(err)
    }
  }
)

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

server.registerPrompt(
  'saffronisle_suggest_topics',
  {
    title: 'Suggest article topics',
    description: 'Recent news worth an article, checked against what Saffron Isle already has.',
    argsSchema: {},
  },
  () => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Suggest Saffron Isle article topics from recent news.

1. Call saffronisle_get_trending_topics.
2. Pick up to five stories that matter most to Indians moving to, studying in or living in Ireland. Prefer official notices and anything that changes what readers must do (fees, appointments, rules, deadlines).
3. For each, say in one line why it matters, and whether to write a new article or update an existing one (name it).
4. Ask me which one to write. Don't start writing until I choose; then use the saffronisle_write_article steps.`,
        },
      },
    ],
  })
)

server.registerPrompt(
  'saffronisle_write_article',
  {
    title: 'Write a Saffron Isle article',
    description: 'Research and draft an article for Nethra to review, following the house rules.',
    argsSchema: {
      topic: z.string().describe('What the article is about'),
      personalTip: z.string().optional().describe("Nethra's own tip or experience to include, if she has one"),
    },
  },
  ({ topic, personalTip }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Write a Saffron Isle article about: ${topic}

Saffron Isle helps Indians moving to, studying in and living in Ireland. Articles are written in Nethra Bhaskar's voice: warm, practical and plain-spoken, like a friend who has done it already. Short paragraphs, clear headings, checklists where they help. Irish/British spelling.

Work through these steps, in order:

1. Call saffronisle_check_existing_coverage with the topic. If the verdict is "update", tell me which article and ask whether to update it instead of writing a new one. Don't continue until I answer.
2. Research. For anything about visas, stamps, IRP, permits, PPS, citizenship or other immigration rules, use saffronisle_fetch_source with requireGovernment: true and use only those pages for those facts. Note each URL and the date you read it. If a site refuses the fetch, ask me to paste the page.
3. ${personalTip ? `Include this tip from Nethra, in her words: "${personalTip}"` : "Ask me for a personal tip or experience from Nethra to include. Don't publish purely generated text. If none is available, say so in the note to Nethra."}
4. Write the .mdx file. If you are updating an existing article, start from saffronisle_get_article, keep the same slug and keep its original date: never change date on an update. Approval sets lastUpdated automatically and adds no new publish-log entry. Frontmatter: title (max 80 characters), description (max 160), date (today for a new article, YYYY-MM-DD, quoted), category, author "Nethra Bhaskar", coverImage, coverAlt, and lastVerified (the date you checked the facts against their sources; required in spirit for visa articles, and shown on the page as "Facts checked against official sources on …"). The sources you pass to save_draft are listed at the end of the article and the cover credit under the photo, automatically. Link every government source inline. Visa articles end with a line saying the article is general information, not legal advice. Use ## for section headings and ### below them, never # (the page title is the only top-level heading, and the table of contents is built from ## and ###). For checklists use <ChecklistItem id="unique-id">text</ChecklistItem>, one per item, not typed boxes. You can also use <Callout type="tip|warning|info"> and <AffiliateCTA> (affiliate: true if used).
5. Cover image: use saffronisle_find_images, check the previews (no readable number plates, private people's faces or brand logos), then saffronisle_download_image and pass its "image" result to save_draft as it is. The credit appears under the photo automatically. If no photo fits, ask me for a photo with a licence that allows it (Unsplash or Pexels) and its photographer, link and licence. Never take images from Google Images or other sites.
6. Call saffronisle_validate_article and fix every error.
7. Call saffronisle_save_draft with the sources, the image and a short note to Nethra. Tell me the review link.

You cannot publish. Nethra approves on the review page.`,
        },
      },
    ],
  })
)

await server.connect(new StdioServerTransport())
