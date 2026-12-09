/**
 * Fetches a web page for research and returns it as citable text.
 *
 * Visa and immigration research must come from the government allowlist in
 * lib/saffronisle_sources.js; with requireGovernment the fetch is refused
 * before any request is made, so a non-government page can never end up as
 * the source for an immigration fact.
 */

import sources from '../../lib/saffronisle_sources.js'

const MAX_BYTES = 2_000_000
const MAX_TEXT_CHARS = 60_000
const TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5

export interface FetchedSource {
  url: string
  finalUrl: string
  isGovernment: boolean
  title: string
  fetchedOn: string
  text: string
  truncated: boolean
  links: { text: string; url: string }[]
}

function checkUrl(url: string, requireGovernment: boolean): URL {
  const parsed = sources.parseUrl(url)
  if (!parsed) throw new Error(`Not an http(s) URL: ${url}`)
  if (sources.isPrivateHost(parsed.hostname)) {
    throw new Error(`Refusing to fetch a local or private-network address: ${parsed.hostname}`)
  }
  if (requireGovernment && !sources.isGovernmentUrl(url)) {
    throw new Error(
      `${parsed.hostname} is not on the government allowlist (${sources.GOVERNMENT_DOMAINS.join(', ')}). ` +
        'Visa and immigration facts must come from one of these sites.'
    )
  }
  return parsed
}

export async function fetchSource(url: string, requireGovernment: boolean): Promise<FetchedSource> {
  try {
    return await fetchChecked(url, requireGovernment)
  } catch (err) {
    // Node reports every network failure as "fetch failed" and keeps the
    // real reason (DNS, refused, TLS, timeout) in `cause`.
    const cause = (err as { cause?: { code?: string; message?: string } }).cause
    const reason = cause?.code ?? cause?.message
    throw new Error(reason ? `${(err as Error).message} (${reason})` : (err as Error).message, { cause: err })
  }
}

async function fetchChecked(url: string, requireGovernment: boolean): Promise<FetchedSource> {
  let current = checkUrl(url, requireGovernment)

  // Redirects are followed by hand so every hop is checked against the same
  // rules: a government URL that redirects off the allowlist is refused.
  let res: Response | undefined
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'User-Agent': 'saffronisle-research/0.1 (article fact-checking)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      },
    })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      current = checkUrl(new URL(location, current).toString(), requireGovernment)
      continue
    }
    break
  }
  if (!res) throw new Error('No response')
  if (res.status >= 300 && res.status < 400) throw new Error(`Too many redirects from ${url}`)
  if (res.status === 403 || res.status === 429) {
    // Some government sites sit behind bot protection that refuses automated
    // requests. The fetcher identifies itself honestly and does not try to get
    // round that.
    throw new Error(
      `${current.hostname} refused the request (${res.status}); the site may block automated fetches. ` +
        'Read the page another way (for example a web fetch tool, or ask Naveen or Nethra to paste it), ' +
        'and still cite this URL: saffronisle_validate_article checks the link, not how it was read.'
    )
  }
  if (!res.ok) throw new Error(`${current.hostname} answered ${res.status} ${res.statusText}`)

  const type = res.headers.get('content-type') ?? ''
  if (!/text\/html|application\/xhtml|text\/plain/.test(type)) {
    throw new Error(`Not a web page (${type || 'unknown type'}). PDFs and other files are not supported yet.`)
  }
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_BYTES) throw new Error(`Page is too large (${declared} bytes)`)

  const raw = await res.text()
  const html = raw.length > MAX_BYTES ? raw.slice(0, MAX_BYTES) : raw
  const page = type.includes('text/plain')
    ? { title: '', text: html, links: [] }
    : sources.htmlToText(html, current.toString())

  const truncated = page.text.length > MAX_TEXT_CHARS
  return {
    url,
    finalUrl: current.toString(),
    isGovernment: sources.isGovernmentUrl(current.toString()),
    title: page.title,
    fetchedOn: new Date().toISOString().slice(0, 10),
    text: truncated ? page.text.slice(0, MAX_TEXT_CHARS) : page.text,
    truncated,
    links: page.links.slice(0, 200),
  }
}
