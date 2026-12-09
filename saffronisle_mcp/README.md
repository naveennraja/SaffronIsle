# saffronisle_mcp

An MCP server that helps Claude research and draft Saffron Isle articles. **It cannot publish.** Publishing and Instagram posting happen only when Nethra approves a draft on `/admin/saffronisle_review`. The plan and progress are in [`../saffronisle_mcp_todo.md`](../saffronisle_mcp_todo.md).

## Tools so far

| Tool | What it does |
|---|---|
| `saffronisle_list_articles` | Articles in this checkout, with counts per category and published/scheduled status |
| `saffronisle_get_article` | One article's frontmatter and MDX body |
| `saffronisle_check_existing_coverage` | Given a topic, says `new`, `related` or `update` and flags matching articles that may be out of date |
| `saffronisle_fetch_source` | Fetches a page as citable text. With `requireGovernment`, only the government allowlist is accepted |
| `saffronisle_validate_article` | Build rules, MDX compile check, and the editorial rules. A visa or immigration mention with no government link is an error |
| `saffronisle_save_draft` | Validates, then saves a draft (branch `saffronisle_draft/<slug>` plus a pull request) for Nethra to review. Not live |
| `saffronisle_revise_draft` | Sends a new version of a draft back to Nethra, with a note saying what changed |
| `saffronisle_list_drafts` | Open drafts: waiting for Nethra, or changes requested |
| `saffronisle_get_review_feedback` | Nethra's change requests on a draft |

Prompt: `saffronisle_write_article` walks Claude through coverage check, government-only research, a personal tip, validation and saving.

**Nothing here can publish.** Nethra approves, asks for changes or rejects at `/admin/saffronisle_review` (the "Review drafts" tab in the admin portal). Approving writes the article to `main` in one commit, the same way the publish form does, and the site redeploys. The draft logic is shared by both sides: `lib/saffronisle_drafts.js`.

The rules themselves live in the site's `lib/` (`saffronisle_sources.js`, `saffronisle_article_rules.js`, `saffronisle_coverage.js`) and are tested in `test/saffronisle_*.test.js`. The site build uses the same frontmatter rules, so a draft that passes here cannot break the deploy on frontmatter.

## Setup

Needs Node 22.18 or later, which runs the TypeScript directly with no build step. The site's own dependencies must be installed too (run `npm install` at the repo root), because the server shares `gray-matter` and `@mdx-js/mdx` with it.

```sh
cd saffronisle_mcp
npm install
npm run smoke      # starts the server and calls every tool once
```

The draft tools need a GitHub token. Create a **fine-grained** token for `naveennraja/SaffronIsle` only, with *Contents* and *Pull requests* set to read and write, and pass it in the `"env"` block of the Claude Desktop config (below). Optional: `SAFFRONISLE_GITHUB_REPO`, `SAFFRONISLE_SITE_URL`.

**Keep the token out of the repo folder.** "Can't publish" is a rule in this code, not a GitHub permission: the token can write to `main`. Inside Claude Desktop, Claude can only use these tools, so the rule holds. An agent with file access to this folder (Claude Code) could read a token stored here and use it directly. So there is no `.env` support, and the server reads the token only from the environment Claude Desktop starts it with.

The stronger fix, for later: give the server its own GitHub identity (a second account or a GitHub App) and add a ruleset on `main` that blocks it from pushing there. Then the limit is enforced by GitHub, not just by this code.

### Claude Code

From the repo root (use the full path to `node` if you use nvm). This adds the read-only tools only; leave the token out, for the reason above:

```sh
claude mcp add saffronisle_mcp -- node "$PWD/saffronisle_mcp/src/server.ts"
```

### Claude Desktop

Add this to `~/Library/Application Support/Claude/claude_desktop_config.json`, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "saffronisle_mcp": {
      "command": "/Users/<you>/.nvm/versions/node/v24.2.0/bin/node",
      "args": ["/Volumes/Projects/Nethra/SaffronIsle/saffronisle_mcp/src/server.ts"],
      "env": {
        "SAFFRONISLE_GITHUB_TOKEN": "github_pat_..."
      }
    }
  }
}
```

## Known limits

- It reads articles from the local disk, so its answers match the branch you have checked out. Pull `main` first.
- Some government sites refuse automated requests (gov.ie answered 403 in testing). The fetcher identifies itself honestly and does not try to get round that. When a site refuses, read the page some other way and still cite its URL. The validator checks the link, not how the page was read.
- PDFs are not supported yet.
- Nethra is not notified of new drafts yet (decision pending). Claude says so after saving, so tell her yourself.
- Through a VPN (NordVPN here), npm and Node can time out: the tunnel has no working IPv6 and IPv4 is slow, and Node gives up too early. Disconnect while installing, or run `export NODE_OPTIONS="--no-network-family-autoselection --dns-result-order=ipv4first"` first.
