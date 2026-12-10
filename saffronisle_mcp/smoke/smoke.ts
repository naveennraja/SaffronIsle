/**
 * Starts the server over stdio and calls each tool once. Run with
 * `npm run smoke`. Needs network access for the fetch check.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const client = new Client({ name: 'saffronisle_smoke', version: '0.0.0' })
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [new URL('../src/server.ts', import.meta.url).pathname] })
)

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? '')
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args })
  const out = text(r)
  console.log(`\n=== ${name} ${r.isError ? '(error)' : ''}\n${out.slice(0, 1400)}${out.length > 1400 ? '\n…' : ''}`)
}

console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '))
await call('saffronisle_list_articles', { category: 'visa' })
await call('saffronisle_get_article', { slug: 'does-not-exist' })
await call('saffronisle_check_existing_coverage', { topic: 'How to book an IRP appointment in Dublin' })
await call('saffronisle_fetch_source', { url: 'https://www.reddit.com/r/ireland', requireGovernment: true })
await call('saffronisle_fetch_source', { url: 'http://localhost:3000/', requireGovernment: false })
await call('saffronisle_fetch_source', { url: 'https://www.citizensinformation.ie/en/moving-country/', requireGovernment: true })
await call('saffronisle_validate_article', {
  slug: 'pps-number-guide',
  mdx: '---\ntitle: "PPS"\ndescription: "d"\ndate: "2026-12-08"\ncategory: "visa"\nauthor: "Nethra Bhaskar"\ncoverImage: "/images/articles/x.jpg"\ncoverAlt: "x"\n---\nGet your PPS number first.\n',
})
await call('saffronisle_list_drafts', {})
await call('saffronisle_get_trending_topics', { days: 14 })
await call('saffronisle_find_images', { query: 'Dublin street' })
console.log('\nprompts:', (await client.listPrompts()).prompts.map((p) => p.name).join(', '))
await client.close()
