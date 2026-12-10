# Saffron Isle MCP — TODO

Working plan for the Saffron Isle content MCP server. Start each work session from here.

Created: 2026-12-08

---

## Goal

One MCP server that takes an article from idea to live post, with a human review before anything goes public:

1. Find trending topics for Indians moving to Ireland
2. Research and write an article (MDX), with licensed images and credits
3. Cite **government sources only** for anything about visas or immigration
4. Make an Instagram post (carousel image first, video/Reel later)
5. **Claude does the work, Nethra approves.** She reads each draft on the admin review page (`/admin/saffronisle_review`) and approves, asks for changes, or rejects. Only her approval publishes the article and posts to Instagram.

---

## Naming convention: everything starts with `saffronisle_`

| Thing | Name |
|---|---|
| MCP server folder (in repo) | `saffronisle_mcp/` |
| MCP server name | `saffronisle_mcp` |
| Tools | `saffronisle_<verb>_<noun>`, e.g. `saffronisle_get_trending_topics` |
| Prompts | `saffronisle_plan_week`, `saffronisle_write_article` |
| Git branches | `saffronisle_mcp` (build work), `saffronisle_draft/<slug>` (each article) |
| Env vars | `SAFFRONISLE_GITHUB_TOKEN`, `SAFFRONISLE_IG_TOKEN`, etc. |
| Next.js route for social images | `app/api/saffronisle_social/[slug]/` |
| Lib files added to the site | `lib/saffronisle_*.ts` |
| Tests | `test/saffronisle_*.test.ts` |

Existing site files keep their current names. Only new things get the prefix.

---

## How the flow works

```
saffronisle_get_trending_topics      -> topic ideas, checked against existing articles
saffronisle_check_existing_coverage  -> new article, or update an old one?
saffronisle_fetch_source             -> research (visa topics: government allowlist only)
saffronisle_find_images              -> Unsplash / Pexels, with licence + credit
saffronisle_create_social_post       -> carousel slides + caption from the article
saffronisle_save_draft               -> validate, commit to saffronisle_draft/<slug>, open PR,
                                        Vercel builds a preview, Nethra is notified
                                        |
            NETHRA on /admin/saffronisle_review (phone or laptop)
            reads the preview + sources + image credits + Instagram slides & caption
                                        |
     Approve ------------------ Request changes -------------- Reject
     merge PR (live/scheduled)  note saved for Claude           close PR,
     then post to Instagram     saffronisle_get_review_feedback  nothing published
     once the page is live      -> Claude revises -> back to Nethra
```

**The MCP server cannot publish.** Merging and Instagram posting are admin-page actions behind Nethra's login, not MCP tools. Claude creates and revises drafts; only Nethra's Approve button makes anything public.

---

## Decisions still open

- [ ] **Where it runs:** local (Claude Desktop, tokens stay on the Mac) or remote (usable from anywhere). Suggested: local first.
- [ ] **Instagram account type:** is @saffronisle_ireland a Business or Creator account linked to a Facebook Page?
- [x] **Who reviews:** Nethra, through the admin review page (decided 2026-12-08)
- [ ] **How Nethra is notified of a new draft:** Naveen is deciding (2026-12-08). Options: email (needs a Brevo or Resend key; Brevo code exists but no key is set, so the newsletter is off too), WhatsApp (needs Meta Business verification), or none. Until then Claude tells whoever is using it to let Nethra know.
- [x] **Trend sources to start with:** Irish Immigration Service news feed + Google News searches (2026-12-09). Reddit refuses automated feed requests (429) and its API needs an app registration: Naveen to decide. gov.ie and citizensinformation.ie block automated requests (403). Search Console later.

---

## Before building

