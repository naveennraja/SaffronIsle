import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { addPhoto, approveDraft, getDraftFeedback, loadDraft, removePhoto, reviseDraft, saveDraft } from '../lib/saffronisle_drafts.js'
import { cleanJpeg, insertPhoto, listHeadings, listPhotos } from '../lib/saffronisle_photos.js'
import { createFakeGitHub } from './helpers/fake-github.js'

const MDX = [
  '---', 'title: "Spice shops"', 'description: "Where to buy spices."', 'date: "2026-12-10"', 'category: "food-groceries"',
  'author: "Nethra Bhaskar"', 'coverImage: "/images/articles/cover.jpg"', 'coverAlt: "Spices"', '---', '',
  'Hello.', '', '## First shop', '', 'Costs $5.', '', '```', '## not a heading', '```', '', '### Opening hours', '', 'Late.', '',
].join('\n')

const photo = async (colour = 'red') =>
  (await sharp({ create: { width: 640, height: 480, channels: 3, background: colour } })
    .jpeg()
    .withExif({ IFD0: { Artist: 'SECRET' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '53/1 20/1 0/1' } })
    .toBuffer())

const start = async () => {
  const gh = createFakeGitHub({ 'public/images/articles/cover.jpg': 'cover' })
  const { number } = await saveDraft(gh, { slug: 'spice-shops', mdx: MDX })
  const add = async (over = {}) =>
    addPhoto(gh, {
      number, expectedSha: (await loadDraft(gh, number)).headSha, base64: (await photo()).toString('base64'),
      heading: 0, headingText: 'First shop', alt: 'A "big" <shop> & {more}', caption: '', ...over,
    })
  return { gh, number, add, load: () => loadDraft(gh, number) }
}

describe('cleanJpeg', () => {
  it('drops the location and other metadata but keeps the picture', async () => {
    const before = await photo()
    expect((await sharp(before).metadata()).exif).toBeTruthy()
    // A phone's hidden second picture, after the first one ends.
    const { bytes, width, height } = cleanJpeg(Buffer.concat([before, await photo('blue')]))
    expect((await sharp(bytes).metadata()).exif).toBeUndefined()
    expect(bytes.includes('SECRET')).toBe(false)
    expect([width, height]).toEqual([640, 480])
    expect(await sharp(bytes).raw().toBuffer()).toEqual(await sharp(before).raw().toBuffer())
  })

  it('refuses anything that is not a whole JPEG', async () => {
    const whole = await photo()
    for (const bad of [Buffer.from('hello'), Buffer.alloc(0), whole.subarray(0, whole.length - 10), Buffer.from([0xff, 0xd8, 0xff, 0xe0])]) {
      expect(() => cleanJpeg(bad)).toThrow(/could not be read/)
    }
  })
})

describe('placing photos', () => {
  const at = (heading, src) => ({ heading, src: `/images/articles/x/photo-${src.repeat(12)}.jpg`, width: 10, height: 10, alt: 'a' })

  it('lists headings, skipping code blocks', () => {
    expect(listHeadings(MDX)).toEqual([{ text: 'First shop', level: 2 }, { text: 'Opening hours', level: 3 }])
  })

  it('goes under the heading, in the order added, or after the introduction', () => {
    let mdx = insertPhoto(MDX, at(0, 'a'))
    mdx = insertPhoto(mdx, at(0, 'b'))
    mdx = insertPhoto(mdx, at(-1, 'c'))
    expect(listPhotos(mdx).map((p) => [p.src.at(-5), p.under])).toEqual([['c', ''], ['a', 'First shop'], ['b', 'First shop']])
    expect(mdx).toMatch(/Hello\.\n\n<ArticleImage [^\n]+\/>\n\n## First shop\n\n<ArticleImage [^\n]+\/>\n\n<ArticleImage [^\n]+\/>\n\nCosts \$5\./)
  })
})

describe('photos on a draft', () => {
  it('saves the photo to the draft only, and approval publishes it', async () => {
    const { gh, number, add, load } = await start()
    await add()
    const draft = await load()
    const [p] = listPhotos(draft.mdx)
    expect(p).toMatchObject({ alt: 'A "big" <shop> & {more}', under: 'First shop' })
    expect(gh._files('main')).not.toHaveProperty(`public${p.src}`)
    await approveDraft(gh, { number, expectedSha: draft.headSha })
    expect(gh._files('main')).toHaveProperty(`public${p.src}`)
    expect(gh._files('main')['content/articles/food-groceries/spice-shops.mdx']).toContain(p.src)
  })

  it('removes a photo and its file', async () => {
    const { gh, number, add, load } = await start()
    await add()
    const draft = await load()
    const { src } = listPhotos(draft.mdx)[0]
    await removePhoto(gh, { number, expectedSha: draft.headSha, src })
    const after = await load()
    expect(after.mdx).toBe(MDX)
    expect(gh._files('saffronisle_draft/spice-shops')).not.toHaveProperty(`public${src}`)
    await expect(removePhoto(gh, { number, expectedSha: after.headSha, src: '/images/articles/cover.jpg' })).rejects.toThrow(/no longer in the draft/)
  })

  it('refuses a duplicate, a moved heading, a stale draft and a missing description', async () => {
    const { add } = await start()
    await add()
    await expect(add()).rejects.toThrow(/already in the article/)
    await expect(add({ headingText: 'Renamed' })).rejects.toThrow(/no longer in the article/)
    await expect(add({ expectedSha: 'old' })).rejects.toMatchObject({ status: 409 })
    await expect(add({ expectedSha: '' })).rejects.toThrow(/Reload/)
    await expect(add({ alt: ' ' })).rejects.toThrow(/what the photo shows/)
  })

  it("survives Claude's revisions: shown to Claude, and refused if dropped", async () => {
    const { gh, add } = await start()
    await add()
    await expect(reviseDraft(gh, { slug: 'spice-shops', mdx: MDX, note: 'x' })).rejects.toThrow(/leaves out photos Nethra added[\s\S]*First shop/)
    const { mdx } = await getDraftFeedback(gh, 'spice-shops')
    const { meta } = await reviseDraft(gh, { slug: 'spice-shops', mdx: mdx.replace('Hello.', 'Hi.'), note: 'x' })
    expect(meta.revision).toBe(2)
  })
})
