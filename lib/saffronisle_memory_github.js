// @ts-nocheck
/**
 * An in-memory stand-in for the client from lib/saffronisle_github.js: enough
 * branches, commits, pull requests and comments to run the whole draft flow
 * without the network. Commits are snapshots, so every sha resolves to the
 * files as they were.
 *
 * Used by the tests, and by the review page's local demo mode
 * (lib/saffronisle_demo.js). Never by anything that runs in production.
 */

let counter = 0
const nextSha = () => `sha${++counter}`

function createMemoryGitHub(initialFiles = {}) {
  /** sha -> Map(path -> { text, base64 }) */
  const commits = new Map()
  /** branch -> sha */
  const branches = new Map()
  /** branch -> sha it was created from */
  const forkedFrom = new Map()
  const pulls = []
  const comments = []

  const toEntry = (v) => (typeof v === 'string' ? { text: v, base64: Buffer.from(v).toString('base64') } : v)
  const root = nextSha()
  commits.set(root, new Map(Object.entries(initialFiles).map(([p, v]) => [p, toEntry(v)])))
  branches.set('main', root)

  const resolve = (ref) => (commits.has(ref) ? ref : branches.get(ref))
  const filesAt = (ref) => {
    const sha = resolve(ref)
    if (!sha) throw Object.assign(new Error(`No ref ${ref}`), { status: 404 })
    return commits.get(sha)
  }
  const pullByNumber = (n) => {
    const p = pulls.find((x) => x.number === n)
    if (!p) throw Object.assign(new Error(`No pull ${n}`), { status: 404 })
    return p
  }
  const syncHead = (p) => {
    if (branches.has(p.head.ref)) p.head.sha = branches.get(p.head.ref)
    return p
  }

  return {
    // test inspection
    _branches: branches,
    _pulls: pulls,
    _comments: comments,
    _files: (ref) => Object.fromEntries([...filesAt(ref)].map(([p, v]) => [p, v.text])),

    async branchSha(branch) {
      return branches.get(branch) ?? null
    },
    async createBranch(branch, sha) {
      if (branches.has(branch)) throw new Error('exists')
      branches.set(branch, sha)
      forkedFrom.set(branch, sha)
    },
    async deleteBranch(branch) {
      branches.delete(branch)
    },
    async listPaths(ref) {
      return [...filesAt(ref).keys()]
    },
    async readFile(path, ref) {
      return filesAt(ref).get(path) ?? null
    },
    async commitFiles({ branch, files, deletions = [], expectedSha }) {
      const base = branches.get(branch)
      if (!base) throw Object.assign(new Error('no branch'), { status: 404 })
      if (expectedSha && expectedSha !== base) throw Object.assign(new Error('moved'), { status: 409 })
      const next = new Map(commits.get(base))
      for (const f of files) {
        next.set(f.path, f.base64 !== undefined ? { base64: f.base64, text: Buffer.from(f.base64, 'base64').toString() } : toEntry(f.text))
      }
      for (const d of deletions) {
        if (!next.has(d)) throw new Error(`deleting missing ${d}`)
        next.delete(d)
      }
      const sha = nextSha()
      commits.set(sha, next)
      branches.set(branch, sha)
      return sha
    },
    async changedFiles(base, head) {
      const branch = [...branches.entries()].find(([, sha]) => sha === head)?.[0]
      const from = filesAt(forkedFrom.get(branch) ?? base)
      const to = filesAt(head)
      const out = []
      for (const [p, v] of to) {
        if (!from.has(p)) out.push({ filename: p, status: 'added' })
        else if (from.get(p).base64 !== v.base64) out.push({ filename: p, status: 'modified' })
      }
      for (const p of from.keys()) if (!to.has(p)) out.push({ filename: p, status: 'removed' })
      return out
    },
    async createPull({ title, head, base, body }) {
      const p = { number: pulls.length + 1, title, body, state: 'open', labels: [], head: { ref: head, sha: branches.get(head) }, base: { ref: base }, updated_at: new Date().toISOString() }
      pulls.push(p)
      return p
    },
    async getPull(n) {
      return syncHead(pullByNumber(n))
    },
    async updatePull(n, fields) {
      return Object.assign(pullByNumber(n), fields)
    },
    async listOpenPulls() {
      return pulls.filter((p) => p.state === 'open').map(syncHead).reverse()
    },
    async findOpenPull(head) {
      const p = pulls.find((x) => x.state === 'open' && x.head.ref === head)
      return p ? syncHead(p) : null
    },
    async setLabels(n, labels) {
      pullByNumber(n).labels = labels.map((name) => ({ name }))
    },
    async addComment(n, body) {
      comments.push({ issue: n, body, created_at: new Date().toISOString() })
    },
    async listComments(n) {
      return comments.filter((c) => c.issue === n)
    },
  }
}

module.exports = { createMemoryGitHub }
