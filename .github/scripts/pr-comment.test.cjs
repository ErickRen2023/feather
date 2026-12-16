const test = require('node:test')
const assert = require('node:assert/strict')
const publish = require('./pr-comment.cjs')

function fixture() {
  const run = {
    id: 42,
    run_number: 3,
    run_attempt: 1,
    event: 'pull_request',
    path: '.github/workflows/pr-macos.yml',
    display_title: 'Feather macOS PR #17',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'editor',
    head_repository: { id: 91 },
    head_sha: 'abcdef0123456789',
    pull_requests: [{ number: 17 }],
  }
  const pr = { state: 'open', head: { sha: run.head_sha, ref: run.head_branch, repo: { id: 91 } } }
  const zip = {
    name: 'Feather-macOS-PR17-abcdef01-1.zip',
    id: 73,
    expired: false,
    expires_at: '2026-12-29T14:00:00Z',
  }
  const comments = []
  const failures = []
  const issues = {
    listComments() {},
    async createComment({ issue_number, body }) {
      assert.equal(issue_number, 17)
      comments.push({ id: 101, user: { login: 'github-actions[bot]' }, body })
    },
    async updateComment({ comment_id, body }) {
      assert.equal(comment_id, 101)
      comments.find((c) => c.id === comment_id).body = body
    },
  }
  const github = {
    rest: {
      actions: {
        getWorkflowRun: async ({ run_id }) => {
          assert.equal(run_id, 42)
          return { data: run }
        },
        listWorkflowRunArtifacts: async ({ run_id }) => {
          assert.equal(run_id, 42)
          return { data: { artifacts: [{ name: 'other.zip', id: 11 }, zip] } }
        },
      },
      pulls: {
        get: async ({ pull_number }) => {
          assert.equal(pull_number, 17)
          return { data: pr }
        },
      },
      issues,
    },
    paginate: async (endpoint) => {
      assert.equal(endpoint, issues.listComments)
      return comments
    },
  }
  const context = {
    repo: { owner: 'example', repo: 'feather' },
    serverUrl: 'https://github.com',
    payload: { workflow_run: { id: 42 } },
  }
  const core = {
    info() {},
    setFailed(reason) {
      failures.push(reason)
    },
  }
  return { run, pr, zip, comments, failures, notify: () => publish({ github, context, core }) }
}

test('creates one progress comment, updates it with a direct download and removes stale links on failure', async () => {
  const { run, comments, notify } = fixture()
  run.status = 'in_progress'
  await notify()
  assert.match(comments[0].body, /正在构建/)
  run.status = 'completed'
  await notify()
  await notify()
  assert.equal(comments.length, 1)
  assert.ok(
    comments[0].body.includes(
      '[下载 Feather-macOS-PR17-abcdef01-1.zip](https://github.com/example/feather/actions/runs/42/artifacts/73)',
    ),
  )
  assert.match(comments[0].body, /2026-12-29 14:00 UTC/)
  run.run_attempt++
  run.conclusion = 'failure'
  await notify()
  assert.equal(comments.length, 1)
  assert.match(comments[0].body, /未通过/)
  assert.doesNotMatch(comments[0].body, /artifacts/)
})

test('handles a fork without pull_requests and leaves user-written comments alone', async () => {
  const { run, comments, notify } = fixture()
  run.pull_requests = []
  comments.push({ id: 19, user: { login: 'someone' }, body: '<!-- feather-macos-preview 3.1 -->' })
  await notify()
  assert.equal(comments.length, 2)
  assert.match(comments[1].body, /artifacts\/73/)
})

test('ignores closed, stale, unrelated and mismatched runs', async () => {
  for (const change of [
    ({ pr }) => {
      pr.state = 'closed'
    },
    ({ pr }) => {
      pr.head.sha = 'newer'
    },
    ({ pr }) => {
      pr.head.repo.id = 12
    },
    ({ pr }) => {
      pr.head.ref = 'other'
    },
    ({ run }) => {
      run.event = 'push'
    },
    ({ run }) => {
      run.path = '.github/workflows/other.yml'
    },
    ({ run }) => {
      run.pull_requests = [{ number: 18 }]
    },
    ({ run }) => {
      run.display_title = 'Feather macOS PR #17 extra'
    },
  ]) {
    const f = fixture()
    change(f)
    await f.notify()
    assert.deepEqual(f.comments, [])
  }
})

test('a rerun only links its own unexpired ZIP, even when artifacts from the first attempt still exist', async () => {
  const f = fixture()
  f.run.run_attempt = 2
  await f.notify()
  assert.equal(f.failures.length, 1)
  assert.doesNotMatch(f.comments[0].body, /artifacts/)
  f.zip.name = 'Feather-macOS-PR17-abcdef01-2.zip'
  f.zip.expired = true
  await f.notify()
  assert.equal(f.failures.length, 2)
  f.zip.expired = false
  await f.notify()
  assert.match(f.comments[0].body, /artifacts\/73/)
  f.run.run_number--
  f.run.conclusion = 'cancelled'
  await f.notify()
  assert.match(f.comments[0].body, /artifacts\/73/)
})
