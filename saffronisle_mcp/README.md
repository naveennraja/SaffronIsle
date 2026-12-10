# saffronisle_mcp

An MCP server that helps Claude research and draft Saffron Isle articles. **It cannot publish.** Publishing and Instagram posting happen only when Nethra approves a draft on `/admin/saffronisle_review`. The plan and progress are in [`../saffronisle_mcp_todo.md`](../saffronisle_mcp_todo.md).

## Tools so far

| Tool | What it does |
|---|---|
| `saffronisle_get_trending_topics` | Recent news about Ireland from the Irish Immigration Service feed (official, listed first) and Google News, with stories on the same topic combined. Each is marked "not covered yet", "related to" or "already covered by" an existing article. Ideas only, never a source for an immigration fact |
| `saffronisle_find_images` | Searches for free-to-use landscape photos big enough for a 1200×630 cover, with photographer, link and licence. Uses Openverse (no key needed), or Pexels if `SAFFRONISLE_PEXELS_KEY` is set |
| `saffronisle_download_image` | Downloads the chosen photo, cropped to 1200×630, to a temp folder outside the repo, and returns the image entry for `save_draft` with the credit filled in |
| `saffronisle_list_articles` | Articles in this checkout, with counts per category and published/scheduled status |
| `saffronisle_get_article` | One article's frontmatter and MDX body |
| `saffronisle_check_existing_coverage` | Given a topic, says `new`, `related` or `update` and flags matching articles that may be out of date |
| `saffronisle_fetch_source` | Fetches a page as citable text. With `requireGovernment`, only the government allowlist is accepted |
| `saffronisle_validate_article` | Build rules, MDX compile check, and the editorial rules. A visa or immigration mention with no government link is an error |
| `saffronisle_save_draft` | Validates, then saves a draft (branch `saffronisle_draft/<slug>` plus a pull request) for Nethra to review. Not live |
| `saffronisle_revise_draft` | Sends a new version of a draft back to Nethra, with a note saying what changed |
| `saffronisle_list_drafts` | Open drafts: waiting for Nethra, or changes requested |
| `saffronisle_get_review_feedback` | Nethra's change requests on a draft |

Prompts:
- `saffronisle_suggest_topics`: reads the trending stories and proposes up to five topics, saying whether each is new or an update.
- `saffronisle_write_article`: walks Claude through coverage check, government-only research, a personal tip, a cover photo, validation and saving.

When a draft is saved, the cover photo's credit (`coverCredit`, `coverCreditUrl`) and the sources (`sources`) are written into the article's frontmatter unless it already sets them. The article page shows the credit under the photo, a "Facts checked against official sources on …" line when `lastVerified` is set, and a Sources list at the end with government pages marked Official.

**Nothing here can publish.** Nethra approves, asks for changes or rejects at `/admin/saffronisle_review` (the "Review drafts" tab in the admin portal). Approving writes the article to `main` in one commit, the same way the publish form does, and the site redeploys. The draft logic is shared by both sides: `lib/saffronisle_drafts.js`.

The rules themselves live in the site's `lib/` (`saffronisle_sources.js`, `saffronisle_article_rules.js`, `saffronisle_coverage.js`) and are tested in `test/saffronisle_*.test.js`. The site build uses the same frontmatter rules, so a draft that passes here cannot break the deploy on frontmatter.

## Setup

Needs Node 22.18 or later, which runs the TypeScript directly with no build step. The site's own dependencies must be installed too (run `npm install` at the repo root), because the server shares `gray-matter` and `@mdx-js/mdx` with it.

```sh
cd saffronisle_mcp
npm install
npm run smoke      # starts the server and calls every tool once
```

The draft tools need a GitHub token. Create a **fine-grained** token for `naveennraja/SaffronIsle` only, with *Contents* and *Pull requests* set to read and write, and pass it in the `"env"` block of the Claude Desktop config (below). Optional: `SAFFRONISLE_GITHUB_REPO`, `SAFFRONISLE_SITE_URL`, and `SAFFRONISLE_PEXELS_KEY` to search Pexels instead of Openverse (Pexels had paused new keys on 2026-12-10). Spaces, tabs and line breaks around these values are ignored.

