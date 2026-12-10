'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Landmark,
  Loader2,
  MessageSquare,
  PenLine,
  XCircle,
} from 'lucide-react'
import AdminShell, { AdminSection, AdminTopBar, inputClass, primaryButtonClass } from './AdminShell'
import SaffronislePhotos from './SaffronislePhotos'
import { cn } from '@/lib/utils'
import type { DraftForReview } from '@/lib/saffronisle_review'

/**
 * Drafts Claude has written, for Nethra to approve, send back or reject.
 *
 * Nothing Claude writes goes live without passing through here. The screen is
 * built for a phone first: one draft at a time, the article one tap away, and
 * the three decisions at the bottom once she has read it.
 */

interface DraftSummary {
  number: number
  slug: string
  title: string
  category: string
  status: 'waiting for review' | 'changes requested'
  revision: number
  updatedAt: string
  isUpdate: boolean
  warnings: number
}

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: T }

const API = '/api/admin/saffronisle_review'

const dateLabel = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric' })

/** The draft number in the address bar, so a link in a message opens that draft. */
function draftFromUrl(): number | null {
  if (typeof window === 'undefined') return null
  const n = Number(new URLSearchParams(window.location.search).get('draft'))
  return Number.isInteger(n) && n > 0 ? n : null
}

function setDraftInUrl(n: number | null) {
  const url = new URL(window.location.href)
  if (n) url.searchParams.set('draft', String(n))
  else url.searchParams.delete('draft')
  window.history.replaceState(null, '', url)
}

