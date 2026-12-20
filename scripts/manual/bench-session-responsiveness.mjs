#!/usr/bin/env node
/**
 * Isolated session-responsiveness bench harness.
 *
 * Creates throwaway small-history and large-history workspaces under the OS
 * temp directory (never the live DSH home, dev host, or Desktop profile),
 * signs run fixtures with a throwaway key, and measures the Workflows history
 * verification path at both sizes. DSH-owned interaction/phase intervals are
 * reported as unavailable until a compatible DSH build supplies their marks.
 *
 * Run: node scripts/manual/bench-session-responsiveness.mjs [--out report.json]
 * Options: --self-check, --samples N, --small N, --large N
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repository = resolve(scriptDirectory, '..', '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index === -1 ? fallback : args[index + 1]
}
const selfCheck = args.includes('--self-check')
const samples = Number(option('--samples', '15'))
const smallCount = Number(option('--small', '12'))
const largeCount = Number(option('--large', '1553'))
const outPath = option('--out', undefined)

const libUrl = (relative) =>
  pathToFileURL(join(repository, 'packages/plugin-workflows/lib', relative)).href
const { HostAuth } = await import(libUrl('host-auth.js'))
const runs = await import(libUrl('runs.js'))
const packageJson = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'))
const workflowPackage = JSON.parse(
  readFileSync(join(repository, 'packages/plugin-workflows/package.json'), 'utf8'),
)
const bundleFile = join(repository, 'packages/plugin-workflows/lib/index.js')
const bundleIdentity = {
  package: workflowPackage.name,
  version: workflowPackage.version,
  libSha256: existsSync(bundleFile)
    ? createHash('sha256').update(readFileSync(bundleFile)).digest('hex')
    : 'unbuilt',
}
const gitRevision = (() => {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
})()

const dsh = (() => {
  const cli = process.env.DSH_CLI ?? 'dsh'
  const isolated = mkdtempSync(join(tmpdir(), 'workflows-bench-dsh-home-'))
  try {
    const result = spawnSync(cli, ['--version'], {
      cwd: repository,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, DSH_HOME: isolated },
    })
    const raw = `${result.stdout ?? ''}`.trim().split(/\r?\n/)[0] ?? ''
    const version = raw.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/u)?.[0] ?? 'unknown'
    const compatible =
      /^0\.2\.\d+/u.test(version) || (version.startsWith('0.2.2-') && !version.includes('-rc.0'))
    return {
      version,
      compatible,
      source: result.status === 0 ? 'cli' : 'unavailable',
    }
  } catch {
    return { version: 'unavailable', compatible: false, source: 'unavailable' }
  } finally {
    rmSync(isolated, { recursive: true, force: true })
  }
})()

function percentiles(values) {
  const sorted = [...values].sort((left, right) => left - right)
  const at = (fraction) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]
  const rounded = (value) => Math.round(value * 1_000) / 1_000
  return {
    count: sorted.length,
    median: rounded(at(0.5) ?? 0),
    p90: rounded(at(0.9) ?? 0),
    p95: rounded(at(0.95) ?? 0),
    max: rounded(sorted.at(-1) ?? 0),
  }
}

async function createWorkspace(label, count, auth) {
  const workspace = await mkdtemp(join(tmpdir(), `workflows-bench-${label}-`))
  const base = 1_700_000_000_000
  let nextIndex = 0
  const createNext = async () => {
    for (;;) {
      const index = nextIndex
      nextIndex += 1
      if (index >= count) return
      const id = `run-bench-${String(index).padStart(6, '0')}`
      let run = runs.createRun({
        definition: 'change-intake',
        trigger: 'tool.pre-execute',
        session: `bench-${String(index % 8)}`,
        workspace,
        context: { name: `change-${String(index % 97)}` },
        steps: ['requirements', 'approval'],
        now: base + index,
        id,
      })
      run = runs.settleStep(run, 'requirements', 'done', { at: base + index + 1 })
      run = runs.settleStep(run, 'approval', 'done', { at: base + index + 2 })
      run = runs.setRunStatus(run, 'completed', base + index + 3)
      await runs.writeRun(workspace, run, auth)
    }
  }
  const workers = Array.from({ length: Math.min(32, Math.max(1, count)) }, () => createNext())
  await Promise.all(workers)
  return workspace
}

const auth = HostAuth.fromKey(randomBytes(32))
const workspaces = []
try {
  const fixtures = {}
  for (const [label, count] of [
    ['small', smallCount],
    ['large', largeCount],
  ]) {
    const workspace = await createWorkspace(label, count, auth)
    workspaces.push(workspace)
    fixtures[label] = { workspace, runs: count }
  }
  const measured = {}
  for (const [label, fixture] of Object.entries(fixtures)) {
    const cold = []
    const warm = []
    const proofs = []
    let lastCount = 0
    let fullVerificationsWarm = 0
    for (let sample = 0; sample < samples; sample += 1) {
      await rm(runs.verifiedSnapshotPath(fixture.workspace), { force: true })
      let full = 0
      const coldStart = performance.now()
      const first = await runs.listAuthenticatedRunsReporting(fixture.workspace, auth, {
        onFullVerification: () => {
          full += 1
        },
      })
      cold.push(performance.now() - coldStart)
      if (!first.complete || full !== 1) throw new Error('cold verification did not complete')
      lastCount = first.runs.length
      let warmFull = 0
      const warmStart = performance.now()
      const second = await runs.listAuthenticatedRunsReporting(fixture.workspace, auth, {
        onFullVerification: () => {
          warmFull += 1
        },
      })
      warm.push(performance.now() - warmStart)
      fullVerificationsWarm += warmFull
      if (!second.complete || second.runs.length !== first.runs.length) {
        throw new Error('warm verification differed from the cold result')
      }
      const proofStart = performance.now()
      const proof = await runs.readRunStoreProof(fixture.workspace)
      proofs.push(performance.now() - proofStart)
      if (!proof.complete) throw new Error('store proof was incomplete')
    }
    measured[label] = {
      runs: lastCount,
      'history-verification-cold': { unit: 'ms', ...percentiles(cold), fullVerifications: 1 },
      'history-verification-warm': {
        unit: 'ms',
        ...percentiles(warm),
        fullVerifications: fullVerificationsWarm / samples,
      },
      'store-revision-proof': { unit: 'ms', ...percentiles(proofs) },
    }
  }
  const unavailable = (reason) => ({ status: 'unavailable', reason })
  const interactionReason =
    dsh.compatible && dsh.source === 'cli'
      ? 'the compatible DSH build does not yet expose click-to-frame or model-request marks to this harness'
      : `no compatible DSH 0.2.x CLI/host is available (installed: ${dsh.version}); DSH 0.3.0 is outside the supported range >=0.2.2-rc.2 <0.3.0`
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    repositoryRevision: gitRevision,
    packageVersion: packageJson.version,
    workflowsBundle: bundleIdentity,
    dsh,
    procedure:
      'pnpm build && node scripts/manual/bench-session-responsiveness.mjs --out docs/bench-session-responsiveness.json; each sample deletes the signed snapshot, times cold verification, then times a warm reuse and metadata revision proof in throwaway temp workspaces only',
    workflowsExecutionSlo: {
      gate: 'pnpm exec vitest run packages/plugin-workflows/test/runtime/performance.test.ts packages/plugin-workflows/test/runtime/run-acceleration.test.ts packages/plugin-workflows/test/runtime/snapshot-performance.test.ts',
      metricsSource: 'packages/plugin-workflows/src/host/runtime/execution-metrics.ts',
      primaryMetrics: ['trigger-to-actionable-result', 'sdlc-blocked-time'],
      engineWarmOverheadP95Ms: 1500,
      engineWarmOverheadP99Ms: 4000,
      handlerOwnWorkMaxMs: 10,
      turnStoppingOwnWorkMaxMs: 15,
    },
    fixtures: {
      small: { runs: fixtures.small.runs },
      large: { runs: fixtures.large.runs },
    },
    intervals: {
      small: measured.small,
      large: measured.large,
      'open-click-to-frame': unavailable(interactionReason),
      'stop-click-to-frame': unavailable(interactionReason),
      'open-to-ready': unavailable(interactionReason),
      'turn-start-to-first-step': unavailable(interactionReason),
      'request-to-first-chunk': unavailable(
        'external model latency has no provider probe in this repository; measured separately by the compatible DSH host',
      ),
    },
  }
  if (selfCheck) {
    if (report.fixtures.large.runs !== largeCount || measured.large.runs !== largeCount) {
      throw new Error('large fixture count mismatch')
    }
    for (const label of ['small', 'large']) {
      for (const key of [
        'history-verification-cold',
        'history-verification-warm',
        'store-revision-proof',
      ]) {
        const entry = report.intervals[label][key]
        for (const field of ['count', 'median', 'p90', 'p95', 'max']) {
          if (typeof entry[field] !== 'number' || !Number.isFinite(entry[field])) {
            throw new Error(`${label}/${key}/${field} is not a finite number`)
          }
        }
      }
      if (report.intervals[label]['history-verification-warm'].fullVerifications !== 0) {
        throw new Error('warm verification unexpectedly verified the full history')
      }
    }
    for (const key of [
      'open-click-to-frame',
      'stop-click-to-frame',
      'open-to-ready',
      'turn-start-to-first-step',
      'request-to-first-chunk',
    ]) {
      if (report.intervals[key].status !== 'unavailable') {
        throw new Error(`DSH interval ${key} must be explicitly unavailable`)
      }
    }
  }
  const text = `${JSON.stringify(report, null, 2)}\n`
  if (outPath !== undefined) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(resolve(process.cwd(), outPath), text, 'utf8')
  } else {
    process.stdout.write(text)
  }
} finally {
  await Promise.all(workspaces.map((workspace) => rm(workspace, { recursive: true, force: true })))
}
