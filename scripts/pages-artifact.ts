import { appendFileSync } from 'node:fs'
import {
  createGitHubArtifactsClient,
  multiplePagesArtifactsError,
  PAGES_ARTIFACT_NAME,
  selectPagesArtifact,
  waitForPagesArtifact,
} from './lib/pages-artifact.ts'

/**
 * Release-workflow helper for the Pages artifact.
 *
 * `select` reports whether this run already has one live `github-pages` artifact
 * to reuse or needs an upload; `wait` blocks until the expected artifact id is
 * visible before deployment. It only reads the artifacts API.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (value === undefined || value === '') throw new Error(`${name} is not set`)
  return value
}

function positiveIntegerEnv(name: string): number {
  const raw = requiredEnv(name)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} is not a positive integer: ${raw}`)
  }
  return value
}

function writeOutput(values: Record<string, string>): void {
  const file = process.env.GITHUB_OUTPUT?.trim()
  if (file === undefined || file === '') throw new Error('GITHUB_OUTPUT is not set')
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`)
  appendFileSync(file, `${lines.join('\n')}\n`, 'utf8')
}

async function main(): Promise<number> {
  const command = process.argv[2]
  if (command !== 'select' && command !== 'wait') {
    console.error('pages-artifact: usage: node scripts/pages-artifact.ts <select|wait>')
    return 1
  }
  const runId = positiveIntegerEnv('GITHUB_RUN_ID')
  const apiUrl = process.env.GITHUB_API_URL?.trim() || undefined
  const client = createGitHubArtifactsClient({
    token: requiredEnv('GITHUB_TOKEN'),
    repository: requiredEnv('GITHUB_REPOSITORY'),
    runId,
    apiUrl,
  })
  if (command === 'select') {
    const selection = selectPagesArtifact(await client.listRunArtifacts(), runId)
    if (selection.kind === 'multiple') {
      throw new Error(multiplePagesArtifactsError(runId, selection.artifactIds))
    }
    if (selection.kind === 'none') {
      writeOutput({ exists: 'false' })
      console.log(
        `pages-artifact: no ${PAGES_ARTIFACT_NAME} artifact exists in run ${runId}; upload required`,
      )
      return 0
    }
    writeOutput({ exists: 'true', artifact_id: String(selection.artifactId) })
    console.log(
      `pages-artifact: reusing ${PAGES_ARTIFACT_NAME} artifact ${selection.artifactId} from run ${runId}`,
    )
    return 0
  }
  const expectedArtifactId = positiveIntegerEnv('ARTIFACT_ID')
  await waitForPagesArtifact({
    runId,
    expectedArtifactId,
    listArtifacts: () => client.listRunArtifacts(),
  })
  console.log(`pages-artifact: ${PAGES_ARTIFACT_NAME} artifact ${expectedArtifactId} is visible`)
  return 0
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(`pages-artifact: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
