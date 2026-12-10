// @ts-check
/**
 * The GitHub calls behind the draft-and-review flow, for both sides of it:
 *
 *   - the saffronisle_mcp server (saving and revising drafts), with the
 *     SAFFRONISLE_GITHUB_TOKEN from Naveen's or Nethra's Mac
 *   - the admin review page's API route (approving, asking for changes,
 *     rejecting), with the site's GITHUB_TOKEN on Vercel
 *
 * lib/github-repo.ts cannot be shared for this: it imports `server-only`, reads
 * its token from the environment and only ever writes to main. This module
 * takes the token and repo as arguments, so each caller decides which
 * credentials it uses, and the tests can pass a fake `fetch`.
 *
 * CommonJS, matching the other shared modules, so the MCP server can import it
 * without a build step.
 */

/**
 * @typedef {{ path: string, text?: string, base64?: string }} CommitFile
 *   `text` for MDX and other text, `base64` for images.
 * @typedef {{ ok: boolean, status: number, data: any }} GhResponse
 */

class GitHubError extends Error {
  /** @param {string} message @param {number} status */
  constructor(message, status) {
    super(message)
    this.name = 'GitHubError'
    this.status = status
  }
}

/**
 * @param {{ token: string, repo: string, fetch?: typeof fetch }} options
 *   repo is "owner/name".
 */
