'use client'

import Image from 'next/image'
import { useId, useState, type FormEvent } from 'react'
import { AlertCircle, CheckCircle2, Image as ImageIcon, ImagePlus, Loader2, Trash2 } from 'lucide-react'
import { AdminSection, inputClass, primaryButtonClass } from './AdminShell'
import { cn } from '@/lib/utils'
import type { DraftForReview } from '@/lib/saffronisle_review'

/**
 * Adding photos to a draft from the review page, built for a phone: pick a
 * photo, say which heading it goes under, done. The change is saved to the
 * draft only; nothing is public until the draft is approved.
 */

const API = '/api/admin/saffronisle_review'

/** Twice the width of the article column, so photos stay sharp on a phone. */
const MAX_EDGE = 1344
const TARGET_BYTES = 450_000

interface Photo {
  dataUrl: string
  width: number
  height: number
}

/**
 * Redraws the photo smaller, as a JPEG. Redrawing also leaves behind
 * everything hidden in the file, such as where it was taken.
 */
async function shrink(file: File): Promise<Photo> {
  const url = URL.createObjectURL(file)
  try {
    const img = new window.Image()
    img.src = url
    await img.decode()
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight))
    const width = Math.round(img.naturalWidth * scale)
    const height = Math.round(img.naturalHeight * scale)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    // Transparent areas would come out black in a JPEG.
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    let dataUrl = ''
    for (const quality of [0.82, 0.72, 0.6, 0.5]) {
      dataUrl = canvas.toDataURL('image/jpeg', quality)
      if (dataUrl.length * 0.75 <= TARGET_BYTES) break
    }
    return { dataUrl, width, height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function send(body: Record<string, unknown>) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) throw new Error(data.error ?? 'That did not work. Try again.')
}

