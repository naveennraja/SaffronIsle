/**
 * The MCP side of drafts: configuration, reading attached images from disk,
 * and plain-English summaries. The flow itself is lib/saffronisle_drafts.js,
 * shared with the admin review page.
 *
 * Only saveDraft, reviseDraft, listDrafts and getDraftFeedback are used here.
 * approveDraft, requestChanges and rejectDraft belong to the review page,
 * behind Nethra's login, and are deliberately not imported.
 */

import fs from 'node:fs'
import path from 'node:path'
import github from '../../lib/saffronisle_github.js'
import drafts from '../../lib/saffronisle_drafts.js'

const { saveDraft, reviseDraft, listDrafts, getDraftFeedback } = drafts

const MAX_IMAGE_BYTES = 5_000_000

// The token is read only from the environment the MCP client starts the
// server with (the "env" block in the Claude Desktop config). There is
// deliberately no .env file in this folder: an agent that can read the repo,
// such as Claude Code, could read the token from it and use it directly,
// bypassing the rule that these tools never write to main.

export function config() {
  // Trimmed: a pasted value can carry an invisible tab or line break.
  const token = process.env.SAFFRONISLE_GITHUB_TOKEN?.trim() ?? ''
  if (!token) {
    throw new Error(
      'SAFFRONISLE_GITHUB_TOKEN is not set. Create a fine-grained GitHub token for the SaffronIsle repo ' +
        '(Contents and Pull requests: read and write) and pass it in the "env" block of the Claude Desktop config. ' +
        'Do not store it in a file inside the repo.'
    )
  }
  return {
    gh: github.createGitHub({ token, repo: process.env.SAFFRONISLE_GITHUB_REPO?.trim() || 'naveennraja/SaffronIsle' }),
    siteUrl: (process.env.SAFFRONISLE_SITE_URL?.trim() || 'https://saffronisle.com').replace(/\/$/, ''),
  }
}

export interface ImageInput {
  file: string
  saveAs: string
  credit?: string
  creditUrl?: string
  licence?: string
  sourceUrl?: string
}

/** Reads attached images from disk. Only absolute paths to image files are accepted. */
export function readImages(images: ImageInput[] | undefined) {
  return (images ?? []).map((img) => {
    if (!path.isAbsolute(img.file)) throw new Error(`Image file must be an absolute path: ${img.file}`)
    if (!/\.(jpe?g|png|webp|avif|gif)$/i.test(img.file)) throw new Error(`Not an image file: ${img.file}`)
    const stat = fs.statSync(img.file)
    if (stat.size > MAX_IMAGE_BYTES) throw new Error(`${img.file} is ${Math.round(stat.size / 1e6)} MB; keep images under 5 MB.`)
    const { file, ...rest } = img
    return { ...rest, path: rest.saveAs, base64: fs.readFileSync(file).toString('base64') }
  })
}

export const reviewUrl = (siteUrl: string, number: number) => `${siteUrl}/admin/saffronisle_review?draft=${number}`

type Meta = { title: string; revision: number; sources: { isGovernment?: boolean }[]; validation: { warnings: string[] } }

export function formatSaved(kind: 'saved' | 'revised', siteUrl: string, number: number, meta: Meta): string {
  const gov = meta.sources.filter((s) => s.isGovernment).length
  return [
    kind === 'saved'
      ? `✔ Draft saved: "${meta.title}". It is NOT live: Nethra reviews it first.`
      : `✔ Revision ${meta.revision} of "${meta.title}" saved and sent back to Nethra.`,
    '',
    `Review page: ${reviewUrl(siteUrl, number)}`,
    `Sources: ${meta.sources.length} (${gov} government)`,
    meta.validation.warnings.length
      ? `Nethra will see ${meta.validation.warnings.length} thing(s) worth a look:\n${meta.validation.warnings.map((w) => `  • ${w}`).join('\n')}`
      : 'No warnings.',
    '',
    'Nethra is not notified automatically yet. Let her know the draft is ready.',
  ].join('\n')
}

interface DraftSummary {
  number: number
  slug: string
  title: string
  category: string
  status: string
  revision: number
  isUpdate: boolean
}

export function formatDraftList(siteUrl: string, list: DraftSummary[]): string {
  if (!list.length) return 'There are no drafts waiting. Everything has been approved or rejected.'
  return [
    `${list.length} draft(s) open:`,
    ...list.map((d) =>
      [
        `  • ${d.title}${d.isUpdate ? ' (update to an existing article)' : ''}`,
        `    ${d.status === 'changes requested' ? '✎ Nethra asked for changes' : '⏳ Waiting for Nethra'} · ${d.category} · revision ${d.revision} · slug: ${d.slug}`,
        `    ${reviewUrl(siteUrl, d.number)}`,
      ].join('\n')
    ),
  ].join('\n')
}

export function formatFeedback(slug: string, fb: NonNullable<Awaited<ReturnType<typeof getDraftFeedback>>>): string {
  const lines = [
    `Draft "${fb.meta?.title ?? slug}": ${fb.status === 'changes requested' ? 'Nethra asked for changes.' : 'waiting for Nethra; no new changes asked for.'}`,
  ]
  if (!fb.conversation.length) {
    lines.push('', 'No notes yet.')
  } else {
    lines.push('', 'Conversation so far (oldest first):')
    for (const c of fb.conversation as { kind: string; at: string; text: string }[]) {
      const who = c.kind === 'nethra' ? 'Nethra' : c.kind === 'claude' ? 'Claude' : 'Decision'
      lines.push(`  ${who} (${c.at.slice(0, 10)}): ${c.text.replace(/\n/g, '\n    ')}`)
    }
  }
  if (fb.status === 'changes requested') {
    lines.push('', 'Next: make the changes, then call saffronisle_revise_draft with a short note saying what changed.')
  }
  if (fb.mdx) {
    lines.push(
      '',
      'The draft as it is now. Revise from this text, not an older copy, and keep every <ArticleImage> line whose file',
      'is called photo-….jpg: Nethra added those photos, and a revision that drops one is refused.',
      '',
      fb.mdx
    )
  }
  return lines.join('\n')
}

export { saveDraft, reviseDraft, listDrafts, getDraftFeedback }