- [ ] Create a fine-grained token scoped to `naveennraja/SaffronIsle`: Contents (read/write) and Pull requests (read/write), as `SAFFRONISLE_GITHUB_TOKEN`. **Only in the Claude Desktop config's "env" block, never in a file in the repo** (Claude Code could read it and write to main directly).
- [ ] **More urgent now:** the site's own `GITHUB_TOKEN` on Vercel is still the classic `ghp_` token, and the review page's Approve publishes with it. Swap it for a fine-grained one for this repo (Contents + Pull requests read/write).
- [ ] **Naveen:** later, stronger: give the MCP server its own GitHub identity (second account or GitHub App) and a ruleset on `main` that blocks it, so "can't publish" is enforced by GitHub, not only by the code. Step-by-step in saffronisle_mcp/README.md ("Making "can't publish" a GitHub rule"); needs a second account, so it is Naveen's to do.
- [x] Create the `saffronisle_mcp` branch. Nothing goes to `main` until reviewed. (2026-12-08)
- [x] Photo search key: not needed. Pexels has paused new keys (2026-12-10), so search uses Openverse, which needs none. Unsplash dropped: its API terms require hotlinking

---

## Phase 1: articles (trend -> draft -> review -> publish)

- [x] Scaffold `saffronisle_mcp/` (TypeScript, `@modelcontextprotocol/sdk`, stdio transport). Node 22.18+ runs the .ts directly, no build step; `npm run smoke` calls every tool
- [x] Share code with the site instead of copying it: `lib/mdx-check.js`, `lib/category-slugs.js`, `lib/publish-date.js` are imported directly. The build's frontmatter rules moved to `lib/saffronisle_article_rules.js`, and `lib/articles.ts` now uses them, so there is one copy
- [x] GitHub calls for drafts are in `lib/saffronisle_github.js` (token passed in, no `server-only`), used by both the MCP server and the review route. `lib/github-repo.ts` (the publish form) is unchanged
- [ ] Later: move the publish form onto `lib/saffronisle_github.js` too, so there is one commit implementation
- [x] `saffronisle_list_articles` / `saffronisle_get_article`: read what is already published (local checkout; includes scheduled articles, marked)
- [x] `saffronisle_get_trending_topics`: Irish Immigration Service feed + Google News searches, each story checked against existing articles; prompt `saffronisle_suggest_topics`
- [x] `saffronisle_check_existing_coverage`: flag duplicates and stale articles (e.g. old fees or rules). Verdict new / related / update; staleness limit per category (visa 6 months)
- [x] `saffronisle_fetch_source`: fetch and clean a page. Every redirect hop is re-checked; local/private addresses refused. gov.ie answered 403 to automated requests in testing, so some pages will have to be read another way. Government allowlist: irishimmigration.ie, gov.ie, enterprise.gov.ie, revenue.ie, dfa.ie, hse.ie, citizensinformation.ie (state-funded)
- [x] `saffronisle_validate_article`: MDX compiles, frontmatter valid, and **any visa / stamp / IRP / permit / PPS mention must cite an allowlisted government domain**, or the draft is rejected
- [x] `saffronisle_save_draft`: commit MDX + images to `saffronisle_draft/<slug>`, open a PR, return the review page link. Refused if validation fails or the cover image is missing. Preview is rendered by the site itself (Vercel previews would need a Vercel login)
- [x] `saffronisle_list_drafts`: open drafts and their status (waiting for review / changes requested). Approved and rejected drafts are closed, so they drop off
- [x] `saffronisle_get_review_feedback`: read Nethra's change notes so Claude can revise
- [x] `saffronisle_revise_draft`: push a new version to the same PR; status goes back to pending

### Admin review page (`/admin/saffronisle_review`)

- [x] Reuse the existing admin login (`lib/admin-auth.js`, `lib/admin-session.ts`). New "Review drafts" tab; `/admin/saffronisle_review` opens on it, `?draft=<n>` opens one draft
- [x] List open drafts: title, category, date, status
- [x] Draft view: "Read the draft" opens `/admin/saffronisle_review/preview/<n>`, rendered with the live article components (draft images inlined, signed-in only). Checks re-run on load, sources (government marked), image credits, Claude's note, conversation
- [ ] Show Instagram slides + caption as they will appear (once Phase 3 exists)
- [x] Buttons: **Approve** (optional publish date to schedule), **Request changes** (with a note), **Reject**. Approve is disabled while checks fail. Every action carries the version Nethra read and is refused if Claude revised it since
- [x] Approve = the draft's files go to main as ONE commit (plus publish-log row), then the PR is closed and the branch deleted. Not a merge: a merge could conflict once main moved on, which Nethra can't fix from her phone. Instagram: Phase 3
- [x] Store review status + notes: PR label (status), PR comments with hidden markers (notes), PR description with hidden base64 JSON (sources, credits, checks). No new storage
- [x] Mobile-friendly: Nethra should be able to review on her phone (built mobile-first; not yet tried on a real phone)
- [ ] Notify Nethra when a draft is ready (waiting on Naveen's decision)
- [x] Prompt `saffronisle_write_article`: house style, Nethra's voice, ask for a personal tip before saving
- [x] Tests in `test/saffronisle_*.test.js`: rules, sources, coverage, GitHub client, and the whole draft flow (save, changes, revise, approve, schedule, reject) against an in-memory GitHub
- [ ] **End-to-end with real GitHub**: needs the fine-grained token. Save a test draft, review it on a Vercel preview of this branch, reject it

### Known issues (fix later)

- [x] **Updating a scheduled article** (fixed 2026-12-09: it stays scheduled, keeps or moves its date, gets no lastUpdated, its publish-log row moves with it, and the review page says "scheduled for <date>") (date still in the future) is treated like a live update. The review page says "goes live straight away", but the article stays hidden until its original date. It also gets `lastUpdated` = today, which is earlier than that date, so readers would see "Last updated" before the publish date. Fix: in `approveDraft`, treat a live article whose date is after today as scheduled. Don't set `lastUpdated`, allow (or keep) the publish date, and have the review page say "scheduled for <date>". Found 2026-12-09; rare, so deferred.

## Phase 2: images and credits

- [x] `saffronisle_find_images` + `saffronisle_download_image`: Openverse search, or Pexels with a key (landscape, big enough to crop), photographer, link and licence; download cropped to 1200×630 outside the repo, ready for save_draft.
- [x] Add optional frontmatter fields: `coverCredit`, `coverCreditUrl`, `sources`, `lastVerified` (types, validation, article page and draft preview). save_draft fills credit and sources from what Claude attaches
- [x] Show image credits (under the cover) and "Facts checked against official sources on <date>" (any article with lastVerified); Sources list at the end, government pages marked Official
- [ ] Never use images from Google Images or other sites without a licence. A citation is not permission.

## Phase 3: Instagram (carousel)

- [ ] Meta setup: Business/Creator account, linked Facebook Page, Meta developer app, long-lived token (`SAFFRONISLE_IG_TOKEN`, `SAFFRONISLE_IG_USER_ID`)
- [ ] Route `app/api/saffronisle_social/[slug]/[slide]`: 1080x1350 branded slides with `next/og` (title, 3-5 key points, logo, "Read more on saffronisle.com")
- [ ] `saffronisle_create_social_post`: slide URLs + caption + hashtags, for review
- [ ] Instagram posting runs from the admin Approve action (not an MCP tool): Graph API carousel (create containers -> publish). Images must be public URLs, so post only after the article is live.
- [ ] Track token expiry (long-lived tokens last ~60 days)

## Phase 4: video / Reels

- [ ] Short vertical video from the same slides (Remotion or ffmpeg)
- [ ] Approve action supports Reels

## Later

- [ ] Google Search Console queries as a trend source
- [ ] Other socials (Facebook, LinkedIn)
- [ ] Remote hosting so Nethra can use it from any device
- [ ] Fix the placeholder story form URL in `lib/site-config.ts`

---

## Rules for every article

- Visa or immigration facts: cite government sources only, link them, add "Last verified on <date>"
- The validator only checks that a visa article links *at least one* government page, not that every fact is backed. Nethra still checks each visa fact against its source
- Updates keep the article's original date; approval sets `lastUpdated` and adds no publish-log row (same as the upload form)
- Not legal advice: say so on visa articles
- Keep the affiliate disclosure when an article has affiliate links
- Nethra reads every article on the admin review page before it is published
- Add a personal or community angle; don't publish purely generated text

---

## Log

- 2026-12-08: Plan agreed. Site is Next.js on Vercel, MDX in GitHub, publishing = atomic commit via GitHub API. Instagram only for now. `saffronisle_` naming convention set.
- 2026-12-08: Review flow decided. Claude does the work; Nethra approves on `/admin/saffronisle_review`. Publishing and Instagram posting are admin-page actions only; the MCP server can create and revise drafts but never publish.
- 2026-12-08: Phase 1 started on branch `saffronisle_mcp`. Five read-only tools working end-to-end (list, get, coverage, fetch_source, validate). Every existing visa article fails the government-link rule, and `irp-appointment-dublin` is flagged stale (last checked 2025-05-28). Next: `save_draft`, which is waiting on the fine-grained token.
- 2026-12-08: Rest of Phase 1 built: draft tools, review page (/admin/saffronisle_review, Review drafts tab), preview, approve/changes/reject, writing prompt. 256 tests, tsc, eslint and build clean. Not yet run against real GitHub (waiting on the fine-grained token). Notification decision is with Naveen.
- 2026-12-09: Fixed after review: (1) approving an update no longer re-dates the article or adds a second publish-log row; it keeps the original date and sets lastUpdated, and the writing prompt says so. (2) Approval refuses to replace a live article that changed after the draft began (e.g. a fix via the upload form) unless Nethra confirms; the review page warns. (3) Token is read only from the Claude Desktop config, no .env support. `.claude/settings.local.json` git-ignored. 261 tests, tsc, eslint, build clean. Still uncommitted.
- 2026-12-09: First real draft (driving licence, PR #2) saved from Claude Desktop; review page merged to main and live. Vercel GITHUB_REPO had a leading tab, so settings are now trimmed everywhere they are read. On branch `saffronisle_phase2`: scheduled-update fix; Phase 2 article fields (credit, sources, lastVerified) on the page; trending topics, Pexels image search and download tools; suggest-topics prompt; README steps for the separate GitHub identity + ruleset. 284 tests, tsc (site and MCP), eslint, build clean; smoke run against the real feeds.
- 2026-12-10: After testing: trending topics keeps only news about Ireland, combines stories on one topic and lists official notices first; coverage matching ignores years and needs two shared words outside the body; a missing category gets a clear message; photo search moved to Openverse (no key).
- 2026-12-10: Second round: the validator lists every error at once; topics are grouped by keyword (expired-card travel, work permits); sport, crime and blocked outlets are dropped; outlets that flood the results rank last.
- 2026-12-10: Nethra can add photos inside a draft from the review page ("Photos in the article"): shrunk in the browser, location data stripped, kept through revisions by Claude, who can now also read a draft's current text. Tested in phone-sized Chrome with sample drafts.