export default function SaffronislePhotos({ draft, onChanged }: { draft: DraftForReview; onChanged: () => Promise<void> }) {
  const id = useId()
  const [adding, setAdding] = useState(false)
  const [photo, setPhoto] = useState<Photo | null>(null)
  const [where, setWhere] = useState('')
  const [alt, setAlt] = useState('')
  const [caption, setCaption] = useState('')
  const [allowed, setAllowed] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [removing, setRemoving] = useState('')

  function reset() {
    setAdding(false)
    setPhoto(null)
    setWhere('')
    setAlt('')
    setCaption('')
    setAllowed(false)
  }

  async function choose(file: File | undefined) {
    if (!file) return
    setError('')
    setPhoto(null)
    setBusy('choose')
    try {
      setPhoto(await shrink(file))
    } catch {
      setError('That photo could not be opened. Try a different one, or a screenshot of it.')
    }
    setBusy('')
  }

  async function run(what: string, body: Record<string, unknown>, message: string, after: () => void) {
    setBusy(what)
    setError('')
    setDone('')
    try {
      await send({ number: draft.number, expectedSha: draft.headSha, ...body })
      after()
      setDone(message)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.')
    }
    // Either way: on failure the draft may have changed, and the next try needs its latest version.
    await onChanged().catch(() => setError('Saved, but this page could not refresh. Reload it.'))
    setBusy('')
  }

  function add(e: FormEvent) {
    e.preventDefault()
    if (!photo || where === '') return
    const heading = Number(where)
    run(
      'add',
      {
        action: 'add-photo',
        photo: photo.dataUrl.slice(photo.dataUrl.indexOf(',') + 1),
        heading,
        headingText: draft.headings[heading]?.text ?? '',
        alt,
        caption,
      },
      'Photo added. Open “Read the draft” to see it in the article.',
      reset
    )
  }

  return (
    <AdminSection
      title="Photos in the article"
      icon={<ImageIcon className="h-5 w-5" aria-hidden />}
      description="Add your own photos between the sections. They go on the site only when you approve the draft."
    >
      {draft.photos.length > 0 && (
        <ul className="space-y-2">
          {draft.photos.map((p) => (
            <li key={p.src} className="flex items-center justify-between gap-3 rounded-xl bg-mist/60 px-4 py-2 text-sm">
              <span className="min-w-0">
                <span className="block break-words font-medium text-forest">{p.caption || p.alt}</span>
                <span className="block break-words text-xs text-gray-500">{p.under ? `Under “${p.under}”` : 'After the introduction'}</span>
              </span>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() =>
                  removing === p.src
                    ? run('remove', { action: 'remove-photo', src: p.src }, 'Photo removed.', () => setRemoving(''))
                    : setRemoving(p.src)
                }
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
                {removing === p.src ? (busy === 'remove' ? 'Removing…' : 'Tap again to remove') : 'Remove'}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div aria-live="polite">
        {done && (
          <p className="flex items-start gap-2 rounded-xl bg-emerald/10 px-4 py-3 text-sm text-forest">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald" aria-hidden /> {done}
          </p>
        )}
        {error && (
          <p className="flex items-start gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error}
          </p>
        )}
      </div>

      {!adding ? (
        <button
          type="button"
          onClick={() => {
            setAdding(true)
            setDone('')
            setError('')
          }}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-mist bg-white px-4 text-sm font-semibold text-forest hover:border-forest/40"
        >
          <ImagePlus className="h-4 w-4" aria-hidden /> Add a photo
        </button>
      ) : (
        <form onSubmit={add} className="space-y-4">
          <div>
            <label htmlFor={`${id}-file`} className="mb-1.5 block text-sm font-medium text-forest">
              Photo
            </label>
            <input
              id={`${id}-file`}
              type="file"
              accept="image/*"
              disabled={Boolean(busy)}
              onChange={(e) => choose(e.target.files?.[0])}
              className={cn(inputClass, 'text-base sm:text-sm')}
            />
            {busy === 'choose' && <p className="mt-2 text-sm text-gray-500">Preparing the photo…</p>}
            {photo && (
              <Image
                src={photo.dataUrl}
                alt="The photo you chose"
                width={photo.width}
                height={photo.height}
                unoptimized
                className="mt-3 max-h-60 w-auto max-w-full rounded-xl border border-mist"
              />
            )}
          </div>

          <div>
            <label htmlFor={`${id}-where`} className="mb-1.5 block text-sm font-medium text-forest">
              Where should it go?
            </label>
            <select
              id={`${id}-where`}
              required
              value={where}
              onChange={(e) => setWhere(e.target.value)}
              className={cn(inputClass, 'text-base sm:text-sm')}
            >
              <option value="">Choose a place</option>
              <option value="-1">After the introduction</option>
              {draft.headings.map((h, i) => (
                <option key={i} value={i}>
                  {h.level === 3 ? '– ' : ''}Under “{h.text}”
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={`${id}-alt`} className="mb-1.5 block text-sm font-medium text-forest">
              What does it show? <span className="font-normal text-gray-500">(read aloud to readers who can’t see it)</span>
            </label>
            <input
              id={`${id}-alt`}
              required
              maxLength={200}
              value={alt}
              onChange={(e) => setAlt(e.target.value)}
              placeholder="For example: the front of the test centre in Tallaght"
              className={cn(inputClass, 'text-base sm:text-sm')}
            />
          </div>

          <div>
            <label htmlFor={`${id}-caption`} className="mb-1.5 block text-sm font-medium text-forest">
              Caption <span className="font-normal text-gray-500">(optional, shown under the photo)</span>
            </label>
            <input
              id={`${id}-caption`}
              maxLength={200}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              className={cn(inputClass, 'text-base sm:text-sm')}
            />
          </div>

          <label className="flex min-h-[44px] items-center gap-3 text-sm text-forest">
            <input
              type="checkbox"
              required
              checked={allowed}
              onChange={(e) => setAllowed(e.target.checked)}
              className="h-5 w-5 shrink-0 accent-emerald"
            />
            I took this photo or have permission to use it, and it shows no number plates or private details.
          </label>

          <button type="submit" disabled={Boolean(busy) || !photo} className={primaryButtonClass}>
            {busy === 'add' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ImagePlus className="h-4 w-4" aria-hidden />}
            {busy === 'add' ? 'Adding…' : 'Add to the draft'}
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={reset}
            className="min-h-[44px] w-full text-sm font-medium text-gray-600 hover:text-forest disabled:opacity-50"
          >
            Cancel
          </button>
        </form>
      )}
    </AdminSection>
  )
}
