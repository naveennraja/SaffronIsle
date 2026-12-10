import { describe, expect, it } from 'vitest'
import { createGitHub } from '../lib/saffronisle_github.js'

/** Answers GitHub API calls from a table of "METHOD /path" -> [status, body]. */
function fakeFetch(routes) {
  const calls = []
  const fn = async (url, init) => {
    const path = url.replace('https://api.github.com/repos/o/r', '')
    const key = `${init.method} ${path}`
    calls.push({ key, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization })
    const [status, body] = routes[key] ?? [404, { message: 'Not Found' }]
    return { ok: status < 300, status, json: async () => body }
  }
  return { fn, calls }
}

describe('createGitHub', () => {
  it('rejects a missing token or malformed repo', () => {
    expect(() => createGitHub({ token: '', repo: 'o/r' })).toThrow(/token/)
    expect(() => createGitHub({ token: 't', repo: 'nope' })).toThrow(/owner\/name/)
    expect(() => createGitHub({ token: '  \n', repo: 'o/r' })).toThrow(/token/)
  })

  it('ignores spaces, tabs and line breaks pasted around the token and repo', async () => {
    const { fn, calls } = fakeFetch({ 'GET /git/ref/heads/main': [200, { object: { sha: 'abc' } }] })
    const gh = createGitHub({ token: ' t\n', repo: '\to/r ', fetch: fn })
    expect(await gh.branchSha('main')).toBe('abc')
    expect(calls[0].auth).toBe('Bearer t')
  })

  it('commits text and images atomically: blob, tree, commit, ref', async () => {
    const { fn, calls } = fakeFetch({
      'GET /git/ref/heads/saffronisle_draft/x': [200, { object: { sha: 'head1' } }],
      'GET /git/commits/head1': [200, { tree: { sha: 'tree1' } }],
      'POST /git/blobs': [201, { sha: 'blob1' }],
      'POST /git/trees': [201, { sha: 'tree2' }],
      'POST /git/commits': [201, { sha: 'commit2' }],
      'PATCH /git/refs/heads/saffronisle_draft/x': [200, {}],
    })
    const gh = createGitHub({ token: 'tok', repo: 'o/r', fetch: fn })
    const sha = await gh.commitFiles({
      branch: 'saffronisle_draft/x',
      files: [{ path: 'a.mdx', text: 'hi' }, { path: 'b.jpg', base64: 'AAAA' }],
      deletions: ['old.mdx'],
      message: 'Draft: x',
      expectedSha: 'head1',
    })
    expect(sha).toBe('commit2')
    expect(calls.every((c) => c.auth === 'Bearer tok')).toBe(true)
    const tree = calls.find((c) => c.key === 'POST /git/trees').body
    expect(tree).toEqual({
      base_tree: 'tree1',
      tree: [
        { path: 'a.mdx', mode: '100644', type: 'blob', content: 'hi' },
        { path: 'b.jpg', mode: '100644', type: 'blob', sha: 'blob1' },
        { path: 'old.mdx', mode: '100644', type: 'blob', sha: null },
      ],
    })
    expect(calls.find((c) => c.key.startsWith('PATCH')).body).toEqual({ sha: 'commit2', force: false })
  })

  it('refuses to commit when the branch moved since it was read', async () => {
    const { fn } = fakeFetch({ 'GET /git/ref/heads/main': [200, { object: { sha: 'newer' } }] })
    const gh = createGitHub({ token: 't', repo: 'o/r', fetch: fn })
    await expect(gh.commitFiles({ branch: 'main', files: [], message: 'm', expectedSha: 'older' })).rejects.toThrow(/changed since/)
  })

  it('reports a missing branch as null and a lost race as a conflict', async () => {
    const { fn } = fakeFetch({
      'GET /git/ref/heads/main': [200, { object: { sha: 's1' } }],
      'GET /git/commits/s1': [200, { tree: { sha: 't1' } }],
      'POST /git/trees': [201, { sha: 't2' }],
      'POST /git/commits': [201, { sha: 'c2' }],
      'PATCH /git/refs/heads/main': [422, { message: 'Update is not a fast forward' }],
    })
    const gh = createGitHub({ token: 't', repo: 'o/r', fetch: fn })
    expect(await gh.branchSha('nope')).toBeNull()
    await expect(gh.commitFiles({ branch: 'main', files: [{ path: 'a', text: 'b' }], message: 'm' })).rejects.toMatchObject({ status: 409 })
  })
})
