// Runs with a write token on the default branch. Only use GitHub metadata here.
const formatPreview = require('./macos-preview.cjs')
const marker = /^<!-- feather-macos-preview (\d+)\.(\d+) -->/

module.exports = async function publish({ github, context, core }) {
  const repo = context.repo
  const { actions, pulls, issues } = github.rest
  // Re-read the run in case a notification arrived late or someone retried the job.
  const { data: run } = await actions.getWorkflowRun({
    ...repo,
    run_id: context.payload.workflow_run.id,
  })
  if (run.event !== 'pull_request' || run.path !== '.github/workflows/pr-macos.yml') return

  // GitHub can omit pull_requests on runs from forks. Treat the run name as a hint only.
  const number = Number(/^Feather macOS PR #(\d+)$/.exec(run.display_title)?.[1])
  if (!Number.isSafeInteger(number) || number < 1 || !run.head_repository) return
  const { data: pr } = await pulls.get({ ...repo, pull_number: number })
  if (
    pr.state !== 'open' ||
    pr.head.sha !== run.head_sha ||
    pr.head.repo?.id !== run.head_repository.id ||
    pr.head.ref !== run.head_branch ||
    (run.pull_requests?.length && !run.pull_requests.some((p) => p.number === number))
  ) {
    core.info('Skipping a closed or outdated PR.')
    return
  }

  const thread = { ...repo, issue_number: number }
  const comments = await github.paginate(issues.listComments, { ...thread, per_page: 100 })
  const previous = comments.find((c) => c.user?.login === 'github-actions[bot]' && marker.test(c.body))
  const old = previous?.body.match(marker)
  if (old && (+old[1] > run.run_number || (+old[1] === run.run_number && +old[2] > run.run_attempt)))
    return

  const sha = run.head_sha.slice(0, 8)
  const url = `${context.serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${run.id}`
  const preview = { sha, url }
  if (run.status !== 'completed') {
    preview.label = 'Building…'
  } else if (run.conclusion !== 'success') {
    preview.label = run.conclusion === 'cancelled' ? 'Build cancelled' : 'Build failed'
  } else {
    const name = `Feather-macOS-PR${number}-${sha}-${run.run_attempt}.zip`
    const { data } = await actions.listWorkflowRunArtifacts({ ...repo, run_id: run.id, name })
    const zip = data.artifacts.find((a) => a.name === name && !a.expired)
    if (zip && Number.isSafeInteger(zip.id)) {
      preview.url = `${url}/artifacts/${zip.id}`
      preview.expiresAt = zip.expires_at
      preview.digest = zip.digest
    } else {
      preview.label = 'Download unavailable'
      core.setFailed('No valid ZIP found for this run.')
    }
  }
  const tag = `<!-- feather-macos-preview ${run.run_number}.${run.run_attempt} -->`
  const body = `${tag}\n${formatPreview(preview)}`
  if (!previous) await issues.createComment({ ...thread, body })
  else if (previous.body !== body) await issues.updateComment({ ...repo, comment_id: previous.id, body })
}