function createGitHub({ token: rawToken, repo: rawRepo, fetch: fetchImpl = fetch }) {
  // Settings pasted into Vercel or a config file can carry an invisible tab,
  // space or line break at either end; one such tab once broke the review page.
  const token = rawToken?.trim()
  const repo = rawRepo?.trim()
  if (!token) throw new Error('No GitHub token configured.')
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error(`GitHub repo must be "owner/name", got "${repo}".`)

  /**
   * @param {string} path relative to /repos/{repo}
   * @param {{ method?: string, body?: unknown }} [init]
   * @returns {Promise<GhResponse>}
   */
  async function gh(path, init = {}) {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
  }

  /**
   * Like gh(), but throws a readable error on failure.
   * @param {string} what describes the step, for the error message
   * @param {string} path
   * @param {{ method?: string, body?: unknown }} [init]
   */
  async function must(what, path, init) {
    const r = await gh(path, init)
    if (!r.ok) throw new GitHubError(`${what} failed: ${r.data?.message ?? r.status}`, r.status)
    return r.data
  }

  /** @param {string} branch @returns {Promise<string | null>} */
  async function branchSha(branch) {
    const r = await gh(`/git/ref/heads/${encodeURIComponent(branch).replace(/%2F/g, '/')}`)
    if (r.status === 404) return null
    if (!r.ok) throw new GitHubError(`Reading branch ${branch} failed: ${r.data?.message ?? r.status}`, r.status)
    return r.data.object.sha
  }

  /** @param {string} branch @param {string} sha */
  async function createBranch(branch, sha) {
    await must(`Creating branch ${branch}`, '/git/refs', { method: 'POST', body: { ref: `refs/heads/${branch}`, sha } })
  }

  /** @param {string} branch */
  async function deleteBranch(branch) {
    const r = await gh(`/git/refs/heads/${branch}`, { method: 'DELETE' })
    // Already gone is fine: the point is that it does not exist afterwards.
    if (!r.ok && r.status !== 404 && r.status !== 422) {
      throw new GitHubError(`Deleting branch ${branch} failed: ${r.data?.message ?? r.status}`, r.status)
    }
  }

  /**
   * Every file path on a branch, from one recursive tree read.
   * @param {string} ref branch name or commit sha
   * @returns {Promise<string[]>}
   */
  async function listPaths(ref) {
    const data = await must(`Listing files on ${ref}`, `/git/trees/${encodeURIComponent(ref)}?recursive=1`)
    return (data.tree ?? []).filter((/** @type {any} */ e) => e.type === 'blob').map((/** @type {any} */ e) => e.path)
  }

  /**
   * A file's contents on a ref, or null if it does not exist there.
   * @param {string} path
   * @param {string} ref
   * @returns {Promise<{ base64: string, text: string } | null>}
   */
  async function readFile(path, ref) {
    const r = await gh(`/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`)
    if (r.status === 404) return null
    if (!r.ok) throw new GitHubError(`Reading ${path} failed: ${r.data?.message ?? r.status}`, r.status)
    if (typeof r.data.content === 'string' && r.data.encoding === 'base64' && r.data.content) {
      const base64 = r.data.content.replace(/\n/g, '')
      return { base64, text: Buffer.from(base64, 'base64').toString('utf-8') }
    }
    // Files over 1 MB come back without content; fetch the blob instead.
    if (r.data.sha) {
      const blob = await must(`Reading ${path}`, `/git/blobs/${r.data.sha}`)
      const base64 = String(blob.content).replace(/\n/g, '')
      return { base64, text: Buffer.from(base64, 'base64').toString('utf-8') }
    }
    return null
  }

  /**
   * Writes every file (and deletion) to a branch as one commit, the same
   * atomic way lib/github-repo.ts publishes: a reader never sees half a draft
   * or an article without its images.
   *
   * @param {{ branch: string, files: CommitFile[], deletions?: string[], message: string, expectedSha?: string }} args
   *   expectedSha: refuse if the branch has moved since the caller looked at
   *   it, so a publish cannot include changes nobody reviewed.
   * @returns {Promise<string>} the new commit sha
   */
  async function commitFiles({ branch, files, deletions = [], message, expectedSha }) {
    const baseSha = await branchSha(branch)
    if (!baseSha) throw new GitHubError(`Branch ${branch} does not exist`, 404)
    if (expectedSha && baseSha !== expectedSha) {
      throw new GitHubError(`Branch ${branch} changed since it was last read. Reload and try again.`, 409)
    }
    const baseCommit = await must('Reading the latest commit', `/git/commits/${baseSha}`)

    const tree = []
    for (const f of files) {
      if (f.base64 !== undefined) {
        const blob = await must(`Uploading ${f.path}`, '/git/blobs', { method: 'POST', body: { content: f.base64, encoding: 'base64' } })
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha })
      } else {
        tree.push({ path: f.path, mode: '100644', type: 'blob', content: f.text ?? '' })
      }
    }
    for (const path of deletions) tree.push({ path, mode: '100644', type: 'blob', sha: null })

    const newTree = await must('Building the commit', '/git/trees', { method: 'POST', body: { base_tree: baseCommit.tree.sha, tree } })
    const commit = await must('Creating the commit', '/git/commits', {
      method: 'POST',
      body: { message, tree: newTree.sha, parents: [baseSha] },
    })
    const updated = await gh(`/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha, force: false } })
    if (!updated.ok) {
      if (updated.status === 422) throw new GitHubError(`Someone else changed ${branch} at the same time. Try again.`, 409)
      throw new GitHubError(`Updating ${branch} failed: ${updated.data?.message ?? updated.status}`, updated.status)
    }
    return commit.sha
  }

  /**
   * Files that differ between two refs, as the compare API reports them.
   * @param {string} base
   * @param {string} head
   * @returns {Promise<{ filename: string, status: string, previous_filename?: string }[]>}
   */
  async function changedFiles(base, head) {
    const data = await must('Comparing the draft with main', `/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`)
    return data.files ?? []
  }

  return {
    gh,
    branchSha,
    createBranch,
    deleteBranch,
    listPaths,
    readFile,
    commitFiles,
    changedFiles,

    /** @param {{ title: string, head: string, base: string, body: string }} pr */
    createPull: (pr) => must('Opening the pull request', '/pulls', { method: 'POST', body: pr }),
    /** @param {number} n */
    getPull: (n) => must(`Reading draft #${n}`, `/pulls/${n}`),
    /** @param {number} n @param {Record<string, unknown>} fields */
    updatePull: (n, fields) => must(`Updating draft #${n}`, `/pulls/${n}`, { method: 'PATCH', body: fields }),
    /** Open pull requests, newest first. */
    listOpenPulls: () => must('Listing drafts', '/pulls?state=open&per_page=100&sort=created&direction=desc'),
    /** @param {string} headBranch */
    findOpenPull: async (headBranch) => {
      const owner = repo.split('/')[0]
      const list = await must('Looking for the draft', `/pulls?state=open&head=${encodeURIComponent(`${owner}:${headBranch}`)}`)
      return list[0] ?? null
    },
    /** @param {number} n @param {string[]} labels */
    setLabels: (n, labels) => must(`Labelling draft #${n}`, `/issues/${n}/labels`, { method: 'PUT', body: { labels } }),
    /** @param {number} n @param {string} body */
    addComment: (n, body) => must(`Commenting on draft #${n}`, `/issues/${n}/comments`, { method: 'POST', body: { body } }),
    /** @param {number} n */
    listComments: (n) => must(`Reading notes on draft #${n}`, `/issues/${n}/comments?per_page=100`),
  }
}

module.exports = { createGitHub, GitHubError }
