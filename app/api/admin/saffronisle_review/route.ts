import { NextRequest, NextResponse } from 'next/server'
import { hasSession, unauthorized } from '@/lib/admin-session'
// Plain CommonJS module, shared with the saffronisle_mcp server
import drafts from '@/lib/saffronisle_drafts.js'
import { baseBranch, isDemo, loadDraftForReview, reviewGitHub } from '@/lib/saffronisle_review'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The /admin/saffronisle_review page's API: drafts Claude has written, and
 * Nethra's three decisions on them. Signed-in only, like the rest of /admin.
 *
 *   GET                 open drafts, newest first
 *   GET ?draft=<n>      one draft with its checks, sources and conversation
 *   POST                { action: 'approve' | 'changes' | 'reject', number,
 *                         expectedSha, note?, publishDate?, overwrite? }
 *
 * Approving an update whose live article changed since the draft began is
 * refused with code 'live-changed' unless overwrite is true, which the page
 * sends only after Nethra confirms.
 *
 * expectedSha is the version Nethra was looking at. If Claude has revised the
 * draft since, the action is refused rather than applied to text she has not
 * read.
 */

function errorResponse(error: unknown, fallback: string) {
  const status = (error as { status?: number }).status
  const message = error instanceof Error ? error.message : fallback
  console.error('[saffronisle_review]', message)
  // Draft errors are written for Nethra; anything else stays generic.
  const known = error instanceof drafts.DraftError || status === 409
  const code = (error as { code?: string }).code
  return NextResponse.json(
    { ok: false, error: known ? message : fallback, ...(code ? { code } : {}) },
    { status: status && status >= 400 && status < 600 ? status : 502 }
  )
}

export async function GET(req: NextRequest) {
  if (!hasSession(req)) return unauthorized()
  const n = req.nextUrl.searchParams.get('draft')
  try {
    if (n) {
      const number = Number(n)
      if (!Number.isInteger(number) || number <= 0) {
        return NextResponse.json({ ok: false, error: 'No such draft.' }, { status: 400 })
      }
      return NextResponse.json({ ok: true, draft: await loadDraftForReview(number) })
    }
    return NextResponse.json({ ok: true, drafts: await drafts.listDrafts(await reviewGitHub()) })
  } catch (error) {
    return errorResponse(error, 'Could not load drafts.')
  }
}

export async function POST(req: NextRequest) {
  if (!hasSession(req)) return unauthorized()
  const body = await req.json().catch(() => ({}))
  const number = Number(body.number)
  const expectedSha = typeof body.expectedSha === 'string' ? body.expectedSha : ''
  const note = typeof body.note === 'string' ? body.note.slice(0, 5000) : ''
  if (!Number.isInteger(number) || number <= 0 || !expectedSha) {
    return NextResponse.json({ ok: false, error: 'Reload the page and try again.' }, { status: 400 })
  }

  try {
    const gh = await reviewGitHub()
    switch (body.action) {
      case 'approve': {
        const publishDate =
          typeof body.publishDate === 'string' && body.publishDate ? body.publishDate : undefined
        const overwrite = body.overwrite === true
        const result = await drafts.approveDraft(gh, { number, expectedSha, publishDate, overwrite, base: baseBranch() })
        // demo: lets the local demo show what was saved, since there is no
        // real site to look at afterwards.
        return NextResponse.json({ ok: true, ...result, demo: isDemo() })
      }
      case 'add-photo': {
        const text = (v: unknown) => (typeof v === 'string' ? v : '')
        const heading = Number(body.heading)
        if (!Number.isInteger(heading) || heading < -1 || !text(body.photo)) {
          return NextResponse.json({ ok: false, error: 'Choose a photo and where it goes.' }, { status: 400 })
        }
        await drafts.addPhoto(gh, {
          number,
          expectedSha,
          base64: text(body.photo),
          heading,
          headingText: text(body.headingText),
          alt: text(body.alt),
          caption: text(body.caption),
        })
        return NextResponse.json({ ok: true })
      }
      case 'remove-photo':
        await drafts.removePhoto(gh, { number, expectedSha, src: String(body.src ?? '') })
        return NextResponse.json({ ok: true })
      case 'changes':
        await drafts.requestChanges(gh, { number, expectedSha, note })
        return NextResponse.json({ ok: true })
      case 'reject':
        await drafts.rejectDraft(gh, { number, expectedSha, note })
        return NextResponse.json({ ok: true })
      default:
        return NextResponse.json({ ok: false, error: 'Unknown action.' }, { status: 400 })
    }
  } catch (error) {
    return errorResponse(error, 'That did not work. Nothing was published; try again in a moment.')
  }
}
