import { describe, expect, it } from 'vitest'
import { downloadImage, getImage, searchImages } from '../lib/saffronisle_images.js'

const photo = (over = {}) => ({
  id: 1,
  width: 6000,
  height: 4000,
  url: 'https://www.pexels.com/photo/car-on-road-1/',
  alt: 'A car on a country road',
  photographer: 'Aoife M',
  photographer_url: 'https://www.pexels.com/@aoife',
  src: { original: 'https://images.pexels.com/photos/1/pexels-photo-1.jpeg', medium: 'https://images.pexels.com/photos/1/m.jpeg' },
  ...over,
})

const json = (status, body) => ({ ok: status < 300, status, json: async () => body })

describe('searchImages', () => {
  it('explains how to set the key up when it is missing', async () => {
    await expect(searchImages('car', { key: ' ' })).rejects.toThrow(/SAFFRONISLE_PEXELS_KEY/)
  })

  it('returns landscape candidates with credit, licence and a 1200 x 630 crop, dropping small photos', async () => {
    const calls = []
    const fetch = async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization })
      return json(200, { photos: [photo(), photo({ id: 2, width: 800, height: 600 })] })
    }
    const found = await searchImages('driving test ireland', { key: ' k\n', fetch })
    expect(calls[0].url).toBe('https://api.pexels.com/v1/search?query=driving+test+ireland&orientation=landscape&per_page=8')
    expect(calls[0].auth).toBe('k')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      id: 1,
      credit: 'Aoife M on Pexels',
      creditUrl: 'https://www.pexels.com/photo/car-on-road-1/',
      coverUrl: 'https://images.pexels.com/photos/1/pexels-photo-1.jpeg?auto=compress&cs=tinysrgb&fit=crop&w=1200&h=630',
    })
  })

  it('turns API refusals into plain messages', async () => {
    await expect(searchImages('x', { key: 'k', fetch: async () => json(401, {}) })).rejects.toThrow(/refused the API key/)
    await expect(getImage(9, { key: 'k', fetch: async () => json(404, {}) })).rejects.toThrow(/no photo/)
    await expect(getImage(0, { key: 'k' })).rejects.toThrow(/photo id/)
  })
})

describe('downloadImage', () => {
  const candidate = { coverUrl: 'https://images.pexels.com/photos/1/p.jpeg?w=1200' }
  const image = (type, size = 10) => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': type }),
    arrayBuffer: async () => new ArrayBuffer(size),
  })

  it('downloads a JPEG from Pexels', async () => {
    const bytes = await downloadImage(candidate, { fetch: async () => image('image/jpeg') })
    expect(bytes.length).toBe(10)
  })

  it('refuses other hosts, other types and oversized files', async () => {
    await expect(downloadImage({ coverUrl: 'https://evil.test/x.jpg' }, { fetch: async () => image('image/jpeg') })).rejects.toThrow(/only images.pexels.com/)
    await expect(downloadImage(candidate, { fetch: async () => image('text/html') })).rejects.toThrow(/Expected a JPEG/)
    await expect(downloadImage(candidate, { fetch: async () => image('image/jpeg', 20), maxBytes: 10 })).rejects.toThrow(/5 MB/)
  })
})
