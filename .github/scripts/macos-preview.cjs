function formatPreview({ sha, url, label = 'Here to download', expiresAt, retentionDays, digest }) {
  const lines = ['### Feather · macOS', `commit:${sha.slice(0, 8)}`, `[${label}](${url})`]
  if (expiresAt) {
    const utc = new Date(expiresAt).toISOString().slice(0, 16).replace('T', ' ')
    lines.push(`Expires: ${utc} UTC`)
  } else if (retentionDays) {
    lines.push(`Expires in ${retentionDays} days`)
  }
  const hash = /^(?:sha256:)?([\da-f]{64})$/.exec(digest)?.[1]
  if (hash) lines.push(`SHA-256: \`${hash}\``)
  return lines.join('\n\n')
}

module.exports = formatPreview

// The upload step provides the retention period. The PR bot gets the exact expiration from GitHub.
if (require.main === module) {
  const { HEAD_SHA, DOWNLOAD_URL, RETENTION_DAYS, ARTIFACT_DIGEST } = process.env
  console.log(
    formatPreview({
      sha: HEAD_SHA,
      url: DOWNLOAD_URL,
      retentionDays: RETENTION_DAYS,
      digest: ARTIFACT_DIGEST,
    }),
  )
}
