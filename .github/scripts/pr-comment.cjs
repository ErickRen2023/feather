// Runs with a write token on the default branch. Only use GitHub metadata here.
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
    core.info('PR 已关闭或来源分支、提交已变化，跳过旧构建。')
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
  const lines = [
    `<!-- feather-macos-preview ${run.run_number}.${run.run_attempt} -->`,
    '### Feather · macOS 测试版',
    '',
    `提交 \`${sha}\` · [查看构建记录](${url})`,
    '',
  ]
  if (run.status !== 'completed') {
    lines.push('正在构建，完成后会在这里更新下载链接。')
  } else if (run.conclusion !== 'success') {
    lines.push(run.conclusion === 'cancelled' ? '构建已取消。' : '构建未通过，请查看构建记录。')
  } else {
    const name = `Feather-macOS-PR${number}-${sha}-${run.run_attempt}.zip`
    const { data } = await actions.listWorkflowRunArtifacts({ ...repo, run_id: run.id, name })
    const zip = data.artifacts.find((a) => a.name === name && !a.expired)
    if (zip && Number.isSafeInteger(zip.id)) {
      lines.push(
        `**[下载 ${name}](${url}/artifacts/${zip.id})**`,
        '',
        '支持 macOS 13 及以上版本，适用于 Apple 芯片和 Intel。请登录有仓库读取权限的 GitHub 账号下载。',
        '',
        '解压后得到 Feather.app。测试版仅使用临时签名，未经 Apple 公证，请仅运行你信任的 PR。',
      )
      if (zip.expires_at)
        lines.push(
          '',
          `下载有效期至 ${new Date(zip.expires_at).toISOString().slice(0, 16).replace('T', ' ')} UTC。`,
        )
      if (/^sha256:[\da-f]{64}$/.test(zip.digest)) lines.push('', `SHA-256 · \`${zip.digest.slice(7)}\``)
    } else {
      lines.push('此构建的测试包已过期或不可用，请重新运行构建。')
      core.setFailed('没有找到本次运行的有效 ZIP。')
    }
  }
  const body = lines.join('\n')
  if (!previous) await issues.createComment({ ...thread, body })
  else if (previous.body !== body) await issues.updateComment({ ...repo, comment_id: previous.id, body })
}