**Keep the token out of the repo folder.** "Can't publish" is a rule in this code, not a GitHub permission: the token can write to `main`. Inside Claude Desktop, Claude can only use these tools, so the rule holds. An agent with file access to this folder (Claude Code) could read a token stored here and use it directly. So there is no `.env` support, and the server reads the token only from the environment Claude Desktop starts it with.

The stronger fix is to let GitHub enforce it: see [Making "can't publish" a GitHub rule](#making-cant-publish-a-github-rule) below.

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

## Making "can't publish" a GitHub rule

Today the drafts token belongs to the repo owner, so GitHub would let it write to `main`; only this code stops it. To have GitHub stop it, give the drafts their own account and block that account from `main`. About 15 minutes, all on github.com:

1. **Create a second GitHub account** for the drafts, e.g. `saffronisle-drafts`, with its own email address. Turn on two-factor authentication.
2. **Invite it to the repo.** Signed in as the owner: SaffronIsle → Settings → Collaborators → Add people → the new account. Accept the invitation while signed in as the new account. Personal repos give collaborators write access.
3. **Protect `main` with a ruleset.** Signed in as the owner: Settings → Rules → Rulesets → New ruleset → New branch ruleset.
   - Name: `protect main`. Enforcement status: **Active**.
   - Bypass list: **Add bypass → Repository admin**. That is the owner, so the review page's Approve (which uses the owner's `GITHUB_TOKEN` on Vercel) and normal merges still work.
   - Target branches: **Add target → Include default branch**.
   - Rules: tick **Restrict updates**, **Restrict deletions** and **Block force pushes**. Leave the rest. Create.
4. **Make the drafts token on the new account.** Signed in as `saffronisle-drafts`: Settings → Developer settings → Personal access tokens → **Tokens (classic)** → Generate new token (classic). Scope: **`public_repo`** only. Set an expiry. (Fine-grained tokens cannot be used on a repo owned by another personal account, so this one has to be classic. It is safe because this account can reach nothing but SaffronIsle, and the ruleset keeps it off `main`. If the repo is ever made private, the scope has to be `repo` instead.)
5. **Swap the token in Claude Desktop**: put the new token in `SAFFRONISLE_GITHUB_TOKEN` in the config, then quit and reopen Claude Desktop.
6. **Retire the old drafts token**: on the owner's account, delete the fine-grained token Claude Desktop used before (if it is the same one as `GITHUB_TOKEN` on Vercel and in `.env.local`, keep it for the site and just remove it from the Claude Desktop config).
7. **Check**: in Claude Desktop, save or revise a draft; it should work, and the pull request should show `saffronisle-drafts` as its author. The ruleset page should list `main` as protected.

After this, even if the drafts token leaked, it could open branches and pull requests but never change the live site.

## Photos inside an article

Nethra adds these on the review page ("Photos in the article"): choose a photo, the heading it goes under, and a caption. The browser shrinks it and the server strips its metadata, including where it was taken, because drafts are public on GitHub. Photos are saved as `public/images/articles/<slug>/photo-<hash>.jpg`, up to 8 per draft. `saffronisle_revise_draft` refuses a version that drops one.

## Known limits

- It reads articles from the local disk, so its answers match the branch you have checked out. Pull `main` first.
- Some government sites refuse automated requests (gov.ie answered 403 in testing). The fetcher identifies itself honestly and does not try to get round that. When a site refuses, read the page some other way and still cite its URL. The validator checks the link, not how the page was read.
- PDFs are not supported yet.
- Topic ideas come from the Irish Immigration Service feed and Google News. Reddit refuses automated feed requests (its API needs an app registration), and gov.ie and citizensinformation.ie block them, so those are not included.
- Image search uses Openverse (Creative Commons: CC0, public domain and CC BY only). Its photos vary in quality, and a search can return the wrong place, so look before choosing. Unsplash's API terms require hotlinking their image URLs, and the site serves its own copy, so an Unsplash photo has to be picked by hand and credited the same way.
- Nethra is not notified of new drafts yet (decision pending). Claude says so after saving, so tell her yourself.
- Through a VPN (NordVPN here), npm and Node can time out: the tunnel has no working IPv6 and IPv4 is slow, and Node gives up too early. Disconnect while installing, or run `export NODE_OPTIONS="--no-network-family-autoselection --dns-result-order=ipv4first"` first.
