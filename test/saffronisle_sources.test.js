import { describe, expect, it } from 'vitest'
import {
  extractLinks,
  findImmigrationTerms,
  htmlToText,
  isGovernmentUrl,
  isPrivateHost,
} from '../lib/saffronisle_sources.js'

describe('isGovernmentUrl', () => {
  it('accepts allowlisted domains and their subdomains', () => {
    expect(isGovernmentUrl('https://www.irishimmigration.ie/registering-your-immigration-permission/')).toBe(true)
    expect(isGovernmentUrl('https://www.gov.ie/en/service/12e6c0-get-a-personal-public-service-pps-number/')).toBe(true)
    expect(isGovernmentUrl('https://www.citizensinformation.ie/en/moving-country/')).toBe(true)
    expect(isGovernmentUrl('http://revenue.ie/')).toBe(true)
    expect(isGovernmentUrl('https://www.ndls.ie/applying-for-your-first-licence.html')).toBe(true)
    expect(isGovernmentUrl('https://www.rsa.ie/services/learner-drivers')).toBe(true)
  })

  it('rejects look-alikes, other sites and non-web URLs', () => {
    expect(isGovernmentUrl('https://gov.ie.example.com/')).toBe(false)
    expect(isGovernmentUrl('https://notgov.ie/')).toBe(false)
    expect(isGovernmentUrl('https://www.reddit.com/r/ireland')).toBe(false)
    expect(isGovernmentUrl('ftp://gov.ie/file')).toBe(false)
    expect(isGovernmentUrl('not a url')).toBe(false)
  })
})

describe('isPrivateHost', () => {
  it.each(['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.1', '172.20.0.1', '169.254.169.254', '[::1]', 'fd00::1', 'printer.local'])(
    'blocks %s',
    (host) => expect(isPrivateHost(host)).toBe(true)
  )
  it.each(['gov.ie', '8.8.8.8', '172.32.0.1', 'fdic.gov'])('allows %s', (host) => expect(isPrivateHost(host)).toBe(false))
})

describe('findImmigrationTerms', () => {
  it('finds whole-word immigration terms', () => {
    expect(findImmigrationTerms('Book your IRP before your Stamp 2 expires')).toEqual(expect.arrayContaining(['irp', 'stamp 2']))
  })

  it('ignores everyday words that only contain a term', () => {
    expect(findImmigrationTerms('If time permits, visit the Stamping Shop and buy a visage cream.')).toEqual([])
  })
})

describe('extractLinks', () => {
  it('finds markdown links, autolinks and href attributes', () => {
    const body = [
      'See [the IRP page](https://www.irishimmigration.ie/irp "IRP").',
      'Or <https://www.gov.ie/pps>.',
      '<AffiliateCTA href="https://wise.com/invite/x" name="Wise" />',
    ].join('\n')
    expect(extractLinks(body).sort()).toEqual(
      ['https://wise.com/invite/x', 'https://www.gov.ie/pps', 'https://www.irishimmigration.ie/irp'].sort()
    )
  })
})

describe('extractLinks with brackets in the URL', () => {
  it('keeps the whole URL', () => {
    const body = 'From the [RSA](https://rsa.ie/services/car-driving-lessons-(edt)/reduced-edt).'
    expect(extractLinks(body)).toEqual(['https://rsa.ie/services/car-driving-lessons-(edt)/reduced-edt'])
  })
})

describe('htmlToText', () => {
  it('keeps headings, lists and absolute links from <main>, and drops scripts and menus', () => {
    const html = `<html><head><title>Register &amp; renew | Irish Immigration</title><script>var x = 1</script></head>
      <body><nav><a href="/menu">Menu</a></nav>
      <main><h1>Registering</h1><p>The fee is &euro;300.</p>
      <ul><li>Passport</li><li>See <a href="/fees">fees</a></li></ul></main>
      <footer>Cookies</footer></body></html>`
    const page = htmlToText(html, 'https://www.irishimmigration.ie/registering/')
    expect(page.title).toBe('Register & renew | Irish Immigration')
    expect(page.text).toContain('# Registering')
    expect(page.text).toContain('The fee is €300.')
    expect(page.text).toContain('- Passport')
    expect(page.text).toContain('fees (https://www.irishimmigration.ie/fees)')
    expect(page.text).not.toContain('Menu')
    expect(page.text).not.toContain('var x')
    expect(page.links).toEqual([{ text: 'fees', url: 'https://www.irishimmigration.ie/fees' }])
  })
})