export default function SaffronisleReview({ topBarActions }: { topBarActions: ReactNode }) {
  const [open, setOpen] = useState<number | null>(null)

  useEffect(() => {
    // Read once on mount: the address bar is only known in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(draftFromUrl())
  }, [])

  const show = (n: number | null) => {
    setDraftInUrl(n)
    setOpen(n)
    window.scrollTo({ top: 0 })
  }

  return (
    <AdminShell maxWidth="lg" topBar={<AdminTopBar>{topBarActions}</AdminTopBar>}>
      {open ? <DraftDetail number={open} onBack={() => show(null)} /> : <DraftList onOpen={show} />}
    </AdminShell>
  )
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

function DraftList({ onOpen }: { onOpen: (n: number) => void }) {
  const [load, setLoad] = useState<Load<DraftSummary[]>>({ state: 'loading' })

  useEffect(() => {
    let cancelled = false
    fetch(API, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json()
        if (cancelled) return
        if (!res.ok || !data.ok) setLoad({ state: 'error', message: data.error ?? 'Could not load drafts.' })
        else setLoad({ state: 'ready', data: data.drafts })
      })
      .catch(() => !cancelled && setLoad({ state: 'error', message: 'Could not load drafts.' }))
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-h2 text-forest">Drafts to review</h1>
        <p className="mt-1 text-sm leading-relaxed text-gray-600">
          Articles Claude has drafted. Nothing here is live until you approve it.
        </p>
      </div>

      {load.state === 'loading' && <Spinner label="Loading drafts…" />}
      {load.state === 'error' && <ErrorNote message={load.message} />}
      {load.state === 'ready' && load.data.length === 0 && (
        <div className="rounded-2xl border border-mist/70 bg-white px-6 py-10 text-center shadow-soft">
          <CheckCircle2 className="mx-auto h-8 w-8 text-emerald" aria-hidden />
          <p className="mt-3 font-medium text-forest">Nothing waiting for you</p>
          <p className="mt-1 text-sm text-gray-500">New drafts will appear here.</p>
        </div>
      )}
      {load.state === 'ready' && load.data.length > 0 && (
        <ul className="space-y-3">
          {load.data.map((d) => (
            <li key={d.number}>
              <button
                type="button"
                onClick={() => onOpen(d.number)}
                className="block w-full rounded-2xl border border-mist/70 bg-white p-5 text-left shadow-soft transition-shadow hover:shadow-card focus:outline-none focus:ring-2 focus:ring-saffron/40"
              >
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <StatusPill status={d.status} />
                  {d.isUpdate && <Pill tone="mist">Update to an existing article</Pill>}
                </div>
                <p className="font-serif text-lg leading-snug text-forest">{d.title}</p>
                <p className="mt-1.5 text-xs text-gray-500">
                  {d.category} · {d.revision > 1 ? `version ${d.revision} · ` : ''}updated {dateLabel(d.updatedAt)}
                </p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// One draft
// ---------------------------------------------------------------------------

type Done =
  | {
      kind: 'approved'
      date: string
      scheduled: boolean
      isUpdate: boolean
      /** Only in local demo mode: what was actually written. */
      demo?: { date: string; lastUpdated: string | null; logRowAdded: boolean }
    }
  | { kind: 'changes' }
  | { kind: 'rejected' }

function DraftDetail({ number, onBack }: { number: number; onBack: () => void }) {
  const [load, setLoad] = useState<Load<DraftForReview>>({ state: 'loading' })
  const [done, setDone] = useState<Done | null>(null)

  const fetchDraft = useCallback(async () => {
    const res = await fetch(`${API}?draft=${number}`, { cache: 'no-store' })
    const data = await res.json()
    if (!res.ok || !data.ok) throw new Error(data.error ?? 'Could not load this draft.')
    return data.draft as DraftForReview
  }, [number])

  useEffect(() => {
    let cancelled = false
    fetchDraft()
      .then((draft) => !cancelled && setLoad({ state: 'ready', data: draft }))
      .catch((e: Error) => !cancelled && setLoad({ state: 'error', message: e.message }))
    return () => {
      cancelled = true
    }
  }, [fetchDraft])

  const back = (
    <button
      type="button"
      onClick={onBack}
      className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-forest"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden /> All drafts
    </button>
  )

  if (load.state === 'loading') return <div className="space-y-4">{back}<Spinner label="Loading the draft…" /></div>
  if (load.state === 'error') return <div className="space-y-4">{back}<ErrorNote message={load.message} /></div>

  const d = load.data
  if (done) return <div className="space-y-4">{back}<Outcome done={done} title={d.title} slug={d.slug} /></div>

  return (
    <div className="space-y-5">
      {back}

      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {d.open ? <StatusPill status={d.status as DraftSummary['status']} /> : <Pill tone="mist">Closed</Pill>}
          <Pill tone="mist">{d.category}</Pill>
          {d.revision > 1 && <Pill tone="mist">Version {d.revision}</Pill>}
        </div>
        <h1 className="font-serif text-h2 text-forest">{d.title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">{d.description}</p>
        {d.isUpdate && (
          <p className="mt-2 text-xs text-gray-500">
            {d.scheduledFor
              ? <>This updates an article that is scheduled for {dateLabel(d.scheduledFor)} and not live yet. It stays scheduled.</>
              : <>This updates an article already on the site. It keeps its original date and shows &ldquo;Last updated&rdquo; with today&rsquo;s date.</>}
          </p>
        )}
      </div>

      {d.open && d.liveChanged && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-saffron/40 bg-saffron/10 px-4 py-3 text-sm text-forest">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-saffron-dark" aria-hidden />
          <span>
            <strong>The live article was changed after Claude started this draft</strong>, perhaps with the Publish form. Approving
            would replace that newer version. If the change matters, use <strong>Ask for changes</strong> so Claude can include it.
          </span>
        </p>
      )}

      <a
        href={`/admin/saffronisle_review/preview/${d.number}`}
        target="_blank"
        rel="noopener"
        className={cn(primaryButtonClass, 'no-underline')}
      >
        <FileText className="h-4 w-4" aria-hidden />
        Read the draft
        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
      </a>

      {d.open && (
        <SaffronislePhotos
          draft={d}
          onChanged={async () => setLoad({ state: 'ready', data: await fetchDraft() })}
        />
      )}

      {d.note && (
        <AdminSection title="Note from Claude" icon={<MessageSquare className="h-5 w-5" />}>
          <p className="whitespace-pre-line text-sm leading-relaxed text-gray-700">{d.note}</p>
        </AdminSection>
      )}

      <AdminSection
        title="Checks"
        icon={d.checks.ok ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5 text-red-600" />}
        tone={d.checks.ok ? 'default' : 'notice'}
      >
        {d.checks.ok ? (
          <p className="text-sm text-forest">Passes every rule and can be published.</p>
        ) : (
          <>
            <p className="text-sm text-forest">
              This cannot be published until these are fixed. Use <strong>Ask for changes</strong> below.
            </p>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-gray-700">
              {d.checks.errors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          </>
        )}
        {d.checks.warnings.length > 0 && (
          <div>
            <p className="mb-1.5 text-sm font-medium text-forest">Worth a look (your call)</p>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-gray-700">
              {d.checks.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          </div>
        )}
      </AdminSection>

      <AdminSection
        title="Sources"
        description="Visa and immigration facts must come from the government sites marked here."
        icon={<Landmark className="h-5 w-5" />}
      >
        {d.sources.length === 0 ? (
          <p className="text-sm text-gray-600">Claude listed no sources for this draft.</p>
        ) : (
          <ul className="space-y-3">
            {d.sources.map((s) => (
              <li key={s.url} className="text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {s.isGovernment ? <Pill tone="emerald">Government</Pill> : <Pill tone="mist">Other</Pill>}
                  {s.fetchedOn && <span className="text-xs text-gray-500">checked {dateLabel(s.fetchedOn)}</span>}
                </div>
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="mt-1 block break-words text-emerald underline hover:text-emerald-dark">
                  {s.title || s.url}
                </a>
              </li>
            ))}
          </ul>
        )}
      </AdminSection>

      {d.images.length > 0 && (
        <AdminSection title="Image credits" icon={<ImageIcon className="h-5 w-5" />}>
          <ul className="space-y-2 text-sm text-gray-700">
            {d.images.map((img) => (
              <li key={img.path}>
                <span className="font-medium text-forest">{img.path.split('/').pop()}</span>
                {': '}
                {img.credit ?? 'no credit given'}
                {img.licence ? ` · ${img.licence}` : ' · licence not stated'}
              </li>
            ))}
          </ul>
        </AdminSection>
      )}

      {d.conversation.length > 0 && (
        <AdminSection title="Conversation" icon={<PenLine className="h-5 w-5" />}>
          <ol className="space-y-3">
            {d.conversation.map((c, i) => (
              <li key={i} className={cn('rounded-xl px-4 py-3 text-sm', c.kind === 'nethra' ? 'bg-saffron/10' : 'bg-mist/60')}>
                <p className="mb-1 text-xs font-medium text-gray-500">
                  {c.kind === 'nethra' ? 'You' : c.kind === 'claude' ? 'Claude' : 'Decision'} · {dateLabel(c.at)}
                </p>
                <p className="whitespace-pre-line text-gray-800">{c.text}</p>
              </li>
            ))}
          </ol>
        </AdminSection>
      )}

      {d.open && (
        <Decisions
          draft={d}
          onDone={setDone}
          onStale={() => {
            setLoad({ state: 'loading' })
            fetchDraft()
              .then((draft) => setLoad({ state: 'ready', data: draft }))
              .catch((e: Error) => setLoad({ state: 'error', message: e.message }))
          }}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Approve / Ask for changes / Reject
// ---------------------------------------------------------------------------

function todayInDublin() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date())
}

function Decisions({
  draft,
  onDone,
  onStale,
}: {
  draft: DraftForReview
  onDone: (d: Done) => void
  onStale: () => void
}) {
  const [mode, setMode] = useState<'approve' | 'changes' | 'reject' | null>(null)
  const [note, setNote] = useState('')
  const [publishDate, setPublishDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Set when the server says the live article changed since the draft began;
  // the next Approve then confirms replacing it.
  const [confirmOverwrite, setConfirmOverwrite] = useState(draft.liveChanged)
  const today = todayInDublin()

  async function send(action: 'approve' | 'changes' | 'reject') {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          number: draft.number,
          expectedSha: draft.headSha,
          note,
          publishDate: draft.isUpdate && !draft.scheduledFor ? '' : publishDate,
          overwrite: action === 'approve' && confirmOverwrite,
        }),
      })
      const data = await res.json()
      if (res.status === 409 && /changed this draft/.test(data.error ?? '')) {
        onStale()
        return
      }
      if (res.status === 409 && data.code === 'live-changed') {
        setConfirmOverwrite(true)
        throw new Error(`${data.error} Tap Approve again only if you are sure.`)
      }
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'That did not work. Try again.')
      if (action === 'approve') {
        onDone({
          kind: 'approved',
          date: data.date,
          scheduled: Boolean(data.scheduled),
          isUpdate: Boolean(data.isUpdate),
          demo: data.demo ? { date: data.date, lastUpdated: data.lastUpdated, logRowAdded: data.logRowAdded } : undefined,
        })
      }
      else onDone({ kind: action === 'changes' ? 'changes' : 'rejected' })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.')
      setBusy(false)
    }
  }

  const tab = (id: 'approve' | 'changes' | 'reject', label: string, disabled = false) => (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={() => {
        setMode(mode === id ? null : id)
        setError('')
      }}
      aria-pressed={mode === id}
      className={cn(
        'min-h-[44px] flex-1 rounded-xl border px-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        mode === id ? 'border-forest bg-forest text-white' : 'border-mist bg-white text-forest hover:border-forest/40'
      )}
    >
      {label}
    </button>
  )

  return (
    <section className="rounded-2xl border border-mist/70 bg-white p-5 shadow-soft sm:p-6">
      <h2 className="font-serif text-lg text-forest">Your decision</h2>
      <p className="mt-1 text-xs leading-relaxed text-gray-500">Read the draft first. Only Approve makes anything public.</p>

      <div className="mt-4 flex gap-2">
        {tab('approve', 'Approve', !draft.checks.ok)}
        {tab('changes', 'Ask for changes')}
        {tab('reject', 'Reject')}
      </div>
      {!draft.checks.ok && (
        <p className="mt-2 text-xs text-gray-500">Approve is off until the checks pass.</p>
      )}

      {mode === 'approve' && (
        <div className="mt-5 space-y-4">
          {draft.isUpdate && !draft.scheduledFor ? (
            <p className="text-sm text-gray-600">
              This update goes live straight away. The article keeps its original date and shows today as &ldquo;Last updated&rdquo;.
            </p>
          ) : (
            <div>
              <label htmlFor="publish-date" className="mb-1.5 block text-sm font-medium text-forest">
                Publish date{' '}
                <span className="font-normal text-gray-500">
                  {draft.scheduledFor
                    ? `(leave empty to keep ${dateLabel(draft.scheduledFor)})`
                    : '(leave empty to publish now)'}
                </span>
              </label>
              <input
                id="publish-date"
                type="date"
                min={today}
                value={publishDate}
                onChange={(e) => setPublishDate(e.target.value)}
                className={cn(inputClass, 'text-base sm:text-sm')}
              />
            </div>
          )}
          <button type="button" disabled={busy} onClick={() => send('approve')} className={primaryButtonClass}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
            {confirmOverwrite
              ? 'Approve and replace the newer live version'
              : draft.scheduledFor
                ? `Approve, scheduled for ${dateLabel(publishDate || draft.scheduledFor)}`
              : draft.isUpdate
                ? 'Approve and update now'
                : publishDate && publishDate > today
                  ? `Approve and schedule for ${dateLabel(publishDate)}`
                  : 'Approve and publish now'}
          </button>
        </div>
      )}

      {mode === 'changes' && (
        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="changes-note" className="mb-1.5 block text-sm font-medium text-forest">
              What should change?
            </label>
            <textarea
              id="changes-note"
              rows={5}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="For example: add my tip about booking IRP slots early in September, and shorten the intro."
              className={cn(inputClass, 'text-base sm:text-sm')}
            />
          </div>
          <button type="button" disabled={busy || !note.trim()} onClick={() => send('changes')} className={primaryButtonClass}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Send to Claude
          </button>
        </div>
      )}

      {mode === 'reject' && (
        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="reject-note" className="mb-1.5 block text-sm font-medium text-forest">
              Why? <span className="font-normal text-gray-500">(optional)</span>
            </label>
            <textarea
              id="reject-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={cn(inputClass, 'text-base sm:text-sm')}
            />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => send('reject')}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-5 text-sm font-semibold text-red-700 transition-colors hover:bg-red-100 disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Reject this draft
          </button>
          <p className="text-xs text-gray-500">The draft is thrown away. Nothing is published.</p>
        </div>
      )}

      {error && <div className="mt-4"><ErrorNote message={error} /></div>}
    </section>
  )
}

function Outcome({ done, title, slug }: { done: Done; title: string; slug: string }) {
  const body =
    done.kind === 'approved' ? (
      done.scheduled ? (
        <>
          <p className="font-medium text-forest">Scheduled for {dateLabel(done.date)}</p>
          <p className="mt-1 text-sm text-gray-600">&ldquo;{title}&rdquo; will go live on that day.</p>
        </>
      ) : done.isUpdate ? (
        <>
          <p className="font-medium text-forest">Updated</p>
          <p className="mt-1 text-sm text-gray-600">
            The changes to &ldquo;{title}&rdquo; will be live in a couple of minutes at{' '}
            <a href={`/articles/${slug}`} className="text-emerald underline hover:text-emerald-dark">
              /articles/{slug}
            </a>
            .
          </p>
        </>
      ) : (
        <>
          <p className="font-medium text-forest">Published</p>
          <p className="mt-1 text-sm text-gray-600">
            &ldquo;{title}&rdquo; will be live in a couple of minutes at{' '}
            <a href={`/articles/${slug}`} className="text-emerald underline hover:text-emerald-dark">
              /articles/{slug}
            </a>
            .
          </p>
        </>
      )
    ) : done.kind === 'changes' ? (
      <>
        <p className="font-medium text-forest">Sent back to Claude</p>
        <p className="mt-1 text-sm text-gray-600">The revised draft will appear here when it is ready.</p>
      </>
    ) : (
      <>
        <p className="font-medium text-forest">Rejected</p>
        <p className="mt-1 text-sm text-gray-600">The draft was thrown away. Nothing was published.</p>
      </>
    )
  return (
    <div className="rounded-2xl border border-emerald/30 bg-emerald/5 px-6 py-8 text-center">
      <CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-emerald" aria-hidden />
      {body}
      {done.kind === 'approved' && done.demo && (
        <dl className="mx-auto mt-5 max-w-xs rounded-xl border border-dashed border-gray-300 bg-white px-4 py-3 text-left text-xs text-gray-600">
          <dt className="mb-1 font-semibold uppercase tracking-widest text-gray-500">Demo: what was saved</dt>
          <dd>date: {done.demo.date}</dd>
          <dd>lastUpdated: {done.demo.lastUpdated ?? '(not set)'}</dd>
          <dd>publish-log row added: {done.demo.logRowAdded ? 'yes' : 'no'}</dd>
        </dl>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function StatusPill({ status }: { status: DraftSummary['status'] }) {
  return status === 'changes requested' ? (
    <Pill tone="mist">Waiting for Claude&rsquo;s changes</Pill>
  ) : (
    <Pill tone="saffron">Waiting for you</Pill>
  )
}

function Pill({ tone, children }: { tone: 'saffron' | 'emerald' | 'mist'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-1 text-label uppercase tracking-widest',
        tone === 'saffron' && 'bg-saffron/15 text-saffron-dark',
        tone === 'emerald' && 'bg-emerald/10 text-emerald-dark',
        tone === 'mist' && 'bg-mist text-gray-600'
      )}
    >
      {children}
    </span>
  )
}

function Spinner({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-gray-500">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {label}
    </div>
  )
}

function ErrorNote({ message }: { message: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="whitespace-pre-line">{message}</span>
    </p>
  )
}
